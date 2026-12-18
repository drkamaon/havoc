import { DatabaseSync, type StatementSync } from "node:sqlite"
import { isMainThread, parentPort, workerData } from "node:worker_threads"

export const CONTROL_SHUTDOWN_IDX = 0
export const CONTROL_DB_OPEN_IDX = 1
export const CONTROL_BUFFER_BYTES = 8
export const DEFAULT_FTS_BATCH_SIZE = 64

const CJK_KANA_HANGUL_CHAR_RE =
  /^[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af\uff66-\uff9f]$/

export type SqlFilterMode = "exact" | "ascii-lower" | "js-unicode-lower"

export interface SearchScanPageRow {
  rowid: number
  path: string
  content_bytes: number
  matched_content: string | null
}

export interface FtsCandidateRow {
  doc_rowid: number
  path: string
}

export interface FtsCleanBodyRow {
  doc_rowid: number
  byte_len: number
  matched_content: string | null
}

export interface FtsDirtyBodyRow {
  path: string
  byte_len: number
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

export interface SearchWorkerFtsRequest {
  type: "fts-search"
  id: number
  ftsQuery: string
  trimmed: string
  dirtyPaths: string[]
  caseSensitive: boolean
  sqlFilterMode: SqlFilterMode
  limit: number
  maxScanBytes: number
  batchSize: number
  cancelBuffer: SharedArrayBuffer
}

export interface SearchWorkerCloseRequest {
  type: "close"
}

export type SearchWorkerRequest =
  | SearchWorkerScanRequest
  | SearchWorkerFtsRequest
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
  ftsCandidateCount?: number
}

export interface SearchWorkerScanError {
  type: "error"
  id: number
  message: string
  code?: "FTS_ERROR" | "WORKER_ERROR"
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

export function getFtsCandidatesSql(
  hasPending: boolean,
  hasAfterPath: boolean
): string {
  const whereParts: string[] = []
  if (hasAfterPath) {
    whereParts.push("c.path > ?")
  }
  if (hasPending) {
    whereParts.push("c.path NOT IN (SELECT value FROM json_each(?))")
  }
  const whereClause =
    whereParts.length > 0 ? `WHERE ${whereParts.join("\n  AND ")}\n` : ""
  return `
    SELECT c.rowid AS doc_rowid, c.path
    FROM (
      SELECT DISTINCT fc.doc_rowid AS doc_rowid
      FROM document_search_fts
      JOIN document_search_fts_chunks fc ON fc.fts_rowid = document_search_fts.rowid
      WHERE document_search_fts MATCH ?
    ) matched
    JOIN document_search_content c ON c.rowid = matched.doc_rowid
    ${whereClause}ORDER BY c.path ASC
    LIMIT ?
  `
}

export function getFtsCleanBodiesBatchSql(caseSensitive: boolean): string {
  if (caseSensitive) {
    return `
      SELECT
        rowid AS doc_rowid,
        content_bytes AS byte_len,
        CASE WHEN content_bytes <= ? AND INSTR(content, ?) > 0 THEN content ELSE NULL END AS matched_content
      FROM document_search_content
      WHERE rowid IN (SELECT value FROM json_each(?))
    `
  }
  return `
    SELECT
      rowid AS doc_rowid,
      content_bytes AS byte_len,
      CASE WHEN content_bytes <= ? THEN content ELSE NULL END AS matched_content
    FROM document_search_content
    WHERE rowid IN (SELECT value FROM json_each(?))
  `
}

export function getFtsDirtyBodiesBatchSql(
  sqlFilterMode: SqlFilterMode
): string {
  if (sqlFilterMode === "exact") {
    return `
      SELECT
        path,
        content_bytes AS byte_len,
        CASE WHEN content_bytes <= ? AND INSTR(content, ?) > 0 THEN content ELSE NULL END AS matched_content
      FROM document_search_content
      WHERE path IN (SELECT value FROM json_each(?))
      ORDER BY path ASC
    `
  }
  if (sqlFilterMode === "ascii-lower") {
    return `
      SELECT
        path,
        content_bytes AS byte_len,
        CASE WHEN content_bytes <= ? AND INSTR(LOWER(content), LOWER(?)) > 0 THEN content ELSE NULL END AS matched_content
      FROM document_search_content
      WHERE path IN (SELECT value FROM json_each(?))
      ORDER BY path ASC
    `
  }
  return `
    SELECT
      path,
      content_bytes AS byte_len,
      CASE WHEN content_bytes <= ? THEN content ELSE NULL END AS matched_content
    FROM document_search_content
    WHERE path IN (SELECT value FROM json_each(?))
    ORDER BY path ASC
  `
}

export function fetchFtsCandidatesPage(
  getStmt: (sql: string) => StatementSync,
  ftsQuery: string,
  pendingJson: string | null,
  afterPath: string | null,
  limit: number
): FtsCandidateRow[] {
  const hasPending = pendingJson !== null
  const hasAfterPath = afterPath !== null
  const stmt = getStmt(getFtsCandidatesSql(hasPending, hasAfterPath))
  if (hasAfterPath && hasPending) {
    return stmt.all(
      ftsQuery,
      afterPath,
      pendingJson,
      limit
    ) as unknown as FtsCandidateRow[]
  }
  if (hasAfterPath) {
    return stmt.all(ftsQuery, afterPath, limit) as unknown as FtsCandidateRow[]
  }
  if (hasPending) {
    return stmt.all(ftsQuery, pendingJson, limit) as unknown as FtsCandidateRow[]
  }
  return stmt.all(ftsQuery, limit) as unknown as FtsCandidateRow[]
}

export function fetchCleanBodiesBatch(
  getStmt: (sql: string) => StatementSync,
  caseSensitive: boolean,
  trimmed: string,
  remainingBudget: number,
  rowids: readonly number[]
): FtsCleanBodyRow[] {
  if (rowids.length === 0) return []
  const rowidsJson = JSON.stringify(rowids)
  const stmt = getStmt(getFtsCleanBodiesBatchSql(caseSensitive))
  if (caseSensitive) {
    return stmt.all(
      remainingBudget,
      trimmed,
      rowidsJson
    ) as unknown as FtsCleanBodyRow[]
  }
  return stmt.all(remainingBudget, rowidsJson) as unknown as FtsCleanBodyRow[]
}

export function fetchDirtyBodiesBatch(
  getStmt: (sql: string) => StatementSync,
  sqlFilterMode: SqlFilterMode,
  trimmed: string,
  remainingBudget: number,
  paths: readonly string[]
): FtsDirtyBodyRow[] {
  if (paths.length === 0) return []
  const pathsJson = JSON.stringify(paths)
  const stmt = getStmt(getFtsDirtyBodiesBatchSql(sqlFilterMode))
  if (sqlFilterMode === "js-unicode-lower") {
    return stmt.all(remainingBudget, pathsJson) as unknown as FtsDirtyBodyRow[]
  }
  return stmt.all(
    remainingBudget,
    trimmed,
    pathsJson
  ) as unknown as FtsDirtyBodyRow[]
}

const SQLITE_BUSY_LOCKED_RE = /database is locked|SQLITE_BUSY|SQLITE_LOCKED/i

class WorkerFtsQueryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "WorkerFtsQueryError"
  }
}

function executeWorkerFtsSearch(
  db: DatabaseSync,
  stmtCache: Map<string, StatementSync>,
  controlView: Int32Array,
  req: SearchWorkerFtsRequest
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

  const safeLimit = Math.max(1, Math.floor(req.limit))
  const maxScanBytes = Math.max(1, Math.floor(req.maxScanBytes))
  const batchSize = Math.max(1, Math.floor(req.batchSize))
  const dirtyPaths = req.dirtyPaths
  const dirtyPathSet = dirtyPaths.length > 0 ? new Set(dirtyPaths) : null
  const pendingJson = dirtyPaths.length > 0 ? JSON.stringify(dirtyPaths) : null
  const needleCmp = req.caseSensitive ? req.trimmed : req.trimmed.toLowerCase()
  const matchesContent = (content: string): boolean =>
    req.caseSensitive
      ? content.includes(needleCmp)
      : content.toLowerCase().includes(needleCmp)

  const rows: SearchWorkerRow[] = []
  let scannedBytes = 0
  let scannedRows = 0
  let pageQueries = 0
  let ftsCandidateCount = 0
  let budgetExhausted = false
  let aborted = false
  const seenPaths = new Set<string>()

  let ftsPage: FtsCandidateRow[] = []
  let ftsPageIdx = 0
  let ftsAfterPath: string | null = null
  let ftsExhausted = false
  const cleanBodyMap = new Map<number, FtsCleanBodyRow>()
  let cleanFetchedEnd = 0

  let dirtyIdx = 0
  const dirtyBodyMap = new Map<string, FtsDirtyBodyRow>()
  let dirtyFetchedEnd = 0

  const loadNextFtsPage = (): void => {
    if (isCancelled()) {
      aborted = true
      return
    }
    const pageLimit = req.caseSensitive ? batchSize : safeLimit
    pageQueries++
    let page: FtsCandidateRow[]
    try {
      page = fetchFtsCandidatesPage(
        getStmt,
        req.ftsQuery,
        pendingJson,
        req.caseSensitive ? ftsAfterPath : null,
        pageLimit
      )
    } catch (err) {
      if (isCancelled()) {
        aborted = true
        return
      }
      const message = err instanceof Error ? err.message : String(err)
      if (ftsCandidateCount === 0 && !SQLITE_BUSY_LOCKED_RE.test(message)) {
        throw new WorkerFtsQueryError(message)
      }
      throw err
    }

    ftsCandidateCount += page.length
    ftsPage = page
    ftsPageIdx = 0
    cleanFetchedEnd = 0
    cleanBodyMap.clear()
    if (!req.caseSensitive) {
      ftsExhausted = true
    } else {
      if (page.length > 0) {
        ftsAfterPath = page[page.length - 1]!.path
      }
      if (page.length < pageLimit) {
        ftsExhausted = true
      }
    }
  }

  const nextCleanCandidate = (): FtsCandidateRow | null => {
    for (;;) {
      while (ftsPageIdx < ftsPage.length) {
        const candidate = ftsPage[ftsPageIdx]!
        if (
          dirtyPathSet?.has(candidate.path) ||
          seenPaths.has(candidate.path)
        ) {
          ftsPageIdx++
          continue
        }
        return candidate
      }
      if (ftsExhausted) return null
      loadNextFtsPage()
      if (aborted) return null
    }
  }

  const ensureCleanBodyBatch = (): void => {
    if (ftsPageIdx < cleanFetchedEnd) return
    if (isCancelled()) {
      aborted = true
      return
    }
    const remainingNeeded = req.caseSensitive
      ? batchSize
      : Math.max(1, Math.min(batchSize, safeLimit - rows.length))
    const batchEnd = Math.min(ftsPage.length, ftsPageIdx + remainingNeeded)
    const rowids: number[] = []
    for (let i = ftsPageIdx; i < batchEnd; i++) {
      const candidate = ftsPage[i]!
      if (!dirtyPathSet?.has(candidate.path) && !seenPaths.has(candidate.path)) {
        rowids.push(Number(candidate.doc_rowid))
      }
    }
    cleanBodyMap.clear()
    cleanFetchedEnd = batchEnd
    if (rowids.length === 0) return
    const remainingBudget = Math.max(0, maxScanBytes - scannedBytes)
    pageQueries++
    const fetched = fetchCleanBodiesBatch(
      getStmt,
      req.caseSensitive,
      req.trimmed,
      remainingBudget,
      rowids
    )
    for (const body of fetched) {
      cleanBodyMap.set(Number(body.doc_rowid), body)
    }
  }

  const ensureDirtyBodyBatch = (): void => {
    if (dirtyIdx < dirtyFetchedEnd) return
    if (isCancelled()) {
      aborted = true
      return
    }
    const batchEnd = Math.min(dirtyPaths.length, dirtyIdx + batchSize)
    const slice: string[] = []
    for (let i = dirtyIdx; i < batchEnd; i++) {
      const p = dirtyPaths[i]!
      if (!seenPaths.has(p)) {
        slice.push(p)
      }
    }
    dirtyBodyMap.clear()
    dirtyFetchedEnd = batchEnd
    if (slice.length === 0) return
    const remainingBudget = Math.max(0, maxScanBytes - scannedBytes)
    pageQueries++
    const fetched = fetchDirtyBodiesBatch(
      getStmt,
      req.sqlFilterMode,
      req.trimmed,
      remainingBudget,
      slice
    )
    for (const body of fetched) {
      dirtyBodyMap.set(body.path, body)
    }
  }

  while (!budgetExhausted && !aborted && rows.length < safeLimit) {
    if (isCancelled()) {
      aborted = true
      break
    }

    while (dirtyIdx < dirtyPaths.length && seenPaths.has(dirtyPaths[dirtyIdx]!)) {
      dirtyIdx++
    }

    const headFts = nextCleanCandidate()
    if (aborted) break
    const headDirtyPath =
      dirtyIdx < dirtyPaths.length ? dirtyPaths[dirtyIdx]! : null

    if (!headFts && headDirtyPath === null) break

    if (headFts && (headDirtyPath === null || headFts.path <= headDirtyPath)) {
      ensureCleanBodyBatch()
      if (aborted) break
      ftsPageIdx++
      const body = cleanBodyMap.get(Number(headFts.doc_rowid))
      scannedRows++
      if (body) {
        const rowBytes = Number(body.byte_len)
        if (scannedBytes + rowBytes > maxScanBytes) {
          budgetExhausted = true
          break
        }
        scannedBytes += rowBytes
        if (body.matched_content !== null) {
          seenPaths.add(headFts.path)
          rows.push({ path: headFts.path, content: body.matched_content })
        }
      }
    } else if (headDirtyPath !== null) {
      ensureDirtyBodyBatch()
      if (aborted) break
      dirtyIdx++
      const body = dirtyBodyMap.get(headDirtyPath)
      scannedRows++
      if (body) {
        const rowBytes = Number(body.byte_len)
        if (scannedBytes + rowBytes > maxScanBytes) {
          budgetExhausted = true
          break
        }
        scannedBytes += rowBytes
        if (
          body.matched_content !== null &&
          (req.sqlFilterMode !== "js-unicode-lower" ||
            matchesContent(body.matched_content))
        ) {
          seenPaths.add(headDirtyPath)
          rows.push({ path: headDirtyPath, content: body.matched_content })
        }
      }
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
    ftsCandidateCount,
  }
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
          const result =
            msg.type === "fts-search"
              ? executeWorkerFtsSearch(db, stmtCache, controlView, msg)
              : executeWorkerScan(db, stmtCache, controlView, msg)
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
            code:
              err instanceof WorkerFtsQueryError ? "FTS_ERROR" : "WORKER_ERROR",
          }
          port.postMessage(errMsg)
        }
      })
    }
  }
}
