import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  CURRENT_SCHEMA_VERSION,
  HavocDatabase,
  computeRevisionEntryBytes,
} from "../db.js"

const cleanups: Array<() => Promise<void> | void> = []

function makeTempVault(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function readUserVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as
    | { user_version?: number }
    | undefined
  return Number(row?.user_version ?? 0)
}

afterEach(async () => {
  vi.restoreAllMocks()
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!
    await fn()
  }
})

describe("Issue #117 — PRAGMA user_version migration gating", () => {
  test("fresh database runs one-time migrations and advances PRAGMA user_version to CURRENT_SCHEMA_VERSION", async () => {
    const memDb = new HavocDatabase(":memory:")
    cleanups.push(() => memDb.closeAsync())
    expect(readUserVersion(memDb.db)).toBe(CURRENT_SCHEMA_VERSION)
    expect(CURRENT_SCHEMA_VERSION).toBe(2)
    expect(memDb.hasFts5Trigram).toBe(true)

    const vaultDir = makeTempVault("havoc-perf117-fresh-")
    const diskDb = new HavocDatabase(vaultDir)
    cleanups.push(() => diskDb.closeAsync())
    expect(readUserVersion(diskDb.db)).toBe(CURRENT_SCHEMA_VERSION)
    expect(diskDb.hasFts5Trigram).toBe(true)
  })

  test("legacy PRAGMA user_version = 0 database with NULL revision bytes/lines and NULL yjs_snapshots bytes runs backfills and advances user_version to 2", async () => {
    const vaultDir = makeTempVault("havoc-perf117-legacy-")
    mkdirSync(path.join(vaultDir, ".havoc"), { recursive: true })
    const dbPath = path.join(vaultDir, ".havoc", "havoc.db")

    const legacyContent = "line one\nライン二\nline three"
    const legacyState = Uint8Array.of(10, 20, 30, 40, 50)

    const rawDb = new DatabaseSync(dbPath)
    try {
      rawDb.exec(`
        CREATE TABLE revisions (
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
        CREATE TABLE yjs_snapshots (
          doc_path TEXT PRIMARY KEY,
          state BLOB NOT NULL,
          updated_at INTEGER NOT NULL,
          bytes INTEGER
        );
        CREATE INDEX idx_revisions_fifo ON revisions (created_at ASC, id ASC);
      `)
      rawDb
        .prepare(
          `INSERT INTO revisions (doc_path, message, author, content, content_hash, created_at, bytes, lines)
           VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`
        )
        .run("notes/legacy.md", "legacy msg", "alice", legacyContent, "h1", 1000)
      rawDb
        .prepare(
          `INSERT INTO yjs_snapshots (doc_path, state, updated_at, bytes)
           VALUES (?, ?, ?, NULL)`
        )
        .run("notes/legacy.md", legacyState, 1000)
      expect(readUserVersion(rawDb)).toBe(0)
    } finally {
      rawDb.close()
    }

    const db = new HavocDatabase(vaultDir)
    cleanups.push(() => db.closeAsync())

    expect(readUserVersion(db.db)).toBe(CURRENT_SCHEMA_VERSION)
    expect(db.hasFts5Trigram).toBe(true)

    const expectedRevBytes = computeRevisionEntryBytes({
      docPath: "notes/legacy.md",
      message: "legacy msg",
      author: "alice",
      content: legacyContent,
    })
    const revRow = db.db
      .prepare(`SELECT bytes, lines FROM revisions WHERE doc_path = ?`)
      .get("notes/legacy.md") as { bytes: number; lines: number }
    expect(revRow).toEqual({ bytes: expectedRevBytes, lines: 3 })

    const snapRow = db.db
      .prepare(`SELECT bytes FROM yjs_snapshots WHERE doc_path = ?`)
      .get("notes/legacy.md") as { bytes: number }
    expect(snapRow).toEqual({ bytes: legacyState.byteLength })

    const revIndexes = (
      db.db.prepare(`PRAGMA index_list(revisions)`).all() as Array<{ name: string }>
    ).map((idx) => idx.name)
    expect(revIndexes).not.toContain("idx_revisions_fifo")
    expect(revIndexes).toContain("idx_revisions_fifo_bytes")
  })

  test.each([1, CURRENT_SCHEMA_VERSION])("opening schema %i skips legacy backfills and creates only missing indexes", async (version) => {
    const vaultDir = makeTempVault("havoc-perf117-reopen-")
    const initial = new HavocDatabase(vaultDir)
    initial.createRevision({
      docPath: "notes/real.md",
      message: "initial",
      author: "tester",
      content: "hello\nworld",
    })
    initial.saveYjsSnapshot("notes/real.md", Uint8Array.of(1, 2, 3, 4))
    await initial.closeAsync()

    // Insert sentinel rows that WOULD be rewritten if legacy backfills ran, and
    // install BEFORE UPDATE triggers that abort if any backfill UPDATE runs.
    const dbPath = path.join(vaultDir, ".havoc", "havoc.db")
    const rawDb = new DatabaseSync(dbPath)
    try {
      if (version === 1) {
        rawDb.exec("DROP INDEX idx_search_content_version; PRAGMA user_version = 1")
      }
      expect(readUserVersion(rawDb)).toBe(version)
      rawDb
        .prepare(
          `INSERT INTO revisions (doc_path, message, author, content, content_hash, created_at, bytes, lines)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`
        )
        .run("notes/sentinel.md", "sentinel", "bot", "a\nb\nc\nd", "sh1", 2000, 0)
      rawDb
        .prepare(
          `INSERT INTO yjs_snapshots (doc_path, state, updated_at, bytes)
           VALUES (?, ?, ?, 0)`
        )
        .run("notes/sentinel.md", Uint8Array.of(9, 8, 7, 6, 5), 2000)

      rawDb.exec(`
        CREATE TRIGGER trg_forbid_revisions_backfill
          BEFORE UPDATE ON revisions
          BEGIN
            SELECT RAISE(ABORT, 'unexpected revisions backfill update on reopen');
          END;
        CREATE TRIGGER trg_forbid_yjs_backfill
          BEFORE UPDATE ON yjs_snapshots
          BEGIN
            SELECT RAISE(ABORT, 'unexpected yjs_snapshots backfill update on reopen');
          END;
      `)
    } finally {
      rawDb.close()
    }

    const executedSql: string[] = []
    const preparedSql: string[] = []
    const origExec = DatabaseSync.prototype.exec
    const origPrepare = DatabaseSync.prototype.prepare
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
      this: DatabaseSync,
      sql: string
    ) {
      executedSql.push(sql)
      return origExec.call(this, sql)
    })
    vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
      this: DatabaseSync,
      sql: string
    ) {
      preparedSql.push(sql)
      return origPrepare.call(this, sql)
    })

    const reopened = new HavocDatabase(vaultDir)
    cleanups.push(() => reopened.closeAsync())
    vi.restoreAllMocks()

    expect(readUserVersion(reopened.db)).toBe(CURRENT_SCHEMA_VERSION)
    expect(reopened.hasFts5Trigram).toBe(true)

    // Sentinel rows must be completely untouched.
    const sentinelRev = reopened.db
      .prepare(`SELECT bytes, lines FROM revisions WHERE doc_path = ?`)
      .get("notes/sentinel.md") as { bytes: number; lines: number | null }
    expect(sentinelRev).toEqual({ bytes: 0, lines: null })

    const sentinelSnap = reopened.db
      .prepare(`SELECT bytes FROM yjs_snapshots WHERE doc_path = ?`)
      .get("notes/sentinel.md") as { bytes: number }
    expect(sentinelSnap).toEqual({ bytes: 0 })

    const plan = reopened.db.prepare(
      "EXPLAIN QUERY PLAN SELECT COALESCE(MAX(content_version), 0) FROM document_search_content"
    ).all()
    expect(plan).toContainEqual(expect.objectContaining({
      detail: expect.stringContaining("COVERING INDEX idx_search_content_version"),
    }))

    // Only the upgrade may take a write lock and create an index.
    const allSql = [...executedSql, ...preparedSql]
    expect(allSql.some((s) => /CREATE\s+(VIRTUAL\s+)?TABLE/i.test(s))).toBe(false)
    expect(allSql.some((s) => /CREATE\s+INDEX/i.test(s))).toBe(version === 1)
    expect(allSql.some((s) => /ALTER\s+TABLE/i.test(s))).toBe(false)
    expect(allSql.some((s) => /PRAGMA\s+table_info/i.test(s))).toBe(false)
    expect(allSql.some((s) => /BEGIN\s+IMMEDIATE/i.test(s))).toBe(version === 1)
    expect(allSql.some((s) => /UPDATE\s+revisions/i.test(s))).toBe(false)
    expect(allSql.some((s) => /UPDATE\s+yjs_snapshots/i.test(s))).toBe(false)
    expect(
      allSql.some((s) => /FROM\s+revisions\s+WHERE\s+lines\s+IS\s+NULL/i.test(s))
    ).toBe(false)
  })

  test("reopening a PRAGMA user_version = 2 database initializes ftsVersionSeq, hasFts5Trigram (including unavailable FTS5 fallback), and pending FTS orphan cleanup", async () => {
    const vaultDir = makeTempVault("havoc-perf117-runtime-")
    const initial = new HavocDatabase(vaultDir)
    initial.upsertSearchContent("notes/doc-a.md", 1000, "Perf117RuntimeAlphaToken", {
      ftsQuietDebounceMs: 0,
    })
    await initial.flushSearchIndexAsync()
    await initial.closeAsync()

    const dbPath = path.join(vaultDir, ".havoc", "havoc.db")
    const rawDb = new DatabaseSync(dbPath)
    let seededOrphanCount = 0
    try {
      expect(readUserVersion(rawDb)).toBe(CURRENT_SCHEMA_VERSION)
      // Bump stored content_version high so we can verify ftsVersionSeq initializes from it.
      rawDb
        .prepare(`UPDATE document_search_content SET content_version = 42 WHERE path = ?`)
        .run("notes/doc-a.md")
      // Seed orphaned FTS5 rows to verify pendingFtsOrphanCleanup boots on user_version = 2.
      const docRow = rawDb
        .prepare(`SELECT rowid FROM document_search_content WHERE path = ?`)
        .get("notes/doc-a.md") as { rowid: number }
      const inserted = rawDb
        .prepare(
          `INSERT OR IGNORE INTO document_search_fts_orphans (fts_rowid)
           SELECT fts_rowid FROM document_search_fts_chunks WHERE doc_rowid = ?`
        )
        .run(docRow.rowid)
      seededOrphanCount = Number(inserted.changes)
      rawDb
        .prepare(`DELETE FROM document_search_fts_chunks WHERE doc_rowid = ?`)
        .run(docRow.rowid)
    } finally {
      rawDb.close()
    }
    expect(seededOrphanCount).toBeGreaterThan(0)

    // 1. Normal reopen initializes ftsVersionSeq, hasFts5Trigram, and drains pending orphans.
    const reopened = new HavocDatabase(vaultDir)
    cleanups.push(() => reopened.closeAsync())

    expect(reopened.hasFts5Trigram).toBe(true)
    expect(reopened.pendingFtsOrphanCount).toBe(seededOrphanCount)

    // Next upsert must advance content_version strictly above 42.
    reopened.upsertSearchContent("notes/doc-b.md", 2000, "Perf117RuntimeBetaToken", {
      ftsQuietDebounceMs: 0,
    })
    const docBVer = reopened.db
      .prepare(`SELECT content_version FROM document_search_content WHERE path = ?`)
      .get("notes/doc-b.md") as { content_version: number }
    expect(Number(docBVer.content_version)).toBe(43)

    await vi.waitFor(
      () => {
        expect(reopened.pendingFtsOrphanCount).toBe(0)
        expect(reopened.pendingFtsCount).toBe(0)
      },
      { timeout: 5000 }
    )
    expect(
      reopened.querySearchIndex("Perf117RuntimeBetaToken").map((r) => r.path)
    ).toEqual(["notes/doc-b.md"])
    await reopened.closeAsync()

    // 2. Simulated missing FTS5 support on reopen degrades hasFts5Trigram cleanly to false.
    const origPrepare = DatabaseSync.prototype.prepare
    vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
      this: DatabaseSync,
      sql: string
    ) {
      if (/FROM\s+document_search_fts\s+LIMIT\s+1/i.test(sql)) {
        throw new Error("no such module: fts5")
      }
      return origPrepare.call(this, sql)
    })

    const noFtsDb = new HavocDatabase(vaultDir)
    cleanups.push(() => noFtsDb.closeAsync())
    vi.restoreAllMocks()

    expect(noFtsDb.hasFts5Trigram).toBe(false)
    expect(
      noFtsDb.querySearchIndex("Perf117RuntimeBetaToken").map((r) => r.path)
    ).toEqual(["notes/doc-b.md"])
    await noFtsDb.closeAsync()

    // 3. Reopening a user_version = 2 DB created without document_search_fts lazily creates it
    //    and indexes existing search content without scanning revisions/yjs_snapshots.
    const rawDrop = new DatabaseSync(dbPath)
    try {
      rawDrop.exec(`
        DROP TABLE document_search_fts;
        DELETE FROM document_search_fts_chunks;
        DELETE FROM document_search_fts_orphans;
      `)
    } finally {
      rawDrop.close()
    }
    const restoredFts = new HavocDatabase(vaultDir)
    cleanups.push(() => restoredFts.closeAsync())
    expect(restoredFts.hasFts5Trigram).toBe(true)
    await restoredFts.flushSearchIndexAsync()
    expect(
      restoredFts.querySearchIndex("Perf117RuntimeBetaToken").map((r) => r.path)
    ).toEqual(["notes/doc-b.md"])
  })

  test("opening a forward-version database (PRAGMA user_version = 99) succeeds without re-running older backfills or mutating schema", async () => {
    const vaultDir = makeTempVault("havoc-perf117-future-")
    const initial = new HavocDatabase(vaultDir)
    initial.upsertSearchContent("notes/future.md", 1000, "Perf117FutureSchemaToken", {
      ftsQuietDebounceMs: 0,
    })
    await initial.flushSearchIndexAsync()
    await initial.closeAsync()

    const dbPath = path.join(vaultDir, ".havoc", "havoc.db")
    const rawDb = new DatabaseSync(dbPath)
    try {
      rawDb
        .prepare(
          `INSERT INTO revisions (doc_path, message, author, content, content_hash, created_at, bytes, lines)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`
        )
        .run("notes/future-sentinel.md", "future", "bot", "x\ny\nz", "fh1", 3000, 0)
      rawDb
        .prepare(
          `INSERT INTO yjs_snapshots (doc_path, state, updated_at, bytes)
           VALUES (?, ?, ?, 0)`
        )
        .run("notes/future-sentinel.md", Uint8Array.of(1, 2, 3), 3000)
      rawDb.exec("PRAGMA user_version = 99;")
    } finally {
      rawDb.close()
    }

    const futureDb = new HavocDatabase(vaultDir)
    cleanups.push(() => futureDb.closeAsync())

    expect(readUserVersion(futureDb.db)).toBe(99)
    expect(futureDb.hasFts5Trigram).toBe(true)
    expect(
      futureDb.querySearchIndex("Perf117FutureSchemaToken").map((r) => r.path)
    ).toEqual(["notes/future.md"])

    // Backfills did NOT run on the future-version DB.
    const sentinelRev = futureDb.db
      .prepare(`SELECT bytes, lines FROM revisions WHERE doc_path = ?`)
      .get("notes/future-sentinel.md") as { bytes: number; lines: number | null }
    expect(sentinelRev).toEqual({ bytes: 0, lines: null })

    const sentinelSnap = futureDb.db
      .prepare(`SELECT bytes FROM yjs_snapshots WHERE doc_path = ?`)
      .get("notes/future-sentinel.md") as { bytes: number }
    expect(sentinelSnap).toEqual({ bytes: 0 })
  })

  test("simulated mid-migration failure rolls back PRAGMA user_version to 0 and partial changes so the next open retries cleanly", async () => {
    const vaultDir = makeTempVault("havoc-perf117-rollback-")
    mkdirSync(path.join(vaultDir, ".havoc"), { recursive: true })
    const dbPath = path.join(vaultDir, ".havoc", "havoc.db")

    const legacyContent = "first\nsecond\nthird\nfourth"
    const legacyState = Uint8Array.of(7, 8, 9, 10)

    const rawDb = new DatabaseSync(dbPath)
    try {
      rawDb.exec(`
        CREATE TABLE revisions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          doc_path TEXT NOT NULL,
          message TEXT NOT NULL,
          author TEXT NOT NULL,
          content TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE yjs_snapshots (
          doc_path TEXT PRIMARY KEY,
          state BLOB NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TRIGGER trg_fail_mid_migration
          BEFORE UPDATE ON yjs_snapshots
          BEGIN
            SELECT RAISE(ABORT, 'simulated mid-migration failure');
          END;
      `)
      rawDb
        .prepare(
          `INSERT INTO revisions (doc_path, message, author, content, content_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run("notes/rollback.md", "before fail", "alice", legacyContent, "rb1", 1000)
      rawDb
        .prepare(
          `INSERT INTO yjs_snapshots (doc_path, state, updated_at)
           VALUES (?, ?, ?)`
        )
        .run("notes/rollback.md", legacyState, 1000)
    } finally {
      rawDb.close()
    }

    // First open fails mid-migration (after CREATE TABLE, ALTER TABLE, and UPDATE revisions).
    expect(() => new HavocDatabase(vaultDir)).toThrow(/simulated mid-migration failure/)

    // Verify full atomic rollback: user_version is still 0 and earlier ALTER TABLE was rolled back.
    const checkDb = new DatabaseSync(dbPath)
    try {
      expect(readUserVersion(checkDb)).toBe(0)
      const revCols = (
        checkDb.prepare(`PRAGMA table_info(revisions)`).all() as Array<{ name: string }>
      ).map((c) => c.name)
      expect(revCols).not.toContain("bytes")
      expect(revCols).not.toContain("lines")

      // Remove the injected failure trigger so the retry can proceed.
      checkDb.exec(`DROP TRIGGER trg_fail_mid_migration;`)
    } finally {
      checkDb.close()
    }

    // Second open retries cleanly from user_version = 0, completes all backfills, and commits version 2.
    const retried = new HavocDatabase(vaultDir)
    cleanups.push(() => retried.closeAsync())

    expect(readUserVersion(retried.db)).toBe(CURRENT_SCHEMA_VERSION)
    expect(retried.hasFts5Trigram).toBe(true)

    const expectedBytes = computeRevisionEntryBytes({
      docPath: "notes/rollback.md",
      message: "before fail",
      author: "alice",
      content: legacyContent,
    })
    const revRow = retried.db
      .prepare(`SELECT bytes, lines FROM revisions WHERE doc_path = ?`)
      .get("notes/rollback.md") as { bytes: number; lines: number }
    expect(revRow).toEqual({ bytes: expectedBytes, lines: 4 })

    const snapRow = retried.db
      .prepare(`SELECT bytes FROM yjs_snapshots WHERE doc_path = ?`)
      .get("notes/rollback.md") as { bytes: number }
    expect(snapRow).toEqual({ bytes: legacyState.byteLength })
  })

  test("v0 -> v2 migration succeeds gracefully via SAVEPOINT when FTS5 is unavailable, and later boot with FTS5 lazily enables it", async () => {
    const vaultDir = makeTempVault("havoc-perf117-no-fts5-v0-")
    const origExec = DatabaseSync.prototype.exec
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
      this: DatabaseSync,
      sql: string
    ) {
      if (/CREATE\s+VIRTUAL\s+TABLE\s+IF\s+NOT\s+EXISTS\s+document_search_fts/i.test(sql)) {
        throw new Error("no such module: fts5")
      }
      return origExec.call(this, sql)
    })

    const initial = new HavocDatabase(vaultDir)
    cleanups.push(() => initial.closeAsync())
    vi.restoreAllMocks()

    expect(readUserVersion(initial.db)).toBe(CURRENT_SCHEMA_VERSION)
    expect(initial.hasFts5Trigram).toBe(false)
    initial.upsertSearchContent("notes/no-fts.md", 1000, "Perf117LaterFtsToken")
    expect(initial.querySearchIndex("Perf117LaterFtsToken").map((r) => r.path)).toEqual([
      "notes/no-fts.md",
    ])
    await initial.closeAsync()

    // Reopen on a runtime WITH FTS5 support: lazily creates document_search_fts and backfills it.
    const reopened = new HavocDatabase(vaultDir)
    cleanups.push(() => reopened.closeAsync())
    expect(readUserVersion(reopened.db)).toBe(CURRENT_SCHEMA_VERSION)
    expect(reopened.hasFts5Trigram).toBe(true)
    await reopened.flushSearchIndexAsync()
    expect(
      reopened.querySearchIndex("Perf117LaterFtsToken").map((r) => r.path)
    ).toEqual(["notes/no-fts.md"])
  })
})
