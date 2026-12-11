import type { IncomingMessage } from "node:http"
import type { Duplex } from "node:stream"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import { WebSocket, WebSocketServer } from "ws"
import * as awarenessProtocol from "y-protocols/awareness"
import * as syncProtocol from "y-protocols/sync"
import * as Y from "yjs"
import type { HavocDatabase } from "./db.js"
import {
  normalizeRelPath,
  readVaultDocument,
  writeVaultDocument,
} from "./vault.js"

const MESSAGE_SYNC = 0
const MESSAGE_AWARENESS = 1

interface RoomState {
  docPath: string
  doc: Y.Doc
  awareness: awarenessProtocol.Awareness
  conns: Map<WebSocket, Set<number>>
  saveTimer: NodeJS.Timeout | null
  lastAutoRevisionAt: number
}

export class CollabHub {
  private readonly wss = new WebSocketServer({ noServer: true })
  private readonly rooms = new Map<string, RoomState>()
  private closed = false

  constructor(
    private readonly vaultDir: string,
    private readonly db: HavocDatabase
  ) {}

  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const url = new URL(request.url ?? "/", "http://127.0.0.1")
    if (!url.pathname.startsWith("/collab/")) {
      return false
    }
    const rawRoom = url.pathname.slice("/collab/".length)
    let docPath: string
    try {
      docPath = normalizeRelPath(decodeURIComponent(rawRoom))
    } catch {
      socket.destroy()
      return true
    }

    this.wss.handleUpgrade(request, socket, head, (ws) => {
      this.onConnection(ws, docPath)
    })
    return true
  }

  private getOrCreateRoom(docPath: string): RoomState {
    const existing = this.rooms.get(docPath)
    if (existing) return existing

    const doc = new Y.Doc()
    const snapshot = this.db.getYjsSnapshot(docPath)
    if (snapshot) {
      Y.applyUpdate(doc, snapshot, "bootstrap")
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
          conn.send(payload)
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
            conn.send(payload)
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
  }

  pushExternalContent(docPath: string, markdown: string): void {
    const room = this.rooms.get(docPath)
    if (!room) {
      const tempDoc = new Y.Doc()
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
      tempDoc.destroy()
      return
    }

    const yText = room.doc.getText("markdown")
    if (yText.toString() !== markdown) {
      room.doc.transact(() => {
        yText.delete(0, yText.length)
        yText.insert(0, markdown)
      }, "server-sync")
      this.db.saveYjsSnapshot(docPath, Y.encodeStateAsUpdate(room.doc))
    }
  }

  private onConnection(ws: WebSocket, docPath: string): void {
    const room = this.getOrCreateRoom(docPath)
    room.conns.set(ws, new Set())

    const syncEncoder = encoding.createEncoder()
    encoding.writeVarUint(syncEncoder, MESSAGE_SYNC)
    syncProtocol.writeSyncStep1(syncEncoder, room.doc)
    ws.send(encoding.toUint8Array(syncEncoder))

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
      ws.send(encoding.toUint8Array(awarenessEncoder))
    }

    ws.on("message", (data: Buffer | ArrayBuffer | Buffer[]) => {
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
        if (encoding.length(encoder) > 1 && ws.readyState === WebSocket.OPEN) {
          ws.send(encoding.toUint8Array(encoder))
        }
      } else if (messageType === MESSAGE_AWARENESS) {
        awarenessProtocol.applyAwarenessUpdate(
          room.awareness,
          decoding.readVarUint8Array(decoder),
          ws
        )
      }
    })

    ws.on("close", () => {
      const controlled = room.conns.get(ws)
      room.conns.delete(ws)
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
        this.rooms.delete(docPath)
      }
    })
  }

  close(): void {
    for (const room of this.rooms.values()) {
      if (room.saveTimer) clearTimeout(room.saveTimer)
      this.persistRoom(room)
      for (const ws of room.conns.keys()) {
        ws.terminate()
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
