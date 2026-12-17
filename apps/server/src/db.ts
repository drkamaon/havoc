import { createHash } from "node:crypto"
import { mkdirSync } from "node:fs"
import path from "node:path"
import { DatabaseSync, type StatementSync } from "node:sqlite"
import { parseTyperExport } from "@havoc/shared"

const DEFAULT_MAX_REVISIONS_PER_DOC = 100
const DEFAULT_MAX_TOTAL_REVISIONS = 2000
const DEFAULT_MAX_REVISION_TOTAL_BYTES = 64 * 1024 * 1024
export const DEFAULT_SEARCH_MAX_DOCS = 50
export const DEFAULT_SEARCH_MAX_SCAN_BYTES = 4 * 1024 * 1024
const MAX_SEARCH_LIMIT = 500
const FTS_DRAIN_BATCH_SIZE = 4
const FTS_DRAIN_DELAY_MS = 15

export class RevisionQuotaError extends Error {
  readonly status = 507
  readonly code = "REVISION_QUOTA_EXCEEDED"

  constructor(message = "Revision storage quota exceeded") {
    super(message)
    this.name = "RevisionQuotaError"
  }
}

export interface HavocDatabaseOptions {
  maxRevisionsPerDoc?: number
  maxTotalRevisions?: number
  maxRevisionTotalBytes?: number
}

export interface SearchQueryOptions {
  caseSensitive?: boolean
  limit?: number
  maxScanBytes?: number
}

export interface DocumentRow {
  path: string
  title: string
  kind: "script" | "note"
  frontmatter_json: string | null
  updated_at: number
  last_author: string | null
}

export interface UpsertDocumentInput {
  path: string
  title: string
  kind: "script" | "note"
  frontmatterJson: string | null
  author?: string | null
}

export interface SearchContentEntry {
  path: string
  mtimeMs: number
  content: string
}

export interface SearchCandidateRow {
  path: string
  content: string
}

export interface RevisionRow {
  id: number
  doc_path: string
  message: string
  author: string
  content: string
  content_hash: string
  created_at: number
  bytes: number
  lines: number
}

export interface RevisionSummaryRow {
  id: number
  doc_path: string
  message: string
  author: string
  created_at: number
  bytes: number
  lines: number
}

export interface TyperProfileRow {
  id: string
  name: string
  json_data: string
  summary_json: string | null
  active: number
  updated_at: number
}

export interface TyperProfileSummaryRow {
  id: string
  name: string
  summary_json: string | null
  active: number
  updated_at: number
}

export interface YjsSnapshotRow {
  state: Uint8Array
  updated_at: number
}

export interface PluginConfigRow {
  plugin_id: string
  enabled: number
  settings_json: string
}

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex")
}

function computeRevisionMetrics(content: string): {
  bytes: number
  lines: number
} {
  return {
    bytes: Buffer.byteLength(content, "utf8"),
    lines: content.split("\n").length,
  }
}

function buildTyperSummaryJson(
  id: string,
  name: string,
  jsonData: string
): string {
  const parsed = parseTyperExport(jsonData, name)
  return JSON.stringify({
    ...parsed,
    id,
    name,
  })
}

export class HavocDatabase {
  readonly db: DatabaseSync
  readonly maxRevisionsPerDoc: number
  readonly maxTotalRevisions: number
  readonly maxRevisionTotalBytes: number
  private fts5TrigramEnabled = false
  private readonly stmtCache = new Map<string, StatementSync>()
  private readonly pendingFtsPaths = new Set<string>()
  private ftsDrainTimer: NodeJS.Timeout | null = null
  private closed = false

  constructor(vaultDir: string, options: HavocDatabaseOptions = {}) {
    this.maxRevisionsPerDoc =
      options.maxRevisionsPerDoc !== undefined && options.maxRevisionsPerDoc > 0
        ? Math.floor(options.maxRevisionsPerDoc)
        : DEFAULT_MAX_REVISIONS_PER_DOC
    this.maxTotalRevisions =
      options.maxTotalRevisions !== undefined && options.maxTotalRevisions > 0
        ? Math.floor(options.maxTotalRevisions)
        : DEFAULT_MAX_TOTAL_REVISIONS
    this.maxRevisionTotalBytes =
      options.maxRevisionTotalBytes !== undefined &&
      options.maxRevisionTotalBytes > 0
        ? Math.floor(options.maxRevisionTotalBytes)
        : DEFAULT_MAX_REVISION_TOTAL_BYTES

    const metaDir = path.join(vaultDir, ".havoc")
    mkdirSync(metaDir, { recursive: true })
    this.db = new DatabaseSync(path.join(metaDir, "havoc.db"))
    this.db.exec("PRAGMA journal_mode = WAL;")
    this.migrate()
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        path TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        kind TEXT NOT NULL,
        frontmatter_json TEXT,
        updated_at INTEGER NOT NULL,
        last_author TEXT
      );

      CREATE TABLE IF NOT EXISTS document_search_content (
        path TEXT PRIMARY KEY,
        mtime_ms INTEGER NOT NULL,
        content TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        doc_path TEXT NOT NULL,
        message TEXT NOT NULL,
        author TEXT NOT NULL,
        content TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        bytes INTEGER,
        lines INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_revisions_doc_path
        ON revisions (doc_path, id DESC);

      CREATE TABLE IF NOT EXISTS yjs_snapshots (
        doc_path TEXT PRIMARY KEY,
        state BLOB NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS typer_profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        json_data TEXT NOT NULL,
        summary_json TEXT,
        active INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS plugin_configs (
        plugin_id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 1,
        settings_json TEXT NOT NULL DEFAULT '{}'
      );
    `)

    try {
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS document_search_fts
        USING fts5(path UNINDEXED, content, tokenize='trigram');
      `)
      this.fts5TrigramEnabled = true
    } catch {
      this.fts5TrigramEnabled = false
    }

    const revisionColumns = new Set(
      (
        this.db.prepare(`PRAGMA table_info(revisions)`).all() as Array<{
          name: string
        }>
      ).map((col) => col.name)
    )
    if (!revisionColumns.has("bytes")) {
      this.db.exec(`ALTER TABLE revisions ADD COLUMN bytes INTEGER;`)
    }
    if (!revisionColumns.has("lines")) {
      this.db.exec(`ALTER TABLE revisions ADD COLUMN lines INTEGER;`)
    }

    const typerColumns = new Set(
      (
        this.db.prepare(`PRAGMA table_info(typer_profiles)`).all() as Array<{
          name: string
        }>
      ).map((col) => col.name)
    )
    if (!typerColumns.has("summary_json")) {
      this.db.exec(`ALTER TABLE typer_profiles ADD COLUMN summary_json TEXT;`)
    }

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_revisions_doc_summary
        ON revisions (doc_path, created_at DESC, id, author, message, bytes, lines);
      CREATE INDEX IF NOT EXISTS idx_revisions_fifo
        ON revisions (created_at ASC, id ASC);
    `)

    const pendingBackfill = this.db
      .prepare(
        `SELECT id, content FROM revisions WHERE bytes IS NULL OR lines IS NULL`
      )
      .all() as Array<{ id: number; content: string }>
    if (pendingBackfill.length > 0) {
      const updateStmt = this.db.prepare(
        `UPDATE revisions SET bytes = ?, lines = ? WHERE id = ?`
      )
      this.db.exec("BEGIN")
      try {
        for (const row of pendingBackfill) {
          const metrics = computeRevisionMetrics(row.content)
          updateStmt.run(metrics.bytes, metrics.lines, row.id)
        }
        this.db.exec("COMMIT")
      } catch (err) {
        this.db.exec("ROLLBACK")
        throw err
      }
    }
  }

  private stmt(sql: string): StatementSync {
    let cached = this.stmtCache.get(sql)
    if (!cached) {
      cached = this.db.prepare(sql)
      this.stmtCache.set(sql, cached)
    }
    return cached
  }

  get hasFts5Trigram(): boolean {
    return this.fts5TrigramEnabled
  }

  get pendingFtsCount(): number {
    return this.pendingFtsPaths.size
  }

  private scheduleFtsDrain(): void {
    if (
      this.closed ||
      !this.fts5TrigramEnabled ||
      this.pendingFtsPaths.size === 0 ||
      this.ftsDrainTimer !== null
    ) {
      return
    }
    this.ftsDrainTimer = setTimeout(() => {
      this.ftsDrainTimer = null
      this.drainFtsSlice()
    }, FTS_DRAIN_DELAY_MS)
    this.ftsDrainTimer.unref?.()
  }

  private syncFtsPaths(paths: readonly string[]): void {
    if (paths.length === 0 || this.closed || !this.fts5TrigramEnabled) return
    const selectRow = this.stmt(
      `SELECT rowid, content FROM document_search_content WHERE path = ?`
    )
    const deleteFts = this.stmt(
      `DELETE FROM document_search_fts WHERE rowid = ?`
    )
    const insertFts = this.stmt(
      `INSERT INTO document_search_fts (rowid, path, content) VALUES (?, ?, ?)`
    )
    this.db.exec("BEGIN")
    try {
      for (const docPath of paths) {
        const row = selectRow.get(docPath) as
          | { rowid: number; content: string }
          | undefined
        if (!row) continue
        deleteFts.run(row.rowid)
        insertFts.run(row.rowid, docPath, row.content)
      }
      this.db.exec("COMMIT")
    } catch (err) {
      this.db.exec("ROLLBACK")
      throw err
    }
  }

  private drainFtsSlice(): void {
    if (this.closed || !this.fts5TrigramEnabled || this.pendingFtsPaths.size === 0) {
      return
    }
    const batch: string[] = []
    for (const docPath of this.pendingFtsPaths) {
      batch.push(docPath)
      if (batch.length >= FTS_DRAIN_BATCH_SIZE) break
    }
    for (const docPath of batch) {
      this.pendingFtsPaths.delete(docPath)
    }
    try {
      this.syncFtsPaths(batch)
    } catch (err) {
      for (const docPath of batch) {
        this.pendingFtsPaths.add(docPath)
      }
      console.error(
        `[db] Failed to drain FTS5 search index slice: ${err instanceof Error ? err.message : String(err)}`
      )
      return
    }
    if (this.pendingFtsPaths.size > 0 && !this.closed) {
      this.scheduleFtsDrain()
    }
  }

  /** Synchronously drains all queued FTS5 trigram index updates. */
  flushSearchIndex(): void {
    if (this.ftsDrainTimer) {
      clearTimeout(this.ftsDrainTimer)
      this.ftsDrainTimer = null
    }
    if (this.closed || !this.fts5TrigramEnabled || this.pendingFtsPaths.size === 0) {
      return
    }
    const remaining = Array.from(this.pendingFtsPaths)
    this.pendingFtsPaths.clear()
    this.syncFtsPaths(remaining)
  }

  close(): void {
    if (this.closed) return
    if (this.ftsDrainTimer) {
      clearTimeout(this.ftsDrainTimer)
      this.ftsDrainTimer = null
    }
    try {
      this.flushSearchIndex()
    } catch {
      // Best-effort flush on shutdown.
    }
    this.closed = true
    this.pendingFtsPaths.clear()
    this.stmtCache.clear()
    this.db.close()
  }

  upsertDocument(input: UpsertDocumentInput): void {
    const stmt = this.stmt(`
      INSERT INTO documents (path, title, kind, frontmatter_json, updated_at, last_author)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        title = excluded.title,
        kind = excluded.kind,
        frontmatter_json = excluded.frontmatter_json,
        updated_at = excluded.updated_at,
        last_author = COALESCE(excluded.last_author, documents.last_author)
    `)
    stmt.run(
      input.path,
      input.title,
      input.kind,
      input.frontmatterJson,
      Date.now(),
      input.author ?? null
    )
  }

  upsertDocumentsBatch(items: UpsertDocumentInput[]): void {
    if (items.length === 0) return
    const stmt = this.stmt(`
      INSERT INTO documents (path, title, kind, frontmatter_json, updated_at, last_author)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        title = excluded.title,
        kind = excluded.kind,
        frontmatter_json = excluded.frontmatter_json,
        updated_at = excluded.updated_at,
        last_author = COALESCE(excluded.last_author, documents.last_author)
    `)
    const now = Date.now()
    this.db.exec("BEGIN")
    try {
      for (const input of items) {
        stmt.run(
          input.path,
          input.title,
          input.kind,
          input.frontmatterJson,
          now,
          input.author ?? null
        )
      }
      this.db.exec("COMMIT")
    } catch (err) {
      this.db.exec("ROLLBACK")
      throw err
    }
  }

  listDocuments(): DocumentRow[] {
    return this.stmt(`SELECT * FROM documents`).all() as unknown as DocumentRow[]
  }

  getDocument(docPath: string): DocumentRow | undefined {
    return this.stmt(`SELECT * FROM documents WHERE path = ?`).get(docPath) as
      | DocumentRow
      | undefined
  }

  deleteDocument(docPath: string): void {
    this.db.exec("BEGIN")
    try {
      this.stmt(`DELETE FROM documents WHERE path = ?`).run(docPath)
      this.stmt(`DELETE FROM yjs_snapshots WHERE doc_path = ?`).run(docPath)
      this.stmt(`DELETE FROM revisions WHERE doc_path = ?`).run(docPath)
      this.deleteSearchContentRow(docPath)
      this.db.exec("COMMIT")
    } catch (err) {
      this.db.exec("ROLLBACK")
      throw err
    }
  }

  private deleteSearchContentRow(docPath: string): void {
    this.pendingFtsPaths.delete(docPath)
    const existing = this.stmt(
      `SELECT rowid FROM document_search_content WHERE path = ?`
    ).get(docPath) as { rowid: number } | undefined
    if (!existing) return
    if (this.fts5TrigramEnabled) {
      this.stmt(`DELETE FROM document_search_fts WHERE rowid = ?`).run(
        existing.rowid
      )
    }
    this.stmt(`DELETE FROM document_search_content WHERE path = ?`).run(docPath)
  }

  private upsertSearchContentRow(entry: SearchContentEntry): void {
    const mtimeMs = Math.trunc(entry.mtimeMs)
    this.stmt(`
      INSERT INTO document_search_content (path, mtime_ms, content)
      VALUES (?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        mtime_ms = excluded.mtime_ms,
        content = excluded.content
    `).run(entry.path, mtimeMs, entry.content)
    if (this.fts5TrigramEnabled) {
      this.pendingFtsPaths.add(entry.path)
    }
  }

  upsertSearchContent(docPath: string, mtimeMs: number, content: string): void {
    this.upsertSearchContentRow({ path: docPath, mtimeMs, content })
    this.scheduleFtsDrain()
  }

  upsertSearchContentsBatch(entries: readonly SearchContentEntry[]): void {
    if (entries.length === 0) return
    this.db.exec("BEGIN")
    try {
      for (const entry of entries) {
        this.upsertSearchContentRow(entry)
      }
      this.db.exec("COMMIT")
    } catch (err) {
      this.db.exec("ROLLBACK")
      throw err
    }
    this.scheduleFtsDrain()
  }

  deleteSearchContent(docPath: string): void {
    this.db.exec("BEGIN")
    try {
      this.deleteSearchContentRow(docPath)
      this.db.exec("COMMIT")
    } catch (err) {
      this.db.exec("ROLLBACK")
      throw err
    }
  }

  deleteSearchContentsBatch(docPaths: readonly string[]): void {
    if (docPaths.length === 0) return
    this.db.exec("BEGIN")
    try {
      for (const docPath of docPaths) {
        this.deleteSearchContentRow(docPath)
      }
      this.db.exec("COMMIT")
    } catch (err) {
      this.db.exec("ROLLBACK")
      throw err
    }
  }

  listSearchIndexMeta(): Map<string, number> {
    const rows = this.stmt(
      `SELECT path, mtime_ms FROM document_search_content`
    ).all() as Array<{ path: string; mtime_ms: number }>
    const map = new Map<string, number>()
    for (const row of rows) {
      map.set(row.path, Number(row.mtime_ms))
    }
    return map
  }

  countSearchIndexRows(): number {
    const row = this.stmt(
      `SELECT COUNT(*) AS total FROM document_search_content`
    ).get() as { total: number } | undefined
    return Number(row?.total ?? 0)
  }

  forEachSearchCandidate(
    needle: string,
    options: SearchQueryOptions | undefined,
    visitor: (row: SearchCandidateRow) => boolean | void
  ): { scannedBytes: number; budgetExhausted: boolean } {
    const trimmed = needle.trim()
    if (!trimmed) return { scannedBytes: 0, budgetExhausted: false }
    const rawLimit = options?.limit ?? DEFAULT_SEARCH_MAX_DOCS
    if (rawLimit <= 0) return { scannedBytes: 0, budgetExhausted: false }
    const safeLimit = Math.min(Math.floor(rawLimit), MAX_SEARCH_LIMIT)
    const maxScanBytes =
      options?.maxScanBytes !== undefined && options.maxScanBytes > 0
        ? Math.floor(options.maxScanBytes)
        : DEFAULT_SEARCH_MAX_SCAN_BYTES
    const caseSensitive = options?.caseSensitive ?? false
    const needleCmp = caseSensitive ? trimmed : trimmed.toLowerCase()
    const codePointCount = Array.from(trimmed).length

    const matchesContent = (content: string): boolean =>
      caseSensitive
        ? content.includes(needleCmp)
        : content.toLowerCase().includes(needleCmp)

    let scannedBytes = 0
    let emitted = 0
    let budgetExhausted = false

    if (this.fts5TrigramEnabled && codePointCount >= 3) {
      const ftsQuery = `"${trimmed.replace(/"/g, '""')}"`
      const pendingCount = this.pendingFtsPaths.size
      const ftsLimit = Math.min(MAX_SEARCH_LIMIT, safeLimit + pendingCount)
      let ftsIter: IterableIterator<{
        path: string
        content: string
        byte_len: number
      }> | null = null
      try {
        ftsIter = (caseSensitive
          ? this.stmt(`
              SELECT c.path, c.content, OCTET_LENGTH(c.content) AS byte_len
              FROM document_search_fts f
              JOIN document_search_content c ON c.rowid = f.rowid
              WHERE document_search_fts MATCH ?
                AND INSTR(c.content, ?) > 0
              ORDER BY c.path ASC
              LIMIT ?
            `).iterate(ftsQuery, trimmed, ftsLimit)
          : this.stmt(`
              SELECT c.path, c.content, OCTET_LENGTH(c.content) AS byte_len
              FROM document_search_fts f
              JOIN document_search_content c ON c.rowid = f.rowid
              WHERE document_search_fts MATCH ?
              ORDER BY c.path ASC
              LIMIT ?
            `).iterate(ftsQuery, ftsLimit)) as IterableIterator<{
          path: string
          content: string
          byte_len: number
        }>

        const dirtyPaths =
          pendingCount > 0 ? Array.from(this.pendingFtsPaths).sort() : []
        let dirtyIdx = 0
        const selectDirtySize = this.stmt(
          `SELECT OCTET_LENGTH(content) AS byte_len FROM document_search_content WHERE path = ?`
        )
        const selectDirtyRow = this.stmt(
          `SELECT path, content FROM document_search_content WHERE path = ?`
        )

        const pullNextFts = (): SearchCandidateRow | null => {
          while (!budgetExhausted) {
            const step = ftsIter!.next()
            if (step.done) return null
            const row = step.value
            if (this.pendingFtsPaths.has(row.path)) continue
            const rowBytes = Number(row.byte_len)
            if (scannedBytes + rowBytes > maxScanBytes) {
              budgetExhausted = true
              return null
            }
            scannedBytes += rowBytes
            return { path: row.path, content: row.content }
          }
          return null
        }

        const pullNextDirty = (): SearchCandidateRow | null => {
          while (dirtyIdx < dirtyPaths.length && !budgetExhausted) {
            const dirtyPath = dirtyPaths[dirtyIdx++]
            const sizeRow = selectDirtySize.get(dirtyPath) as
              | { byte_len: number }
              | undefined
            if (!sizeRow) continue
            const rowBytes = Number(sizeRow.byte_len)
            if (scannedBytes + rowBytes > maxScanBytes) {
              budgetExhausted = true
              return null
            }
            scannedBytes += rowBytes
            const row = selectDirtyRow.get(dirtyPath) as
              | SearchCandidateRow
              | undefined
            if (!row) continue
            if (matchesContent(row.content)) {
              return row
            }
          }
          return null
        }

        let nextFts = pullNextFts()
        let nextDirty = pullNextDirty()

        while ((nextFts || nextDirty) && emitted < safeLimit) {
          let chosen: SearchCandidateRow
          if (
            nextFts &&
            (!nextDirty || nextFts.path <= nextDirty.path)
          ) {
            chosen = nextFts
            nextFts = pullNextFts()
          } else {
            chosen = nextDirty!
            nextDirty = pullNextDirty()
          }
          emitted++
          if (visitor(chosen) === false) break
        }

        return { scannedBytes, budgetExhausted }
      } catch {
        // Fall through to bounded document_search_content scan if FTS5 rejects syntax.
        scannedBytes = 0
        emitted = 0
        budgetExhausted = false
      } finally {
        ftsIter?.return?.()
      }
    }

    const scanIter = this.stmt(`
      SELECT path, content, OCTET_LENGTH(content) AS byte_len
      FROM document_search_content
      ORDER BY path ASC
    `).iterate() as IterableIterator<{
      path: string
      content: string
      byte_len: number
    }>

    try {
      for (const row of scanIter) {
        const rowBytes = Number(row.byte_len)
        if (scannedBytes + rowBytes > maxScanBytes) {
          budgetExhausted = true
          break
        }
        scannedBytes += rowBytes
        if (matchesContent(row.content)) {
          emitted++
          if (visitor({ path: row.path, content: row.content }) === false) {
            break
          }
          if (emitted >= safeLimit) break
        }
      }
    } finally {
      scanIter.return?.()
    }

    return { scannedBytes, budgetExhausted }
  }

  querySearchIndex(
    needle: string,
    options?: SearchQueryOptions
  ): SearchCandidateRow[] {
    const rows: SearchCandidateRow[] = []
    this.forEachSearchCandidate(needle, options, (row) => {
      rows.push(row)
    })
    return rows
  }

  getTotalRevisionBytes(): number {
    const row = this.stmt(
      `SELECT COALESCE(SUM(COALESCE(bytes, OCTET_LENGTH(content))), 0) AS total_bytes FROM revisions`
    ).get() as { total_bytes: number } | undefined
    return Number(row?.total_bytes ?? 0)
  }

  createRevision(input: {
    docPath: string
    message: string
    author: string
    content: string
    force?: boolean
    maxRevisionTotalBytes?: number
  }): RevisionRow | null {
    const hash = sha256(input.content)
    const now = Date.now()
    const metrics = computeRevisionMetrics(input.content)
    const byteQuota =
      input.maxRevisionTotalBytes !== undefined &&
      input.maxRevisionTotalBytes > 0
        ? Math.floor(input.maxRevisionTotalBytes)
        : this.maxRevisionTotalBytes

    if (metrics.bytes > byteQuota) {
      throw new RevisionQuotaError(
        `Revision size (${metrics.bytes} bytes) exceeds revision storage quota (${byteQuota} bytes)`
      )
    }

    this.db.exec("BEGIN")
    try {
      const latest = this.stmt(
        `SELECT * FROM revisions WHERE doc_path = ? ORDER BY id DESC LIMIT 1`
      ).get(input.docPath) as RevisionRow | undefined

      if (
        latest &&
        latest.content_hash === hash &&
        latest.content === input.content
      ) {
        if (latest.message === input.message) {
          this.db.exec("COMMIT")
          return latest
        }
        if (!input.force) {
          this.db.exec("COMMIT")
          return null
        }
      }

      let totalBytes = this.getTotalRevisionBytes()
      if (totalBytes + metrics.bytes > byteQuota) {
        const oldestIter = this.stmt(
          `SELECT id, COALESCE(bytes, OCTET_LENGTH(content)) AS row_bytes
           FROM revisions
           ORDER BY created_at ASC, id ASC`
        ).iterate() as IterableIterator<{ id: number; row_bytes: number }>
        const idsToDelete: number[] = []
        try {
          for (const oldRow of oldestIter) {
            idsToDelete.push(Number(oldRow.id))
            totalBytes -= Number(oldRow.row_bytes)
            if (totalBytes + metrics.bytes <= byteQuota) break
          }
        } finally {
          oldestIter.return?.()
        }
        const delById = this.stmt(`DELETE FROM revisions WHERE id = ?`)
        for (const oldId of idsToDelete) {
          delById.run(oldId)
        }
      }

      const res = this.stmt(
        `INSERT INTO revisions (doc_path, message, author, content, content_hash, created_at, bytes, lines)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        input.docPath,
        input.message,
        input.author,
        input.content,
        hash,
        now,
        metrics.bytes,
        metrics.lines
      )

      const insertedId = Number(res.lastInsertRowid)

      const perDocCutoff = this.stmt(
        `SELECT id FROM revisions WHERE doc_path = ? ORDER BY id DESC LIMIT 1 OFFSET ?`
      ).get(input.docPath, this.maxRevisionsPerDoc - 1) as
        | { id: number }
        | undefined
      if (perDocCutoff) {
        this.stmt(`DELETE FROM revisions WHERE doc_path = ? AND id < ?`).run(
          input.docPath,
          perDocCutoff.id
        )
      }

      const totalCutoff = this.stmt(
        `SELECT id FROM revisions ORDER BY id DESC LIMIT 1 OFFSET ?`
      ).get(this.maxTotalRevisions - 1) as { id: number } | undefined
      if (totalCutoff) {
        this.stmt(`DELETE FROM revisions WHERE id < ?`).run(totalCutoff.id)
      }

      const created = this.getRevision(insertedId) ?? null
      this.db.exec("COMMIT")
      return created
    } catch (err) {
      this.db.exec("ROLLBACK")
      throw err
    }
  }

  listRevisions(docPath: string, limit = 50): RevisionSummaryRow[] {
    // Select precomputed metadata only so SQLite satisfies the query from
    // `idx_revisions_doc_summary` without touching the `content` column.
    const rows = this.stmt(
      `SELECT id,
              doc_path,
              author,
              message,
              created_at,
              bytes,
              lines
       FROM revisions
       WHERE doc_path = ?
       ORDER BY created_at DESC, id DESC
       LIMIT ?`
    ).all(docPath, limit) as unknown as RevisionSummaryRow[]

    return rows.map((row) => ({
      id: row.id,
      doc_path: row.doc_path,
      message: row.message,
      author: row.author,
      created_at: row.created_at,
      bytes: Number(row.bytes),
      lines: Number(row.lines),
    }))
  }

  getRevision(id: number): RevisionRow | undefined {
    return this.stmt(`SELECT * FROM revisions WHERE id = ?`).get(id) as
      | RevisionRow
      | undefined
  }

  getYjsSnapshotWithMeta(docPath: string): YjsSnapshotRow | undefined {
    const row = this.stmt(
      `SELECT state, updated_at FROM yjs_snapshots WHERE doc_path = ?`
    ).get(docPath) as { state: Uint8Array; updated_at: number } | undefined
    return row
      ? { state: new Uint8Array(row.state), updated_at: Number(row.updated_at) }
      : undefined
  }

  getYjsSnapshot(docPath: string): Uint8Array | null {
    return this.getYjsSnapshotWithMeta(docPath)?.state ?? null
  }

  saveYjsSnapshot(docPath: string, state: Uint8Array): void {
    this.stmt(
      `INSERT INTO yjs_snapshots (doc_path, state, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(doc_path) DO UPDATE SET
         state = excluded.state,
         updated_at = excluded.updated_at`
    ).run(docPath, state, Date.now())
  }

  hasTyperProfile(id: string): boolean {
    const row = this.stmt(
      `SELECT 1 AS found FROM typer_profiles WHERE id = ?`
    ).get(id) as { found: number } | undefined
    return Boolean(row)
  }

  countTyperProfiles(): number {
    const row = this.stmt(
      `SELECT COUNT(*) AS total FROM typer_profiles`
    ).get() as { total: number } | undefined
    return Number(row?.total ?? 0)
  }

  listTyperProfiles(): TyperProfileRow[] {
    return this.stmt(
      `SELECT * FROM typer_profiles ORDER BY active DESC, updated_at DESC`
    ).all() as unknown as TyperProfileRow[]
  }

  listTyperProfileSummaries(): TyperProfileSummaryRow[] {
    const rows = this.stmt(
      `SELECT id, name, summary_json, active, updated_at
       FROM typer_profiles
       ORDER BY active DESC, updated_at DESC`
    ).all() as unknown as TyperProfileSummaryRow[]

    const missing = rows.filter((row) => !row.summary_json)
    if (missing.length > 0) {
      const selectRaw = this.db.prepare(
        `SELECT json_data FROM typer_profiles WHERE id = ?`
      )
      const updateSummary = this.db.prepare(
        `UPDATE typer_profiles SET summary_json = ? WHERE id = ?`
      )
      this.db.exec("BEGIN")
      try {
        for (const row of missing) {
          const raw = selectRaw.get(row.id) as { json_data: string } | undefined
          if (!raw) continue
          const summaryJson = buildTyperSummaryJson(row.id, row.name, raw.json_data)
          updateSummary.run(summaryJson, row.id)
          row.summary_json = summaryJson
        }
        this.db.exec("COMMIT")
      } catch (err) {
        this.db.exec("ROLLBACK")
        throw err
      }
    }

    return rows
  }

  upsertTyperProfile(input: {
    id: string
    name: string
    jsonData: string
    summaryJson?: string
    active?: boolean
  }): void {
    const summaryJson =
      input.summaryJson ??
      buildTyperSummaryJson(input.id, input.name, input.jsonData)
    if (input.active) {
      this.db.exec(`UPDATE typer_profiles SET active = 0`)
    }
    this.stmt(
      `INSERT INTO typer_profiles (id, name, json_data, summary_json, active, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         json_data = excluded.json_data,
         summary_json = excluded.summary_json,
         active = CASE WHEN excluded.active = 1 THEN 1 ELSE typer_profiles.active END,
         updated_at = excluded.updated_at`
    ).run(
        input.id,
        input.name,
        input.jsonData,
        summaryJson,
        input.active ? 1 : 0,
        Date.now()
      )
  }

  activateTyperProfile(id: string): boolean {
    const existing = this.stmt(
      `SELECT id FROM typer_profiles WHERE id = ?`
    ).get(id) as { id: string } | undefined
    if (!existing) return false
    this.db.exec(`UPDATE typer_profiles SET active = 0`)
    this.stmt(`UPDATE typer_profiles SET active = 1 WHERE id = ?`).run(id)
    return true
  }

  deleteTyperProfile(id: string): void {
    this.stmt(`DELETE FROM typer_profiles WHERE id = ?`).run(id)
  }

  listPluginConfigs(): PluginConfigRow[] {
    return this.stmt(`SELECT * FROM plugin_configs`).all() as unknown as PluginConfigRow[]
  }

  upsertPluginConfig(
    pluginId: string,
    enabled: boolean,
    settingsJson?: string
  ): void {
    this.stmt(
      `INSERT INTO plugin_configs (plugin_id, enabled, settings_json)
       VALUES (?, ?, ?)
       ON CONFLICT(plugin_id) DO UPDATE SET
         enabled = excluded.enabled,
         settings_json = COALESCE(?, plugin_configs.settings_json)`
    ).run(
        pluginId,
        enabled ? 1 : 0,
        settingsJson ?? "{}",
        settingsJson ?? null
      )
  }
}
