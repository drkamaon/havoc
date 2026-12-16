import { createHash } from "node:crypto"
import { mkdirSync } from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"

export interface DocumentRow {
  path: string
  title: string
  kind: "script" | "note"
  frontmatter_json: string | null
  updated_at: number
  last_author: string | null
}

export interface RevisionRow {
  id: number
  doc_path: string
  message: string
  author: string
  content: string
  content_hash: string
  created_at: number
}

export interface RevisionSummaryRow {
  id: number
  doc_path: string
  message: string
  author: string
  content_hash: string
  created_at: number
  bytes: number
  lines: number
}

export interface TyperProfileRow {
  id: string
  name: string
  json_data: string
  active: number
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
        created_at INTEGER NOT NULL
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
        active INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS plugin_configs (
        plugin_id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 1,
        settings_json TEXT NOT NULL DEFAULT '{}'
      );
    `)
  }

  close(): void {
    this.db.close()
  }

  upsertDocument(input: {
    path: string
    title: string
    kind: "script" | "note"
    frontmatterJson: string | null
    author?: string | null
  }): void {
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
    const res = this.db
      .prepare(
        `INSERT INTO revisions (doc_path, message, author, content, content_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.docPath,
        input.message,
        input.author,
        input.content,
        hash,
        now
      )

    return this.getRevision(Number(res.lastInsertRowid)) ?? null
  }

  listRevisions(docPath: string, limit = 50): RevisionSummaryRow[] {
    // Sizes and line counts are computed in SQL so full revision bodies are
    // never materialised in memory just to be discarded.
    const rows = this.db
      .prepare(
        `SELECT id,
                doc_path,
                message,
                author,
                content_hash,
                created_at,
                length(CAST(content AS BLOB)) AS bytes,
                length(content) - length(replace(content, char(10), '')) + 1 AS lines
         FROM revisions WHERE doc_path = ? ORDER BY id DESC LIMIT ?`
      )
      .all(docPath, limit) as unknown as RevisionSummaryRow[]

    return rows.map((row) => ({
      id: row.id,
      doc_path: row.doc_path,
      message: row.message,
      author: row.author,
      content_hash: row.content_hash,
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

  getYjsSnapshot(docPath: string): Uint8Array | null {
    const row = this.db
      .prepare(`SELECT state FROM yjs_snapshots WHERE doc_path = ?`)
      .get(docPath) as { state: Uint8Array } | undefined
    return row ? new Uint8Array(row.state) : null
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

  upsertTyperProfile(input: {
    id: string
    name: string
    jsonData: string
    active?: boolean
  }): void {
    if (input.active) {
      this.db.exec(`UPDATE typer_profiles SET active = 0`)
    }
    this.db
      .prepare(
        `INSERT INTO typer_profiles (id, name, json_data, active, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           json_data = excluded.json_data,
           active = CASE WHEN excluded.active = 1 THEN 1 ELSE typer_profiles.active END,
           updated_at = excluded.updated_at`
      )
      .run(
        input.id,
        input.name,
        input.jsonData,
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
