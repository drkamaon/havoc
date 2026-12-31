import { createHash } from "node:crypto"
import { DatabaseSync, type StatementSync } from "node:sqlite"
import { isMainThread, parentPort, workerData } from "node:worker_threads"

export const PERSIST_CONTROL_SHUTDOWN_IDX = 0
export const PERSIST_CONTROL_DB_OPEN_IDX = 1
export const PERSIST_CONTROL_CANCEL_GEN_IDX = 2
export const PERSIST_CONTROL_BUSY_IDX = 3
export const PERSIST_CONTROL_BUFFER_BYTES = 16

const MAX_BUSY_RETRIES = 20

export interface PersistWorkerInitData {
  dbPath: string
  controlBuffer: SharedArrayBuffer
  sqliteSynchronous?: "NORMAL" | "FULL"
  maxRevisionsPerDoc: number
  maxTotalRevisions: number
  maxRevisionTotalBytes: number
}

export interface PersistWorkerDocumentPayload {
  path: string
  title: string
  kind: "script" | "note"
  frontmatterJson: string | null
  author?: string | null
}

export interface PersistWorkerRevisionPayload {
  message: string
  author: string
  content?: string
  contentHash?: string
  force?: boolean
  maxRevisionTotalBytes?: number
  isolateQuotaError?: boolean
}

export interface PersistWorkerSaveRequest {
  type: "save"
  id: number
  cancelGen: number
  now: number
  contentVersion: number
  document: PersistWorkerDocumentPayload
  mtimeMs: number
  content: string
  returnContentHash?: boolean
  recordDiskHash?: boolean
  diskHash?: string
  revision?: PersistWorkerRevisionPayload
}

export interface PersistWorkerFlushRequest {
  type: "flush"
  id: number
}

export interface PersistWorkerCloseRequest {
  type: "close"
}

export type PersistWorkerRequest =
  | PersistWorkerSaveRequest
  | PersistWorkerFlushRequest
  | PersistWorkerCloseRequest

export interface PersistWorkerRevisionSummary {
  id: number
  doc_path: string
  message: string
  author: string
  created_at: number
  bytes: number
  lines: number
}

export interface PersistWorkerErrorPayload {
  kind: "revision-quota" | "sqlite" | "generic"
  message: string
  errcode?: number
  errstr?: string
}

export type PersistWorkerSaveResponse =
  | {
      type: "save-result"
      id: number
      status: "ok"
      revision: PersistWorkerRevisionSummary | null
      revisionQuotaExceeded: boolean
      contentHash?: string
    }
  | {
      type: "save-result"
      id: number
      status: "fenced"
    }
  | {
      type: "save-result"
      id: number
      status: "error"
      error: PersistWorkerErrorPayload
    }

export interface PersistWorkerFlushedResponse {
  type: "flushed"
  id: number
}

export type PersistWorkerResponse =
  | PersistWorkerSaveResponse
  | PersistWorkerFlushedResponse

interface LatestRevisionMetaRow {
  id: number
  doc_path: string
  content_hash: string
  message: string
  author: string
  created_at: number
  bytes: number
  lines: number
}

class WorkerRevisionQuotaError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "RevisionQuotaError"
  }
}

function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex")
}

function countLines(content: string): number {
  let lines = 1
  for (let i = 0; i < content.length; i++) {
    if (content.charCodeAt(i) === 10) lines++
  }
  return lines
}

function computeRevisionEntryBytes(input: {
  docPath: string
  message: string
  author: string
  content: string
}): number {
  return (
    Buffer.byteLength(input.content, "utf8") +
    Buffer.byteLength(input.message, "utf8") +
    Buffer.byteLength(input.author, "utf8") +
    Buffer.byteLength(input.docPath, "utf8")
  )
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

function serializeWorkerError(err: unknown): PersistWorkerErrorPayload {
  if (err instanceof WorkerRevisionQuotaError) {
    return {
      kind: "revision-quota",
      message: err.message,
    }
  }
  if (err && typeof err === "object") {
    const e = err as {
      errcode?: unknown
      errstr?: unknown
      message?: unknown
    }
    const message =
      typeof e.message === "string" ? e.message : String(err)
    if (typeof e.errcode === "number" || typeof e.errstr === "string") {
      return {
        kind: "sqlite",
        message,
        ...(typeof e.errcode === "number" ? { errcode: e.errcode } : {}),
        ...(typeof e.errstr === "string" ? { errstr: e.errstr } : {}),
      }
    }
    return {
      kind: "generic",
      message,
    }
  }
  return {
    kind: "generic",
    message: String(err),
  }
}

if (!isMainThread && parentPort) {
  const port = parentPort
  const initData = workerData as PersistWorkerInitData
  const controlView = new Int32Array(initData.controlBuffer)
  const sqliteSynchronous =
    initData.sqliteSynchronous === "FULL" ? "FULL" : "NORMAL"
  const maxRevisionsPerDoc = Math.max(
    1,
    Math.floor(initData.maxRevisionsPerDoc)
  )
  const maxTotalRevisions = Math.max(
    1,
    Math.floor(initData.maxTotalRevisions)
  )
  const defaultMaxRevisionTotalBytes = Math.max(
    1,
    Math.floor(initData.maxRevisionTotalBytes)
  )

  const isShutdownRequested = (): boolean =>
    Atomics.load(controlView, PERSIST_CONTROL_SHUTDOWN_IDX) !== 0

  let db: DatabaseSync | null = null
  const stmtCache = new Map<string, StatementSync>()
  const queue: Array<PersistWorkerSaveRequest | PersistWorkerFlushRequest> = []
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

  const closeDbAndNotify = (): void => {
    cancelPendingYield()
    stmtCache.clear()
    if (db) {
      try {
        db.close()
      } catch {
        // Ignore close errors during worker shutdown.
      }
      db = null
    }
    Atomics.store(controlView, PERSIST_CONTROL_BUSY_IDX, 0)
    Atomics.notify(controlView, PERSIST_CONTROL_BUSY_IDX)
    Atomics.store(controlView, PERSIST_CONTROL_DB_OPEN_IDX, 0)
    Atomics.notify(controlView, PERSIST_CONTROL_DB_OPEN_IDX)
  }

  const stmt = (sql: string): StatementSync => {
    let cached = stmtCache.get(sql)
    if (!cached) {
      cached = db!.prepare(sql)
      stmtCache.set(sql, cached)
    }
    return cached
  }

  const isFenced = (cancelGen: number): boolean =>
    isShutdownRequested() ||
    Atomics.load(controlView, PERSIST_CONTROL_CANCEL_GEN_IDX) !== cancelGen

  let diskHashTableReady = false
  const runSaveTransaction = (
    msg: PersistWorkerSaveRequest,
    revHash: string | null,
    contentBytes: number,
    mtimeMs: number,
    diskHash: string | undefined
  ): {
    revision: PersistWorkerRevisionSummary | null
    revisionQuotaExceeded: boolean
  } => {
    const conn = db!
    let revision: PersistWorkerRevisionSummary | null = null
    let revisionQuotaExceeded = false

    if (diskHash !== undefined && !diskHashTableReady) {
      // Lazy and outside the transaction: reopening a v1 database runs no DDL.
      conn.exec(
        `CREATE TABLE IF NOT EXISTS document_disk_hash (path TEXT PRIMARY KEY, hash TEXT NOT NULL)`
      )
      diskHashTableReady = true
    }
    conn.exec("BEGIN IMMEDIATE")
    try {
      if (diskHash !== undefined) {
        stmt(
          `INSERT INTO document_disk_hash (path, hash) VALUES (?, ?)
           ON CONFLICT(path) DO UPDATE SET hash = excluded.hash`
        ).run(msg.document.path, diskHash)
      }
      stmt(
        `INSERT INTO documents (path, title, kind, frontmatter_json, updated_at, last_author)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET
           title = excluded.title,
           kind = excluded.kind,
           frontmatter_json = excluded.frontmatter_json,
           updated_at = excluded.updated_at,
           last_author = COALESCE(excluded.last_author, documents.last_author)`
      ).run(
        msg.document.path,
        msg.document.title,
        msg.document.kind,
        msg.document.frontmatterJson,
        msg.now,
        msg.document.author ?? null
      )

      stmt(
        `INSERT INTO document_search_content (path, mtime_ms, content, content_bytes, content_version)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET
           mtime_ms = excluded.mtime_ms,
           content = excluded.content,
           content_bytes = excluded.content_bytes,
           content_version = excluded.content_version`
      ).run(
        msg.document.path,
        mtimeMs,
        msg.content,
        contentBytes,
        msg.contentVersion
      )

      if (msg.revision) {
        const rev = msg.revision
        const isolateQuota = rev.isolateQuotaError !== false
        const revContent = rev.content ?? msg.content
        const hash = revHash!
        const bytes = computeRevisionEntryBytes({
          docPath: msg.document.path,
          message: rev.message,
          author: rev.author,
          content: revContent,
        })
        const lines = countLines(revContent)
        const byteQuota =
          rev.maxRevisionTotalBytes !== undefined &&
          rev.maxRevisionTotalBytes > 0
            ? Math.floor(rev.maxRevisionTotalBytes)
            : defaultMaxRevisionTotalBytes

        const createRevisionBody = (): PersistWorkerRevisionSummary | null => {
          if (bytes > byteQuota) {
            throw new WorkerRevisionQuotaError(
              `Revision size (${bytes} bytes) exceeds revision storage quota (${byteQuota} bytes)`
            )
          }

          const latest = stmt(
            `SELECT id, doc_path, content_hash, message, author, created_at, bytes, lines
             FROM revisions
             WHERE doc_path = ?
             ORDER BY id DESC
             LIMIT 1`
          ).get(msg.document.path) as LatestRevisionMetaRow | undefined

          if (latest && latest.content_hash === hash) {
            if (latest.message === rev.message) {
              return {
                id: Number(latest.id),
                doc_path: latest.doc_path,
                message: latest.message,
                author: latest.author,
                created_at: Number(latest.created_at),
                bytes: Number(latest.bytes),
                lines: Number(latest.lines),
              }
            }
            if (!rev.force) {
              return null
            }
          }

          const totalRow = stmt(
            `SELECT COALESCE(SUM(bytes), 0) AS total_bytes
             FROM revisions INDEXED BY idx_revisions_fifo_bytes`
          ).get() as { total_bytes: number } | undefined
          let totalBytes = Number(totalRow?.total_bytes ?? 0)

          if (totalBytes + bytes > byteQuota) {
            const oldestIter = stmt(
              `SELECT id, bytes FROM revisions INDEXED BY idx_revisions_fifo_bytes
               ORDER BY created_at ASC, id ASC`
            ).iterate() as IterableIterator<{ id: number; bytes: number }>
            const idsToDelete: number[] = []
            try {
              for (const oldRow of oldestIter) {
                idsToDelete.push(Number(oldRow.id))
                totalBytes -= Number(oldRow.bytes)
                if (totalBytes + bytes <= byteQuota) break
              }
            } finally {
              oldestIter.return?.()
            }
            const delById = stmt(`DELETE FROM revisions WHERE id = ?`)
            for (const oldId of idsToDelete) {
              delById.run(oldId)
            }
          }

          const res = stmt(
            `INSERT INTO revisions (doc_path, message, author, content, content_hash, created_at, bytes, lines)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            msg.document.path,
            rev.message,
            rev.author,
            revContent,
            hash,
            msg.now,
            bytes,
            lines
          )

          const insertedId = Number(res.lastInsertRowid)

          const perDocCutoff = stmt(
            `SELECT id FROM revisions WHERE doc_path = ? ORDER BY id DESC LIMIT 1 OFFSET ?`
          ).get(msg.document.path, maxRevisionsPerDoc - 1) as
            | { id: number }
            | undefined
          if (perDocCutoff) {
            stmt(`DELETE FROM revisions WHERE doc_path = ? AND id < ?`).run(
              msg.document.path,
              perDocCutoff.id
            )
          }

          const totalCutoff = stmt(
            `SELECT id FROM revisions ORDER BY id DESC LIMIT 1 OFFSET ?`
          ).get(maxTotalRevisions - 1) as { id: number } | undefined
          if (totalCutoff) {
            stmt(`DELETE FROM revisions WHERE id < ?`).run(totalCutoff.id)
          }

          return {
            id: insertedId,
            doc_path: msg.document.path,
            message: rev.message,
            author: rev.author,
            created_at: msg.now,
            bytes,
            lines,
          }
        }

        if (isolateQuota) {
          conn.exec("SAVEPOINT persist_doc_save_revision")
          try {
            revision = createRevisionBody()
            conn.exec("RELEASE SAVEPOINT persist_doc_save_revision")
          } catch (err) {
            if (err instanceof WorkerRevisionQuotaError) {
              conn.exec("ROLLBACK TO SAVEPOINT persist_doc_save_revision")
              conn.exec("RELEASE SAVEPOINT persist_doc_save_revision")
              revisionQuotaExceeded = true
            } else {
              throw err
            }
          }
        } else {
          revision = createRevisionBody()
        }
      }

      conn.exec("COMMIT")
    } catch (err) {
      try {
        conn.exec("ROLLBACK")
      } catch {
        // Transaction may already be rolled back by SQLite.
      }
      throw err
    }

    return { revision, revisionQuotaExceeded }
  }

  const executeSaveRequest = async (
    msg: PersistWorkerSaveRequest
  ): Promise<void> => {
    if (!db || isFenced(msg.cancelGen)) {
      port.postMessage({
        type: "save-result",
        id: msg.id,
        status: "fenced",
      } satisfies PersistWorkerSaveResponse)
      return
    }

    // Compute content hashes off-thread and outside the SQLite write lock so
    // the transaction hold time stays minimal.
    let revHash: string | null = null
    let docContentHash: string | undefined
    let recordedDiskHash: string | undefined
    if (msg.recordDiskHash) {
      recordedDiskHash = msg.diskHash ?? sha256Hex(msg.content)
    }
    if (msg.revision) {
      const revContent = msg.revision.content ?? msg.content
      revHash = msg.revision.contentHash ?? sha256Hex(revContent)
      if (msg.returnContentHash) {
        docContentHash =
          revContent === msg.content ? revHash : sha256Hex(msg.content)
      }
    } else if (msg.returnContentHash) {
      docContentHash = sha256Hex(msg.content)
    }

    const contentBytes = Buffer.byteLength(msg.content, "utf8")
    const mtimeMs = Math.trunc(msg.mtimeMs)

    let busyRetries = 0
    while (true) {
      if (!db || isFenced(msg.cancelGen)) {
        port.postMessage({
          type: "save-result",
          id: msg.id,
          status: "fenced",
        } satisfies PersistWorkerSaveResponse)
        return
      }

      let outcome:
        | {
            kind: "ok"
            revision: PersistWorkerRevisionSummary | null
            revisionQuotaExceeded: boolean
          }
        | { kind: "fenced" }
        | { kind: "busy" }
        | { kind: "error"; error: PersistWorkerErrorPayload }

      // Dekker busy guard: publish BUSY=1 before checking CANCEL_GEN/SHUTDOWN
      // so pauseAndFencePersistWorkerSync() and close() serialize cleanly.
      Atomics.store(controlView, PERSIST_CONTROL_BUSY_IDX, 1)
      try {
        if (!db || isFenced(msg.cancelGen)) {
          outcome = { kind: "fenced" }
        } else {
          try {
            const res = runSaveTransaction(
              msg,
              revHash,
              contentBytes,
              mtimeMs,
              recordedDiskHash
            )
            outcome = {
              kind: "ok",
              revision: res.revision,
              revisionQuotaExceeded: res.revisionQuotaExceeded,
            }
          } catch (err) {
            if (isSqliteBusyError(err) && busyRetries < MAX_BUSY_RETRIES) {
              outcome = { kind: "busy" }
            } else {
              outcome = {
                kind: "error",
                error: serializeWorkerError(err),
              }
            }
          }
        }
      } finally {
        Atomics.store(controlView, PERSIST_CONTROL_BUSY_IDX, 0)
        Atomics.notify(controlView, PERSIST_CONTROL_BUSY_IDX)
      }

      if (outcome.kind === "busy") {
        busyRetries++
        await yieldDelay(Math.min(50, 5 * busyRetries))
        continue
      }

      if (outcome.kind === "fenced") {
        port.postMessage({
          type: "save-result",
          id: msg.id,
          status: "fenced",
        } satisfies PersistWorkerSaveResponse)
        return
      }

      if (outcome.kind === "error") {
        port.postMessage({
          type: "save-result",
          id: msg.id,
          status: "error",
          error: outcome.error,
        } satisfies PersistWorkerSaveResponse)
        return
      }

      port.postMessage({
        type: "save-result",
        id: msg.id,
        status: "ok",
        revision: outcome.revision,
        revisionQuotaExceeded: outcome.revisionQuotaExceeded,
        ...(docContentHash !== undefined ? { contentHash: docContentHash } : {}),
      } satisfies PersistWorkerSaveResponse)
      return
    }
  }

  const processLoop = async (): Promise<void> => {
    if (processing) return
    processing = true
    try {
      while (!isShutdownRequested() && db && queue.length > 0) {
        const next = queue.shift()!
        if (next.type === "flush") {
          port.postMessage({
            type: "flushed",
            id: next.id,
          } satisfies PersistWorkerFlushedResponse)
          continue
        }
        await executeSaveRequest(next)
      }
      if (isShutdownRequested()) {
        closeDbAndNotify()
        port.close()
      }
    } finally {
      processing = false
      if (!isShutdownRequested() && db && queue.length > 0) {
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
  Atomics.store(controlView, PERSIST_CONTROL_DB_OPEN_IDX, 1)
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
      port.on("message", (msg: PersistWorkerRequest) => {
        if (msg.type === "close") {
          queue.length = 0
          closeDbAndNotify()
          port.close()
          return
        }
        if (isShutdownRequested() || !db) {
          queue.length = 0
          closeDbAndNotify()
          port.close()
          return
        }
        queue.push(msg)
        scheduleProcessLoop()
      })
    }
  }
}
