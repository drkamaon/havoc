import { createHash } from "node:crypto"
import { lstat } from "node:fs/promises"
import type { IncomingMessage } from "node:http"
import type { Duplex } from "node:stream"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import { WebSocket, WebSocketServer } from "ws"
import * as awarenessProtocol from "y-protocols/awareness"
import * as syncProtocol from "y-protocols/sync"
import * as Y from "yjs"
import { YjsSnapshotQuotaError, type HavocDatabase, type YjsSnapshotRow } from "./db.js"
import { DEFAULT_ALLOWED_ORIGINS, isOriginAllowed } from "./config.js"
import {
  readVaultDocumentAsync,
  requireMarkdownPath,
  resolveVaultPathAsync,
  VaultError,
  writeVaultDocumentWithQuotaAsync,
  type VaultQuotaLimits,
} from "./vault.js"

const MESSAGE_SYNC = 0
const MESSAGE_AWARENESS = 1

const DEFAULT_MAX_COLLAB_ROOMS = 64
const DEFAULT_MAX_CONNECTIONS_PER_ROOM = 16
const DEFAULT_MAX_TOTAL_CONNECTIONS = 128
const DEFAULT_MAX_WS_PAYLOAD_BYTES = 2 * 1024 * 1024
const DEFAULT_MAX_YJS_DOC_BYTES = 4 * 1024 * 1024
const DEFAULT_MAX_SYNC_STEP1_PER_WINDOW = 10
const DEFAULT_MAX_ROOM_SYNC_STEP1_PER_WINDOW = 24
const DEFAULT_MAX_GLOBAL_SYNC_STEP1_PER_WINDOW = 64
const DEFAULT_MAX_ROOM_UPGRADES_PER_WINDOW = 32
const DEFAULT_ROOM_UPGRADE_WINDOW_MS = 10_000
const DEFAULT_MAX_ROOM_SYNC_STEP2_BYTES_PER_WINDOW = 16 * 1024 * 1024
const DEFAULT_SYNC_STEP1_WINDOW_MS = 10_000
const DEFAULT_MAX_OUTBOUND_BUFFERED_BYTES = 2 * 1024 * 1024
const DEFAULT_MAX_AWARENESS_CLIENTS_PER_CONN = 4
const DEFAULT_MAX_AWARENESS_STATE_BYTES = 4096
const DEFAULT_MAX_ROOM_AWARENESS_BYTES = 65536
const DEFAULT_MAX_VAULT_DOCUMENTS = 500
const DEFAULT_MAX_VAULT_ASSETS = 500
const DEFAULT_MAX_VAULT_DIRECTORIES = 500
const DEFAULT_MAX_VAULT_TOTAL_BYTES = 256 * 1024 * 1024
const YJS_CAP_PROBE_MARGIN_BYTES = 256
const YJS_NEAR_CAP_RATIO = 0.9
const YJS_STATE_REFRESH_COOLDOWN_MS = 1000
const YJS_PROBE_RATE_WINDOW_MS = 2000
const YJS_MAX_PROBES_PER_WINDOW = 5
const COLLAB_AUTOSAVE_FTS_DEBOUNCE_MS = 5000
const DEFAULT_YJS_SNAPSHOT_QUIET_MS = 6_000
const DEFAULT_YJS_SNAPSHOT_MAX_AGE_MS = 30_000
const DEFAULT_YJS_SNAPSHOT_MAX_BYTES = 64 * 1024

export interface CollabHubOptions {
  maxCollabRooms?: number
  maxConnectionsPerRoom?: number
  maxTotalConnections?: number
  maxWsPayloadBytes?: number
  maxYjsDocBytes?: number
  yjsSnapshotQuietMs?: number
  yjsSnapshotMaxAgeMs?: number
  yjsSnapshotMaxBytes?: number
  maxSyncStep1PerWindow?: number
  maxRoomSyncStep1PerWindow?: number
  maxGlobalSyncStep1PerWindow?: number
  maxRoomUpgradesPerWindow?: number
  roomUpgradeWindowMs?: number
  maxRoomSyncStep2BytesPerWindow?: number
  syncStep1WindowMs?: number
  maxOutboundBufferedBytes?: number
  maxAwarenessClientsPerConn?: number
  maxAwarenessStateBytes?: number
  maxRoomAwarenessBytes?: number
  maxVaultDocuments?: number
  maxVaultAssets?: number
  maxVaultDirectories?: number
  maxVaultTotalBytes?: number
  allowedOrigins?: readonly string[]
}

interface RoomState {
  docPath: string
  doc: Y.Doc
  awareness: awarenessProtocol.Awareness
  conns: Map<WebSocket, Set<number>>
  connReleasers: Map<WebSocket, () => void>
  connProbeWindows: Map<WebSocket, { windowStart: number; count: number }>
  awarenessStateBytes: Map<number, number>
  awarenessOwners: Map<number, WebSocket>
  awarenessTotalBytes: number
  saveTimer: NodeJS.Timeout | null
  snapshotTimer: NodeJS.Timeout | null
  snapshotDirty: boolean
  snapshotDirtySince: number | null
  snapshotDirtyBytes: number
  lastSnapshotPersistedAt: number
  persistPromise: Promise<void> | null
  persistPending: boolean
  persistAllowClose: boolean
  persistTeardown: boolean
  persistFlushSnapshot: boolean
  destroyed: boolean
  discarded: boolean
  lastAutoRevisionAt: number
  textBytes: number
  textBytesDirty: boolean
  encodedStateBytes: number
  pendingUpdateBytes: number
  lastEncodedRefreshAt: number
  lastPersistedMarkdownHash: string | null
  lastPersistedStateVector: Uint8Array | null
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

class UnsupportedSharedRootError extends Error {
  readonly rootName: string

  constructor(rootName: string) {
    super(`Unsupported shared type: ${rootName}`)
    this.name = "UnsupportedSharedRootError"
    this.rootName = rootName
  }
}

function createMarkdownOnlyDoc(): Y.Doc {
  const doc = new Y.Doc()
  doc.getText("markdown")
  const originalGet = doc.get.bind(doc)
  doc.get = (<Type extends { new (): Y.AbstractType<any> }>(
    name: string,
    TypeConstructor?: Type
  ): InstanceType<Type> => {
    if (name !== "markdown") {
      throw new UnsupportedSharedRootError(name)
    }
    return originalGet(name, TypeConstructor)
  }) as Y.Doc["get"]
  return doc
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

function uint8ArrayEquals(
  a: Uint8Array | null,
  b: Uint8Array | null
): boolean {
  if (a === b) return true
  if (!a || !b || a.byteLength !== b.byteLength) return false
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export class CollabHub {
  private readonly wss: WebSocketServer
  private readonly rooms = new Map<string, RoomState>()
  private readonly openingRooms = new Map<string, Promise<RoomState>>()
  private readonly closingPersists = new Map<string, Promise<void>>()
  private readonly inflightPersists = new Set<Promise<void>>()
  private readonly pendingUpgrades = new Map<string, number>()
  private readonly roomGenerations = new Map<string, number>()
  private readonly discardingPaths = new Map<string, number>()
  private readonly roomConnections = new Map<string, number>()
  private readonly roomSyncStep1Times = new Map<string, number[]>()
  private readonly roomUpgradeTimes = new Map<string, number[]>()
  private readonly roomSyncStep2Bytes = new Map<
    string,
    Array<{ ts: number; bytes: number }>
  >()
  private readonly globalSyncStep1Times: number[] = []
  private lastRateLimitPruneAt = 0
  private totalConnections = 0
  private readonly maxCollabRooms: number
  private readonly maxConnectionsPerRoom: number
  private readonly maxTotalConnections: number
  private readonly maxYjsDocBytes: number
  private readonly maxYjsSnapshotTotalBytes: number
  private readonly yjsSnapshotQuietMs: number
  private readonly yjsSnapshotMaxAgeMs: number
  private readonly yjsSnapshotMaxBytes: number
  private readonly maxSyncStep1PerWindow: number
  private readonly maxRoomSyncStep1PerWindow: number
  private readonly maxGlobalSyncStep1PerWindow: number
  private readonly maxRoomUpgradesPerWindow: number
  private readonly roomUpgradeWindowMs: number
  private readonly maxRoomSyncStep2BytesPerWindow: number
  private readonly syncStep1WindowMs: number
  private readonly maxOutboundBufferedBytes: number
  private readonly maxAwarenessClientsPerConn: number
  private readonly maxAwarenessStateBytes: number
  private readonly maxRoomAwarenessBytes: number
  private readonly vaultQuotas: VaultQuotaLimits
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
    this.maxConnectionsPerRoom =
      options.maxConnectionsPerRoom !== undefined &&
      options.maxConnectionsPerRoom > 0
        ? options.maxConnectionsPerRoom
        : DEFAULT_MAX_CONNECTIONS_PER_ROOM
    this.maxTotalConnections =
      options.maxTotalConnections !== undefined &&
      options.maxTotalConnections > 0
        ? options.maxTotalConnections
        : DEFAULT_MAX_TOTAL_CONNECTIONS
    this.maxSyncStep1PerWindow =
      options.maxSyncStep1PerWindow !== undefined && options.maxSyncStep1PerWindow > 0
        ? options.maxSyncStep1PerWindow
        : DEFAULT_MAX_SYNC_STEP1_PER_WINDOW
    this.maxRoomSyncStep1PerWindow =
      options.maxRoomSyncStep1PerWindow !== undefined &&
      options.maxRoomSyncStep1PerWindow > 0
        ? options.maxRoomSyncStep1PerWindow
        : DEFAULT_MAX_ROOM_SYNC_STEP1_PER_WINDOW
    this.maxGlobalSyncStep1PerWindow =
      options.maxGlobalSyncStep1PerWindow !== undefined &&
      options.maxGlobalSyncStep1PerWindow > 0
        ? options.maxGlobalSyncStep1PerWindow
        : DEFAULT_MAX_GLOBAL_SYNC_STEP1_PER_WINDOW
    this.maxRoomUpgradesPerWindow =
      options.maxRoomUpgradesPerWindow !== undefined &&
      options.maxRoomUpgradesPerWindow > 0
        ? options.maxRoomUpgradesPerWindow
        : DEFAULT_MAX_ROOM_UPGRADES_PER_WINDOW
    this.roomUpgradeWindowMs =
      options.roomUpgradeWindowMs !== undefined &&
      options.roomUpgradeWindowMs > 0
        ? options.roomUpgradeWindowMs
        : DEFAULT_ROOM_UPGRADE_WINDOW_MS
    this.maxRoomSyncStep2BytesPerWindow =
      options.maxRoomSyncStep2BytesPerWindow !== undefined &&
      options.maxRoomSyncStep2BytesPerWindow > 0
        ? options.maxRoomSyncStep2BytesPerWindow
        : DEFAULT_MAX_ROOM_SYNC_STEP2_BYTES_PER_WINDOW
    this.syncStep1WindowMs =
      options.syncStep1WindowMs !== undefined && options.syncStep1WindowMs > 0
        ? options.syncStep1WindowMs
        : DEFAULT_SYNC_STEP1_WINDOW_MS
    this.maxOutboundBufferedBytes =
      options.maxOutboundBufferedBytes !== undefined && options.maxOutboundBufferedBytes > 0
        ? options.maxOutboundBufferedBytes
        : DEFAULT_MAX_OUTBOUND_BUFFERED_BYTES
    this.maxAwarenessClientsPerConn =
      options.maxAwarenessClientsPerConn !== undefined &&
      options.maxAwarenessClientsPerConn > 0
        ? options.maxAwarenessClientsPerConn
        : DEFAULT_MAX_AWARENESS_CLIENTS_PER_CONN
    this.maxAwarenessStateBytes =
      options.maxAwarenessStateBytes !== undefined &&
      options.maxAwarenessStateBytes > 0
        ? options.maxAwarenessStateBytes
        : DEFAULT_MAX_AWARENESS_STATE_BYTES
    this.maxRoomAwarenessBytes =
      options.maxRoomAwarenessBytes !== undefined &&
      options.maxRoomAwarenessBytes > 0
        ? options.maxRoomAwarenessBytes
        : DEFAULT_MAX_ROOM_AWARENESS_BYTES
    this.vaultQuotas = {
      maxVaultDocuments:
        options.maxVaultDocuments !== undefined && options.maxVaultDocuments > 0
          ? options.maxVaultDocuments
          : DEFAULT_MAX_VAULT_DOCUMENTS,
      maxVaultAssets:
        options.maxVaultAssets !== undefined && options.maxVaultAssets > 0
          ? options.maxVaultAssets
          : DEFAULT_MAX_VAULT_ASSETS,
      maxVaultDirectories:
        options.maxVaultDirectories !== undefined &&
        options.maxVaultDirectories > 0
          ? options.maxVaultDirectories
          : DEFAULT_MAX_VAULT_DIRECTORIES,
      maxVaultTotalBytes:
        options.maxVaultTotalBytes !== undefined &&
        options.maxVaultTotalBytes > 0
          ? options.maxVaultTotalBytes
          : DEFAULT_MAX_VAULT_TOTAL_BYTES,
    }
    this.maxYjsDocBytes = Math.min(
      options.maxYjsDocBytes !== undefined && options.maxYjsDocBytes > 0
        ? options.maxYjsDocBytes
        : DEFAULT_MAX_YJS_DOC_BYTES,
      this.vaultQuotas.maxVaultTotalBytes
    )
    this.maxYjsSnapshotTotalBytes = Math.min(
      db.maxYjsSnapshotTotalBytes,
      this.vaultQuotas.maxVaultTotalBytes
    )
    this.yjsSnapshotQuietMs =
      options.yjsSnapshotQuietMs !== undefined && options.yjsSnapshotQuietMs > 0
        ? Math.floor(options.yjsSnapshotQuietMs)
        : DEFAULT_YJS_SNAPSHOT_QUIET_MS
    this.yjsSnapshotMaxAgeMs =
      options.yjsSnapshotMaxAgeMs !== undefined && options.yjsSnapshotMaxAgeMs > 0
        ? Math.floor(options.yjsSnapshotMaxAgeMs)
        : DEFAULT_YJS_SNAPSHOT_MAX_AGE_MS
    this.yjsSnapshotMaxBytes =
      options.yjsSnapshotMaxBytes !== undefined && options.yjsSnapshotMaxBytes > 0
        ? Math.floor(options.yjsSnapshotMaxBytes)
        : DEFAULT_YJS_SNAPSHOT_MAX_BYTES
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

  private rejectUpgrade(
    socket: Duplex,
    status: string,
    extraHeaders?: Record<string, string>
  ): void {
    const headerLines = extraHeaders
      ? Object.entries(extraHeaders)
          .map(([k, v]) => `${k}: ${v}\r\n`)
          .join("")
      : ""
    try {
      if (!socket.destroyed) {
        socket.end(
          `HTTP/1.1 ${status}\r\n${headerLines}Connection: close\r\nContent-Length: 0\r\n\r\n`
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

  private pruneTimestamps(times: number[], now: number, windowMs: number): void {
    while (times.length > 0 && now - times[0]! >= windowMs) {
      times.shift()
    }
  }

  private pruneByteEntries(
    entries: Array<{ ts: number; bytes: number }>,
    now: number,
    windowMs: number
  ): number {
    while (entries.length > 0 && now - entries[0]!.ts >= windowMs) {
      entries.shift()
    }
    let total = 0
    for (const entry of entries) {
      total += entry.bytes
    }
    return total
  }

  private pruneRateLimitMaps(now: number, force = false): void {
    const pruneInterval = Math.min(this.syncStep1WindowMs, this.roomUpgradeWindowMs)
    if (!force && now - this.lastRateLimitPruneAt < pruneInterval) {
      return
    }
    this.lastRateLimitPruneAt = now
    this.pruneTimestamps(this.globalSyncStep1Times, now, this.syncStep1WindowMs)
    for (const [docPath, times] of this.roomSyncStep1Times) {
      this.pruneTimestamps(times, now, this.syncStep1WindowMs)
      if (times.length === 0) this.roomSyncStep1Times.delete(docPath)
    }
    for (const [docPath, times] of this.roomUpgradeTimes) {
      this.pruneTimestamps(times, now, this.roomUpgradeWindowMs)
      if (times.length === 0) this.roomUpgradeTimes.delete(docPath)
    }
    for (const [docPath, entries] of this.roomSyncStep2Bytes) {
      this.pruneByteEntries(entries, now, this.syncStep1WindowMs)
      if (entries.length === 0) this.roomSyncStep2Bytes.delete(docPath)
    }
  }

  private consumeRoomUpgradeBudget(docPath: string): boolean {
    const now = performance.now()
    this.pruneRateLimitMaps(now)
    let times = this.roomUpgradeTimes.get(docPath)
    if (!times) {
      times = []
      this.roomUpgradeTimes.set(docPath, times)
    } else {
      this.pruneTimestamps(times, now, this.roomUpgradeWindowMs)
    }
    if (times.length >= this.maxRoomUpgradesPerWindow) {
      return false
    }
    times.push(now)
    return true
  }

  private async inspectExistingPathAsync(
    absPath: string
  ): Promise<"missing" | "file" | "other" | "inaccessible"> {
    try {
      const st = await lstat(absPath)
      if (st.isSymbolicLink()) return "other"
      return st.isFile() ? "file" : "other"
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === "ENOENT" || code === "ENOTDIR") return "missing"
      return "inaccessible"
    }
  }

  private incrementPendingUpgrade(docPath: string): void {
    this.pendingUpgrades.set(docPath, (this.pendingUpgrades.get(docPath) ?? 0) + 1)
  }

  private decrementPendingUpgrade(docPath: string): void {
    const next = (this.pendingUpgrades.get(docPath) ?? 1) - 1
    if (next <= 0) {
      this.pendingUpgrades.delete(docPath)
    } else {
      this.pendingUpgrades.set(docPath, next)
    }
  }

  private hasPendingUpgrades(docPath: string): boolean {
    return (this.pendingUpgrades.get(docPath) ?? 0) > 0
  }

  private acquireDiscardGuard(docPath: string): void {
    this.discardingPaths.set(
      docPath,
      (this.discardingPaths.get(docPath) ?? 0) + 1
    )
  }

  private releaseDiscardGuard(docPath: string): void {
    const next = (this.discardingPaths.get(docPath) ?? 1) - 1
    if (next <= 0) {
      this.discardingPaths.delete(docPath)
    } else {
      this.discardingPaths.set(docPath, next)
    }
  }

  private isDiscarding(docPath: string): boolean {
    return (this.discardingPaths.get(docPath) ?? 0) > 0
  }

  async withRoomDiscarded<T>(
    docPath: string,
    fn: () => Promise<T>
  ): Promise<T> {
    this.acquireDiscardGuard(docPath)
    try {
      await this.closeRoom(docPath, { discard: true })
      return await fn()
    } finally {
      this.releaseDiscardGuard(docPath)
    }
  }

  private tryReserveConnectionSlot(docPath: string): (() => void) | null {
    const roomCount = this.roomConnections.get(docPath) ?? 0
    if (
      this.totalConnections >= this.maxTotalConnections ||
      roomCount >= this.maxConnectionsPerRoom
    ) {
      return null
    }
    this.totalConnections++
    this.roomConnections.set(docPath, roomCount + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      this.totalConnections = Math.max(0, this.totalConnections - 1)
      const next = (this.roomConnections.get(docPath) ?? 1) - 1
      if (next <= 0) {
        this.roomConnections.delete(docPath)
      } else {
        this.roomConnections.set(docPath, next)
      }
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

    if (this.closed) {
      this.rejectUpgrade(socket, "503 Service Unavailable")
      return true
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

    void this.completeUpgradeAsync(request, socket, head, docPath)
    return true
  }

  private async completeUpgradeAsync(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    docPath: string
  ): Promise<void> {
    if (this.closed || socket.destroyed) {
      this.rejectUpgrade(socket, "503 Service Unavailable")
      return
    }
    if (this.isDiscarding(docPath)) {
      this.rejectUpgrade(socket, "404 Not Found")
      return
    }
    if (!this.consumeRoomUpgradeBudget(docPath)) {
      this.rejectUpgrade(socket, "429 Too Many Requests", {
        "Retry-After": String(
          Math.max(1, Math.ceil(this.roomUpgradeWindowMs / 1000))
        ),
      })
      return
    }

    let absPath: string
    try {
      absPath = (await resolveVaultPathAsync(this.vaultDir, docPath)).absPath
    } catch (err) {
      this.rejectUpgrade(
        socket,
        err instanceof VaultError && err.status === 403
          ? "403 Forbidden"
          : "400 Bad Request"
      )
      return
    }

    if (this.closed || socket.destroyed) return
    if (this.isDiscarding(docPath)) {
      this.rejectUpgrade(socket, "404 Not Found")
      return
    }

    const kind = await this.inspectExistingPathAsync(absPath)
    if (this.closed || socket.destroyed) return
    if (this.isDiscarding(docPath)) {
      this.rejectUpgrade(socket, "404 Not Found")
      return
    }

    if (kind === "other") {
      this.rejectUpgrade(socket, "400 Bad Request")
      return
    }
    if (kind === "inaccessible") {
      this.rejectUpgrade(socket, "403 Forbidden")
      return
    }
    if (
      kind === "missing" &&
      !this.rooms.has(docPath) &&
      !this.openingRooms.has(docPath)
    ) {
      this.rejectUpgrade(socket, "404 Not Found")
      return
    }
    if (
      !this.rooms.has(docPath) &&
      !this.openingRooms.has(docPath) &&
      this.rooms.size + this.openingRooms.size >= this.maxCollabRooms
    ) {
      this.rejectUpgrade(socket, "503 Service Unavailable")
      return
    }

    // Reserve connection slot atomically before yielding to async room open / upgrade.
    const releaseSlot = this.tryReserveConnectionSlot(docPath)
    if (!releaseSlot) {
      this.rejectUpgrade(socket, "503 Service Unavailable")
      return
    }

    this.incrementPendingUpgrade(docPath)
    let decremented = false
    const releasePending = () => {
      if (!decremented) {
        decremented = true
        this.decrementPendingUpgrade(docPath)
      }
    }

    let room: RoomState
    try {
      room = await this.getOrCreateRoomAsync(docPath)
    } catch (err) {
      releasePending()
      releaseSlot()
      const isDiscarded =
        this.isDiscarding(docPath) ||
        (err instanceof Error && err.message === "Room discarded")
      if (!isDiscarded) {
        console.error(
          `[collab] Failed to open room ${docPath}: ${err instanceof Error ? err.message : String(err)}`
        )
      }
      this.rejectUpgrade(
        socket,
        isDiscarded ? "404 Not Found" : "503 Service Unavailable"
      )
      return
    }

    if (
      this.closed ||
      socket.destroyed ||
      room.destroyed ||
      room.discarded ||
      this.isDiscarding(docPath)
    ) {
      releasePending()
      releaseSlot()
      if (!socket.destroyed) {
        this.rejectUpgrade(
          socket,
          room.discarded || this.isDiscarding(docPath)
            ? "404 Not Found"
            : "503 Service Unavailable"
        )
      }
      this.maybeReleaseEmptyRoom(room)
      return
    }

    let handedOff = false
    const onSocketCloseBeforeUpgrade = () => {
      if (!handedOff) {
        handedOff = true
        releasePending()
        releaseSlot()
        this.maybeReleaseEmptyRoom(room)
      }
    }
    socket.once("close", onSocketCloseBeforeUpgrade)

    try {
      this.wss.handleUpgrade(request, socket, head, (ws) => {
        handedOff = true
        socket.off("close", onSocketCloseBeforeUpgrade)
        releasePending()
        if (
          this.closed ||
          room.destroyed ||
          room.discarded ||
          this.isDiscarding(docPath)
        ) {
          releaseSlot()
          try {
            if (room.discarded || this.isDiscarding(docPath)) {
              ws.close(1001, "Document deleted")
            } else {
              ws.terminate()
            }
          } catch {
            // Already closed.
          }
          return
        }
        this.onConnection(ws, room, releaseSlot)
      })
    } catch (err) {
      handedOff = true
      socket.off("close", onSocketCloseBeforeUpgrade)
      releasePending()
      releaseSlot()
      this.maybeReleaseEmptyRoom(room)
      console.error(
        `[collab] WebSocket upgrade failed: ${err instanceof Error ? err.message : String(err)}`
      )
      this.rejectUpgrade(socket, "400 Bad Request")
    }
  }

  private safeSend(ws: WebSocket, payload: Uint8Array): void {
    if (ws.readyState !== WebSocket.OPEN) return
    try {
      if (ws.bufferedAmount + payload.byteLength > this.maxOutboundBufferedBytes) {
        ws.close(1008, "Outbound buffer limit exceeded")
        return
      }
      ws.send(payload)
    } catch (err) {
      console.error(
        `[collab] Failed to send message: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  private saveRoomSnapshot(docPath: string, snapshot: Uint8Array): boolean {
    try {
      if (snapshot.byteLength > this.maxYjsSnapshotTotalBytes) {
        throw new YjsSnapshotQuotaError(
          `Yjs snapshot size (${snapshot.byteLength} bytes) exceeds snapshot storage quota (${this.maxYjsSnapshotTotalBytes} bytes)`
        )
      }
      this.db.saveYjsSnapshot(docPath, snapshot)
      return true
    } catch (err) {
      if (!(err instanceof YjsSnapshotQuotaError)) throw err
      console.error(`[collab] Refused to persist Yjs snapshot for ${docPath}: ${err.message}`)
      return false
    }
  }

  private getOrCreateRoomAsync(docPath: string): Promise<RoomState> {
    const existing = this.rooms.get(docPath)
    if (existing && !existing.destroyed && !existing.discarded) {
      return Promise.resolve(existing)
    }

    const opening = this.openingRooms.get(docPath)
    if (opening) return opening

    const openPromise = this.loadRoomAsync(docPath).finally(() => {
      if (this.openingRooms.get(docPath) === openPromise) {
        this.openingRooms.delete(docPath)
        this.roomGenerations.delete(docPath)
      }
    })
    this.openingRooms.set(docPath, openPromise)
    return openPromise
  }

  private async loadRoomAsync(docPath: string): Promise<RoomState> {
    const gen = this.roomGenerations.get(docPath) ?? 0
    const isCancelled = (): boolean =>
      this.closed ||
      this.isDiscarding(docPath) ||
      (this.roomGenerations.get(docPath) ?? 0) !== gen

    const pendingClose = this.closingPersists.get(docPath)
    if (pendingClose) {
      await pendingClose.catch(() => undefined)
    }

    if (isCancelled()) {
      throw new Error(this.closed ? "CollabHub is closed" : "Room discarded")
    }
    const existing = this.rooms.get(docPath)
    if (existing && !existing.destroyed && !existing.discarded) return existing

    let doc = createMarkdownOnlyDoc()
    let yText = doc.getText("markdown")
    let snapshotMeta: YjsSnapshotRow | undefined
    let initialEncodedBytes: number | undefined
    let snapshotPersisted = false
    try {
      snapshotMeta = this.db.getYjsSnapshotWithMeta(docPath)
      if (snapshotMeta) {
        Y.applyUpdate(doc, snapshotMeta.state, "bootstrap")
        initialEncodedBytes = snapshotMeta.state.byteLength
        snapshotPersisted = true
      }
    } catch (err) {
      console.error(
        `[collab] Failed to load Yjs snapshot for ${docPath}: ${err instanceof Error ? err.message : String(err)}`
      )
      doc.destroy()
      doc = createMarkdownOnlyDoc()
      yText = doc.getText("markdown")
      snapshotMeta = undefined
      initialEncodedBytes = undefined
      snapshotPersisted = false
    }
    let diskSynced = false
    try {
      const resolved = await resolveVaultPathAsync(this.vaultDir, docPath)
      const st = await lstat(resolved.absPath)
      if (!st.isSymbolicLink() && st.isFile()) {
        const docRow = this.db.getDocument(docPath)
        const diskIsNewer =
          !snapshotMeta ||
          st.mtimeMs > snapshotMeta.updated_at ||
          (docRow !== undefined && docRow.updated_at > snapshotMeta.updated_at)
        if (diskIsNewer) {
          const diskDoc = await readVaultDocumentAsync(this.vaultDir, docPath)
          if (isCancelled()) {
            doc.destroy()
            throw new Error(this.closed ? "CollabHub is closed" : "Room discarded")
          }
          if (diskDoc.content !== yText.toString()) {
            doc.transact(() => {
              applyMinimalYTextDiff(yText, diskDoc.content)
            }, "bootstrap")
            const reconciledState = Y.encodeStateAsUpdate(doc)
            initialEncodedBytes = reconciledState.byteLength
            if (!isCancelled()) {
              snapshotPersisted = this.saveRoomSnapshot(docPath, reconciledState)
            }
          }
        }
        diskSynced = true
      }
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message === "CollabHub is closed" || err.message === "Room discarded")
      ) {
        throw err
      }
      // Keep snapshot state if disk file cannot be read.
    }

    if (isCancelled()) {
      doc.destroy()
      throw new Error(this.closed ? "CollabHub is closed" : "Room discarded")
    }

    const initialMarkdown = yText.toString()
    const initialTextBytes = Buffer.byteLength(initialMarkdown, "utf8")
    const resolvedInitialEncodedBytes =
      initialEncodedBytes ?? Y.encodeStateAsUpdate(doc).byteLength
    const awareness = new awarenessProtocol.Awareness(doc)
    const room: RoomState = {
      docPath,
      doc,
      awareness,
      conns: new Map(),
      connReleasers: new Map(),
      connProbeWindows: new Map(),
      awarenessStateBytes: new Map(),
      awarenessOwners: new Map(),
      awarenessTotalBytes: 0,
      saveTimer: null,
      snapshotTimer: null,
      snapshotDirty: false,
      snapshotDirtySince: null,
      snapshotDirtyBytes: 0,
      lastSnapshotPersistedAt: snapshotPersisted ? Date.now() : 0,
      persistPromise: null,
      persistPending: false,
      persistAllowClose: false,
      persistTeardown: false,
      persistFlushSnapshot: false,
      destroyed: false,
      discarded: false,
      lastAutoRevisionAt: Date.now(),
      textBytes: initialTextBytes,
      textBytesDirty: false,
      encodedStateBytes: resolvedInitialEncodedBytes,
      pendingUpdateBytes: 0,
      lastEncodedRefreshAt: 0,
      lastPersistedMarkdownHash: diskSynced ? sha256Hex(initialMarkdown) : null,
      lastPersistedStateVector: snapshotPersisted
        ? Y.encodeStateVector(doc)
        : null,
    }

    yText.observe((event) => {
      for (const op of event.delta) {
        if (typeof op.insert === "string") {
          room.textBytes += Buffer.byteLength(op.insert, "utf8")
        } else if (op.delete !== undefined || op.insert !== undefined) {
          // Keep the previous upper bound until persistence or a cap check.
          room.textBytesDirty = true
        }
      }
    })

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

      if (origin !== "bootstrap") {
        if (origin === "server-sync") {
          room.pendingUpdateBytes += update.byteLength
        } else {
          this.schedulePersist(room)
        }
        this.markSnapshotDirty(room, update.byteLength)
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
            for (const id of added) {
              controlled.add(id)
              room.awarenessOwners.set(id, origin)
            }
          }
        }
        for (const id of removed) {
          this.clearAwarenessClientAccounting(room, id)
        }
        if (changedClients.length === 0) return

        let hasRecipient = false
        for (const conn of room.conns.keys()) {
          if (conn !== origin && conn.readyState === WebSocket.OPEN) {
            hasRecipient = true
            break
          }
        }
        if (!hasRecipient) return

        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, MESSAGE_AWARENESS)
        encoding.writeVarUint8Array(
          encoder,
          awarenessProtocol.encodeAwarenessUpdate(awareness, changedClients)
        )
        const payload = encoding.toUint8Array(encoder)

        for (const conn of room.conns.keys()) {
          if (conn !== origin && conn.readyState === WebSocket.OPEN) {
            this.safeSend(conn, payload)
          }
        }
      }
    )

    this.rooms.set(docPath, room)
    return room
  }

  private consumeProbeBudget(
    room: RoomState,
    origin: WebSocket,
    now: number
  ): boolean {
    const prev = room.connProbeWindows.get(origin)
    if (!prev || now - prev.windowStart >= YJS_PROBE_RATE_WINDOW_MS) {
      room.connProbeWindows.set(origin, { windowStart: now, count: 1 })
      return true
    }
    if (prev.count >= YJS_MAX_PROBES_PER_WINDOW) {
      return false
    }
    prev.count++
    return true
  }

  private applyIncomingSyncUpdate(
    room: RoomState,
    update: Uint8Array,
    origin: WebSocket
  ): { ok: true } | { ok: false; closeCode: 1008 | 1009; reason: string } {
    if (update.byteLength > this.maxYjsDocBytes) {
      return {
        ok: false,
        closeCode: 1009,
        reason: "Document size limit exceeded",
      }
    }

    const estimatedEncoded =
      room.encodedStateBytes + room.pendingUpdateBytes + update.byteLength
    const estimatedText = room.textBytes + update.byteLength
    const nearCapThreshold = Math.floor(
      this.maxYjsDocBytes * YJS_NEAR_CAP_RATIO
    )
    const approachMargin =
      estimatedEncoded > nearCapThreshold || estimatedText > nearCapThreshold
        ? YJS_CAP_PROBE_MARGIN_BYTES
        : 0

    if (
      estimatedEncoded + approachMargin <= this.maxYjsDocBytes &&
      estimatedText + approachMargin <= this.maxYjsDocBytes
    ) {
      try {
        Y.applyUpdate(room.doc, update, origin)
      } catch (err) {
        if (err instanceof UnsupportedSharedRootError) {
          return { ok: false, closeCode: 1008, reason: "Unsupported shared type" }
        }
        throw err
      }
      room.pendingUpdateBytes += update.byteLength
      return { ok: true }
    }

    const now = Date.now()
    // Charge the refresh even when it lets us skip the cloned-doc probe.
    if (!this.consumeProbeBudget(room, origin, now)) {
      return {
        ok: false,
        closeCode: 1008,
        reason: "Rate limit exceeded",
      }
    }

    if (
      room.textBytesDirty &&
      now - room.lastEncodedRefreshAt >= YJS_STATE_REFRESH_COOLDOWN_MS
    ) {
      room.textBytes = Buffer.byteLength(
        room.doc.getText("markdown").toString(),
        "utf8"
      )
      room.textBytesDirty = false
    }
    const currentState = Y.encodeStateAsUpdate(room.doc)
    room.encodedStateBytes = currentState.byteLength
    room.pendingUpdateBytes = 0
    room.lastEncodedRefreshAt = now
    if (
      room.encodedStateBytes + update.byteLength <= this.maxYjsDocBytes &&
      room.textBytes + update.byteLength <= this.maxYjsDocBytes
    ) {
      try {
        Y.applyUpdate(room.doc, update, origin)
      } catch (err) {
        if (err instanceof UnsupportedSharedRootError) {
          return { ok: false, closeCode: 1008, reason: "Unsupported shared type" }
        }
        throw err
      }
      room.pendingUpdateBytes += update.byteLength
      return { ok: true }
    }

    const probe = createMarkdownOnlyDoc()
    const probeText = probe.getText("markdown")
    let nextStateBytes: number
    let nextTextBytes: number
    try {
      Y.applyUpdate(probe, currentState)
      Y.applyUpdate(probe, update)
      nextStateBytes = Y.encodeStateAsUpdate(probe).byteLength
      nextTextBytes = Buffer.byteLength(probeText.toString(), "utf8")
      if (
        nextStateBytes > this.maxYjsDocBytes ||
        nextTextBytes > this.maxYjsDocBytes
      ) {
        return {
          ok: false,
          closeCode: 1009,
          reason: "Document size limit exceeded",
        }
      }
    } catch (err) {
      if (err instanceof UnsupportedSharedRootError) {
        return { ok: false, closeCode: 1008, reason: "Unsupported shared type" }
      }
      throw err
    } finally {
      probe.destroy()
    }

    Y.applyUpdate(room.doc, update, origin)
    room.encodedStateBytes = nextStateBytes
    room.textBytes = nextTextBytes
    room.textBytesDirty = false
    room.pendingUpdateBytes = 0
    return { ok: true }
  }

  private clearAwarenessClientAccounting(
    room: RoomState,
    clientID: number
  ): void {
    const prevBytes = room.awarenessStateBytes.get(clientID)
    if (prevBytes !== undefined) {
      room.awarenessStateBytes.delete(clientID)
      room.awarenessTotalBytes = Math.max(0, room.awarenessTotalBytes - prevBytes)
    }
    const owner = room.awarenessOwners.get(clientID)
    if (owner) {
      room.awarenessOwners.delete(clientID)
      room.conns.get(owner)?.delete(clientID)
    }
  }

  private setAwarenessClientAccounting(
    room: RoomState,
    clientID: number,
    ws: WebSocket,
    stateBytes: number
  ): void {
    const controlled = room.conns.get(ws)
    if (!controlled) {
      this.clearAwarenessClientAccounting(room, clientID)
      return
    }
    const prevBytes = room.awarenessStateBytes.get(clientID) ?? 0
    room.awarenessStateBytes.set(clientID, stateBytes)
    room.awarenessTotalBytes = Math.max(
      0,
      room.awarenessTotalBytes - prevBytes + stateBytes
    )
    const prevOwner = room.awarenessOwners.get(clientID)
    if (prevOwner && prevOwner !== ws) {
      room.conns.get(prevOwner)?.delete(clientID)
    }
    room.awarenessOwners.set(clientID, ws)
    controlled.add(clientID)
  }

  private resetRoomAwarenessAccounting(room: RoomState): void {
    room.awarenessStateBytes.clear()
    room.awarenessOwners.clear()
    room.awarenessTotalBytes = 0
  }

  private applyIncomingAwarenessUpdate(
    room: RoomState,
    update: Uint8Array,
    ws: WebSocket
  ): { ok: true } | { ok: false; closeCode: 1003 | 1008 | 1009; reason: string } {
    type ParsedEntry = {
      clientID: number
      clock: number
      stateBytes: number
      isNull: boolean
    }
    const entries: ParsedEntry[] = []

    try {
      const dec = decoding.createDecoder(update)
      const count = decoding.readVarUint(dec)
      if (count > this.maxAwarenessClientsPerConn) {
        return {
          ok: false,
          closeCode: 1008,
          reason: "Too many awareness clients",
        }
      }

      for (let i = 0; i < count; i++) {
        const clientID = decoding.readVarUint(dec)
        const clock = decoding.readVarUint(dec)
        const stateStr = decoding.readVarString(dec)
        if (!Number.isSafeInteger(clientID) || !Number.isSafeInteger(clock)) {
          return {
            ok: false,
            closeCode: 1003,
            reason: "Malformed awareness update",
          }
        }
        const stateBytes = Buffer.byteLength(stateStr, "utf8")
        if (stateBytes > this.maxAwarenessStateBytes) {
          return {
            ok: false,
            closeCode: 1009,
            reason: "Awareness state size limit exceeded",
          }
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(stateStr)
        } catch {
          return {
            ok: false,
            closeCode: 1003,
            reason: "Malformed awareness state JSON",
          }
        }
        entries.push({
          clientID,
          clock,
          stateBytes,
          isNull: parsed === null,
        })
      }

      if (decoding.hasContent(dec)) {
        return {
          ok: false,
          closeCode: 1003,
          reason: "Malformed awareness update",
        }
      }
    } catch {
      return {
        ok: false,
        closeCode: 1003,
        reason: "Malformed awareness update",
      }
    }

    for (const entry of entries) {
      const owner = room.awarenessOwners.get(entry.clientID)
      if (owner !== undefined && owner !== ws) {
        return {
          ok: false,
          closeCode: 1008,
          reason: "Awareness client ID owned by another connection",
        }
      }
    }

    const ownedClients = room.conns.get(ws)
    let projectedOwnedCount = ownedClients ? ownedClients.size : 0
    let projectedTotalBytes = room.awarenessTotalBytes
    const frameOwned = new Map<number, boolean>()
    const frameBytes = new Map<number, number>()

    for (const entry of entries) {
      const wasOwned =
        frameOwned.get(entry.clientID) ??
        (ownedClients?.has(entry.clientID) ?? false)
      const prevBytes =
        frameBytes.get(entry.clientID) ??
        (room.awarenessStateBytes.get(entry.clientID) ?? 0)

      if (entry.isNull) {
        if (wasOwned) {
          projectedOwnedCount--
        }
        projectedTotalBytes -= prevBytes
        frameOwned.set(entry.clientID, false)
        frameBytes.set(entry.clientID, 0)
      } else {
        if (!wasOwned) {
          projectedOwnedCount++
          if (projectedOwnedCount > this.maxAwarenessClientsPerConn) {
            return {
              ok: false,
              closeCode: 1008,
              reason: "Too many awareness clients",
            }
          }
        }
        projectedTotalBytes = projectedTotalBytes - prevBytes + entry.stateBytes
        frameOwned.set(entry.clientID, true)
        frameBytes.set(entry.clientID, entry.stateBytes)
      }
    }

    if (projectedTotalBytes > this.maxRoomAwarenessBytes) {
      return {
        ok: false,
        closeCode: 1009,
        reason: "Room awareness size limit exceeded",
      }
    }

    const liveStatesBefore = room.awareness.getStates()
    const simulatedClocks = new Map<number, number>()
    const simulatedLive = new Map<number, boolean>()
    const acceptedStateBytes = new Map<number, number | null>()

    for (const entry of entries) {
      const currClock =
        simulatedClocks.get(entry.clientID) ??
        (room.awareness.meta.get(entry.clientID)?.clock ?? 0)
      const currLive =
        simulatedLive.get(entry.clientID) ?? liveStatesBefore.has(entry.clientID)
      if (
        currClock < entry.clock ||
        (currClock === entry.clock && entry.isNull && currLive)
      ) {
        simulatedClocks.set(entry.clientID, entry.clock)
        simulatedLive.set(entry.clientID, !entry.isNull)
        acceptedStateBytes.set(
          entry.clientID,
          entry.isNull ? null : entry.stateBytes
        )
      }
    }

    awarenessProtocol.applyAwarenessUpdate(room.awareness, update, ws)

    const liveStatesAfter = room.awareness.getStates()
    for (const [clientID, acceptedBytes] of acceptedStateBytes) {
      if (!liveStatesAfter.has(clientID) || acceptedBytes === null) {
        this.clearAwarenessClientAccounting(room, clientID)
      } else {
        this.setAwarenessClientAccounting(room, clientID, ws, acceptedBytes)
      }
    }

    return { ok: true }
  }

  private clearSnapshotTimer(room: RoomState): void {
    if (room.snapshotTimer) {
      clearTimeout(room.snapshotTimer)
      room.snapshotTimer = null
    }
  }

  private scheduleDeferredSnapshot(room: RoomState): void {
    if (
      this.closed ||
      room.destroyed ||
      room.discarded ||
      this.isDiscarding(room.docPath)
    ) {
      return
    }
    this.clearSnapshotTimer(room)
    const now = Date.now()
    const dirtySince = room.snapshotDirtySince ?? now
    const remainingMaxAgeMs = Math.max(
      0,
      this.yjsSnapshotMaxAgeMs - (now - dirtySince)
    )
    const delayMs = Math.min(this.yjsSnapshotQuietMs, remainingMaxAgeMs)
    room.snapshotTimer = setTimeout(() => {
      room.snapshotTimer = null
      this.flushRoomSnapshot(room)
    }, delayMs)
    room.snapshotTimer.unref?.()
  }

  private markSnapshotDirty(room: RoomState, updateBytes: number): void {
    if (
      this.closed ||
      room.destroyed ||
      room.discarded ||
      this.isDiscarding(room.docPath)
    ) {
      return
    }
    const now = Date.now()
    room.snapshotDirty = true
    if (room.snapshotDirtySince === null) {
      room.snapshotDirtySince = now
    }
    room.snapshotDirtyBytes += Math.max(0, updateBytes)

    const dirtyAgeMs = now - room.snapshotDirtySince
    if (
      room.snapshotDirtyBytes >= this.yjsSnapshotMaxBytes ||
      dirtyAgeMs >= this.yjsSnapshotMaxAgeMs
    ) {
      this.flushRoomSnapshot(room)
      return
    }
    this.scheduleDeferredSnapshot(room)
  }

  private flushRoomSnapshot(
    room: RoomState,
    options?: { allowDuringClose?: boolean }
  ): boolean {
    this.clearSnapshotTimer(room)
    if (
      (this.closed && !options?.allowDuringClose) ||
      room.destroyed ||
      room.discarded ||
      this.isDiscarding(room.docPath)
    ) {
      return false
    }
    const stateVector = Y.encodeStateVector(room.doc)
    const stateChanged = !uint8ArrayEquals(
      stateVector,
      room.lastPersistedStateVector
    )
    if (!stateChanged) {
      room.snapshotDirty = false
      room.snapshotDirtySince = null
      room.snapshotDirtyBytes = 0
      return false
    }

    const state = Y.encodeStateAsUpdate(room.doc)
    const now = Date.now()
    room.encodedStateBytes = state.byteLength
    room.pendingUpdateBytes = 0
    room.lastEncodedRefreshAt = now

    const saved = this.saveRoomSnapshot(room.docPath, state)
    room.snapshotDirty = false
    room.snapshotDirtySince = null
    room.snapshotDirtyBytes = 0
    if (saved) {
      room.lastPersistedStateVector = stateVector
      room.lastSnapshotPersistedAt = now
    }
    return saved
  }

  private schedulePersist(room: RoomState): void {
    if (
      this.closed ||
      room.destroyed ||
      room.discarded ||
      this.isDiscarding(room.docPath)
    ) {
      return
    }
    if (room.saveTimer) clearTimeout(room.saveTimer)
    room.saveTimer = setTimeout(() => {
      room.saveTimer = null
      void this.persistRoomAsync(room)
    }, 600)
  }

  private persistRoomAsync(
    room: RoomState,
    options?: {
      allowDuringClose?: boolean
      isTeardown?: boolean
      flushSnapshot?: boolean
    }
  ): Promise<void> {
    if (options?.allowDuringClose) room.persistAllowClose = true
    if (options?.isTeardown) room.persistTeardown = true
    if (options?.flushSnapshot) room.persistFlushSnapshot = true
    if (
      (this.closed && !room.persistAllowClose) ||
      room.destroyed ||
      room.discarded ||
      this.isDiscarding(room.docPath)
    ) {
      return room.persistPromise ?? Promise.resolve()
    }
    if (room.persistPromise) {
      room.persistPending = true
      return room.persistPromise
    }

    const run = (async () => {
      do {
        room.persistPending = false
        if (
          (this.closed && !room.persistAllowClose) ||
          room.destroyed ||
          room.discarded ||
          this.isDiscarding(room.docPath)
        ) {
          break
        }
        try {
          const markdown = room.doc.getText("markdown").toString()
          const markdownHash = sha256Hex(markdown)
          const markdownChanged = markdownHash !== room.lastPersistedMarkdownHash

          // Refresh before awaiting disk I/O so newer edits cannot be overwritten.
          room.textBytes = Buffer.byteLength(markdown, "utf8")
          room.textBytesDirty = false

          if (markdownChanged && markdown.length > 0) {
            const now = Date.now()
            const shouldSnapshot = now - room.lastAutoRevisionAt > 60_000
            await writeVaultDocumentWithQuotaAsync(
              this.vaultDir,
              this.db,
              room.docPath,
              markdown,
              this.vaultQuotas,
              {
                author: "collab",
                snapshotMessage: shouldSnapshot ? "Auto-checkpoint" : undefined,
                ftsQuietDebounceMs: room.persistTeardown
                  ? undefined
                  : COLLAB_AUTOSAVE_FTS_DEBOUNCE_MS,
              }
            )
            room.lastPersistedMarkdownHash = markdownHash
            if (shouldSnapshot) {
              room.lastAutoRevisionAt = now
            }
          }

          if (room.discarded || this.isDiscarding(room.docPath)) break
          if (room.persistTeardown || room.persistFlushSnapshot) {
            room.persistFlushSnapshot = false
            this.flushRoomSnapshot(room, {
              allowDuringClose: room.persistAllowClose,
            })
          }
        } catch (err) {
          if (err instanceof VaultError && err.code === "VAULT_QUOTA_EXCEEDED") {
            console.error(
              `[collab] Refused to persist room ${room.docPath}: ${err.message} (${err.code})`
            )
          } else {
            console.error(
              `[collab] Failed to persist room ${room.docPath}: ${err instanceof Error ? err.message : String(err)}`
            )
          }
        }
      } while (
        room.persistPending &&
        (!this.closed || room.persistAllowClose) &&
        !room.destroyed &&
        !room.discarded &&
        !this.isDiscarding(room.docPath)
      )

      if (
        room.persistTeardown &&
        !room.discarded &&
        !this.isDiscarding(room.docPath)
      ) {
        this.db.promotePendingFtsPath(room.docPath)
      }
    })().finally(() => {
      room.persistPromise = null
      this.inflightPersists.delete(run)
    })

    room.persistPromise = run
    this.inflightPersists.add(run)
    return run
  }

  private maybeReleaseEmptyRoom(room: RoomState): void {
    if (room.destroyed || room.discarded) return
    if (room.conns.size > 0 || this.hasPendingUpgrades(room.docPath)) return
    if (room.saveTimer) {
      clearTimeout(room.saveTimer)
      room.saveTimer = null
    }
    this.clearSnapshotTimer(room)
    if (this.rooms.get(room.docPath) === room) {
      this.rooms.delete(room.docPath)
    }

    const flush = this.persistRoomAsync(room, {
      allowDuringClose: true,
      isTeardown: true,
    }).finally(() => {
      if (!room.destroyed) {
        room.destroyed = true
        this.resetRoomAwarenessAccounting(room)
        room.awareness.destroy()
        room.doc.destroy()
      }
      if (this.closingPersists.get(room.docPath) === flush) {
        this.closingPersists.delete(room.docPath)
      }
      this.pruneRateLimitMaps(performance.now(), true)
    })
    this.closingPersists.set(room.docPath, flush)
  }

  async closeRoom(
    docPath: string,
    options?: { discard?: boolean }
  ): Promise<void> {
    const discard = options?.discard ?? false
    if (this.openingRooms.has(docPath)) {
      this.roomGenerations.set(
        docPath,
        (this.roomGenerations.get(docPath) ?? 0) + 1
      )
    }
    if (discard) {
      this.acquireDiscardGuard(docPath)
    }

    const teardownRoom = async (room: RoomState): Promise<void> => {
      if (room.saveTimer) {
        clearTimeout(room.saveTimer)
        room.saveTimer = null
      }
      this.clearSnapshotTimer(room)
      if (this.rooms.get(docPath) === room) {
        this.rooms.delete(docPath)
      }
      if (discard) {
        room.discarded = true
        room.persistPending = false
      }

      const sockets = Array.from(room.conns.keys())
      room.conns.clear()
      room.connProbeWindows.clear()
      this.resetRoomAwarenessAccounting(room)
      for (const ws of sockets) {
        const release = room.connReleasers.get(ws)
        if (release) {
          room.connReleasers.delete(ws)
          release()
        }
        try {
          ws.close(1001, discard ? "Document deleted" : "Room closed")
        } catch {
          try {
            ws.terminate()
          } catch {
            // Socket already gone.
          }
        }
      }

      if (discard) {
        if (room.persistPromise) {
          await room.persistPromise.catch(() => undefined)
        }
      } else if (!room.destroyed) {
        await this.persistRoomAsync(room, {
          allowDuringClose: true,
          isTeardown: true,
        }).catch(() => undefined)
      }

      if (!room.destroyed) {
        room.destroyed = true
        this.resetRoomAwarenessAccounting(room)
        room.awareness.destroy()
        room.doc.destroy()
      }
    }

    try {
      const active = this.rooms.get(docPath)
      if (active) {
        await teardownRoom(active)
      }

      const opening = this.openingRooms.get(docPath)
      if (opening) {
        this.roomGenerations.set(
          docPath,
          (this.roomGenerations.get(docPath) ?? 0) + 1
        )
        const openedRoom = await opening.catch(() => null)
        if (openedRoom && !openedRoom.destroyed) {
          await teardownRoom(openedRoom)
        }
      }

      const closing = this.closingPersists.get(docPath)
      if (closing) {
        await closing.catch(() => undefined)
      }

      const leftover = this.rooms.get(docPath)
      if (leftover && !leftover.destroyed) {
        await teardownRoom(leftover)
      }
    } finally {
      if (!this.openingRooms.has(docPath)) {
        this.roomGenerations.delete(docPath)
      }
      if (discard) {
        this.releaseDiscardGuard(docPath)
      }
      this.pruneRateLimitMaps(performance.now(), true)
    }
  }

  pushExternalContent(docPath: string, markdown: string): void {
    const room = this.rooms.get(docPath)
    if (!room || room.destroyed || room.discarded) {
      // Lazy disk reconciliation: avoid allocating a temporary Y.Doc or writing
      // SQLite when no collaborative room is open. The next getOrCreateRoomAsync()
      // reconciles against disk mtime/content.
      return
    }

    try {
      const yText = room.doc.getText("markdown")
      room.doc.transact(
        () => applyMinimalYTextDiff(yText, markdown),
        "server-sync"
      )
      room.textBytes = Buffer.byteLength(markdown, "utf8")
      room.textBytesDirty = false
      room.lastPersistedMarkdownHash = sha256Hex(markdown)
    } catch (err) {
      console.error(
        `[collab] Failed to push external content for ${docPath}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  private onConnection(
    ws: WebSocket,
    room: RoomState,
    releaseSlot: () => void
  ): void {
    const { docPath } = room
    ws.on("error", (err) => {
      console.error(`[collab] WebSocket error for ${docPath}: ${err.message}`)
    })

    room.conns.set(ws, new Set())
    room.connReleasers.set(ws, releaseSlot)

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

    const syncStep1Times: number[] = []
    ws.on("message", (data: Buffer | ArrayBuffer | Buffer[]) => {
      if (ws.readyState !== WebSocket.OPEN || room.destroyed || room.discarded) return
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
            const now = performance.now()
            this.pruneRateLimitMaps(now)
            this.pruneTimestamps(syncStep1Times, now, this.syncStep1WindowMs)
            let roomTimes = this.roomSyncStep1Times.get(docPath)
            if (!roomTimes) {
              roomTimes = []
              this.roomSyncStep1Times.set(docPath, roomTimes)
            } else {
              this.pruneTimestamps(roomTimes, now, this.syncStep1WindowMs)
            }
            this.pruneTimestamps(
              this.globalSyncStep1Times,
              now,
              this.syncStep1WindowMs
            )
            let roomByteEntries = this.roomSyncStep2Bytes.get(docPath)
            let roomBytesInWindow = 0
            if (roomByteEntries) {
              roomBytesInWindow = this.pruneByteEntries(
                roomByteEntries,
                now,
                this.syncStep1WindowMs
              )
              if (roomByteEntries.length === 0) {
                this.roomSyncStep2Bytes.delete(docPath)
                roomByteEntries = undefined
              }
            }
            if (
              syncStep1Times.length >= this.maxSyncStep1PerWindow ||
              roomTimes.length >= this.maxRoomSyncStep1PerWindow ||
              this.globalSyncStep1Times.length >=
                this.maxGlobalSyncStep1PerWindow ||
              roomBytesInWindow >= this.maxRoomSyncStep2BytesPerWindow
            ) {
              ws.close(1008, "Sync rate limit exceeded")
              return
            }
            syncStep1Times.push(now)
            roomTimes.push(now)
            this.globalSyncStep1Times.push(now)
            syncProtocol.readSyncStep1(decoder, encoder, room.doc)
            const replyBytes = encoding.length(encoder)
            if (replyBytes > 1) {
              if (!roomByteEntries) {
                roomByteEntries = []
                this.roomSyncStep2Bytes.set(docPath, roomByteEntries)
              }
              roomByteEntries.push({ ts: now, bytes: replyBytes })
              if (
                roomBytesInWindow + replyBytes >
                this.maxRoomSyncStep2BytesPerWindow
              ) {
                ws.close(1008, "Sync rate limit exceeded")
                return
              }
            }
          } else if (
            syncMessageType === syncProtocol.messageYjsSyncStep2 ||
            syncMessageType === syncProtocol.messageYjsUpdate
          ) {
            const update = decoding.readVarUint8Array(decoder)
            const result = this.applyIncomingSyncUpdate(room, update, ws)
            if (!result.ok) {
              try {
                ws.close(result.closeCode, result.reason)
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
          const update = decoding.readVarUint8Array(decoder)
          const result = this.applyIncomingAwarenessUpdate(room, update, ws)
          if (!result.ok) {
            try {
              ws.close(result.closeCode, result.reason)
            } catch {
              ws.terminate()
            }
            return
          }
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
      room.connProbeWindows.delete(ws)
      const release = room.connReleasers.get(ws)
      if (release) {
        room.connReleasers.delete(ws)
        release()
      } else {
        releaseSlot()
      }
      if (controlled && controlled.size > 0) {
        const clientIds = Array.from(controlled)
        if (!room.discarded && !room.destroyed) {
          try {
            awarenessProtocol.removeAwarenessStates(
              room.awareness,
              clientIds,
              null
            )
          } catch (err) {
            console.error(
              `[collab] Error removing awareness state on ${docPath}: ${err instanceof Error ? err.message : String(err)}`
            )
          }
        }
        for (const id of clientIds) {
          this.clearAwarenessClientAccounting(room, id)
        }
      }
      if (room.discarded) return
      try {
        this.maybeReleaseEmptyRoom(room)
      } catch (err) {
        console.error(
          `[collab] Error closing connection on ${docPath}: ${err instanceof Error ? err.message : String(err)}`
        )
      }
    })
  }

  async close(): Promise<void> {
    this.closed = true
    const activeRooms = Array.from(this.rooms.values())
    this.rooms.clear()

    const flushPromises: Array<Promise<void>> = []
    for (const room of activeRooms) {
      if (room.saveTimer) {
        clearTimeout(room.saveTimer)
        room.saveTimer = null
      }
      this.clearSnapshotTimer(room)
      for (const ws of room.conns.keys()) {
        const release = room.connReleasers.get(ws)
        if (release) {
          room.connReleasers.delete(ws)
          release()
        }
        try {
          ws.terminate()
        } catch {
          // Socket already gone.
        }
      }
      room.conns.clear()
      room.connReleasers.clear()
      room.connProbeWindows.clear()
      this.resetRoomAwarenessAccounting(room)
      if (!room.destroyed && !room.discarded) {
        flushPromises.push(
          this.persistRoomAsync(room, {
            allowDuringClose: true,
            isTeardown: true,
          }).finally(() => {
            if (!room.destroyed) {
              room.destroyed = true
              this.resetRoomAwarenessAccounting(room)
              room.awareness.destroy()
              room.doc.destroy()
            }
          })
        )
      } else if (!room.destroyed) {
        room.destroyed = true
        this.resetRoomAwarenessAccounting(room)
        room.awareness.destroy()
        room.doc.destroy()
      }
    }

    for (const inflight of this.inflightPersists) {
      flushPromises.push(inflight)
    }
    for (const closing of this.closingPersists.values()) {
      flushPromises.push(closing)
    }
    for (const opening of this.openingRooms.values()) {
      flushPromises.push(opening.then(() => undefined, () => undefined))
    }

    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve())
    })
    await Promise.allSettled(flushPromises)
    this.openingRooms.clear()
    this.roomGenerations.clear()
    this.closingPersists.clear()
    this.pendingUpgrades.clear()
    this.roomConnections.clear()
    this.discardingPaths.clear()
    this.roomSyncStep1Times.clear()
    this.roomUpgradeTimes.clear()
    this.roomSyncStep2Bytes.clear()
    this.globalSyncStep1Times.length = 0
    this.totalConnections = 0
  }
}
