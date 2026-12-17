import { lstatSync } from "node:fs"
import type { IncomingMessage } from "node:http"
import type { Duplex } from "node:stream"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import { WebSocket, WebSocketServer } from "ws"
import * as awarenessProtocol from "y-protocols/awareness"
import * as syncProtocol from "y-protocols/sync"
import * as Y from "yjs"
import type { HavocDatabase } from "./db.js"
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

export interface CollabHubOptions {
  maxCollabRooms?: number
  maxWsPayloadBytes?: number
  allowedOrigins?: readonly string[]
}

interface RoomState {
  docPath: string
  doc: Y.Doc
  awareness: awarenessProtocol.Awareness
  conns: Map<WebSocket, Set<number>>
  saveTimer: NodeJS.Timeout | null
  lastAutoRevisionAt: number
}

export class CollabHub {
  private readonly wss: WebSocketServer
  private readonly rooms = new Map<string, RoomState>()
  private readonly maxCollabRooms: number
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
    try {
      const snapshot = this.db.getYjsSnapshot(docPath)
      if (snapshot) {
        Y.applyUpdate(doc, snapshot, "bootstrap")
      }
    } catch (err) {
      console.error(
        `[collab] Failed to load Yjs snapshot for ${docPath}: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    const yText = doc.getText("markdown")
    if (yText.length === 0) {
      try {
        const diskDoc = readVaultDocument(this.vaultDir, docPath)
        if (diskDoc.content) {
          doc.transact(() => {
            yText.insert(0, diskDoc.content)
          }, "bootstrap")
        }
      } catch {
        // New room before initial REST file creation stays empty until synced.
      }
    }

    const awareness = new awarenessProtocol.Awareness(doc)
    const room: RoomState = {
      docPath,
      doc,
      awareness,
      conns: new Map(),
      saveTimer: null,
      lastAutoRevisionAt: Date.now(),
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
      const state = Y.encodeStateAsUpdate(room.doc)
      this.db.saveYjsSnapshot(room.docPath, state)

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
    } catch (err) {
      console.error(
        `[collab] Failed to persist room ${room.docPath}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  pushExternalContent(docPath: string, markdown: string): void {
    const room = this.rooms.get(docPath)
    if (!room) {
      const tempDoc = new Y.Doc()
      try {
        const existing = this.db.getYjsSnapshot(docPath)
        if (existing) Y.applyUpdate(tempDoc, existing)
        const yText = tempDoc.getText("markdown")
        if (yText.toString() !== markdown) {
          tempDoc.transact(() => {
            yText.delete(0, yText.length)
            yText.insert(0, markdown)
          })
          this.db.saveYjsSnapshot(docPath, Y.encodeStateAsUpdate(tempDoc))
        }
      } catch (err) {
        console.error(
          `[collab] Failed to sync external content for ${docPath}: ${err instanceof Error ? err.message : String(err)}`
        )
      } finally {
        tempDoc.destroy()
      }
      return
    }

    try {
      const yText = room.doc.getText("markdown")
      if (yText.toString() !== markdown) {
        room.doc.transact(() => {
          yText.delete(0, yText.length)
          yText.insert(0, markdown)
        }, "server-sync")
        this.db.saveYjsSnapshot(docPath, Y.encodeStateAsUpdate(room.doc))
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
          syncProtocol.readSyncMessage(decoder, encoder, room.doc, ws)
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
