import { createHash } from "node:crypto"
import { DatabaseSync, type StatementSync } from "node:sqlite"
import { isMainThread, parentPort, workerData } from "node:worker_threads"

export const FTS_CONTROL_SHUTDOWN_IDX = 0
export const FTS_CONTROL_DB_OPEN_IDX = 1
export const FTS_CONTROL_CANCEL_GEN_IDX = 2
export const FTS_CONTROL_BUSY_IDX = 3
export const FTS_CONTROL_BUFFER_BYTES = 16

export const FTS_CHUNK_CHARS = 8192
export const FTS_CHUNK_OVERLAP_CHARS = 256
export const FTS_CHUNK_STEP_CHARS = FTS_CHUNK_CHARS - FTS_CHUNK_OVERLAP_CHARS
export const DEFAULT_FTS_WORKER_BATCH_SIZE = 6
export const DEFAULT_FTS_WORKER_ORPHAN_BATCH_SIZE = 8
export const DEFAULT_FTS_WORKER_YIELD_MS = 2

const MAX_BUSY_RETRIES = 20

export interface FtsContentChunk {
  chunkIndex: number
  chunkHash: string
  content: string
}

function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex")
}

export function splitContentIntoFtsChunks(content: string): FtsContentChunk[] {
  if (content.length === 0) return []
  const chunks: FtsContentChunk[] = []
  let chunkIndex = 0
  let start = 0
  while (start < content.length) {
    let sliceStart = start
    if (
      sliceStart > 0 &&
      content.charCodeAt(sliceStart) >= 0xdc00 &&
      content.charCodeAt(sliceStart) <= 0xdfff
    ) {
      sliceStart--
    }
    let sliceEnd = Math.min(content.length, start + FTS_CHUNK_CHARS)
    if (
      sliceEnd < content.length &&
      content.charCodeAt(sliceEnd - 1) >= 0xd800 &&
      content.charCodeAt(sliceEnd - 1) <= 0xdbff
    ) {
      sliceEnd++
    }
    const slice = content.slice(sliceStart, sliceEnd)
    chunks.push({
      chunkIndex,
      chunkHash: sha256Hex(slice),
      content: slice,
    })
    if (sliceEnd >= content.length) break
    start += FTS_CHUNK_STEP_CHARS
    chunkIndex++
  }
  return chunks
}

function isSqliteBusyError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const e = err as { errcode?: unknown; errstr?: unknown; message?: unknown }
  if (typeof e.errcode === "number") {
    const primary = e.errcode & 0xff
    if (primary === 5 || primary === 6) return true
  }
  const errstr = typeof e.errstr === "string" ? e.errstr : ""
  const message = typeof e.message === "string" ? e.message : ""
  const text = `${errstr} ${message}`.toLowerCase()
  return (
    text.includes("database is locked") ||
    text.includes("database table is locked") ||
    text.includes("sqlite_busy") ||
    text.includes("sqlite_locked")
  )
}

export interface FtsWorkerInitData {
  dbPath: string
  controlBuffer: SharedArrayBuffer
  sqliteSynchronous?: "NORMAL" | "FULL"
  batchSize?: number
  orphanBatchSize?: number
  yieldMs?: number
}

export interface FtsWorkerIndexRequest {
  type: "index"
  path: string
  contentVersion: number
  cancelGen: number
  urgent?: boolean
}

export interface FtsWorkerCancelRequest {
  type: "cancel"
  path: string
  minVersion?: number
}

export interface FtsWorkerDeleteOrphansRequest {
  type: "delete-orphans"
  cancelGen: number
  urgent?: boolean
}

export interface FtsWorkerFlushRequest {
  type: "flush"
  id: number
}

export interface FtsWorkerCloseRequest {
  type: "close"
}

export type FtsWorkerRequest =
  | FtsWorkerIndexRequest
  | FtsWorkerCancelRequest
  | FtsWorkerDeleteOrphansRequest
  | FtsWorkerFlushRequest
  | FtsWorkerCloseRequest

export interface FtsWorkerIndexedResponse {
  type: "indexed"
  path: string
  contentVersion: number
  status: "done" | "superseded" | "cancelled" | "missing"
  chunkWrites: number
  chunkDeletes: number
}

export interface FtsWorkerOrphansDeletedResponse {
  type: "orphans-deleted"
  deletedCount: number
  remaining: boolean
}

export interface FtsWorkerFlushedResponse {
  type: "flushed"
  id: number
}

export interface FtsWorkerErrorResponse {
  type: "error"
  path?: string
  contentVersion?: number
  message: string
}

export type FtsWorkerResponse =
  | FtsWorkerIndexedResponse
  | FtsWorkerOrphansDeletedResponse
  | FtsWorkerFlushedResponse
  | FtsWorkerErrorResponse

interface ActiveIndexJobState {
  path: string
  contentVersion: number
  cancelGen: number
  superseded: boolean
  urgent: boolean
}

interface PendingOrphanWork {
  cancelGen: number
  urgent: boolean
}

if (!isMainThread && parentPort) {
  const port = parentPort
  const initData = workerData as FtsWorkerInitData
  const controlView = new Int32Array(initData.controlBuffer)
  const sqliteSynchronous =
    initData.sqliteSynchronous === "FULL" ? "FULL" : "NORMAL"
  const batchSize = Math.max(
    1,
    Math.min(
      16,
      Math.floor(initData.batchSize ?? DEFAULT_FTS_WORKER_BATCH_SIZE)
    )
  )
  const orphanBatchSize = Math.max(
    1,
    Math.min(
      32,
      Math.floor(
        initData.orphanBatchSize ?? DEFAULT_FTS_WORKER_ORPHAN_BATCH_SIZE
      )
    )
  )
  const yieldMs = Math.max(
    0,
    Math.floor(initData.yieldMs ?? DEFAULT_FTS_WORKER_YIELD_MS)
  )

  const isShutdownRequested = (): boolean =>
    Atomics.load(controlView, FTS_CONTROL_SHUTDOWN_IDX) !== 0

  let db: DatabaseSync | null = null
  const stmtCache = new Map<string, StatementSync>()
  const queuedJobs = new Map<string, FtsWorkerIndexRequest>()
  let activeJob: ActiveIndexJobState | null = null
  let orphanWorkPending: PendingOrphanWork | null = null
  const pendingFlushes: number[] = []
  let processing = false
  let loopScheduled = false
  let activeYieldTimer: NodeJS.Timeout | null = null
  let activeYieldImmediate: NodeJS.Immediate | null = null
  let activeYieldResolve: (() => void) | null = null

  const cancelPendingYield = (): void => {
    if (activeYieldTimer !== null) {
      clearTimeout(activeYieldTimer)
      activeYieldTimer = null
    }
    if (activeYieldImmediate !== null) {
      clearImmediate(activeYieldImmediate)
      activeYieldImmediate = null
    }
    const resolve = activeYieldResolve
    activeYieldResolve = null
    resolve?.()
  }

  const yieldImmediate = (): Promise<void> =>
    new Promise<void>((resolve) => {
      if (isShutdownRequested()) {
        resolve()
        return
      }
      activeYieldResolve = resolve
      activeYieldImmediate = setImmediate(() => {
        activeYieldImmediate = null
        const r = activeYieldResolve
        activeYieldResolve = null
        r?.()
      })
    })

  const yieldDelay = (ms: number): Promise<void> => {
    if (ms <= 0) return yieldImmediate()
    return new Promise<void>((resolve) => {
      if (isShutdownRequested()) {
        resolve()
        return
      }
      activeYieldResolve = resolve
      activeYieldTimer = setTimeout(() => {
        activeYieldTimer = null
        const r = activeYieldResolve
        activeYieldResolve = null
        r?.()
      }, ms)
    })
  }

  const getStmt = (sql: string): StatementSync => {
    if (!db) {
      throw new Error("FTS worker database handle is not open")
    }
    let cached = stmtCache.get(sql)
    if (!cached) {
      cached = db.prepare(sql)
      stmtCache.set(sql, cached)
    }
    return cached
  }

  const closeDbAndNotify = (): void => {
    cancelPendingYield()
    queuedJobs.clear()
    orphanWorkPending = null
    pendingFlushes.length = 0
    if (activeJob) {
      activeJob.superseded = true
    }
    stmtCache.clear()
    if (db) {
      try {
        db.close()
      } catch {
        // Best-effort close on shutdown.
      }
      db = null
    }
    Atomics.store(controlView, FTS_CONTROL_BUSY_IDX, 0)
    Atomics.notify(controlView, FTS_CONTROL_BUSY_IDX)
    Atomics.store(controlView, FTS_CONTROL_DB_OPEN_IDX, 0)
    Atomics.notify(controlView, FTS_CONTROL_DB_OPEN_IDX)
  }

  const postIndexed = (
    path: string,
    contentVersion: number,
    status: FtsWorkerIndexedResponse["status"],
    chunkWrites: number,
    chunkDeletes: number
  ): void => {
    if (isShutdownRequested()) return
    port.postMessage({
      type: "indexed",
      path,
      contentVersion,
      status,
      chunkWrites,
      chunkDeletes,
    } satisfies FtsWorkerIndexedResponse)
  }

  const processIndexJob = async (job: FtsWorkerIndexRequest): Promise<void> => {
    const state: ActiveIndexJobState = {
      path: job.path,
      contentVersion: job.contentVersion,
      cancelGen: job.cancelGen,
      superseded: false,
      urgent: Boolean(job.urgent),
    }
    activeJob = state

    const isJobCancelled = (): boolean =>
      isShutdownRequested() ||
      Atomics.load(controlView, FTS_CONTROL_CANCEL_GEN_IDX) !==
        state.cancelGen ||
      state.superseded

    let totalWrites = 0
    let totalDeletes = 0

    try {
      if (isJobCancelled() || !db) {
        postIndexed(
          job.path,
          job.contentVersion,
          state.superseded ? "superseded" : "cancelled",
          0,
          0
        )
        return
      }

      const row = getStmt(
        `SELECT rowid, content, content_version FROM document_search_content WHERE path = ?`
      ).get(job.path) as
        | { rowid: number; content: string; content_version: number }
        | undefined

      if (!row) {
        postIndexed(job.path, job.contentVersion, "missing", 0, 0)
        return
      }

      if (Number(row.content_version) !== job.contentVersion) {
        postIndexed(job.path, job.contentVersion, "superseded", 0, 0)
        return
      }

      const docRowid = Number(row.rowid)

      // Off-thread chunking + SHA-256 hashing outside any SQLite write lock.
      const chunks = splitContentIntoFtsChunks(row.content)

      if (isJobCancelled() || !db) {
        postIndexed(
          job.path,
          job.contentVersion,
          state.superseded ? "superseded" : "cancelled",
          0,
          0
        )
        return
      }

      const existingRows = getStmt(
        `SELECT fts_rowid, chunk_index, chunk_hash
         FROM document_search_fts_chunks
         WHERE doc_rowid = ?
         ORDER BY chunk_index ASC`
      ).all(docRowid) as Array<{
        fts_rowid: number
        chunk_index: number
        chunk_hash: string
      }>

      const existingByIndex = new Map<
        number,
        { ftsRowid: number; chunkHash: string }
      >()
      for (const r of existingRows) {
        existingByIndex.set(Number(r.chunk_index), {
          ftsRowid: Number(r.fts_rowid),
          chunkHash: r.chunk_hash,
        })
      }

      const changedChunks: FtsContentChunk[] = []
      for (const chunk of chunks) {
        const existing = existingByIndex.get(chunk.chunkIndex)
        if (!existing || existing.chunkHash !== chunk.chunkHash) {
          changedChunks.push(chunk)
        }
      }

      const trailingStale: Array<{ chunkIndex: number; ftsRowid: number }> = []
      for (const [idx, info] of existingByIndex) {
        if (idx >= chunks.length) {
          trailingStale.push({ chunkIndex: idx, ftsRowid: info.ftsRowid })
        }
      }
      trailingStale.sort((a, b) => a.chunkIndex - b.chunkIndex)

      const fenceStmt = getStmt(
        `SELECT rowid, content_version FROM document_search_content WHERE path = ?`
      )

      if (changedChunks.length === 0 && trailingStale.length === 0) {
        const verifyRow = fenceStmt.get(job.path) as
          | { rowid: number; content_version: number }
          | undefined
        const status: FtsWorkerIndexedResponse["status"] = !verifyRow
          ? "missing"
          : Number(verifyRow.rowid) !== docRowid ||
              Number(verifyRow.content_version) !== job.contentVersion
            ? "superseded"
            : "done"
        postIndexed(job.path, job.contentVersion, status, 0, 0)
        return
      }

      const delFts = getStmt(`DELETE FROM document_search_fts WHERE rowid = ?`)
      const delMeta = getStmt(
        `DELETE FROM document_search_fts_chunks WHERE fts_rowid = ?`
      )
      const insFts = getStmt(
        `INSERT INTO document_search_fts (doc_rowid, chunk_index, chunk_hash, content) VALUES (?, ?, ?, ?)`
      )
      const insMeta = getStmt(
        `INSERT INTO document_search_fts_chunks (fts_rowid, doc_rowid, chunk_index, chunk_hash) VALUES (?, ?, ?, ?)`
      )
      const selectCurrentChunk = getStmt(
        `SELECT fts_rowid FROM document_search_fts_chunks WHERE doc_rowid = ? AND chunk_index = ?`
      )

      let writeIdx = 0
      let deleteIdx = 0
      let busyRetries = 0

      while (
        writeIdx < changedChunks.length ||
        deleteIdx < trailingStale.length
      ) {
        if (isJobCancelled() || !db) {
          postIndexed(
            job.path,
            job.contentVersion,
            state.superseded ? "superseded" : "cancelled",
            totalWrites,
            totalDeletes
          )
          return
        }

        const batchWriteEnd = Math.min(changedChunks.length, writeIdx + batchSize)
        const batchWriteCount = batchWriteEnd - writeIdx
        const remainingSlots = batchSize - batchWriteCount
        const batchDeleteEnd = Math.min(
          trailingStale.length,
          deleteIdx + remainingSlots
        )

        let batchWrites = 0
        let batchDeletes = 0
        let batchOutcome:
          | "ok"
          | "missing"
          | "superseded"
          | "cancelled"
          | "busy" = "ok"

        // Dekker handshake with main-thread sync flushSearchIndex().
        Atomics.store(controlView, FTS_CONTROL_BUSY_IDX, 1)
        try {
          if (isJobCancelled() || !db) {
            batchOutcome = state.superseded ? "superseded" : "cancelled"
          } else {
            let inTx = false
            try {
              db.exec("BEGIN IMMEDIATE")
              inTx = true

              const current = fenceStmt.get(job.path) as
                | { rowid: number; content_version: number }
                | undefined
              if (!current) {
                db.exec("ROLLBACK")
                inTx = false
                batchOutcome = "missing"
              } else if (
                Number(current.rowid) !== docRowid ||
                Number(current.content_version) !== job.contentVersion
              ) {
                db.exec("ROLLBACK")
                inTx = false
                batchOutcome = "superseded"
              } else {
                for (let i = writeIdx; i < batchWriteEnd; i++) {
                  const chunk = changedChunks[i]!
                  const existingRow = selectCurrentChunk.get(
                    docRowid,
                    chunk.chunkIndex
                  ) as { fts_rowid: number } | undefined
                  if (existingRow) {
                    const prevFtsRowid = Number(existingRow.fts_rowid)
                    delFts.run(prevFtsRowid)
                    delMeta.run(prevFtsRowid)
                  }
                  const res = insFts.run(
                    docRowid,
                    chunk.chunkIndex,
                    chunk.chunkHash,
                    chunk.content
                  )
                  const ftsRowid = Number(res.lastInsertRowid)
                  insMeta.run(
                    ftsRowid,
                    docRowid,
                    chunk.chunkIndex,
                    chunk.chunkHash
                  )
                  batchWrites++
                }

                for (let i = deleteIdx; i < batchDeleteEnd; i++) {
                  const stale = trailingStale[i]!
                  const existingRow = selectCurrentChunk.get(
                    docRowid,
                    stale.chunkIndex
                  ) as { fts_rowid: number } | undefined
                  if (existingRow) {
                    const curFtsRowid = Number(existingRow.fts_rowid)
                    delFts.run(curFtsRowid)
                    delMeta.run(curFtsRowid)
                    batchDeletes++
                  }
                }

                db.exec("COMMIT")
                inTx = false
              }
            } catch (err) {
              if (inTx) {
                try {
                  db.exec("ROLLBACK")
                } catch {
                  // Transaction may already be rolled back by SQLite.
                }
              }
              if (isSqliteBusyError(err) && busyRetries < MAX_BUSY_RETRIES) {
                busyRetries++
                batchOutcome = "busy"
              } else {
                throw err
              }
            }
          }
        } finally {
          Atomics.store(controlView, FTS_CONTROL_BUSY_IDX, 0)
          Atomics.notify(controlView, FTS_CONTROL_BUSY_IDX)
        }

        if (batchOutcome === "busy") {
          await yieldDelay(Math.min(50, 5 * busyRetries))
          continue
        }

        if (batchOutcome !== "ok") {
          postIndexed(
            job.path,
            job.contentVersion,
            batchOutcome,
            totalWrites,
            totalDeletes
          )
          return
        }

        busyRetries = 0
        totalWrites += batchWrites
        totalDeletes += batchDeletes
        writeIdx = batchWriteEnd
        deleteIdx = batchDeleteEnd

        if (
          writeIdx < changedChunks.length ||
          deleteIdx < trailingStale.length
        ) {
          const useImmediate = state.urgent || pendingFlushes.length > 0
          await (useImmediate ? yieldImmediate() : yieldDelay(yieldMs))
        }
      }

      postIndexed(
        job.path,
        job.contentVersion,
        "done",
        totalWrites,
        totalDeletes
      )
    } catch (err) {
      if (!isShutdownRequested()) {
        port.postMessage({
          type: "error",
          path: job.path,
          contentVersion: job.contentVersion,
          message: err instanceof Error ? err.message : String(err),
        } satisfies FtsWorkerErrorResponse)
      }
    } finally {
      if (activeJob === state) {
        activeJob = null
      }
    }
  }

  const processOrphanDeletes = async (
    job: PendingOrphanWork
  ): Promise<void> => {
    const isCancelled = (): boolean =>
      isShutdownRequested() ||
      Atomics.load(controlView, FTS_CONTROL_CANCEL_GEN_IDX) !== job.cancelGen

    const selectOrphans = getStmt(
      `SELECT fts_rowid FROM document_search_fts_orphans ORDER BY fts_rowid ASC LIMIT ?`
    )
    const delFts = getStmt(`DELETE FROM document_search_fts WHERE rowid = ?`)
    const delOrphan = getStmt(
      `DELETE FROM document_search_fts_orphans WHERE fts_rowid = ?`
    )

    let totalDeleted = 0
    let busyRetries = 0

    try {
      for (;;) {
        if (isCancelled() || !db) {
          if (!isShutdownRequested() && totalDeleted > 0) {
            port.postMessage({
              type: "orphans-deleted",
              deletedCount: totalDeleted,
              remaining: true,
            } satisfies FtsWorkerOrphansDeletedResponse)
          }
          return
        }

        let batchDeleted = 0
        let hasMore = false
        let outcome: "ok" | "cancelled" | "busy" = "ok"

        Atomics.store(controlView, FTS_CONTROL_BUSY_IDX, 1)
        try {
          if (isCancelled() || !db) {
            outcome = "cancelled"
          } else {
            let inTx = false
            try {
              db.exec("BEGIN IMMEDIATE")
              inTx = true
              const rows = selectOrphans.all(orphanBatchSize) as Array<{
                fts_rowid: number
              }>
              for (const r of rows) {
                const rowid = Number(r.fts_rowid)
                delFts.run(rowid)
                delOrphan.run(rowid)
                batchDeleted++
              }
              db.exec("COMMIT")
              inTx = false
              hasMore = rows.length >= orphanBatchSize
            } catch (err) {
              if (inTx) {
                try {
                  db.exec("ROLLBACK")
                } catch {
                  // Transaction may already be rolled back by SQLite.
                }
              }
              if (isSqliteBusyError(err) && busyRetries < MAX_BUSY_RETRIES) {
                busyRetries++
                outcome = "busy"
              } else {
                throw err
              }
            }
          }
        } finally {
          Atomics.store(controlView, FTS_CONTROL_BUSY_IDX, 0)
          Atomics.notify(controlView, FTS_CONTROL_BUSY_IDX)
        }

        if (outcome === "busy") {
          await yieldDelay(Math.min(50, 5 * busyRetries))
          continue
        }

        if (outcome === "cancelled") {
          if (!isShutdownRequested() && totalDeleted > 0) {
            port.postMessage({
              type: "orphans-deleted",
              deletedCount: totalDeleted,
              remaining: true,
            } satisfies FtsWorkerOrphansDeletedResponse)
          }
          return
        }

        busyRetries = 0
        totalDeleted += batchDeleted

        if (!hasMore) {
          if (!isShutdownRequested()) {
            port.postMessage({
              type: "orphans-deleted",
              deletedCount: totalDeleted,
              remaining: false,
            } satisfies FtsWorkerOrphansDeletedResponse)
          }
          return
        }

        const useImmediate = job.urgent || pendingFlushes.length > 0
        await (useImmediate ? yieldImmediate() : yieldDelay(yieldMs))
      }
    } catch (err) {
      if (!isShutdownRequested()) {
        port.postMessage({
          type: "error",
          message: err instanceof Error ? err.message : String(err),
        } satisfies FtsWorkerErrorResponse)
      }
    }
  }

  const processLoop = async (): Promise<void> => {
    if (processing) return
    processing = true
    try {
      while (!isShutdownRequested() && db) {
        const nextEntry = queuedJobs.entries().next()
        if (!nextEntry.done) {
          const [jobPath, job] = nextEntry.value
          queuedJobs.delete(jobPath)
          await processIndexJob(job)
          continue
        }
        if (orphanWorkPending) {
          const orphanJob = orphanWorkPending
          orphanWorkPending = null
          await processOrphanDeletes(orphanJob)
          continue
        }
        break
      }

      if (isShutdownRequested()) {
        closeDbAndNotify()
        port.close()
        return
      }

      while (
        pendingFlushes.length > 0 &&
        queuedJobs.size === 0 &&
        orphanWorkPending === null
      ) {
        const flushId = pendingFlushes.shift()!
        port.postMessage({
          type: "flushed",
          id: flushId,
        } satisfies FtsWorkerFlushedResponse)
      }
    } finally {
      processing = false
      if (
        !isShutdownRequested() &&
        db &&
        (queuedJobs.size > 0 ||
          orphanWorkPending !== null ||
          pendingFlushes.length > 0)
      ) {
        scheduleProcessLoop()
      }
    }
  }

  const scheduleProcessLoop = (): void => {
    if (processing || loopScheduled || isShutdownRequested() || !db) return
    loopScheduled = true
    setImmediate(() => {
      loopScheduled = false
      void processLoop()
    })
  }

  // Dekker handshake: mark DB_OPEN before checking SHUTDOWN so close() never races.
  Atomics.store(controlView, FTS_CONTROL_DB_OPEN_IDX, 1)
  if (isShutdownRequested()) {
    closeDbAndNotify()
    port.close()
  } else {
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

    if (isShutdownRequested()) {
      closeDbAndNotify()
      port.close()
    } else {
      port.on("message", (msg: FtsWorkerRequest) => {
        if (msg.type === "close") {
          closeDbAndNotify()
          port.close()
          return
        }
        if (isShutdownRequested() || !db) {
          closeDbAndNotify()
          port.close()
          return
        }
        if (msg.type === "cancel") {
          if (
            activeJob &&
            activeJob.path === msg.path &&
            (msg.minVersion === undefined ||
              activeJob.contentVersion < msg.minVersion)
          ) {
            activeJob.superseded = true
          }
          const queued = queuedJobs.get(msg.path)
          if (
            queued &&
            (msg.minVersion === undefined ||
              queued.contentVersion < msg.minVersion)
          ) {
            queuedJobs.delete(msg.path)
            postIndexed(
              queued.path,
              queued.contentVersion,
              "cancelled",
              0,
              0
            )
          }
          return
        }
        if (msg.type === "index") {
          if (activeJob && activeJob.path === msg.path) {
            if (msg.contentVersion > activeJob.contentVersion) {
              activeJob.superseded = true
            } else if (msg.contentVersion === activeJob.contentVersion) {
              if (msg.urgent) activeJob.urgent = true
              return
            } else {
              postIndexed(msg.path, msg.contentVersion, "superseded", 0, 0)
              return
            }
          }
          const existing = queuedJobs.get(msg.path)
          if (existing) {
            if (msg.contentVersion < existing.contentVersion) {
              postIndexed(msg.path, msg.contentVersion, "superseded", 0, 0)
              return
            }
            if (msg.contentVersion === existing.contentVersion) {
              if (msg.urgent) existing.urgent = true
              existing.cancelGen = msg.cancelGen
              return
            }
            postIndexed(
              existing.path,
              existing.contentVersion,
              "superseded",
              0,
              0
            )
          }
          queuedJobs.set(msg.path, msg)
          scheduleProcessLoop()
          return
        }
        if (msg.type === "delete-orphans") {
          if (orphanWorkPending) {
            orphanWorkPending.cancelGen = Math.max(
              orphanWorkPending.cancelGen,
              msg.cancelGen
            )
            orphanWorkPending.urgent =
              orphanWorkPending.urgent || Boolean(msg.urgent)
          } else {
            orphanWorkPending = {
              cancelGen: msg.cancelGen,
              urgent: Boolean(msg.urgent),
            }
          }
          scheduleProcessLoop()
          return
        }
        if (msg.type === "flush") {
          pendingFlushes.push(msg.id)
          if (activeJob) {
            activeJob.urgent = true
          }
          for (const q of queuedJobs.values()) {
            q.urgent = true
          }
          if (orphanWorkPending) {
            orphanWorkPending.urgent = true
          }
          scheduleProcessLoop()
        }
      })
    }
  }
}
