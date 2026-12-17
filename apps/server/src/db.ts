import { createHash } from "node:crypto"
import { mkdirSync } from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { parseTyperExport } from "@havoc/shared"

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

  constructor(vaultDir: string) {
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

  close(): void {
    this.db.close()
  }

  upsertDocument(input: UpsertDocumentInput): void {
    const stmt = this.db.prepare(`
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
    const stmt = this.db.prepare(`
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
    return this.db
      .prepare(`SELECT * FROM documents`)
      .all() as unknown as DocumentRow[]
  }

  getDocument(docPath: string): DocumentRow | undefined {
    const stmt = this.db.prepare(`SELECT * FROM documents WHERE path = ?`)
    return stmt.get(docPath) as DocumentRow | undefined
  }

  deleteDocument(docPath: string): void {
    this.db.prepare(`DELETE FROM documents WHERE path = ?`).run(docPath)
    this.db.prepare(`DELETE FROM yjs_snapshots WHERE doc_path = ?`).run(docPath)
    this.db.prepare(`DELETE FROM revisions WHERE doc_path = ?`).run(docPath)
  }

  createRevision(input: {
    docPath: string
    message: string
    author: string
    content: string
    force?: boolean
  }): RevisionRow | null {
    const hash = sha256(input.content)
    if (!input.force) {
      const latest = this.db
        .prepare(
          `SELECT content_hash FROM revisions WHERE doc_path = ? ORDER BY id DESC LIMIT 1`
        )
        .get(input.docPath) as { content_hash: string } | undefined
      if (latest && latest.content_hash === hash) {
        return null
      }
    }

    const now = Date.now()
    const metrics = computeRevisionMetrics(input.content)
    const res = this.db
      .prepare(
        `INSERT INTO revisions (doc_path, message, author, content, content_hash, created_at, bytes, lines)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.docPath,
        input.message,
        input.author,
        input.content,
        hash,
        now,
        metrics.bytes,
        metrics.lines
      )

    return this.getRevision(Number(res.lastInsertRowid)) ?? null
  }

  listRevisions(docPath: string, limit = 50): RevisionSummaryRow[] {
    // Select precomputed metadata only so SQLite satisfies the query from
    // `idx_revisions_doc_summary` without touching the `content` column.
    const rows = this.db
      .prepare(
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
      )
      .all(docPath, limit) as unknown as RevisionSummaryRow[]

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
    return this.db
      .prepare(`SELECT * FROM revisions WHERE id = ?`)
      .get(id) as RevisionRow | undefined
  }

  getYjsSnapshotWithMeta(docPath: string): YjsSnapshotRow | undefined {
    const row = this.db
      .prepare(`SELECT state, updated_at FROM yjs_snapshots WHERE doc_path = ?`)
      .get(docPath) as { state: Uint8Array; updated_at: number } | undefined
    return row
      ? { state: new Uint8Array(row.state), updated_at: Number(row.updated_at) }
      : undefined
  }

  getYjsSnapshot(docPath: string): Uint8Array | null {
    return this.getYjsSnapshotWithMeta(docPath)?.state ?? null
  }

  saveYjsSnapshot(docPath: string, state: Uint8Array): void {
    this.db
      .prepare(
        `INSERT INTO yjs_snapshots (doc_path, state, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(doc_path) DO UPDATE SET
           state = excluded.state,
           updated_at = excluded.updated_at`
      )
      .run(docPath, state, Date.now())
  }

  listTyperProfiles(): TyperProfileRow[] {
    return this.db
      .prepare(`SELECT * FROM typer_profiles ORDER BY active DESC, updated_at DESC`)
      .all() as unknown as TyperProfileRow[]
  }

  listTyperProfileSummaries(): TyperProfileSummaryRow[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, summary_json, active, updated_at
         FROM typer_profiles
         ORDER BY active DESC, updated_at DESC`
      )
      .all() as unknown as TyperProfileSummaryRow[]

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
    this.db
      .prepare(
        `INSERT INTO typer_profiles (id, name, json_data, summary_json, active, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           json_data = excluded.json_data,
           summary_json = excluded.summary_json,
           active = CASE WHEN excluded.active = 1 THEN 1 ELSE typer_profiles.active END,
           updated_at = excluded.updated_at`
      )
      .run(
        input.id,
        input.name,
        input.jsonData,
        summaryJson,
        input.active ? 1 : 0,
        Date.now()
      )
  }

  activateTyperProfile(id: string): boolean {
    const existing = this.db
      .prepare(`SELECT id FROM typer_profiles WHERE id = ?`)
      .get(id) as { id: string } | undefined
    if (!existing) return false
    this.db.exec(`UPDATE typer_profiles SET active = 0`)
    this.db.prepare(`UPDATE typer_profiles SET active = 1 WHERE id = ?`).run(id)
    return true
  }

  deleteTyperProfile(id: string): void {
    this.db.prepare(`DELETE FROM typer_profiles WHERE id = ?`).run(id)
  }

  listPluginConfigs(): PluginConfigRow[] {
    return this.db
      .prepare(`SELECT * FROM plugin_configs`)
      .all() as unknown as PluginConfigRow[]
  }

  upsertPluginConfig(
    pluginId: string,
    enabled: boolean,
    settingsJson?: string
  ): void {
    this.db
      .prepare(
        `INSERT INTO plugin_configs (plugin_id, enabled, settings_json)
         VALUES (?, ?, ?)
         ON CONFLICT(plugin_id) DO UPDATE SET
           enabled = excluded.enabled,
           settings_json = COALESCE(?, plugin_configs.settings_json)`
      )
      .run(
        pluginId,
        enabled ? 1 : 0,
        settingsJson ?? "{}",
        settingsJson ?? null
      )
  }
}
