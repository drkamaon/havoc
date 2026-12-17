import { lstatSync } from "node:fs"
import type { IncomingMessage } from "node:http"
import type { Duplex } from "node:stream"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import { WebSocket, WebSocketServer } from "ws"
import * as awarenessProtocol from "y-protocols/awareness"
import * as syncProtocol from "y-protocols/sync"
import * as Y from "yjs"
import type { HavocDatabase, YjsSnapshotRow } from "./db.js"
import { DEFAULT_ALLOWED_ORIGINS, isOriginAllowed } from "./config.js"
import {
  readVaultDocument,
  requireMarkdownPath,
  resolveVaultPath,
  VaultError,
  writeVaultDocument,
} from "./vault.js"

const MESSAGE_SYNC = 0
const MESSAGE_AWARENESS = 1

const DEFAULT_MAX_COLLAB_ROOMS = 64
const DEFAULT_MAX_WS_PAYLOAD_BYTES = 2 * 1024 * 1024
const DEFAULT_MAX_YJS_DOC_BYTES = 4 * 1024 * 1024
const YJS_CAP_PROBE_MARGIN_BYTES = 256

export interface CollabHubOptions {
  maxCollabRooms?: number
  maxWsPayloadBytes?: number
  maxYjsDocBytes?: number
  allowedOrigins?: readonly string[]
}

interface RoomState {
  docPath: string
  doc: Y.Doc
  awareness: awarenessProtocol.Awareness
  conns: Map<WebSocket, Set<number>>
  saveTimer: NodeJS.Timeout | null
  lastAutoRevisionAt: number
  lastEncodedStateBytes: number
  pendingUpdateBytes: number
}

/**
 * Applies only the changed middle slice between `yText` and `nextText` using a
 * common-prefix / common-suffix scan, avoiding full-document delete+insert
 * tombstones on external REST updates or lazy disk reconciliation.
 */
export function applyMinimalYTextDiff(yText: Y.Text, nextText: string): boolean {
  const prevText = yText.toString()
  if (prevText === nextText) return false

  const prevLen = prevText.length
  const nextLen = nextText.length
  const minLen = Math.min(prevLen, nextLen)

  let prefix = 0
  while (
    prefix < minLen &&
    prevText.charCodeAt(prefix) === nextText.charCodeAt(prefix)
  ) {
    prefix++
  }
  if (
    prefix > 0 &&
    prevText.charCodeAt(prefix - 1) >= 0xd800 &&
    prevText.charCodeAt(prefix - 1) <= 0xdbff
  ) {
    prefix--
  }

  let suffix = 0
  const maxSuffix = minLen - prefix
  while (
    suffix < maxSuffix &&
    prevText.charCodeAt(prevLen - 1 - suffix) ===
      nextText.charCodeAt(nextLen - 1 - suffix)
  ) {
    suffix++
  }
  if (
    suffix > 0 &&
    prevText.charCodeAt(prevLen - suffix) >= 0xdc00 &&
    prevText.charCodeAt(prevLen - suffix) <= 0xdfff
  ) {
    suffix--
  }

  const deleteCount = prevLen - prefix - suffix
  const insertText = nextText.slice(prefix, nextLen - suffix)

  if (deleteCount > 0) {
    yText.delete(prefix, deleteCount)
  }
  if (insertText.length > 0) {
    yText.insert(prefix, insertText)
  }
  return true
}

export class CollabHub {
  private readonly wss: WebSocketServer
  private readonly rooms = new Map<string, RoomState>()
  private readonly maxCollabRooms: number
  private readonly maxYjsDocBytes: number
  private readonly allowedOrigins: readonly string[]
  private closed = false

  constructor(
    private readonly vaultDir: string,
    private readonly db: HavocDatabase,
    options: CollabHubOptions = {}
  ) {
    this.maxCollabRooms =
      options.maxCollabRooms !== undefined && options.maxCollabRooms > 0
        ? options.maxCollabRooms
        : DEFAULT_MAX_COLLAB_ROOMS
    this.maxYjsDocBytes =
      options.maxYjsDocBytes !== undefined && options.maxYjsDocBytes > 0
        ? options.maxYjsDocBytes
        : DEFAULT_MAX_YJS_DOC_BYTES
    this.allowedOrigins = options.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS
    const maxPayload =
      options.maxWsPayloadBytes !== undefined && options.maxWsPayloadBytes > 0
        ? options.maxWsPayloadBytes
        : DEFAULT_MAX_WS_PAYLOAD_BYTES
    this.wss = new WebSocketServer({ noServer: true, maxPayload })
    this.wss.on("error", (err) => {
      console.error(`[collab] WebSocket server error: ${err.message}`)
    })
  }

  private rejectUpgrade(socket: Duplex, status: string): void {
    try {
      if (!socket.destroyed) {
        socket.end(
          `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`
        )
        return
      }
    } catch {
      // Fall through to destroy below.
    }
    try {
      socket.destroy()
    } catch {
      // Nothing left to clean up.
    }
  }

  private inspectExistingPath(
    absPath: string
  ): "missing" | "file" | "other" | "inaccessible" {
    try {
      const st = lstatSync(absPath)
      if (st.isSymbolicLink()) return "other"
      return st.isFile() ? "file" : "other"
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === "ENOENT" || code === "ENOTDIR") return "missing"
      return "inaccessible"
    }
  }

  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    let url: URL
    try {
      url = new URL(request.url ?? "/", "http://127.0.0.1")
    } catch {
      this.rejectUpgrade(socket, "400 Bad Request")
      return true
    }
    if (!url.pathname.startsWith("/collab/")) {
      return false
    }

    const originHeader =
      typeof request.headers?.origin === "string"
        ? request.headers.origin
        : undefined
    const hostHeader =
      typeof request.headers?.host === "string"
        ? request.headers.host
        : undefined
    if (!isOriginAllowed(originHeader, hostHeader, this.allowedOrigins)) {
      this.rejectUpgrade(socket, "403 Forbidden")
      return true
    }

    const rawRoom = url.pathname.slice("/collab/".length)

    let docPath: string
    try {
      docPath = requireMarkdownPath(decodeURIComponent(rawRoom))
    } catch {
      this.rejectUpgrade(socket, "400 Bad Request")
      return true
    }

    let absPath: string
    try {
      absPath = resolveVaultPath(this.vaultDir, docPath).absPath
    } catch (err) {
      this.rejectUpgrade(
        socket,
        err instanceof VaultError && err.status === 403
          ? "403 Forbidden"
          : "400 Bad Request"
      )
      return true
    }

    const kind = this.inspectExistingPath(absPath)
    if (kind === "other") {
      this.rejectUpgrade(socket, "400 Bad Request")
      return true
    }
    if (kind === "inaccessible") {
      this.rejectUpgrade(socket, "403 Forbidden")
      return true
    }
    if (kind === "missing" && !this.rooms.has(docPath)) {
      this.rejectUpgrade(socket, "404 Not Found")
      return true
    }
    if (!this.rooms.has(docPath) && this.rooms.size >= this.maxCollabRooms) {
      this.rejectUpgrade(socket, "503 Service Unavailable")
      return true
    }

    try {
      this.wss.handleUpgrade(request, socket, head, (ws) => {
        this.onConnection(ws, docPath)
      })
    } catch (err) {
      console.error(
        `[collab] WebSocket upgrade failed: ${err instanceof Error ? err.message : String(err)}`
      )
      this.rejectUpgrade(socket, "400 Bad Request")
    }
    return true
  }

  private safeSend(ws: WebSocket, payload: Uint8Array): void {
    if (ws.readyState !== WebSocket.OPEN) return
    try {
      ws.send(payload)
    } catch (err) {
      console.error(
        `[collab] Failed to send message: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  private getOrCreateRoom(docPath: string): RoomState {
    const existing = this.rooms.get(docPath)
    if (existing) return existing

    const doc = new Y.Doc()
    let snapshotMeta: YjsSnapshotRow | undefined
    try {
      snapshotMeta = this.db.getYjsSnapshotWithMeta(docPath)
      if (snapshotMeta) {
        Y.applyUpdate(doc, snapshotMeta.state, "bootstrap")
      }
    } catch (err) {
      console.error(
        `[collab] Failed to load Yjs snapshot for ${docPath}: ${err instanceof Error ? err.message : String(err)}`
      )
      snapshotMeta = undefined
    }

    const yText = doc.getText("markdown")
    try {
      const resolved = resolveVaultPath(this.vaultDir, docPath)
      const st = lstatSync(resolved.absPath)
      if (!st.isSymbolicLink() && st.isFile()) {
        const docRow = this.db.getDocument(docPath)
        const diskIsNewer =
          !snapshotMeta ||
          st.mtimeMs > snapshotMeta.updated_at ||
          (docRow !== undefined && docRow.updated_at > snapshotMeta.updated_at)
        if (diskIsNewer) {
          const diskDoc = readVaultDocument(this.vaultDir, docPath)
          if (diskDoc.content !== yText.toString()) {
            doc.transact(() => {
              applyMinimalYTextDiff(yText, diskDoc.content)
            }, "bootstrap")
            this.db.saveYjsSnapshot(docPath, Y.encodeStateAsUpdate(doc))
          }
        }
      }
    } catch {
      // Keep snapshot state if disk file cannot be read.
    }

    const initialEncodedBytes = Y.encodeStateAsUpdate(doc).byteLength
    const awareness = new awarenessProtocol.Awareness(doc)
    const room: RoomState = {
      docPath,
      doc,
      awareness,
      conns: new Map(),
      saveTimer: null,
      lastAutoRevisionAt: Date.now(),
      lastEncodedStateBytes: initialEncodedBytes,
      pendingUpdateBytes: 0,
    }

    doc.on("update", (update: Uint8Array, origin: unknown) => {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, MESSAGE_SYNC)
      syncProtocol.writeUpdate(encoder, update)
      const payload = encoding.toUint8Array(encoder)

      for (const conn of room.conns.keys()) {
        if (conn !== origin && conn.readyState === WebSocket.OPEN) {
          this.safeSend(conn, payload)
        }
      }

      if (origin !== "bootstrap" && origin !== "server-sync") {
        this.schedulePersist(room)
      }
    })

    awareness.on(
      "update",
      (
        {
          added,
          updated,
          removed,
        }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown
      ) => {
        const changedClients = added.concat(updated, removed)
        if (origin instanceof WebSocket) {
          const controlled = room.conns.get(origin)
          if (controlled) {
            for (const id of added) controlled.add(id)
            for (const id of removed) controlled.delete(id)
          }
        }
        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, MESSAGE_AWARENESS)
        encoding.writeVarUint8Array(
          encoder,
          awarenessProtocol.encodeAwarenessUpdate(awareness, changedClients)
        )
        const payload = encoding.toUint8Array(encoder)

        for (const conn of room.conns.keys()) {
          if (conn.readyState === WebSocket.OPEN) {
            this.safeSend(conn, payload)
          }
        }
      }
    )

    this.rooms.set(docPath, room)
    return room
  }

  private applyIncomingSyncUpdate(
    room: RoomState,
    update: Uint8Array,
    origin: WebSocket
  ): boolean {
    if (update.byteLength > this.maxYjsDocBytes) {
      return false
    }

    const yText = room.doc.getText("markdown")
    const needsProbe =
      room.lastEncodedStateBytes +
        room.pendingUpdateBytes +
        update.byteLength +
        YJS_CAP_PROBE_MARGIN_BYTES >
        this.maxYjsDocBytes ||
      yText.length * 3 + update.byteLength > this.maxYjsDocBytes

    if (needsProbe) {
      const currentState = Y.encodeStateAsUpdate(room.doc)
      room.lastEncodedStateBytes = currentState.byteLength
      room.pendingUpdateBytes = 0

      const probe = new Y.Doc()
      let nextStateBytes: number
      try {
        Y.applyUpdate(probe, currentState)
        Y.applyUpdate(probe, update)
        nextStateBytes = Y.encodeStateAsUpdate(probe).byteLength
        const nextTextBytes = Buffer.byteLength(
          probe.getText("markdown").toString(),
          "utf8"
        )
        if (
          nextStateBytes > this.maxYjsDocBytes ||
          nextTextBytes > this.maxYjsDocBytes
        ) {
          return false
        }
      } finally {
        probe.destroy()
      }

      Y.applyUpdate(room.doc, update, origin)
      room.lastEncodedStateBytes = nextStateBytes
      room.pendingUpdateBytes = 0
      return true
    }

    Y.applyUpdate(room.doc, update, origin)
    room.pendingUpdateBytes += update.byteLength
    return true
  }

  private schedulePersist(room: RoomState): void {
    if (room.saveTimer) clearTimeout(room.saveTimer)
    room.saveTimer = setTimeout(() => {
      room.saveTimer = null
      this.persistRoom(room)
    }, 600)
  }

  private persistRoom(room: RoomState): void {
    if (this.closed) return
    try {
      const markdown = room.doc.getText("markdown").toString()
      if (markdown.length > 0) {
        const now = Date.now()
        const shouldSnapshot = now - room.lastAutoRevisionAt > 60_000
        writeVaultDocument(this.vaultDir, this.db, room.docPath, markdown, {
          author: "collab",
          snapshotMessage: shouldSnapshot ? "Auto-checkpoint" : undefined,
        })
        if (shouldSnapshot) {
          room.lastAutoRevisionAt = now
        }
      }

      const state = Y.encodeStateAsUpdate(room.doc)
      room.lastEncodedStateBytes = state.byteLength
      room.pendingUpdateBytes = 0
      this.db.saveYjsSnapshot(room.docPath, state)
    } catch (err) {
      console.error(
        `[collab] Failed to persist room ${room.docPath}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  pushExternalContent(docPath: string, markdown: string): void {
    const room = this.rooms.get(docPath)
    if (!room) {
      // Lazy disk reconciliation: avoid allocating a temporary Y.Doc or writing
      // SQLite when no collaborative room is open. The next getOrCreateRoom()
      // reconciles against disk mtime/content.
      return
    }

    try {
      const yText = room.doc.getText("markdown")
      if (yText.toString() !== markdown) {
        room.doc.transact(() => {
          applyMinimalYTextDiff(yText, markdown)
        }, "server-sync")
        const state = Y.encodeStateAsUpdate(room.doc)
        room.lastEncodedStateBytes = state.byteLength
        room.pendingUpdateBytes = 0
        this.db.saveYjsSnapshot(docPath, state)
      }
    } catch (err) {
      console.error(
        `[collab] Failed to push external content for ${docPath}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  private onConnection(ws: WebSocket, docPath: string): void {
    ws.on("error", (err) => {
      console.error(`[collab] WebSocket error for ${docPath}: ${err.message}`)
    })

    let room: RoomState
    try {
      room = this.getOrCreateRoom(docPath)
    } catch (err) {
      console.error(
        `[collab] Failed to open room ${docPath}: ${err instanceof Error ? err.message : String(err)}`
      )
      try {
        ws.close(1011, "Unable to open room")
      } catch {
        ws.terminate()
      }
      return
    }
    room.conns.set(ws, new Set())

    const syncEncoder = encoding.createEncoder()
    encoding.writeVarUint(syncEncoder, MESSAGE_SYNC)
    syncProtocol.writeSyncStep1(syncEncoder, room.doc)
    this.safeSend(ws, encoding.toUint8Array(syncEncoder))

    const awarenessStates = room.awareness.getStates()
    if (awarenessStates.size > 0) {
      const awarenessEncoder = encoding.createEncoder()
      encoding.writeVarUint(awarenessEncoder, MESSAGE_AWARENESS)
      encoding.writeVarUint8Array(
        awarenessEncoder,
        awarenessProtocol.encodeAwarenessUpdate(
          room.awareness,
          Array.from(awarenessStates.keys())
        )
      )
      this.safeSend(ws, encoding.toUint8Array(awarenessEncoder))
    }

    ws.on("message", (data: Buffer | ArrayBuffer | Buffer[]) => {
      try {
        const bytes = Array.isArray(data)
          ? Buffer.concat(data)
          : data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : new Uint8Array(data)

        const decoder = decoding.createDecoder(bytes)
        const messageType = decoding.readVarUint(decoder)

        if (messageType === MESSAGE_SYNC) {
          const encoder = encoding.createEncoder()
          encoding.writeVarUint(encoder, MESSAGE_SYNC)
          const syncMessageType = decoding.readVarUint(decoder)
          if (syncMessageType === syncProtocol.messageYjsSyncStep1) {
            syncProtocol.readSyncStep1(decoder, encoder, room.doc)
          } else if (
            syncMessageType === syncProtocol.messageYjsSyncStep2 ||
            syncMessageType === syncProtocol.messageYjsUpdate
          ) {
            const update = decoding.readVarUint8Array(decoder)
            const accepted = this.applyIncomingSyncUpdate(room, update, ws)
            if (!accepted) {
              try {
                ws.close(1009, "Document size limit exceeded")
              } catch {
                ws.terminate()
              }
              return
            }
          } else {
            throw new Error(`Unknown sync message type: ${syncMessageType}`)
          }
          if (encoding.length(encoder) > 1) {
            this.safeSend(ws, encoding.toUint8Array(encoder))
          }
        } else if (messageType === MESSAGE_AWARENESS) {
          awarenessProtocol.applyAwarenessUpdate(
            room.awareness,
            decoding.readVarUint8Array(decoder),
            ws
          )
        }
      } catch (err) {
        // Only the offending socket is closed; the room and other clients stay up.
        console.error(
          `[collab] Malformed message on ${docPath}: ${err instanceof Error ? err.message : String(err)}`
        )
        try {
          ws.close(1003, "Malformed message")
        } catch {
          ws.terminate()
        }
      }
    })

    ws.on("close", () => {
      const controlled = room.conns.get(ws)
      room.conns.delete(ws)
      try {
        if (controlled && controlled.size > 0) {
          awarenessProtocol.removeAwarenessStates(
            room.awareness,
            Array.from(controlled),
            null
          )
        }
        if (room.conns.size === 0) {
          if (room.saveTimer) {
            clearTimeout(room.saveTimer)
            room.saveTimer = null
          }
          this.persistRoom(room)
          room.awareness.destroy()
          room.doc.destroy()
          if (this.rooms.get(docPath) === room) {
            this.rooms.delete(docPath)
          }
        }
      } catch (err) {
        console.error(
          `[collab] Error closing connection on ${docPath}: ${err instanceof Error ? err.message : String(err)}`
        )
      }
    })
  }

  close(): void {
    for (const room of this.rooms.values()) {
      if (room.saveTimer) clearTimeout(room.saveTimer)
      this.persistRoom(room)
      for (const ws of room.conns.keys()) {
        try {
          ws.terminate()
        } catch {
          // Socket already gone.
        }
      }
      room.conns.clear()
      room.awareness.destroy()
      room.doc.destroy()
    }
    this.closed = true
    this.rooms.clear()
    this.wss.close()
  }
}
