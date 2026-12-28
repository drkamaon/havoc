import { createHash } from "node:crypto"
import path from "node:path"
import { DatabaseSync, type StatementSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { isMainThread, parentPort, workerData } from "node:worker_threads"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import * as syncProtocol from "y-protocols/sync"
import * as Y from "yjs"

const MESSAGE_SYNC = 0

export const COLLAB_CONTROL_SHUTDOWN_IDX = 0
export const COLLAB_CONTROL_DB_OPEN_IDX = 1
export const COLLAB_CONTROL_BUFFER_BYTES = 8
export const DEFAULT_COLLAB_WORKER_MAX_CACHED_ROOMS = 64
export const DEFAULT_COLLAB_WORKER_MAX_CACHED_BYTES = 64 * 1024 * 1024

const CRDT_DIFF_BASE_OVERHEAD_BYTES = 64
const CRDT_DELETE_RUN_OVERHEAD_BYTES = 32
const CRDT_DELETE_PER_CHAR_OVERHEAD_BYTES = 16

export class UnsupportedSharedRootError extends Error {
  readonly rootName: string

  constructor(rootName: string) {
    super(`Unsupported shared type: ${rootName}`)
    this.name = "UnsupportedSharedRootError"
    this.rootName = rootName
  }
}

export function createMarkdownOnlyDoc(): Y.Doc {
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

export interface MinimalTextDiff {
  changed: boolean
  prefix: number
  deleteCount: number
  insertText: string
  insertedBytes: number
  estimatedDeltaBytes: number
}

const DIFF_COMPARE_CHUNK = 4096

export function computeMinimalTextDiff(
  prevText: string,
  nextText: string
): MinimalTextDiff {
  if (prevText === nextText) {
    return {
      changed: false,
      prefix: 0,
      deleteCount: 0,
      insertText: "",
      insertedBytes: 0,
      estimatedDeltaBytes: 0,
    }
  }

  const prevLen = prevText.length
  const nextLen = nextText.length
  const minLen = Math.min(prevLen, nextLen)

  // Comparing chunks first avoids per-char UTF-16 scans on large documents.
  let prefix = 0
  while (
    prefix + DIFF_COMPARE_CHUNK <= minLen &&
    prevText.slice(prefix, prefix + DIFF_COMPARE_CHUNK) ===
      nextText.slice(prefix, prefix + DIFF_COMPARE_CHUNK)
  ) {
    prefix += DIFF_COMPARE_CHUNK
  }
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
    suffix + DIFF_COMPARE_CHUNK <= maxSuffix &&
    prevText.slice(prevLen - suffix - DIFF_COMPARE_CHUNK, prevLen - suffix) ===
      nextText.slice(nextLen - suffix - DIFF_COMPARE_CHUNK, nextLen - suffix)
  ) {
    suffix += DIFF_COMPARE_CHUNK
  }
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
  const insertedBytes =
    insertText.length > 0 ? Buffer.byteLength(insertText, "utf8") : 0
  const deleteOverhead =
    deleteCount > 0
      ? deleteCount * CRDT_DELETE_PER_CHAR_OVERHEAD_BYTES +
        CRDT_DELETE_RUN_OVERHEAD_BYTES
      : 0
  const estimatedDeltaBytes =
    insertedBytes + deleteOverhead + CRDT_DIFF_BASE_OVERHEAD_BYTES

  return {
    changed: true,
    prefix,
    deleteCount,
    insertText,
    insertedBytes,
    estimatedDeltaBytes,
  }
}

/**
 * Applies only the changed middle slice between `yText` and `nextText` using a
 * common-prefix / common-suffix scan, avoiding full-document delete+insert
 * tombstones on external REST updates or lazy disk reconciliation.
 */
export function applyMinimalYTextDiff(
  yText: Y.Text,
  nextText: string
): boolean {
  const diff = computeMinimalTextDiff(yText.toString(), nextText)
  if (!diff.changed) return false
  if (diff.deleteCount > 0) {
    yText.delete(diff.prefix, diff.deleteCount)
  }
  if (diff.insertText.length > 0) {
    yText.insert(diff.prefix, diff.insertText)
  }
  return true
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

export interface CollabWorkerInitData {
  dbPath: string | null
  controlBuffer: SharedArrayBuffer
  maxCachedRooms?: number
  maxCachedBytes?: number
  sqliteSynchronous?: "NORMAL" | "FULL"
}

export interface CollabWorkerDbFallback {
  hasPersistedBase: boolean
  persistedBaseBytes: number
  minDeltaCount: number
  pendingSnapshotUpdates: Uint8Array[]
}

export interface CollabWorkerHydrateRequest {
  type: "hydrate"
  id: number
  docPath: string
  epoch: number
  maxYjsDocBytes: number
  diskExists: boolean
  diskContent?: string
  diskMtimeMs?: number
  docRowUpdatedAt?: number
  skipSnapshot?: boolean
  cancelBuffer: SharedArrayBuffer
}

export interface CollabWorkerProbeSyncRequest {
  type: "probe-sync-update"
  id: number
  docPath: string
  epoch: number
  targetSeq: number
  baseSeq: number | null
  incrementalUpdates?: Uint8Array[]
  dbFallback?: CollabWorkerDbFallback
  fullState?: Uint8Array
  incomingUpdate: Uint8Array
  maxYjsDocBytes: number
  cancelBuffer: SharedArrayBuffer
}

export interface CollabWorkerProbeExternalRequest {
  type: "probe-external-content"
  id: number
  docPath: string
  epoch: number
  rebuildEpoch: number
  targetSeq: number
  baseSeq: number | null
  incrementalUpdates?: Uint8Array[]
  dbFallback?: CollabWorkerDbFallback
  fullState?: Uint8Array
  normalizedMarkdown: string
  maxYjsDocBytes: number
  cancelBuffer: SharedArrayBuffer
}

export interface CollabWorkerSyncRoomRequest {
  type: "sync-room"
  docPath: string
  epoch: number
  baseSeq: number
  targetSeq: number
  incrementalUpdates: Uint8Array[]
}

export interface CollabWorkerCompactAndSaveRequest {
  type: "compact-and-save-room"
  id: number
  docPath: string
  epoch: number
  targetSeq: number
  baseSeq: number | null
  incrementalUpdates?: Uint8Array[]
  dbFallback?: CollabWorkerDbFallback
  fullState?: Uint8Array
  maxDocBytes: number
  maxTotalBytes: number
  updatedAt: number
  maxDeltaId: number
  persistToSqlite: boolean
  cancelBuffer: SharedArrayBuffer
}

export interface CollabWorkerEncodeSyncStep1Request {
  type: "encode-sync-step1"
  id: number
  docPath: string
  epoch: number
  targetSeq: number
  baseSeq: number | null
  incrementalUpdates?: Uint8Array[]
  dbFallback?: CollabWorkerDbFallback
  fullState?: Uint8Array
  payload: Uint8Array
  cancelBuffer: SharedArrayBuffer
}

export interface CollabWorkerEvictRoomRequest {
  type: "evict-room"
  docPath: string
  epoch?: number
}

export interface CollabWorkerCloseRequest {
  type: "close"
}

export type CollabWorkerRequest =
  | CollabWorkerHydrateRequest
  | CollabWorkerProbeSyncRequest
  | CollabWorkerProbeExternalRequest
  | CollabWorkerCompactAndSaveRequest
  | CollabWorkerEncodeSyncStep1Request
  | CollabWorkerSyncRoomRequest
  | CollabWorkerEvictRoomRequest
  | CollabWorkerCloseRequest

export type CollabWorkerHydrateResult =
  | {
      type: "hydrate-result"
      id: number
      status: "ok"
      compactedState: Uint8Array
      encodedBytes: number
      textBytes: number
      stateHash: string | null
      stateVector: Uint8Array | null
      snapshotPersisted: boolean
      hasPersistedBase: boolean
      persistedBaseBytes: number
      uncompactedDeltaBytes: number
      uncompactedDeltaCount: number
      maxDeltaId: number
      reconciledFromDisk: boolean
      compacted: boolean
      needsCompaction: boolean
    }
  | {
      type: "hydrate-result"
      id: number
      status: "need-disk"
    }
  | {
      type: "hydrate-result"
      id: number
      status: "doc-too-large"
      message: string
      encodedBytes: number
      textBytes: number
    }
  | {
      type: "hydrate-result"
      id: number
      status: "aborted"
    }

export type CollabWorkerProbeSyncResult =
  | {
      type: "probe-sync-result"
      id: number
      status: "ok"
      mode: "refresh-only" | "probed"
      encodedBytes: number
      textBytes: number
      syncedSeq: number
    }
  | {
      type: "probe-sync-result"
      id: number
      status: "doc-too-large"
      encodedBytes: number
      textBytes: number
      syncedSeq: number
    }
  | {
      type: "probe-sync-result"
      id: number
      status: "unsupported-root"
      rootName: string
      syncedSeq: number
    }
  | {
      type: "probe-sync-result"
      id: number
      status: "need-state"
    }
  | {
      type: "probe-sync-result"
      id: number
      status: "aborted"
    }

export type CollabWorkerProbeExternalResult =
  | {
      type: "probe-external-result"
      id: number
      status: "ok"
      mode: "diff" | "rebuild"
      encodedBytes: number
      textBytes: number
      stateHash: string
      syncedSeq: number
      compactedState?: Uint8Array
    }
  | {
      type: "probe-external-result"
      id: number
      status: "doc-too-large"
      encodedBytes: number
      textBytes: number
      syncedSeq: number
    }
  | {
      type: "probe-external-result"
      id: number
      status: "need-state"
    }
  | {
      type: "probe-external-result"
      id: number
      status: "aborted"
    }

export type CollabWorkerCompactAndSaveResult =
  | {
      type: "compact-and-save-room-result"
      id: number
      docPath: string
      epoch: number
      status: "ok"
      stateVector: Uint8Array
      state?: Uint8Array
      bytes: number
      updatedAt: number
      syncedSeq: number
      remainingDeltaCount: number
      remainingDeltaBytes: number
      quotaExceeded: boolean
      quotaMessage?: string
      busy: boolean
    }
  | {
      type: "compact-and-save-room-result"
      id: number
      docPath: string
      epoch: number
      status: "need-state"
    }
  | {
      type: "compact-and-save-room-result"
      id: number
      docPath: string
      epoch: number
      status: "aborted"
    }

export type CollabWorkerEncodeSyncStep1Result =
  | {
      type: "encode-sync-step1-result"
      id: number
      docPath: string
      epoch: number
      status: "ok"
      reply: Uint8Array
      syncedSeq: number
    }
  | {
      type: "encode-sync-step1-result"
      id: number
      docPath: string
      epoch: number
      status: "malformed"
      message: string
      syncedSeq: number
    }
  | {
      type: "encode-sync-step1-result"
      id: number
      docPath: string
      epoch: number
      status: "need-state"
    }
  | {
      type: "encode-sync-step1-result"
      id: number
      docPath: string
      epoch: number
      status: "aborted"
    }

export interface CollabWorkerErrorResponse {
  type: "error"
  id: number
  message: string
}

export type CollabWorkerResponse =
  | CollabWorkerHydrateResult
  | CollabWorkerProbeSyncResult
  | CollabWorkerProbeExternalResult
  | CollabWorkerCompactAndSaveResult
  | CollabWorkerEncodeSyncStep1Result
  | CollabWorkerErrorResponse

interface PersistedSnapshotBundle {
  baseSnapshot: Uint8Array | null
  baseUpdatedAt: number | null
  updates: Uint8Array[]
  deltaBytes: number
  latestUpdatedAt: number | null
  maxDeltaId: number
}

interface WorkerRoomEntry {
  docPath: string
  epoch: number
  seq: number
  doc: Y.Doc
  approxBytes: number
  cachedEncodedState: Uint8Array | null
  cachedTextBytes: number | null
}

function toTransferableUint8Array(arr: Uint8Array): {
  bytes: Uint8Array
  transferList: ArrayBuffer[]
} {
  if (
    arr.buffer instanceof ArrayBuffer &&
    arr.byteOffset === 0 &&
    arr.byteLength === arr.buffer.byteLength
  ) {
    return { bytes: arr, transferList: [arr.buffer] }
  }
  const copy = new Uint8Array(arr.byteLength)
  copy.set(arr)
  return { bytes: copy, transferList: [copy.buffer] }
}

function toUint8Array(raw: Uint8Array | ArrayBufferView | ArrayBuffer): Uint8Array {
  if (raw instanceof Uint8Array) return raw
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw)
  return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
}

if (!isMainThread && parentPort) {
  const port = parentPort
  const initData = workerData as CollabWorkerInitData
  const controlView = new Int32Array(initData.controlBuffer)
  const maxCachedRooms = Math.max(
    1,
    Math.floor(initData.maxCachedRooms ?? DEFAULT_COLLAB_WORKER_MAX_CACHED_ROOMS)
  )
  const maxCachedBytes = Math.max(
    1024 * 1024,
    Math.floor(initData.maxCachedBytes ?? DEFAULT_COLLAB_WORKER_MAX_CACHED_BYTES)
  )
  const sqliteSynchronous =
    initData.sqliteSynchronous === "FULL" ? "FULL" : "NORMAL"

  const isShutdownRequested = (): boolean =>
    Atomics.load(controlView, COLLAB_CONTROL_SHUTDOWN_IDX) !== 0

  void (async () => {
    if (isShutdownRequested()) {
      Atomics.store(controlView, COLLAB_CONTROL_DB_OPEN_IDX, 0)
      Atomics.notify(controlView, COLLAB_CONTROL_DB_OPEN_IDX)
      port.close()
      return
    }

    const selfExt = path.extname(fileURLToPath(import.meta.url))
    const isTsRuntime = selfExt === ".ts" || selfExt === ".mts"
    const snapshotStore = (await import(
      isTsRuntime ? "./yjsSnapshotStore.ts" : "./yjsSnapshotStore.js"
    )) as typeof import("./yjsSnapshotStore.js")

    let db: DatabaseSync | null = null
    const stmtCache = new Map<string, StatementSync>()
    const roomCache = new Map<string, WorkerRoomEntry>()
    let totalCachedBytes = 0

    const getStmt = (sql: string): StatementSync => {
      if (!db) {
        throw new Error("Collab worker database handle is not open")
      }
      let cached = stmtCache.get(sql)
      if (!cached) {
        cached = db.prepare(sql)
        stmtCache.set(sql, cached)
      }
      return cached
    }

    const readPersistedSnapshot = (
      docPath: string
    ): PersistedSnapshotBundle | null => {
      if (!db) return null
      const baseRow = getStmt(
        `SELECT state, updated_at FROM yjs_snapshots WHERE doc_path = ?`
      ).get(docPath) as
        | { state: Uint8Array; updated_at: number }
        | undefined
      const updateRows = getStmt(
        `SELECT id, update_blob, bytes, created_at
         FROM yjs_snapshot_updates
         WHERE doc_path = ?
         ORDER BY id ASC`
      ).all(docPath) as Array<{
        id: number
        update_blob: Uint8Array
        bytes: number
        created_at: number
      }>

      if (!baseRow && updateRows.length === 0) {
        return null
      }

      const baseSnapshot = baseRow ? toUint8Array(baseRow.state) : null
      const baseUpdatedAt = baseRow ? Number(baseRow.updated_at) : null
      const updates: Uint8Array[] = []
      let deltaBytes = 0
      let latestUpdatedAt: number | null = baseUpdatedAt
      let maxDeltaId = 0
      for (const row of updateRows) {
        const blob = toUint8Array(row.update_blob)
        updates.push(blob)
        deltaBytes += blob.byteLength
        const rowId = Number(row.id)
        if (rowId > maxDeltaId) {
          maxDeltaId = rowId
        }
        const createdAt = Number(row.created_at)
        if (latestUpdatedAt === null || createdAt > latestUpdatedAt) {
          latestUpdatedAt = createdAt
        }
      }

      return {
        baseSnapshot,
        baseUpdatedAt,
        updates,
        deltaBytes,
        latestUpdatedAt,
        maxDeltaId,
      }
    }

  const evictRoomEntry = (docPath: string, epoch?: number): void => {
    const existing = roomCache.get(docPath)
    if (!existing) return
    if (epoch !== undefined && existing.epoch !== epoch) return
    roomCache.delete(docPath)
    totalCachedBytes = Math.max(0, totalCachedBytes - existing.approxBytes)
    existing.cachedEncodedState = null
    try {
      existing.doc.destroy()
    } catch {
      // Best-effort cleanup on eviction.
    }
  }

  const pruneRoomCache = (): void => {
    while (
      roomCache.size > maxCachedRooms ||
      (totalCachedBytes > maxCachedBytes && roomCache.size > 1)
    ) {
      const oldestKey = roomCache.keys().next().value
      if (oldestKey === undefined) break
      evictRoomEntry(oldestKey)
    }
  }

  const putRoomEntry = (entry: WorkerRoomEntry): void => {
    const existing = roomCache.get(entry.docPath)
    if (existing) {
      roomCache.delete(entry.docPath)
      totalCachedBytes = Math.max(0, totalCachedBytes - existing.approxBytes)
      if (existing.doc !== entry.doc) {
        existing.cachedEncodedState = null
        try {
          existing.doc.destroy()
        } catch {
          // Best-effort cleanup on replace.
        }
      }
    }
    roomCache.set(entry.docPath, entry)
    totalCachedBytes += entry.approxBytes
    pruneRoomCache()
  }

  const touchRoomEntry = (entry: WorkerRoomEntry): void => {
    if (roomCache.get(entry.docPath) !== entry) return
    roomCache.delete(entry.docPath)
    roomCache.set(entry.docPath, entry)
  }

  const clearAllRoomEntries = (): void => {
    for (const entry of roomCache.values()) {
      entry.cachedEncodedState = null
      try {
        entry.doc.destroy()
      } catch {
        // Best-effort cleanup on shutdown.
      }
    }
    roomCache.clear()
    totalCachedBytes = 0
  }

  const closeDbAndNotify = (): void => {
    clearAllRoomEntries()
    stmtCache.clear()
    if (db) {
      try {
        db.close()
      } catch {
        // Best-effort close on shutdown.
      }
      db = null
    }
    Atomics.store(controlView, COLLAB_CONTROL_DB_OPEN_IDX, 0)
    Atomics.notify(controlView, COLLAB_CONTROL_DB_OPEN_IDX)
  }

  const resolveRoomEntry = (
    req: {
      docPath: string
      epoch: number
      targetSeq: number
      baseSeq: number | null
      incrementalUpdates?: Uint8Array[]
      dbFallback?: CollabWorkerDbFallback
      fullState?: Uint8Array
    },
    isCancelled: () => boolean
  ): { status: "ok"; entry: WorkerRoomEntry } | { status: "need-state" } | { status: "aborted" } => {
    if (isCancelled()) return { status: "aborted" }

    // 1. Hot LRU cache hit matching room epoch & sequence (including contiguous catch-up).
    const existing = roomCache.get(req.docPath)
    if (existing && existing.epoch === req.epoch && req.baseSeq !== null) {
      if (existing.seq === req.targetSeq && req.baseSeq <= existing.seq) {
        touchRoomEntry(existing)
        return { status: "ok", entry: existing }
      }
      const canApplyFromExisting =
        existing.seq === req.baseSeq ||
        (existing.seq > req.baseSeq &&
          existing.seq < req.targetSeq &&
          req.incrementalUpdates !== undefined &&
          req.incrementalUpdates.length === req.targetSeq - req.baseSeq)
      if (canApplyFromExisting) {
        touchRoomEntry(existing)
        const skipCount = existing.seq - req.baseSeq
        const updates = req.incrementalUpdates
        if (updates && updates.length > skipCount) {
          for (let i = skipCount; i < updates.length; i++) {
            if (isCancelled()) return { status: "aborted" }
            const u = toUint8Array(updates[i]!)
            if (u.byteLength > 0) {
              Y.applyUpdate(existing.doc, u, "bootstrap")
              existing.approxBytes += u.byteLength
              totalCachedBytes += u.byteLength
            }
          }
          existing.cachedEncodedState = null
          existing.cachedTextBytes = null
        }
        existing.seq = req.targetSeq
        pruneRoomCache()
        return { status: "ok", entry: existing }
      }
    }

    // 2. Reconstruct from read-only SQLite base + deltas + unpersisted updates.
    if (db && req.dbFallback) {
      const persisted = readPersistedSnapshot(req.docPath)
      const fb = req.dbFallback
      const actualHasBase = persisted?.baseSnapshot !== null && persisted !== null
      const actualBaseBytes = persisted?.baseSnapshot?.byteLength ?? 0
      const actualDeltaCount = persisted?.updates.length ?? 0

      const baseMatches = fb.hasPersistedBase
        ? actualHasBase && actualBaseBytes === fb.persistedBaseBytes
        : !actualHasBase
      const deltasMatch = actualDeltaCount === fb.minDeltaCount

      if (baseMatches && deltasMatch) {
        const doc = createMarkdownOnlyDoc()
        let approxBytes = 0
        try {
          if (persisted?.baseSnapshot) {
            Y.applyUpdate(doc, persisted.baseSnapshot, "bootstrap")
            approxBytes += persisted.baseSnapshot.byteLength
          }
          if (persisted) {
            for (const delta of persisted.updates) {
              if (isCancelled()) {
                doc.destroy()
                return { status: "aborted" }
              }
              Y.applyUpdate(doc, delta, "bootstrap")
              approxBytes += delta.byteLength
            }
          }
          for (const rawPending of fb.pendingSnapshotUpdates) {
            if (isCancelled()) {
              doc.destroy()
              return { status: "aborted" }
            }
            const pending = toUint8Array(rawPending)
            if (pending.byteLength > 0) {
              Y.applyUpdate(doc, pending, "bootstrap")
              approxBytes += pending.byteLength
            }
          }
        } catch (err) {
          doc.destroy()
          throw err
        }

        const entry: WorkerRoomEntry = {
          docPath: req.docPath,
          epoch: req.epoch,
          seq: req.targetSeq,
          doc,
          approxBytes: Math.max(approxBytes, 64),
          cachedEncodedState: null,
          cachedTextBytes: null,
        }
        putRoomEntry(entry)
        return { status: "ok", entry }
      }
    }

    // 3. Explicit full state provided by caller (e.g., :memory: or FIFO-evicted retry).
    if (req.fullState) {
      const fullState = toUint8Array(req.fullState)
      const doc = createMarkdownOnlyDoc()
      try {
        if (fullState.byteLength > 0) {
          Y.applyUpdate(doc, fullState, "bootstrap")
        }
      } catch (err) {
        doc.destroy()
        throw err
      }
      const entry: WorkerRoomEntry = {
        docPath: req.docPath,
        epoch: req.epoch,
        seq: req.targetSeq,
        doc,
        approxBytes: Math.max(fullState.byteLength, 64),
        cachedEncodedState: null,
        cachedTextBytes: null,
      }
      putRoomEntry(entry)
      return { status: "ok", entry }
    }

    return { status: "need-state" }
  }

  const getCachedStateAndTextBytes = (
    entry: WorkerRoomEntry
  ): { currentState: Uint8Array; currentTextBytes: number } => {
    if (entry.cachedEncodedState === null) {
      const encoded = Y.encodeStateAsUpdate(entry.doc)
      const prevBytes = entry.approxBytes
      entry.cachedEncodedState = encoded
      entry.approxBytes = Math.max(encoded.byteLength, 64)
      totalCachedBytes = Math.max(
        0,
        totalCachedBytes - prevBytes + entry.approxBytes
      )
      pruneRoomCache()
    }
    if (entry.cachedTextBytes === null) {
      entry.cachedTextBytes = Buffer.byteLength(
        entry.doc.getText("markdown").toString(),
        "utf8"
      )
    }
    return {
      currentState: entry.cachedEncodedState,
      currentTextBytes: entry.cachedTextBytes,
    }
  }

  const handleHydrate = (req: CollabWorkerHydrateRequest): void => {
    const cancelView = new Int32Array(req.cancelBuffer)
    const isCancelled = (): boolean =>
      isShutdownRequested() || Atomics.load(cancelView, 0) !== 0

    if (isCancelled()) {
      const msg: CollabWorkerHydrateResult = {
        type: "hydrate-result",
        id: req.id,
        status: "aborted",
      }
      port.postMessage(msg)
      return
    }

    let doc = createMarkdownOnlyDoc()
    let yText = doc.getText("markdown")
    let loadedLatestUpdatedAt: number | null = null
    let initialEncodedBytes: number | undefined
    let snapshotPersisted = false
    let hasPersistedBase = false
    let persistedBaseBytes = 0
    let uncompactedDeltaBytes = 0
    let uncompactedDeltaCount = 0
    let maxDeltaId = 0
    let needsCompaction = false
    let rawUnmodifiedBase: Uint8Array | null = null
    let encodedFromReplay: Uint8Array | null = null

    try {
      if (!req.skipSnapshot && db) {
        const persisted = readPersistedSnapshot(req.docPath)
        if (isCancelled()) {
          doc.destroy()
          port.postMessage({
            type: "hydrate-result",
            id: req.id,
            status: "aborted",
          } satisfies CollabWorkerHydrateResult)
          return
        }
        if (persisted) {
          const baseBytes = persisted.baseSnapshot?.byteLength ?? 0
          const combinedBytes = baseBytes + persisted.deltaBytes
          if (baseBytes <= req.maxYjsDocBytes) {
            if (persisted.baseSnapshot) {
              Y.applyUpdate(doc, persisted.baseSnapshot, "bootstrap")
              hasPersistedBase = true
              persistedBaseBytes = baseBytes
            }
            for (const delta of persisted.updates) {
              if (isCancelled()) {
                doc.destroy()
                port.postMessage({
                  type: "hydrate-result",
                  id: req.id,
                  status: "aborted",
                } satisfies CollabWorkerHydrateResult)
                return
              }
              Y.applyUpdate(doc, delta, "bootstrap")
            }
            uncompactedDeltaBytes = persisted.deltaBytes
            uncompactedDeltaCount = persisted.updates.length
            maxDeltaId = persisted.maxDeltaId
            loadedLatestUpdatedAt = persisted.latestUpdatedAt
            snapshotPersisted = true
            if (persisted.updates.length === 0 && persisted.baseSnapshot) {
              initialEncodedBytes = persisted.baseSnapshot.byteLength
              rawUnmodifiedBase = persisted.baseSnapshot
            } else {
              encodedFromReplay = Y.encodeStateAsUpdate(doc)
              if (combinedBytes <= req.maxYjsDocBytes) {
                initialEncodedBytes = combinedBytes
              } else if (encodedFromReplay.byteLength > req.maxYjsDocBytes) {
                doc.destroy()
                doc = createMarkdownOnlyDoc()
                yText = doc.getText("markdown")
                loadedLatestUpdatedAt = null
                initialEncodedBytes = undefined
                snapshotPersisted = false
                hasPersistedBase = false
                persistedBaseBytes = 0
                uncompactedDeltaBytes = 0
                uncompactedDeltaCount = 0
                maxDeltaId = 0
                encodedFromReplay = null
              } else {
                initialEncodedBytes = encodedFromReplay.byteLength
              }
            }
          }
        }
      }
    } catch {
      doc.destroy()
      doc = createMarkdownOnlyDoc()
      yText = doc.getText("markdown")
      loadedLatestUpdatedAt = null
      initialEncodedBytes = undefined
      snapshotPersisted = false
      hasPersistedBase = false
      persistedBaseBytes = 0
      uncompactedDeltaBytes = 0
      uncompactedDeltaCount = 0
      maxDeltaId = 0
      rawUnmodifiedBase = null
      encodedFromReplay = null
    }

    if (isCancelled()) {
      doc.destroy()
      port.postMessage({
        type: "hydrate-result",
        id: req.id,
        status: "aborted",
      } satisfies CollabWorkerHydrateResult)
      return
    }

    let reconciledFromDisk = false
    let compacted = false
    let reconciledState: Uint8Array | null = null

    if (req.diskExists) {
      const diskIsNewer =
        loadedLatestUpdatedAt === null ||
        (req.diskMtimeMs !== undefined && req.diskMtimeMs > loadedLatestUpdatedAt) ||
        (req.docRowUpdatedAt !== undefined &&
          req.docRowUpdatedAt > loadedLatestUpdatedAt)

      if (diskIsNewer) {
        if (req.diskContent === undefined) {
          doc.destroy()
          port.postMessage({
            type: "hydrate-result",
            id: req.id,
            status: "need-disk",
          } satisfies CollabWorkerHydrateResult)
          return
        }

        const diskBytes = Buffer.byteLength(req.diskContent, "utf8")
        if (diskBytes > req.maxYjsDocBytes) {
          doc.destroy()
          port.postMessage({
            type: "hydrate-result",
            id: req.id,
            status: "doc-too-large",
            message: `Document ${req.docPath} (${diskBytes} bytes) exceeds maxYjsDocBytes (${req.maxYjsDocBytes})`,
            encodedBytes: diskBytes,
            textBytes: diskBytes,
          } satisfies CollabWorkerHydrateResult)
          return
        }

        if (req.diskContent !== yText.toString()) {
          if (isCancelled()) {
            doc.destroy()
            port.postMessage({
              type: "hydrate-result",
              id: req.id,
              status: "aborted",
            } satisfies CollabWorkerHydrateResult)
            return
          }
          doc.transact(() => {
            applyMinimalYTextDiff(yText, req.diskContent!)
          }, "bootstrap")
          reconciledState = Y.encodeStateAsUpdate(doc)
          if (reconciledState.byteLength > req.maxYjsDocBytes) {
            const freshDoc = createMarkdownOnlyDoc()
            freshDoc.transact(() => {
              if (req.diskContent!.length > 0) {
                freshDoc.getText("markdown").insert(0, req.diskContent!)
              }
            }, "bootstrap")
            const freshState = Y.encodeStateAsUpdate(freshDoc)
            if (freshState.byteLength > req.maxYjsDocBytes) {
              freshDoc.destroy()
              doc.destroy()
              port.postMessage({
                type: "hydrate-result",
                id: req.id,
                status: "doc-too-large",
                message: `Document ${req.docPath} encoded Yjs state (${freshState.byteLength} bytes) exceeds maxYjsDocBytes (${req.maxYjsDocBytes})`,
                encodedBytes: freshState.byteLength,
                textBytes: diskBytes,
              } satisfies CollabWorkerHydrateResult)
              return
            }
            doc.destroy()
            doc = freshDoc
            yText = doc.getText("markdown")
            reconciledState = freshState
          }
          initialEncodedBytes = reconciledState.byteLength
          reconciledFromDisk = true
          compacted = true
          rawUnmodifiedBase = null
          encodedFromReplay = null
        }
      }
    }

    if (isCancelled()) {
      doc.destroy()
      port.postMessage({
        type: "hydrate-result",
        id: req.id,
        status: "aborted",
      } satisfies CollabWorkerHydrateResult)
      return
    }

    const initialMarkdown = yText.toString()
    const textBytes = Buffer.byteLength(initialMarkdown, "utf8")
    const outgoingStateRaw =
      reconciledState ??
      rawUnmodifiedBase ??
      encodedFromReplay ??
      Y.encodeStateAsUpdate(doc)
    const encodedBytes = initialEncodedBytes ?? outgoingStateRaw.byteLength

    if (textBytes > req.maxYjsDocBytes || encodedBytes > req.maxYjsDocBytes) {
      doc.destroy()
      port.postMessage({
        type: "hydrate-result",
        id: req.id,
        status: "doc-too-large",
        message: `Document ${req.docPath} exceeds maxYjsDocBytes (${req.maxYjsDocBytes})`,
        encodedBytes,
        textBytes,
      } satisfies CollabWorkerHydrateResult)
      return
    }

    const stateHash = req.diskExists ? sha256Hex(initialMarkdown) : null
    const stateVector =
      snapshotPersisted &&
      uncompactedDeltaCount === 0 &&
      hasPersistedBase &&
      !reconciledFromDisk
        ? Y.encodeStateVector(doc)
        : null

    // Cache hydrated room doc in worker LRU (do not retain outgoingStateRaw buffer reference).
    putRoomEntry({
      docPath: req.docPath,
      epoch: req.epoch,
      seq: 0,
      doc,
      approxBytes: Math.max(encodedBytes, textBytes, 64),
      cachedEncodedState: null,
      cachedTextBytes: textBytes,
    })

    const { bytes: compactedState, transferList } =
      toTransferableUint8Array(outgoingStateRaw)
    let stateVectorOut: Uint8Array | null = null
    if (stateVector) {
      const sv = toTransferableUint8Array(stateVector)
      stateVectorOut = sv.bytes
      transferList.push(...sv.transferList)
    }

    const result: CollabWorkerHydrateResult = {
      type: "hydrate-result",
      id: req.id,
      status: "ok",
      compactedState,
      encodedBytes,
      textBytes,
      stateHash,
      stateVector: stateVectorOut,
      snapshotPersisted,
      hasPersistedBase,
      persistedBaseBytes,
      uncompactedDeltaBytes,
      uncompactedDeltaCount,
      maxDeltaId,
      reconciledFromDisk,
      compacted,
      needsCompaction,
    }
    port.postMessage(result, transferList)
  }

  const handleProbeSyncUpdate = (req: CollabWorkerProbeSyncRequest): void => {
    const cancelView = new Int32Array(req.cancelBuffer)
    const isCancelled = (): boolean =>
      isShutdownRequested() || Atomics.load(cancelView, 0) !== 0

    const resolved = resolveRoomEntry(req, isCancelled)
    if (resolved.status === "aborted") {
      port.postMessage({
        type: "probe-sync-result",
        id: req.id,
        status: "aborted",
      } satisfies CollabWorkerProbeSyncResult)
      return
    }
    if (resolved.status === "need-state") {
      port.postMessage({
        type: "probe-sync-result",
        id: req.id,
        status: "need-state",
      } satisfies CollabWorkerProbeSyncResult)
      return
    }

    const { entry } = resolved
    const incomingUpdate = toUint8Array(req.incomingUpdate)
    const { currentState, currentTextBytes } = getCachedStateAndTextBytes(entry)

    if (isCancelled()) {
      port.postMessage({
        type: "probe-sync-result",
        id: req.id,
        status: "aborted",
      } satisfies CollabWorkerProbeSyncResult)
      return
    }

    if (
      currentState.byteLength + incomingUpdate.byteLength <= req.maxYjsDocBytes &&
      currentTextBytes + incomingUpdate.byteLength <= req.maxYjsDocBytes
    ) {
      port.postMessage({
        type: "probe-sync-result",
        id: req.id,
        status: "ok",
        mode: "refresh-only",
        encodedBytes: currentState.byteLength,
        textBytes: currentTextBytes,
        syncedSeq: req.targetSeq,
      } satisfies CollabWorkerProbeSyncResult)
      return
    }

    const probe = createMarkdownOnlyDoc()
    const probeText = probe.getText("markdown")
    try {
      Y.applyUpdate(probe, currentState, "bootstrap")
      Y.applyUpdate(probe, incomingUpdate)
      if (isCancelled()) {
        port.postMessage({
          type: "probe-sync-result",
          id: req.id,
          status: "aborted",
        } satisfies CollabWorkerProbeSyncResult)
        return
      }
      const nextStateBytes = Y.encodeStateAsUpdate(probe).byteLength
      const nextTextBytes = Buffer.byteLength(probeText.toString(), "utf8")
      if (
        nextStateBytes > req.maxYjsDocBytes ||
        nextTextBytes > req.maxYjsDocBytes
      ) {
        port.postMessage({
          type: "probe-sync-result",
          id: req.id,
          status: "doc-too-large",
          encodedBytes: nextStateBytes,
          textBytes: nextTextBytes,
          syncedSeq: req.targetSeq,
        } satisfies CollabWorkerProbeSyncResult)
        return
      }
      port.postMessage({
        type: "probe-sync-result",
        id: req.id,
        status: "ok",
        mode: "probed",
        encodedBytes: nextStateBytes,
        textBytes: nextTextBytes,
        syncedSeq: req.targetSeq,
      } satisfies CollabWorkerProbeSyncResult)
    } catch (err) {
      if (err instanceof UnsupportedSharedRootError) {
        port.postMessage({
          type: "probe-sync-result",
          id: req.id,
          status: "unsupported-root",
          rootName: err.rootName,
          syncedSeq: req.targetSeq,
        } satisfies CollabWorkerProbeSyncResult)
        return
      }
      throw err
    } finally {
      probe.destroy()
    }
  }

  const handleProbeExternalContent = (
    req: CollabWorkerProbeExternalRequest
  ): void => {
    const cancelView = new Int32Array(req.cancelBuffer)
    const isCancelled = (): boolean =>
      isShutdownRequested() || Atomics.load(cancelView, 0) !== 0

    const resolved = resolveRoomEntry(req, isCancelled)
    if (resolved.status === "aborted") {
      port.postMessage({
        type: "probe-external-result",
        id: req.id,
        status: "aborted",
      } satisfies CollabWorkerProbeExternalResult)
      return
    }
    if (resolved.status === "need-state") {
      port.postMessage({
        type: "probe-external-result",
        id: req.id,
        status: "need-state",
      } satisfies CollabWorkerProbeExternalResult)
      return
    }

    const { entry } = resolved
    const { currentState } = getCachedStateAndTextBytes(entry)
    if (isCancelled()) {
      port.postMessage({
        type: "probe-external-result",
        id: req.id,
        status: "aborted",
      } satisfies CollabWorkerProbeExternalResult)
      return
    }

    const nextTextBytes = Buffer.byteLength(req.normalizedMarkdown, "utf8")
    const stateHash = sha256Hex(req.normalizedMarkdown)

    let probeEncodedBytes: number
    const probe = createMarkdownOnlyDoc()
    try {
      Y.applyUpdate(probe, currentState, "bootstrap")
      probe.transact(() => {
        applyMinimalYTextDiff(probe.getText("markdown"), req.normalizedMarkdown)
      }, "server-sync")
      probeEncodedBytes = Y.encodeStateAsUpdate(probe).byteLength
    } finally {
      probe.destroy()
    }

    if (isCancelled()) {
      port.postMessage({
        type: "probe-external-result",
        id: req.id,
        status: "aborted",
      } satisfies CollabWorkerProbeExternalResult)
      return
    }

    if (probeEncodedBytes <= req.maxYjsDocBytes) {
      port.postMessage({
        type: "probe-external-result",
        id: req.id,
        status: "ok",
        mode: "diff",
        encodedBytes: probeEncodedBytes,
        textBytes: nextTextBytes,
        stateHash,
        syncedSeq: req.targetSeq,
      } satisfies CollabWorkerProbeExternalResult)
      return
    }

    const freshDoc = createMarkdownOnlyDoc()
    freshDoc.transact(() => {
      if (req.normalizedMarkdown.length > 0) {
        freshDoc.getText("markdown").insert(0, req.normalizedMarkdown)
      }
    }, "bootstrap")
    const freshState = Y.encodeStateAsUpdate(freshDoc)
    if (freshState.byteLength > req.maxYjsDocBytes) {
      freshDoc.destroy()
      port.postMessage({
        type: "probe-external-result",
        id: req.id,
        status: "doc-too-large",
        encodedBytes: freshState.byteLength,
        textBytes: nextTextBytes,
        syncedSeq: req.targetSeq,
      } satisfies CollabWorkerProbeExternalResult)
      return
    }

    // Cache the freshly rebuilt doc under rebuildEpoch; do not retain freshState buffer.
    putRoomEntry({
      docPath: req.docPath,
      epoch: req.rebuildEpoch,
      seq: 0,
      doc: freshDoc,
      approxBytes: Math.max(freshState.byteLength, nextTextBytes, 64),
      cachedEncodedState: null,
      cachedTextBytes: nextTextBytes,
    })

    const { bytes: compactedState, transferList } =
      toTransferableUint8Array(freshState)
    port.postMessage(
      {
        type: "probe-external-result",
        id: req.id,
        status: "ok",
        mode: "rebuild",
        encodedBytes: compactedState.byteLength,
        textBytes: nextTextBytes,
        stateHash,
        syncedSeq: 0,
        compactedState,
      } satisfies CollabWorkerProbeExternalResult,
      transferList
    )
  }

  const handleSyncRoom = (req: CollabWorkerSyncRoomRequest): void => {
    const existing = roomCache.get(req.docPath)
    if (!existing || existing.epoch !== req.epoch || existing.seq !== req.baseSeq) {
      return
    }
    touchRoomEntry(existing)
    for (const rawUpdate of req.incrementalUpdates) {
      const u = toUint8Array(rawUpdate)
      if (u.byteLength > 0) {
        Y.applyUpdate(existing.doc, u, "bootstrap")
        existing.approxBytes += u.byteLength
        totalCachedBytes += u.byteLength
      }
    }
    existing.seq = req.targetSeq
    existing.cachedEncodedState = null
    existing.cachedTextBytes = null
    pruneRoomCache()
  }

  const handleCompactAndSaveRoom = (
    req: CollabWorkerCompactAndSaveRequest
  ): void => {
    const cancelView = new Int32Array(req.cancelBuffer)
    const isCancelled = (): boolean =>
      isShutdownRequested() || Atomics.load(cancelView, 0) !== 0

    const resolved = resolveRoomEntry(req, isCancelled)
    if (resolved.status === "aborted") {
      port.postMessage({
        type: "compact-and-save-room-result",
        id: req.id,
        docPath: req.docPath,
        epoch: req.epoch,
        status: "aborted",
      } satisfies CollabWorkerCompactAndSaveResult)
      return
    }
    if (resolved.status === "need-state") {
      port.postMessage({
        type: "compact-and-save-room-result",
        id: req.id,
        docPath: req.docPath,
        epoch: req.epoch,
        status: "need-state",
      } satisfies CollabWorkerCompactAndSaveResult)
      return
    }

    const { entry } = resolved
    const state = Y.encodeStateAsUpdate(entry.doc)
    const stateVectorRaw = Y.encodeStateVector(entry.doc)
    const stateBytes = state.byteLength

    if (isCancelled()) {
      port.postMessage({
        type: "compact-and-save-room-result",
        id: req.id,
        docPath: req.docPath,
        epoch: req.epoch,
        status: "aborted",
      } satisfies CollabWorkerCompactAndSaveResult)
      return
    }

    const { bytes: stateVector, transferList } =
      toTransferableUint8Array(stateVectorRaw)

    if (stateBytes > req.maxDocBytes) {
      entry.cachedEncodedState = state
      port.postMessage(
        {
          type: "compact-and-save-room-result",
          id: req.id,
          docPath: req.docPath,
          epoch: req.epoch,
          status: "ok",
          stateVector,
          bytes: stateBytes,
          updatedAt: req.updatedAt,
          syncedSeq: req.targetSeq,
          remainingDeltaCount: 0,
          remainingDeltaBytes: 0,
          quotaExceeded: true,
          quotaMessage: `Yjs snapshot size (${stateBytes} bytes) exceeds document size limit (${req.maxDocBytes} bytes)`,
          busy: false,
        } satisfies CollabWorkerCompactAndSaveResult,
        transferList
      )
      return
    }

    if (stateBytes > req.maxTotalBytes) {
      entry.cachedEncodedState = state
      port.postMessage(
        {
          type: "compact-and-save-room-result",
          id: req.id,
          docPath: req.docPath,
          epoch: req.epoch,
          status: "ok",
          stateVector,
          bytes: stateBytes,
          updatedAt: req.updatedAt,
          syncedSeq: req.targetSeq,
          remainingDeltaCount: 0,
          remainingDeltaBytes: 0,
          quotaExceeded: true,
          quotaMessage: `Yjs snapshot size (${stateBytes} bytes) exceeds snapshot storage quota (${req.maxTotalBytes} bytes)`,
          busy: false,
        } satisfies CollabWorkerCompactAndSaveResult,
        transferList
      )
      return
    }

    if (req.persistToSqlite && db) {
      if (isCancelled()) {
        port.postMessage({
          type: "compact-and-save-room-result",
          id: req.id,
          docPath: req.docPath,
          epoch: req.epoch,
          status: "aborted",
        } satisfies CollabWorkerCompactAndSaveResult)
        return
      }
      entry.cachedEncodedState = state
      try {
        const txResult = snapshotStore.saveYjsSnapshotInTx(db, getStmt, {
          docPath: req.docPath,
          state,
          quota: req.maxTotalBytes,
          updatedAt: req.updatedAt,
          maxDeltaId: req.maxDeltaId,
        })
        port.postMessage(
          {
            type: "compact-and-save-room-result",
            id: req.id,
            docPath: req.docPath,
            epoch: req.epoch,
            status: "ok",
            stateVector,
            bytes: txResult.bytes,
            updatedAt: txResult.updatedAt,
            syncedSeq: req.targetSeq,
            remainingDeltaCount: txResult.remainingDeltaCount,
            remainingDeltaBytes: txResult.remainingDeltaBytes,
            quotaExceeded: false,
            busy: false,
          } satisfies CollabWorkerCompactAndSaveResult,
          transferList
        )
        return
      } catch (err) {
        if (err instanceof snapshotStore.YjsSnapshotQuotaError) {
          port.postMessage(
            {
              type: "compact-and-save-room-result",
              id: req.id,
              docPath: req.docPath,
              epoch: req.epoch,
              status: "ok",
              stateVector,
              bytes: stateBytes,
              updatedAt: req.updatedAt,
              syncedSeq: req.targetSeq,
              remainingDeltaCount: 0,
              remainingDeltaBytes: 0,
              quotaExceeded: true,
              quotaMessage: err.message,
              busy: false,
            } satisfies CollabWorkerCompactAndSaveResult,
            transferList
          )
          return
        }
        if (snapshotStore.isSqliteBusyError(err)) {
          port.postMessage(
            {
              type: "compact-and-save-room-result",
              id: req.id,
              docPath: req.docPath,
              epoch: req.epoch,
              status: "ok",
              stateVector,
              bytes: stateBytes,
              updatedAt: req.updatedAt,
              syncedSeq: req.targetSeq,
              remainingDeltaCount: 0,
              remainingDeltaBytes: 0,
              quotaExceeded: false,
              busy: true,
            } satisfies CollabWorkerCompactAndSaveResult,
            transferList
          )
          return
        }
        throw err
      }
    }

    // Worker has no SQLite handle (e.g. :memory: DB): transfer compacted state back
    // so main thread can persist it without re-encoding on the main thread.
    entry.cachedEncodedState = null
    const { bytes: transferableState, transferList: stateTransferList } =
      toTransferableUint8Array(state)
    port.postMessage(
      {
        type: "compact-and-save-room-result",
        id: req.id,
        docPath: req.docPath,
        epoch: req.epoch,
        status: "ok",
        stateVector,
        state: transferableState,
        bytes: stateBytes,
        updatedAt: req.updatedAt,
        syncedSeq: req.targetSeq,
        remainingDeltaCount: 0,
        remainingDeltaBytes: 0,
        quotaExceeded: false,
        busy: false,
      } satisfies CollabWorkerCompactAndSaveResult,
      [...transferList, ...stateTransferList]
    )
  }

  const handleEncodeSyncStep1 = (
    req: CollabWorkerEncodeSyncStep1Request
  ): void => {
    const cancelView = new Int32Array(req.cancelBuffer)
    const isCancelled = (): boolean =>
      isShutdownRequested() || Atomics.load(cancelView, 0) !== 0

    const resolved = resolveRoomEntry(req, isCancelled)
    if (resolved.status === "aborted") {
      port.postMessage({
        type: "encode-sync-step1-result",
        id: req.id,
        docPath: req.docPath,
        epoch: req.epoch,
        status: "aborted",
      } satisfies CollabWorkerEncodeSyncStep1Result)
      return
    }
    if (resolved.status === "need-state") {
      port.postMessage({
        type: "encode-sync-step1-result",
        id: req.id,
        docPath: req.docPath,
        epoch: req.epoch,
        status: "need-state",
      } satisfies CollabWorkerEncodeSyncStep1Result)
      return
    }

    const { entry } = resolved
    if (isCancelled()) {
      port.postMessage({
        type: "encode-sync-step1-result",
        id: req.id,
        docPath: req.docPath,
        epoch: req.epoch,
        status: "aborted",
      } satisfies CollabWorkerEncodeSyncStep1Result)
      return
    }

    const decoder = decoding.createDecoder(toUint8Array(req.payload))
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MESSAGE_SYNC)
    try {
      syncProtocol.readSyncStep1(decoder, encoder, entry.doc)
    } catch (err) {
      port.postMessage({
        type: "encode-sync-step1-result",
        id: req.id,
        docPath: req.docPath,
        epoch: req.epoch,
        status: "malformed",
        message: err instanceof Error ? err.message : String(err),
        syncedSeq: req.targetSeq,
      } satisfies CollabWorkerEncodeSyncStep1Result)
      return
    }

    if (isCancelled()) {
      port.postMessage({
        type: "encode-sync-step1-result",
        id: req.id,
        docPath: req.docPath,
        epoch: req.epoch,
        status: "aborted",
      } satisfies CollabWorkerEncodeSyncStep1Result)
      return
    }

    const rawReply = encoding.toUint8Array(encoder)
    const { bytes: reply, transferList } = toTransferableUint8Array(rawReply)
    port.postMessage(
      {
        type: "encode-sync-step1-result",
        id: req.id,
        docPath: req.docPath,
        epoch: req.epoch,
        status: "ok",
        reply,
        syncedSeq: req.targetSeq,
      } satisfies CollabWorkerEncodeSyncStep1Result,
      transferList
    )
  }

  // Dekker handshake: mark DB_OPEN before checking SHUTDOWN so close() never races.
  const hasDbPath =
    typeof initData.dbPath === "string" &&
    initData.dbPath.length > 0 &&
    initData.dbPath !== ":memory:" &&
    !initData.dbPath.startsWith("file::memory:")

  if (hasDbPath) {
    Atomics.store(controlView, COLLAB_CONTROL_DB_OPEN_IDX, 1)
  }

  if (isShutdownRequested()) {
    closeDbAndNotify()
    port.close()
  } else {
    if (hasDbPath && initData.dbPath) {
      try {
        db = new DatabaseSync(initData.dbPath, {
          timeout: 5000,
        })
        db.exec("PRAGMA busy_timeout = 5000;")
        db.exec(`PRAGMA synchronous = ${sqliteSynchronous};`)
      } catch (err) {
        closeDbAndNotify()
        throw err
      }
    }

    if (isShutdownRequested()) {
      closeDbAndNotify()
      port.close()
    } else {
      port.on("message", (msg: CollabWorkerRequest) => {
        if (msg.type === "close") {
          closeDbAndNotify()
          port.close()
          return
        }
        if (isShutdownRequested()) {
          closeDbAndNotify()
          port.close()
          return
        }
        if (msg.type === "evict-room") {
          evictRoomEntry(msg.docPath, msg.epoch)
          return
        }
        if (msg.type === "sync-room") {
          try {
            handleSyncRoom(msg)
          } catch {
            // If incremental sync fails, evict so next probe reconstructs cleanly.
            evictRoomEntry(msg.docPath, msg.epoch)
          }
          return
        }

        try {
          if (msg.type === "hydrate") {
            handleHydrate(msg)
          } else if (msg.type === "probe-sync-update") {
            handleProbeSyncUpdate(msg)
          } else if (msg.type === "probe-external-content") {
            handleProbeExternalContent(msg)
          } else if (msg.type === "compact-and-save-room") {
            handleCompactAndSaveRoom(msg)
          } else if (msg.type === "encode-sync-step1") {
            handleEncodeSyncStep1(msg)
          }
        } catch (err) {
          if (isShutdownRequested()) {
            closeDbAndNotify()
            port.close()
            return
          }
          const errMsg: CollabWorkerErrorResponse = {
            type: "error",
            id: msg.id,
            message: err instanceof Error ? err.message : String(err),
          }
          port.postMessage(errMsg)
        }
      })
    }
  }
  })().catch((err) => {
    Atomics.store(controlView, COLLAB_CONTROL_DB_OPEN_IDX, 0)
    Atomics.notify(controlView, COLLAB_CONTROL_DB_OPEN_IDX)
    throw err
  })
}
