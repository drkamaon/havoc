import { DatabaseSync, type StatementSync } from "node:sqlite"
import { isMainThread, parentPort, workerData } from "node:worker_threads"

export const CONTROL_SHUTDOWN_IDX = 0
export const CONTROL_DB_OPEN_IDX = 1
export const CONTROL_BUFFER_BYTES = 8

const CJK_KANA_HANGUL_CHAR_RE =
  /^[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af\uff66-\uff9f]$/

export type SqlFilterMode = "exact" | "ascii-lower" | "js-unicode-lower"

export interface SearchScanPageRow {
  rowid: number
  path: string
  content_bytes: number
  matched_content: string | null
}

export interface SearchWorkerInitData {
  dbPath: string
  controlBuffer: SharedArrayBuffer
}

export interface SearchWorkerScanRequest {
  type: "scan"
  id: number
  trimmed: string
  caseSensitive: boolean
  sqlFilterMode: SqlFilterMode
  limit: number
  maxScanBytes: number
  pageSize: number
  cancelBuffer: SharedArrayBuffer
}

export interface SearchWorkerCloseRequest {
  type: "close"
}

export type SearchWorkerRequest =
  | SearchWorkerScanRequest
  | SearchWorkerCloseRequest

export interface SearchWorkerRow {
  path: string
  content: string
}

export interface SearchWorkerScanResult {
  type: "result"
  id: number
  rows: SearchWorkerRow[]
  scannedBytes: number
  budgetExhausted: boolean
  aborted: boolean
  scannedRows: number
  pageQueries: number
}

export interface SearchWorkerScanError {
  type: "error"
  id: number
  message: string
}

export type SearchWorkerResponse =
  | SearchWorkerScanResult
  | SearchWorkerScanError

export function classifySqlFilterMode(
  trimmed: string,
  caseSensitive: boolean
): SqlFilterMode {
  if (caseSensitive) return "exact"
  let hasAsciiLetter = false
  for (const ch of trimmed) {
    const code = ch.codePointAt(0)!
    if (code <= 0x7f) {
      if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) {
        hasAsciiLetter = true
      }
      continue
    }
    // Non-ASCII characters are safe for SQLite's exact/ASCII-LOWER filtering
    // only when they are caseless CJK/Kana/Hangul characters (no Unicode case
    // folding can produce or alter them).
    if (!CJK_KANA_HANGUL_CHAR_RE.test(ch)) {
      return "js-unicode-lower"
    }
  }
  return hasAsciiLetter ? "ascii-lower" : "exact"
}

export function getSearchScanPageSql(
  sqlFilterMode: SqlFilterMode,
  hasAfterPath: boolean
): string {
  const whereClause = hasAfterPath ? "WHERE path > ?\n" : ""
  if (sqlFilterMode === "exact") {
    return `
      SELECT
        rowid,
        path,
        content_bytes,
        CASE WHEN content_bytes <= ? AND INSTR(content, ?) > 0 THEN content ELSE NULL END AS matched_content
      FROM document_search_content
      ${whereClause}ORDER BY path ASC
      LIMIT ?
    `
  }
  if (sqlFilterMode === "ascii-lower") {
    return `
      SELECT
        rowid,
        path,
        content_bytes,
        CASE WHEN content_bytes <= ? AND INSTR(LOWER(content), LOWER(?)) > 0 THEN content ELSE NULL END AS matched_content
      FROM document_search_content
      ${whereClause}ORDER BY path ASC
      LIMIT ?
    `
  }
  return `
    SELECT
      rowid,
      path,
      content_bytes,
      CASE WHEN content_bytes <= ? THEN content ELSE NULL END AS matched_content
    FROM document_search_content
    ${whereClause}ORDER BY path ASC
    LIMIT ?
  `
}

function executeWorkerScan(
  db: DatabaseSync,
  stmtCache: Map<string, StatementSync>,
  controlView: Int32Array,
  req: SearchWorkerScanRequest
): SearchWorkerScanResult {
  const cancelView = new Int32Array(req.cancelBuffer)
  const isCancelled = (): boolean =>
    Atomics.load(controlView, CONTROL_SHUTDOWN_IDX) !== 0 ||
    Atomics.load(cancelView, 0) !== 0

  const getStmt = (sql: string): StatementSync => {
    let cached = stmtCache.get(sql)
    if (!cached) {
      cached = db.prepare(sql)
      stmtCache.set(sql, cached)
    }
    return cached
  }

  const rows: SearchWorkerRow[] = []
  let scannedBytes = 0
  let scannedRows = 0
  let pageQueries = 0
  let budgetExhausted = false
  let aborted = false
  let lastPath: string | null = null
  const needleCmp = req.caseSensitive ? req.trimmed : req.trimmed.toLowerCase()

  while (!budgetExhausted && !aborted && rows.length < req.limit) {
    if (isCancelled()) {
      aborted = true
      break
    }

    const remainingBudget = Math.max(0, req.maxScanBytes - scannedBytes)
    const sql = getSearchScanPageSql(req.sqlFilterMode, lastPath !== null)
    const stmt = getStmt(sql)
    pageQueries++

    const iter = (
      req.sqlFilterMode === "js-unicode-lower"
        ? lastPath === null
          ? stmt.iterate(remainingBudget, req.pageSize)
          : stmt.iterate(remainingBudget, lastPath, req.pageSize)
        : lastPath === null
          ? stmt.iterate(remainingBudget, req.trimmed, req.pageSize)
          : stmt.iterate(remainingBudget, req.trimmed, lastPath, req.pageSize)
    ) as unknown as IterableIterator<SearchScanPageRow>

    let fetchedInPage = 0
    try {
      for (const row of iter) {
        if (isCancelled()) {
          aborted = true
          break
        }
        fetchedInPage++
        scannedRows++
        lastPath = row.path
        const rowBytes = Number(row.content_bytes)
        if (scannedBytes + rowBytes > req.maxScanBytes) {
          budgetExhausted = true
          break
        }
        scannedBytes += rowBytes
        if (
          row.matched_content !== null &&
          (req.sqlFilterMode !== "js-unicode-lower" ||
            row.matched_content.toLowerCase().includes(needleCmp))
        ) {
          rows.push({ path: row.path, content: row.matched_content })
          if (rows.length >= req.limit) {
            break
          }
        }
      }
    } finally {
      iter.return?.()
    }

    if (fetchedInPage < req.pageSize) {
      break
    }
  }

  return {
    type: "result",
    id: req.id,
    rows: aborted ? [] : rows,
    scannedBytes,
    budgetExhausted,
    aborted,
    scannedRows,
    pageQueries,
  }
}

if (!isMainThread && parentPort) {
  const port = parentPort
  const { dbPath, controlBuffer } = workerData as SearchWorkerInitData
  const controlView = new Int32Array(controlBuffer)

  let db: DatabaseSync | null = null
  const stmtCache = new Map<string, StatementSync>()

  const closeDbAndNotify = (): void => {
    stmtCache.clear()
    if (db) {
      try {
        db.close()
      } catch {
        // Best-effort close on shutdown.
      }
      db = null
    }
    Atomics.store(controlView, CONTROL_DB_OPEN_IDX, 0)
    Atomics.notify(controlView, CONTROL_DB_OPEN_IDX)
  }

  // Dekker handshake: mark DB_OPEN before checking SHUTDOWN so close() never races.
  Atomics.store(controlView, CONTROL_DB_OPEN_IDX, 1)
  if (Atomics.load(controlView, CONTROL_SHUTDOWN_IDX) !== 0) {
    closeDbAndNotify()
    port.close()
  } else {
    try {
      db = new DatabaseSync(dbPath, {
        readOnly: true,
        timeout: 5000,
      })
      db.exec("PRAGMA query_only = ON;")
      db.exec("PRAGMA busy_timeout = 5000;")
    } catch (err) {
      closeDbAndNotify()
      throw err
    }

    if (Atomics.load(controlView, CONTROL_SHUTDOWN_IDX) !== 0) {
      closeDbAndNotify()
      port.close()
    } else {
      port.on("message", (msg: SearchWorkerRequest) => {
        if (msg.type === "close") {
          closeDbAndNotify()
          port.close()
          return
        }
        if (Atomics.load(controlView, CONTROL_SHUTDOWN_IDX) !== 0 || !db) {
          closeDbAndNotify()
          port.close()
          return
        }
        try {
          const result = executeWorkerScan(db, stmtCache, controlView, msg)
          if (Atomics.load(controlView, CONTROL_SHUTDOWN_IDX) !== 0) {
            closeDbAndNotify()
            port.close()
            return
          }
          port.postMessage(result)
        } catch (err) {
          if (Atomics.load(controlView, CONTROL_SHUTDOWN_IDX) !== 0) {
            closeDbAndNotify()
            port.close()
            return
          }
          const errMsg: SearchWorkerScanError = {
            type: "error",
            id: msg.id,
            message: err instanceof Error ? err.message : String(err),
          }
          port.postMessage(errMsg)
        }
      })
    }
  }
}
