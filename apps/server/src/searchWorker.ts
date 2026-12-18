import path from "node:path"
import { DatabaseSync, type StatementSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { isMainThread, parentPort, workerData } from "node:worker_threads"
import type { SearchLineMatch, SearchMatchRow } from "./searchMatches.js"

export const CONTROL_SHUTDOWN_IDX = 0
export const CONTROL_DB_OPEN_IDX = 1
export const CONTROL_BUFFER_BYTES = 8
export const DEFAULT_FTS_BATCH_SIZE = 64
export const DEFAULT_STREAM_BATCH_ROWS = 4
export const DEFAULT_STREAM_BATCH_BYTES = 256 * 1024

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

export type SearchWorkerResponseMode = "content" | "matches"

export interface SearchWorkerScanRequest {
  type: "scan"
  id: number
  trimmed: string
  caseSensitive: boolean
  sqlFilterMode: SqlFilterMode
  limit: number
  maxScanBytes: number
  pageSize: number
  streamBatchRows?: number
  streamBatchBytes?: number
  responseMode?: SearchWorkerResponseMode
  maxResults?: number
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
  streamBatchRows?: number
  streamBatchBytes?: number
  responseMode?: SearchWorkerResponseMode
  maxResults?: number
  cancelBuffer: SharedArrayBuffer
}

export interface SearchWorkerNextRequest {
  type: "next"
  id: number
}

export interface SearchWorkerCancelRequest {
  type: "cancel"
  id: number
}

export interface SearchWorkerCloseRequest {
  type: "close"
}

export type SearchWorkerRequest =
  | SearchWorkerScanRequest
  | SearchWorkerFtsRequest
  | SearchWorkerNextRequest
  | SearchWorkerCancelRequest
  | SearchWorkerCloseRequest

export interface SearchWorkerRow {
  path: string
  content: string
}

export type SearchWorkerMatchRow = SearchMatchRow

export interface SearchWorkerBatchResult {
  type: "batch"
  id: number
  rows: SearchWorkerRow[]
  matches?: SearchWorkerMatchRow[]
  scannedBytes: number
  scannedRows: number
  pageQueries: number
  ftsCandidateCount?: number
}

export interface SearchWorkerDoneResult {
  type: "done"
  id: number
  rows: SearchWorkerRow[]
  matches?: SearchWorkerMatchRow[]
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
  | SearchWorkerBatchResult
  | SearchWorkerDoneResult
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

interface WorkerMatchHelpers {
  extractMatchesFromContent: (
    content: string,
    needle: string,
    caseSensitive: boolean,
    limit: number
  ) => SearchLineMatch[]
  estimateSearchMatchRowBytes: (row: SearchMatchRow) => number
  defaultMaxResults: number
}

interface WorkerStreamState {
  readonly id: number
  nextBatch: () => SearchWorkerBatchResult | SearchWorkerDoneResult
  cleanup: () => void
}

function createWorkerFtsSearchStream(
  db: DatabaseSync,
  stmtCache: Map<string, StatementSync>,
  controlView: Int32Array,
  req: SearchWorkerFtsRequest,
  matchHelpers: WorkerMatchHelpers
): WorkerStreamState {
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
  const streamBatchRows = Math.max(
    1,
    Math.floor(req.streamBatchRows ?? DEFAULT_STREAM_BATCH_ROWS)
  )
  const streamBatchBytes = Math.max(
    1,
    Math.floor(req.streamBatchBytes ?? DEFAULT_STREAM_BATCH_BYTES)
  )
  const isMatchMode = req.responseMode === "matches"
  let remainingMatches = isMatchMode
    ? Math.max(0, Math.floor(req.maxResults ?? matchHelpers.defaultMaxResults))
    : Infinity
  const hasCapacity = (): boolean =>
    totalEmitted < safeLimit && (!isMatchMode || remainingMatches > 0)

  const dirtyPaths = req.dirtyPaths
  const dirtyPathSet = dirtyPaths.length > 0 ? new Set(dirtyPaths) : null
  const pendingJson = dirtyPaths.length > 0 ? JSON.stringify(dirtyPaths) : null
  const needleCmp = req.caseSensitive ? req.trimmed : req.trimmed.toLowerCase()
  const matchesContent = (content: string): boolean =>
    req.caseSensitive
      ? content.includes(needleCmp)
      : content.toLowerCase().includes(needleCmp)

  let scannedBytes = 0
  let scannedRows = 0
  let pageQueries = 0
  let ftsCandidateCount = 0
  let totalEmitted = 0
  let budgetExhausted = false
  let aborted = false
  let finished = false
  const seenPaths = new Set<string>()

  let ftsPage: FtsCandidateRow[] = []
  let ftsPageIdx = 0
  let ftsAfterPath: string | null = null
  let ftsExhausted = false
  const cleanBodyMap = new Map<number, FtsCleanBodyRow>()
  let cleanFetchedEnd = 0
  let cleanBodyFetchCount = 0

  let dirtyIdx = 0
  const dirtyBodyMap = new Map<string, FtsDirtyBodyRow>()
  let dirtyFetchedEnd = 0
  let dirtyBodyFetchCount = 0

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
    // Cap the initial body fetch to streamBatchRows so early-saturating queries
    // do not read dozens of unused full document bodies from SQLite.
    const effectiveBatchSize =
      cleanBodyFetchCount === 0
        ? Math.min(batchSize, streamBatchRows)
        : batchSize
    const remainingCapacity = isMatchMode
      ? Math.min(safeLimit - totalEmitted, remainingMatches)
      : safeLimit - totalEmitted
    const remainingNeeded = req.caseSensitive
      ? effectiveBatchSize
      : Math.max(1, Math.min(effectiveBatchSize, remainingCapacity))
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
    cleanBodyFetchCount++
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
    const effectiveBatchSize =
      dirtyBodyFetchCount === 0 && ftsPage.length === 0
        ? Math.min(batchSize, streamBatchRows)
        : batchSize
    const batchEnd = Math.min(dirtyPaths.length, dirtyIdx + effectiveBatchSize)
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
    dirtyBodyFetchCount++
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

  const makeBatch = (
    rows: SearchWorkerRow[],
    matches: SearchWorkerMatchRow[]
  ): SearchWorkerBatchResult =>
    isMatchMode
      ? {
          type: "batch",
          id: req.id,
          rows: [],
          matches,
          scannedBytes,
          scannedRows,
          pageQueries,
          ftsCandidateCount,
        }
      : {
          type: "batch",
          id: req.id,
          rows,
          scannedBytes,
          scannedRows,
          pageQueries,
          ftsCandidateCount,
        }

  const makeDone = (
    rows: SearchWorkerRow[],
    matches: SearchWorkerMatchRow[]
  ): SearchWorkerDoneResult => {
    finished = true
    return isMatchMode
      ? {
          type: "done",
          id: req.id,
          rows: [],
          matches: aborted ? [] : matches,
          scannedBytes,
          budgetExhausted,
          aborted,
          scannedRows,
          pageQueries,
          ftsCandidateCount,
        }
      : {
          type: "done",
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

  const cleanup = (): void => {
    finished = true
    ftsPage = []
    cleanBodyMap.clear()
    dirtyBodyMap.clear()
    seenPaths.clear()
  }

  const nextBatch = (): SearchWorkerBatchResult | SearchWorkerDoneResult => {
    const batchRows: SearchWorkerRow[] = []
    const batchMatches: SearchWorkerMatchRow[] = []
    let batchBytes = 0

    if (finished || budgetExhausted || aborted || !hasCapacity()) {
      return makeDone(batchRows, batchMatches)
    }

    while (!budgetExhausted && !aborted && hasCapacity()) {
      if (isCancelled()) {
        aborted = true
        break
      }

      while (
        dirtyIdx < dirtyPaths.length &&
        seenPaths.has(dirtyPaths[dirtyIdx]!)
      ) {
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
        const docRowid = Number(headFts.doc_rowid)
        const body = cleanBodyMap.get(docRowid)
        if (body) {
          const rowBytes = Number(body.byte_len)
          if (scannedBytes + rowBytes > maxScanBytes) {
            scannedRows++
            budgetExhausted = true
            break
          }
          if (isMatchMode) {
            const extracted =
              body.matched_content !== null
                ? matchHelpers.extractMatchesFromContent(
                    body.matched_content,
                    req.trimmed,
                    req.caseSensitive,
                    remainingMatches
                  )
                : []
            if (extracted.length > 0) {
              const matchRow: SearchWorkerMatchRow = {
                path: headFts.path,
                matches: extracted,
              }
              const matchRowBytes =
                matchHelpers.estimateSearchMatchRowBytes(matchRow)
              if (
                batchMatches.length > 0 &&
                batchBytes + matchRowBytes > streamBatchBytes
              ) {
                return makeBatch(batchRows, batchMatches)
              }
              ftsPageIdx++
              scannedRows++
              scannedBytes += rowBytes
              cleanBodyMap.delete(docRowid)
              seenPaths.add(headFts.path)
              totalEmitted++
              remainingMatches -= extracted.length
              batchMatches.push(matchRow)
              batchBytes += matchRowBytes
            } else {
              ftsPageIdx++
              scannedRows++
              scannedBytes += rowBytes
              cleanBodyMap.delete(docRowid)
            }
          } else {
            if (
              body.matched_content !== null &&
              batchRows.length > 0 &&
              batchBytes + rowBytes > streamBatchBytes
            ) {
              return makeBatch(batchRows, batchMatches)
            }
            ftsPageIdx++
            scannedRows++
            scannedBytes += rowBytes
            cleanBodyMap.delete(docRowid)
            if (body.matched_content !== null) {
              seenPaths.add(headFts.path)
              totalEmitted++
              batchRows.push({
                path: headFts.path,
                content: body.matched_content,
              })
              batchBytes += rowBytes
            }
          }
        } else {
          ftsPageIdx++
          scannedRows++
        }
      } else if (headDirtyPath !== null) {
        ensureDirtyBodyBatch()
        if (aborted) break
        const body = dirtyBodyMap.get(headDirtyPath)
        if (body) {
          const rowBytes = Number(body.byte_len)
          if (scannedBytes + rowBytes > maxScanBytes) {
            scannedRows++
            budgetExhausted = true
            break
          }
          if (isMatchMode) {
            const extracted =
              body.matched_content !== null
                ? matchHelpers.extractMatchesFromContent(
                    body.matched_content,
                    req.trimmed,
                    req.caseSensitive,
                    remainingMatches
                  )
                : []
            if (extracted.length > 0) {
              const matchRow: SearchWorkerMatchRow = {
                path: headDirtyPath,
                matches: extracted,
              }
              const matchRowBytes =
                matchHelpers.estimateSearchMatchRowBytes(matchRow)
              if (
                batchMatches.length > 0 &&
                batchBytes + matchRowBytes > streamBatchBytes
              ) {
                return makeBatch(batchRows, batchMatches)
              }
              dirtyIdx++
              scannedRows++
              scannedBytes += rowBytes
              dirtyBodyMap.delete(headDirtyPath)
              seenPaths.add(headDirtyPath)
              totalEmitted++
              remainingMatches -= extracted.length
              batchMatches.push(matchRow)
              batchBytes += matchRowBytes
            } else {
              dirtyIdx++
              scannedRows++
              scannedBytes += rowBytes
              dirtyBodyMap.delete(headDirtyPath)
            }
          } else {
            const isMatch =
              body.matched_content !== null &&
              (req.sqlFilterMode !== "js-unicode-lower" ||
                matchesContent(body.matched_content))
            if (
              isMatch &&
              batchRows.length > 0 &&
              batchBytes + rowBytes > streamBatchBytes
            ) {
              return makeBatch(batchRows, batchMatches)
            }
            dirtyIdx++
            scannedRows++
            scannedBytes += rowBytes
            dirtyBodyMap.delete(headDirtyPath)
            if (isMatch && body.matched_content !== null) {
              seenPaths.add(headDirtyPath)
              totalEmitted++
              batchRows.push({
                path: headDirtyPath,
                content: body.matched_content,
              })
              batchBytes += rowBytes
            }
          }
        } else {
          dirtyIdx++
          scannedRows++
        }
      }

      const batchItemCount = isMatchMode
        ? batchMatches.length
        : batchRows.length
      if (
        !budgetExhausted &&
        !aborted &&
        hasCapacity() &&
        (batchItemCount >= streamBatchRows || batchBytes >= streamBatchBytes)
      ) {
        if (
          ftsExhausted &&
          ftsPageIdx >= ftsPage.length &&
          dirtyIdx >= dirtyPaths.length
        ) {
          break
        }
        return makeBatch(batchRows, batchMatches)
      }
    }

    return makeDone(batchRows, batchMatches)
  }

  return {
    id: req.id,
    nextBatch,
    cleanup,
  }
}

function createWorkerScanStream(
  db: DatabaseSync,
  stmtCache: Map<string, StatementSync>,
  controlView: Int32Array,
  req: SearchWorkerScanRequest,
  matchHelpers: WorkerMatchHelpers
): WorkerStreamState {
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
  const effectivePageSize = Math.max(1, Math.floor(req.pageSize))
  const streamBatchRows = Math.max(
    1,
    Math.floor(req.streamBatchRows ?? DEFAULT_STREAM_BATCH_ROWS)
  )
  const streamBatchBytes = Math.max(
    1,
    Math.floor(req.streamBatchBytes ?? DEFAULT_STREAM_BATCH_BYTES)
  )
  const isMatchMode = req.responseMode === "matches"
  let remainingMatches = isMatchMode
    ? Math.max(0, Math.floor(req.maxResults ?? matchHelpers.defaultMaxResults))
    : Infinity
  const hasCapacity = (): boolean =>
    totalEmitted < safeLimit && (!isMatchMode || remainingMatches > 0)

  const needleCmp = req.caseSensitive ? req.trimmed : req.trimmed.toLowerCase()

  let scannedBytes = 0
  let scannedRows = 0
  let pageQueries = 0
  let totalEmitted = 0
  let budgetExhausted = false
  let aborted = false
  let exhausted = false
  let finished = false
  let lastPath: string | null = null

  const makeBatch = (
    rows: SearchWorkerRow[],
    matches: SearchWorkerMatchRow[]
  ): SearchWorkerBatchResult =>
    isMatchMode
      ? {
          type: "batch",
          id: req.id,
          rows: [],
          matches,
          scannedBytes,
          scannedRows,
          pageQueries,
        }
      : {
          type: "batch",
          id: req.id,
          rows,
          scannedBytes,
          scannedRows,
          pageQueries,
        }

  const makeDone = (
    rows: SearchWorkerRow[],
    matches: SearchWorkerMatchRow[]
  ): SearchWorkerDoneResult => {
    finished = true
    return isMatchMode
      ? {
          type: "done",
          id: req.id,
          rows: [],
          matches: aborted ? [] : matches,
          scannedBytes,
          budgetExhausted,
          aborted,
          scannedRows,
          pageQueries,
        }
      : {
          type: "done",
          id: req.id,
          rows: aborted ? [] : rows,
          scannedBytes,
          budgetExhausted,
          aborted,
          scannedRows,
          pageQueries,
        }
  }

  const cleanup = (): void => {
    finished = true
    exhausted = true
  }

  const nextBatch = (): SearchWorkerBatchResult | SearchWorkerDoneResult => {
    const batchRows: SearchWorkerRow[] = []
    const batchMatches: SearchWorkerMatchRow[] = []
    let batchBytes = 0

    if (finished || exhausted || budgetExhausted || aborted || !hasCapacity()) {
      return makeDone(batchRows, batchMatches)
    }

    while (!exhausted && !budgetExhausted && !aborted && hasCapacity()) {
      if (isCancelled()) {
        aborted = true
        break
      }

      const remainingBudget = Math.max(0, maxScanBytes - scannedBytes)
      const sql = getSearchScanPageSql(req.sqlFilterMode, lastPath !== null)
      const stmt = getStmt(sql)
      pageQueries++

      const iter = (
        req.sqlFilterMode === "js-unicode-lower"
          ? lastPath === null
            ? stmt.iterate(remainingBudget, effectivePageSize)
            : stmt.iterate(remainingBudget, lastPath, effectivePageSize)
          : lastPath === null
            ? stmt.iterate(remainingBudget, req.trimmed, effectivePageSize)
            : stmt.iterate(remainingBudget, req.trimmed, lastPath, effectivePageSize)
      ) as unknown as IterableIterator<SearchScanPageRow>

      let fetchedInPage = 0
      let hitBatchCap = false
      let deferredRow = false
      try {
        for (const row of iter) {
          if (isCancelled()) {
            aborted = true
            break
          }
          const rowBytes = Number(row.content_bytes)
          if (scannedBytes + rowBytes > maxScanBytes) {
            scannedRows++
            budgetExhausted = true
            break
          }
          if (isMatchMode) {
            const extracted =
              row.matched_content !== null
                ? matchHelpers.extractMatchesFromContent(
                    row.matched_content,
                    req.trimmed,
                    req.caseSensitive,
                    remainingMatches
                  )
                : []
            if (extracted.length > 0) {
              const matchRow: SearchWorkerMatchRow = {
                path: row.path,
                matches: extracted,
              }
              const matchRowBytes =
                matchHelpers.estimateSearchMatchRowBytes(matchRow)
              if (
                batchMatches.length > 0 &&
                batchBytes + matchRowBytes > streamBatchBytes
              ) {
                deferredRow = true
                break
              }
              fetchedInPage++
              scannedRows++
              lastPath = row.path
              scannedBytes += rowBytes
              totalEmitted++
              remainingMatches -= extracted.length
              batchMatches.push(matchRow)
              batchBytes += matchRowBytes
              if (!hasCapacity()) {
                break
              }
              if (
                batchMatches.length >= streamBatchRows ||
                batchBytes >= streamBatchBytes
              ) {
                hitBatchCap = true
                break
              }
            } else {
              fetchedInPage++
              scannedRows++
              lastPath = row.path
              scannedBytes += rowBytes
            }
          } else {
            const isMatch =
              row.matched_content !== null &&
              (req.sqlFilterMode !== "js-unicode-lower" ||
                row.matched_content.toLowerCase().includes(needleCmp))
            if (
              isMatch &&
              batchRows.length > 0 &&
              batchBytes + rowBytes > streamBatchBytes
            ) {
              deferredRow = true
              break
            }
            fetchedInPage++
            scannedRows++
            lastPath = row.path
            scannedBytes += rowBytes
            if (isMatch && row.matched_content !== null) {
              totalEmitted++
              batchRows.push({ path: row.path, content: row.matched_content })
              batchBytes += rowBytes
              if (totalEmitted >= safeLimit) {
                break
              }
              if (
                batchRows.length >= streamBatchRows ||
                batchBytes >= streamBatchBytes
              ) {
                hitBatchCap = true
                break
              }
            }
          }
        }
      } finally {
        iter.return?.()
      }

      if (aborted || budgetExhausted || !hasCapacity()) {
        break
      }

      if (deferredRow || hitBatchCap) {
        return makeBatch(batchRows, batchMatches)
      }

      if (fetchedInPage < effectivePageSize) {
        exhausted = true
        break
      }
    }

    return makeDone(batchRows, batchMatches)
  }

  return {
    id: req.id,
    nextBatch,
    cleanup,
  }
}

if (!isMainThread && parentPort) {
  const port = parentPort
  const { dbPath, controlBuffer } = workerData as SearchWorkerInitData
  const controlView = new Int32Array(controlBuffer)

  void (async () => {
    if (Atomics.load(controlView, CONTROL_SHUTDOWN_IDX) !== 0) {
      Atomics.store(controlView, CONTROL_DB_OPEN_IDX, 0)
      Atomics.notify(controlView, CONTROL_DB_OPEN_IDX)
      port.close()
      return
    }

    const selfExt = path.extname(fileURLToPath(import.meta.url))
    const isTsRuntime = selfExt === ".ts" || selfExt === ".mts"
    const matchModule = (await import(
      isTsRuntime ? "./searchMatches.ts" : "./searchMatches.js"
    )) as typeof import("./searchMatches.js")
    const matchHelpers: WorkerMatchHelpers = {
      extractMatchesFromContent: matchModule.extractMatchesFromContent,
      estimateSearchMatchRowBytes: matchModule.estimateSearchMatchRowBytes,
      defaultMaxResults: matchModule.DEFAULT_SEARCH_MAX_MATCHES,
    }

    let db: DatabaseSync | null = null
    const stmtCache = new Map<string, StatementSync>()
    const activeStreams = new Map<number, WorkerStreamState>()

    const cleanupAllStreams = (): void => {
      for (const stream of activeStreams.values()) {
        try {
          stream.cleanup()
        } catch {
          // Best-effort cleanup on shutdown.
        }
      }
      activeStreams.clear()
    }

    const closeDbAndNotify = (): void => {
      cleanupAllStreams()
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

    const runStreamStep = (stream: WorkerStreamState): void => {
      try {
        const result = stream.nextBatch()
        if (Atomics.load(controlView, CONTROL_SHUTDOWN_IDX) !== 0) {
          closeDbAndNotify()
          port.close()
          return
        }
        if (result.type === "done") {
          activeStreams.delete(stream.id)
          try {
            stream.cleanup()
          } catch {
            // Best-effort cleanup after completion.
          }
        }
        port.postMessage(result)
      } catch (err) {
        activeStreams.delete(stream.id)
        try {
          stream.cleanup()
        } catch {
          // Best-effort cleanup on error.
        }
        if (Atomics.load(controlView, CONTROL_SHUTDOWN_IDX) !== 0) {
          closeDbAndNotify()
          port.close()
          return
        }
        const errMsg: SearchWorkerScanError = {
          type: "error",
          id: stream.id,
          message: err instanceof Error ? err.message : String(err),
          code:
            err instanceof WorkerFtsQueryError ? "FTS_ERROR" : "WORKER_ERROR",
        }
        port.postMessage(errMsg)
      }
    }

    // Dekker handshake: mark DB_OPEN before checking SHUTDOWN so close() never races.
    Atomics.store(controlView, CONTROL_DB_OPEN_IDX, 1)
    if (Atomics.load(controlView, CONTROL_SHUTDOWN_IDX) !== 0) {
      closeDbAndNotify()
      port.close()
      return
    }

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
      return
    }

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
      if (msg.type === "cancel") {
        const stream = activeStreams.get(msg.id)
        if (stream) {
          activeStreams.delete(msg.id)
          try {
            stream.cleanup()
          } catch {
            // Best-effort cleanup on cancel.
          }
        }
        return
      }
      if (msg.type === "next") {
        const stream = activeStreams.get(msg.id)
        if (!stream) {
          return
        }
        runStreamStep(stream)
        return
      }

      const existing = activeStreams.get(msg.id)
      if (existing) {
        activeStreams.delete(msg.id)
        try {
          existing.cleanup()
        } catch {
          // Best-effort cleanup on duplicate stream id.
        }
      }
      const stream =
        msg.type === "fts-search"
          ? createWorkerFtsSearchStream(
              db,
              stmtCache,
              controlView,
              msg,
              matchHelpers
            )
          : createWorkerScanStream(
              db,
              stmtCache,
              controlView,
              msg,
              matchHelpers
            )
      activeStreams.set(msg.id, stream)
      runStreamStep(stream)
    })
  })().catch((err) => {
    Atomics.store(controlView, CONTROL_DB_OPEN_IDX, 0)
    Atomics.notify(controlView, CONTROL_DB_OPEN_IDX)
    throw err
  })
}
