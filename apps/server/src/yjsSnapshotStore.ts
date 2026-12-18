import type { DatabaseSync, StatementSync } from "node:sqlite"

export class YjsSnapshotQuotaError extends Error {
  readonly status = 507
  readonly code = "YJS_SNAPSHOT_QUOTA_EXCEEDED"

  constructor(message = "Yjs snapshot storage quota exceeded") {
    super(message)
    this.name = "YjsSnapshotQuotaError"
  }
}

export function isSqliteBusyError(err: unknown): boolean {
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

export interface SaveYjsSnapshotInTxParams {
  docPath: string
  state: Uint8Array
  quota: number
  updatedAt: number
  /**
   * Optional integer delta ID fence:
   * - `undefined`: delete ALL rows from `yjs_snapshot_updates` for `docPath`
   * - `0`: delete ZERO rows (any existing rows landed concurrently after compaction started)
   * - `> 0`: delete rows with `id <= maxDeltaId`
   */
  maxDeltaId?: number
}

export interface SaveYjsSnapshotInTxResult {
  bytes: number
  updatedAt: number
  remainingDeltaCount: number
  remainingDeltaBytes: number
}

export function getOtherYjsStoredBytes(
  getStmt: (sql: string) => StatementSync,
  excludeDocPath: string
): number {
  const snapRow = getStmt(
    `SELECT COALESCE(SUM(bytes), 0) AS total_bytes
     FROM yjs_snapshots INDEXED BY idx_yjs_snapshots_fifo_bytes
     WHERE doc_path <> ?`
  ).get(excludeDocPath) as { total_bytes: number } | undefined
  const deltaRow = getStmt(
    `SELECT COALESCE(SUM(bytes), 0) AS total_bytes
     FROM yjs_snapshot_updates INDEXED BY idx_yjs_snapshot_updates_doc_stats
     WHERE doc_path <> ?`
  ).get(excludeDocPath) as { total_bytes: number } | undefined
  return Number(snapRow?.total_bytes ?? 0) + Number(deltaRow?.total_bytes ?? 0)
}

export function evictOldestYjsDocsInTx(
  getStmt: (sql: string) => StatementSync,
  excludeDocPath: string,
  bytesToFree: number
): number {
  if (bytesToFree <= 0) return 0
  const oldest = getStmt(
    `SELECT
       doc_path,
       SUM(bytes) AS total_bytes,
       MAX(activity_at) AS latest_at
     FROM (
       SELECT doc_path, bytes, updated_at AS activity_at
       FROM yjs_snapshots
       WHERE doc_path <> ?
       UNION ALL
       SELECT doc_path, bytes, created_at AS activity_at
       FROM yjs_snapshot_updates
       WHERE doc_path <> ?
     )
     GROUP BY doc_path
     ORDER BY latest_at ASC, doc_path ASC`
  ).iterate(excludeDocPath, excludeDocPath) as IterableIterator<{
    doc_path: string
    total_bytes: number
    latest_at: number
  }>
  const pathsToDelete: string[] = []
  let freedBytes = 0
  try {
    for (const row of oldest) {
      pathsToDelete.push(row.doc_path)
      freedBytes += Number(row.total_bytes)
      if (freedBytes >= bytesToFree) break
    }
  } finally {
    oldest.return?.()
  }
  const deleteSnapByPath = getStmt(
    `DELETE FROM yjs_snapshots WHERE doc_path = ?`
  )
  const deleteUpdatesByPath = getStmt(
    `DELETE FROM yjs_snapshot_updates WHERE doc_path = ?`
  )
  for (const oldPath of pathsToDelete) {
    deleteSnapByPath.run(oldPath)
    deleteUpdatesByPath.run(oldPath)
  }
  return freedBytes
}

export function getMaxYjsSnapshotUpdateId(
  getStmt: (sql: string) => StatementSync,
  docPath: string
): number {
  const row = getStmt(
    `SELECT COALESCE(MAX(id), 0) AS max_id
     FROM yjs_snapshot_updates
     WHERE doc_path = ?`
  ).get(docPath) as { max_id: number | null } | undefined
  return Number(row?.max_id ?? 0)
}

export function getRemainingYjsDeltaStats(
  getStmt: (sql: string) => StatementSync,
  docPath: string
): { remainingDeltaCount: number; remainingDeltaBytes: number } {
  const row = getStmt(
    `SELECT COUNT(*) AS row_count, COALESCE(SUM(bytes), 0) AS total_bytes
     FROM yjs_snapshot_updates INDEXED BY idx_yjs_snapshot_updates_doc_stats
     WHERE doc_path = ?`
  ).get(docPath) as
    | { row_count: number | null; total_bytes: number | null }
    | undefined
  return {
    remainingDeltaCount: Number(row?.row_count ?? 0),
    remainingDeltaBytes: Number(row?.total_bytes ?? 0),
  }
}

export function saveYjsSnapshotInTx(
  db: DatabaseSync,
  getStmt: (sql: string) => StatementSync,
  params: SaveYjsSnapshotInTxParams
): SaveYjsSnapshotInTxResult {
  const { docPath, state, quota, updatedAt, maxDeltaId } = params
  const bytes = state.byteLength
  if (bytes > quota) {
    throw new YjsSnapshotQuotaError(
      `Yjs snapshot size (${bytes} bytes) exceeds snapshot storage quota (${quota} bytes)`
    )
  }

  db.exec("BEGIN IMMEDIATE")
  try {
    if (maxDeltaId === undefined) {
      getStmt(`DELETE FROM yjs_snapshot_updates WHERE doc_path = ?`).run(
        docPath
      )
    } else if (maxDeltaId > 0) {
      getStmt(
        `DELETE FROM yjs_snapshot_updates WHERE doc_path = ? AND id <= ?`
      ).run(docPath, Math.trunc(maxDeltaId))
    }
    // When maxDeltaId === 0, delete ZERO rows: any rows present were appended
    // concurrently after compaction started.

    const remaining =
      maxDeltaId === undefined
        ? { remainingDeltaCount: 0, remainingDeltaBytes: 0 }
        : getRemainingYjsDeltaStats(getStmt, docPath)

    const otherBytes = getOtherYjsStoredBytes(getStmt, docPath)
    const totalBytes = otherBytes + bytes + remaining.remainingDeltaBytes
    if (totalBytes > quota) {
      evictOldestYjsDocsInTx(getStmt, docPath, totalBytes - quota)
    }

    getStmt(
      `INSERT INTO yjs_snapshots (doc_path, state, updated_at, bytes)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(doc_path) DO UPDATE SET
         state = excluded.state,
         updated_at = excluded.updated_at,
         bytes = excluded.bytes`
    ).run(docPath, state, updatedAt, bytes)

    db.exec("COMMIT")
    return {
      bytes,
      updatedAt,
      remainingDeltaCount: remaining.remainingDeltaCount,
      remainingDeltaBytes: remaining.remainingDeltaBytes,
    }
  } catch (err) {
    try {
      db.exec("ROLLBACK")
    } catch {
      // Transaction may already be rolled back by SQLite.
    }
    throw err
  }
}
