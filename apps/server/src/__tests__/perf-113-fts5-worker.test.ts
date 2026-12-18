import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  FTS_CHUNK_CHARS,
  FTS_CHUNK_OVERLAP_CHARS,
  HavocDatabase,
  splitContentIntoFtsChunks,
} from "../db.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const compiledDbJs = path.resolve(__dirname, "../../dist/db.js")
const compiledFtsWorkerJs = path.resolve(__dirname, "../../dist/ftsWorker.js")

const cleanups: Array<() => Promise<void> | void> = []

function makeTempVault(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function patchString(base: string, at: number, insert: string): string {
  return base.slice(0, at) + insert + base.slice(at + insert.length)
}

function buildLargeScript(sizeBytes: number, markers: Record<number, string>): string {
  // Use repeating non-trivial lines so FTS5 trigram indexing does real work.
  const unit = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ line\n"
  const repeats = Math.ceil(sizeBytes / unit.length)
  let text = unit.repeat(repeats).slice(0, sizeBytes)
  for (const [offsetStr, token] of Object.entries(markers)) {
    const offset = Number(offsetStr)
    if (offset >= 0 && offset + token.length <= text.length) {
      text = patchString(text, offset, token)
    }
  }
  return text
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!
    await fn()
  }
})

describe("Issue #113 — background FTS5 indexing & deletion worker", () => {
  test("offloads large (~3.5 MiB) document FTS5 indexing and incremental tail edits to background worker", async () => {
    const vaultDir = makeTempVault("havoc-perf113-large-")
    const db = new HavocDatabase(vaultDir)
    cleanups.push(() => db.closeAsync())

    expect(db.hasFts5Trigram).toBe(true)

    const docPath = "scripts/chapter-large.md"
    const sizeBytes = 3_500_000
    const step = FTS_CHUNK_CHARS - FTS_CHUNK_OVERLAP_CHARS
    const boundaryPos = FTS_CHUNK_CHARS - 8
    const middlePos = step * 120 + 64
    const tailPos = sizeBytes - 128

    const initialContent = buildLargeScript(sizeBytes, {
      32: "PERF113_HEAD_ALPHA_001",
      [boundaryPos]: "PERF113_BOUNDARY_BETA_002",
      [middlePos]: "PERF113_MIDDLE_GAMMA_003",
      [tailPos]: "PERF113_TAIL_INITIAL_004",
    })
    const expectedChunks = splitContentIntoFtsChunks(initialContent).length
    expect(expectedChunks).toBeGreaterThan(400)

    const saveStart = performance.now()
    db.persistDocumentSave({
      document: {
        path: docPath,
        title: "Chapter Large",
        kind: "script",
        frontmatterJson: null,
        author: "tester",
      },
      mtimeMs: 1000,
      content: initialContent,
      ftsQuietDebounceMs: 5000,
    })
    const saveElapsedMs = performance.now() - saveStart

    // Save writes document_search_content only; FTS5 work is deferred off the save hot path.
    expect(db.pendingFtsCount).toBe(1)
    expect(db.ftsChunkWriteCount).toBe(0)
    expect(saveElapsedMs).toBeLessThan(1000)

    // Immediately searchable before FTS5 catches up (both sync and async searchWorker dirtyPaths).
    expect(db.querySearchIndex("PERF113_TAIL_INITIAL_004").map((r) => r.path)).toEqual([
      docPath,
    ])
    const asyncBefore = await db.querySearchIndexAsync("PERF113_BOUNDARY_BETA_002")
    expect(asyncBefore.map((r) => r.path)).toEqual([docPath])

    // Flush via background FTS5 worker.
    await db.flushSearchIndexAsync()

    expect(db.hasActiveFtsWorker).toBe(true)
    expect(db.ftsWorkerIndexCount).toBeGreaterThanOrEqual(1)
    expect(db.pendingFtsCount).toBe(0)
    expect(db.countFtsChunks(docPath)).toBe(expectedChunks)
    expect(db.ftsChunkWriteCount).toBe(expectedChunks)

    // Verify FTS5 index serves head, overlap-boundary, middle, and tail tokens cleanly.
    for (const token of [
      "PERF113_HEAD_ALPHA_001",
      "PERF113_BOUNDARY_BETA_002",
      "PERF113_MIDDLE_GAMMA_003",
      "PERF113_TAIL_INITIAL_004",
    ]) {
      expect(db.querySearchIndex(token).map((r) => r.path)).toEqual([docPath])
      const asyncRows = await db.querySearchIndexAsync(token)
      expect(asyncRows.map((r) => r.path)).toEqual([docPath])
    }

    // Small tail edit must only rewrite the changed tail chunk(s) in the worker.
    const writesBeforeEdit = db.ftsChunkWriteCount
    const workerCountBeforeEdit = db.ftsWorkerIndexCount
    const editedContent = patchString(
      initialContent,
      tailPos,
      "PERF113_TAIL_EDITED__005"
    )

    db.persistDocumentSave({
      document: {
        path: docPath,
        title: "Chapter Large",
        kind: "script",
        frontmatterJson: null,
        author: "tester",
      },
      mtimeMs: 2000,
      content: editedContent,
      ftsQuietDebounceMs: 0,
    })

    await db.flushSearchIndexAsync()

    expect(db.pendingFtsCount).toBe(0)
    expect(db.ftsWorkerIndexCount).toBe(workerCountBeforeEdit + 1)
    expect(db.ftsChunkWriteCount - writesBeforeEdit).toBeGreaterThanOrEqual(1)
    expect(db.ftsChunkWriteCount - writesBeforeEdit).toBeLessThanOrEqual(2)
    expect(db.countFtsChunks(docPath)).toBe(expectedChunks)
    expect(db.querySearchIndex("PERF113_TAIL_INITIAL_004")).toEqual([])
    expect(db.querySearchIndex("PERF113_TAIL_EDITED__005").map((r) => r.path)).toEqual([
      docPath,
    ])
  })

  test("deleteSearchContent removes metadata immediately and drains orphaned FTS5 rows asynchronously (including crash recovery on reopen)", async () => {
    const vaultDir = makeTempVault("havoc-perf113-delete-")
    const db = new HavocDatabase(vaultDir)
    cleanups.push(() => db.closeAsync())

    const docPath = "scripts/large-delete.md"
    const largeContent = buildLargeScript(1_500_000, {
      100: "PERF113_DELETE_ME_TOKEN_A",
      1_400_000: "PERF113_DELETE_ME_TOKEN_B",
    })
    db.upsertSearchContent(docPath, 1000, largeContent, { ftsQuietDebounceMs: 0 })
    await db.flushSearchIndexAsync()

    const initialChunks = db.countFtsChunks(docPath)
    expect(initialChunks).toBeGreaterThan(150)

    const delStart = performance.now()
    db.deleteSearchContent(docPath)
    const delElapsedMs = performance.now() - delStart

    // Metadata and search visibility are removed immediately without blocking on FTS5 deletes.
    expect(delElapsedMs).toBeLessThan(250)
    expect(db.countSearchIndexRows()).toBe(0)
    expect(db.countFtsChunks(docPath)).toBe(0)
    expect(db.querySearchIndex("PERF113_DELETE_ME_TOKEN_A")).toEqual([])
    expect((await db.querySearchIndexAsync("PERF113_DELETE_ME_TOKEN_B"))).toEqual([])

    // Worker asynchronously drains all orphaned document_search_fts rows.
    await db.flushSearchIndexAsync()

    expect(db.pendingFtsOrphanCount).toBe(0)
    expect(db.ftsWorkerDeleteCount).toBeGreaterThanOrEqual(initialChunks)
    const ftsRowsAfterDelete = db.db
      .prepare(`SELECT COUNT(*) AS total FROM document_search_fts`)
      .get() as { total: number }
    expect(Number(ftsRowsAfterDelete.total)).toBe(0)

    // Crash-recovery test: seed another doc, flush, simulate a crash after enqueuing
    // orphans (before worker drains them), then reopen and verify automatic recovery.
    const crashDoc = "scripts/crash-orphan.md"
    const crashContent = buildLargeScript(120_000, {
      128: "PERF113_CRASH_ORPHAN_TOKEN",
    })
    db.upsertSearchContent(crashDoc, 2000, crashContent, { ftsQuietDebounceMs: 0 })
    await db.flushSearchIndexAsync()
    const crashChunks = db.countFtsChunks(crashDoc)
    expect(crashChunks).toBeGreaterThan(10)

    // Close DB cleanly first, then mutate tables offline using a raw handle to simulate
    // a process crash between deleteSearchContent COMMIT and worker orphan cleanup.
    await db.closeAsync()

    const { DatabaseSync } = await import("node:sqlite")
    const rawDb = new DatabaseSync(path.join(vaultDir, ".havoc", "havoc.db"))
    try {
      const row = rawDb
        .prepare(`SELECT rowid FROM document_search_content WHERE path = ?`)
        .get(crashDoc) as { rowid: number }
      rawDb.exec("BEGIN IMMEDIATE")
      rawDb
        .prepare(
          `INSERT OR IGNORE INTO document_search_fts_orphans (fts_rowid)
           SELECT fts_rowid FROM document_search_fts_chunks WHERE doc_rowid = ?`
        )
        .run(row.rowid)
      rawDb
        .prepare(`DELETE FROM document_search_fts_chunks WHERE doc_rowid = ?`)
        .run(row.rowid)
      rawDb
        .prepare(`DELETE FROM document_search_content WHERE path = ?`)
        .run(crashDoc)
      rawDb.exec("COMMIT")
    } finally {
      rawDb.close()
    }

    const reopened = new HavocDatabase(vaultDir)
    cleanups.push(() => reopened.closeAsync())
    expect(reopened.pendingFtsOrphanCount).toBe(crashChunks)

    await vi.waitFor(
      () => {
        expect(reopened.pendingFtsOrphanCount).toBe(0)
        expect(reopened.ftsWorkerDeleteCount).toBeGreaterThanOrEqual(crashChunks)
      },
      { timeout: 5000 }
    )
    const ftsAfterRecovery = reopened.db
      .prepare(`SELECT COUNT(*) AS total FROM document_search_fts`)
      .get() as { total: number }
    expect(Number(ftsAfterRecovery.total)).toBe(0)
  })

  test("handles concurrent persistDocumentSave bursts, revisions, deletes, and contentVersion fencing with zero SQLITE_BUSY errors", async () => {
    const vaultDir = makeTempVault("havoc-perf113-concurrent-")
    const db = new HavocDatabase(vaultDir)
    cleanups.push(() => db.closeAsync())

    const hotPath = "scripts/hot-concurrent.md"
    const baseLarge = buildLargeScript(1_200_000, {
      64: "PERF113_CONC_BASE_SEED",
    })

    // Start background worker indexing a large doc immediately (debounce = 0).
    db.persistDocumentSave({
      document: {
        path: hotPath,
        title: "Hot Doc",
        kind: "script",
        frontmatterJson: null,
        author: "alice",
      },
      mtimeMs: 1000,
      content: baseLarge,
      ftsQuietDebounceMs: 0,
    })

    // Let the drain timer fire so the worker is actively indexing batches in parallel.
    await new Promise<void>((resolve) => setTimeout(resolve, 40))

    // Run a burst of concurrent saves, revisions, and deletes while worker writes FTS5 batches.
    const burstCount = 20
    for (let i = 1; i <= burstCount; i++) {
      const updated = patchString(
        baseLarge,
        baseLarge.length - 128,
        `PERF113_CONC_VER_${String(i).padStart(3, "0")}`
      )
      db.persistDocumentSave({
        document: {
          path: hotPath,
          title: `Hot Doc v${i}`,
          kind: "script",
          frontmatterJson: null,
          author: "alice",
        },
        mtimeMs: 1000 + i,
        content: updated,
        ftsQuietDebounceMs: 0,
        revision:
          i % 5 === 0
            ? {
                message: `Checkpoint ${i}`,
                author: "alice",
                force: true,
              }
            : undefined,
      })

      db.persistDocumentSave({
        document: {
          path: `notes/side-${String(i).padStart(2, "0")}.md`,
          title: `Side ${i}`,
          kind: "note",
          frontmatterJson: null,
          author: "bob",
        },
        mtimeMs: 2000 + i,
        content: `Side note content PERF113_SIDE_TOKEN_${String(i).padStart(2, "0")}`,
        ftsQuietDebounceMs: 0,
      })

      if (i === 10) {
        // Delete and immediately recreate a path while worker is busy.
        db.deleteDocument("notes/side-05.md")
        db.persistDocumentSave({
          document: {
            path: "notes/side-05.md",
            title: "Side 5 Recreated",
            kind: "note",
            frontmatterJson: null,
            author: "bob",
          },
          mtimeMs: 5000,
          content: "Recreated content PERF113_RECREATED_FIVE",
          ftsQuietDebounceMs: 0,
        })
      }

      if (i % 4 === 0) {
        // Interleave async search queries via searchWorker.ts while ftsWorker writes.
        const hits = await db.querySearchIndexAsync(
          `PERF113_CONC_VER_${String(i).padStart(3, "0")}`
        )
        expect(hits.map((r) => r.path)).toEqual([hotPath])
      }
    }

    await db.flushSearchIndexAsync()

    expect(db.pendingFtsCount).toBe(0)
    expect(db.pendingFtsOrphanCount).toBe(0)
    expect(db.hasActiveFtsWorker).toBe(true)

    // Only the latest version of hotPath is indexed (no stale overwrite from earlier jobs).
    expect(
      db.querySearchIndex(`PERF113_CONC_VER_${String(burstCount).padStart(3, "0")}`).map(
        (r) => r.path
      )
    ).toEqual([hotPath])
    expect(db.querySearchIndex("PERF113_CONC_VER_001")).toEqual([])
    expect(db.querySearchIndex("PERF113_CONC_VER_010")).toEqual([])

    // Recreated doc has new content only; old deleted content is gone.
    expect(db.querySearchIndex("PERF113_SIDE_TOKEN_05")).toEqual([])
    expect(db.querySearchIndex("PERF113_RECREATED_FIVE").map((r) => r.path)).toEqual([
      "notes/side-05.md",
    ])
    expect(db.listRevisions(hotPath)).toHaveLength(4)
  })

  test("handles shrinking documents and keeps searchWorker dirtyPaths accurate until worker confirms latest version", async () => {
    const vaultDir = makeTempVault("havoc-perf113-shrink-")
    const db = new HavocDatabase(vaultDir)
    cleanups.push(() => db.closeAsync())

    const docA = "notes/a-clean.md"
    const docB = "notes/b-shrink.md"
    const docC = "notes/c-dirty.md"

    db.upsertSearchContent(docA, 1000, "SharedQueryToken alpha", {
      ftsQuietDebounceMs: 0,
    })
    db.upsertSearchContent(
      docB,
      1000,
      buildLargeScript(FTS_CHUNK_CHARS * 5 + 512, {
        64: "SharedQueryToken multi-head",
        [FTS_CHUNK_CHARS * 4 + 64]: "PERF113_SHRINK_REMOVED_TAIL",
      }),
      { ftsQuietDebounceMs: 0 }
    )
    await db.flushSearchIndexAsync()
    expect(db.countFtsChunks(docB)).toBeGreaterThanOrEqual(5)

    // Keep docC dirty (long debounce) and shrink docB.
    db.upsertSearchContent(docC, 2000, "SharedQueryToken charlie", {
      ftsQuietDebounceMs: 60_000,
    })
    db.upsertSearchContent(docB, 2000, "SharedQueryToken shrunk-only", {
      ftsQuietDebounceMs: 60_000,
    })

    // Before worker flushes, searchWorker sees sorted path ASC results across clean + dirty docs.
    expect(db.pendingFtsCount).toBe(2)
    const dirtyMixed = await db.querySearchIndexAsync("SharedQueryToken")
    expect(dirtyMixed.map((r) => r.path)).toEqual([docA, docB, docC])
    expect(await db.querySearchIndexAsync("PERF113_SHRINK_REMOVED_TAIL")).toEqual([])

    await db.flushSearchIndexAsync()
    expect(db.pendingFtsCount).toBe(0)
    expect(db.countFtsChunks(docB)).toBe(1)

    const cleanAfter = await db.querySearchIndexAsync("SharedQueryToken")
    expect(cleanAfter.map((r) => r.path)).toEqual([docA, docB, docC])
    expect(await db.querySearchIndexAsync("PERF113_SHRINK_REMOVED_TAIL")).toEqual([])
  })

  test("closeAsync and sync close terminate ftsWorker cleanly before WAL truncation", async () => {
    const vaultDir = makeTempVault("havoc-perf113-close-")
    const db = new HavocDatabase(vaultDir)

    db.upsertSearchContent(
      "notes/close-async.md",
      1000,
      buildLargeScript(64_000, { 32: "PERF113_CLOSE_ASYNC_TOKEN" }),
      { ftsQuietDebounceMs: 0 }
    )
    await db.flushSearchIndexAsync()
    // Also spawn searchWorker so both workers are active at shutdown.
    const hits = await db.querySearchIndexAsync("PERF113_CLOSE_ASYNC_TOKEN")
    expect(hits.map((r) => r.path)).toEqual(["notes/close-async.md"])
    expect(db.hasActiveFtsWorker).toBe(true)

    await db.closeAsync()
    expect(db.isClosed()).toBe(true)
    expect(db.hasActiveFtsWorker).toBe(false)

    // WAL file should be truncated (0 bytes or removed) after clean worker teardown.
    const walPath = path.join(vaultDir, ".havoc", "havoc.db-wal")
    if (existsSync(walPath)) {
      expect(statSync(walPath).size).toBe(0)
    }

    // Reopen, queue pending work + sync close(), then reopen to confirm flushed data.
    const db2 = new HavocDatabase(vaultDir)
    db2.upsertSearchContent(
      "notes/close-sync.md",
      2000,
      "PERF113_CLOSE_SYNC_TOKEN",
      { ftsQuietDebounceMs: 60_000 }
    )
    db2.close()
    expect(db2.isClosed()).toBe(true)
    expect(db2.hasActiveFtsWorker).toBe(false)

    const db3 = new HavocDatabase(vaultDir)
    cleanups.push(() => db3.closeAsync())
    expect(db3.querySearchIndex("PERF113_CLOSE_SYNC_TOKEN").map((r) => r.path)).toEqual([
      "notes/close-sync.md",
    ])
    expect(db3.pendingFtsCount).toBe(0)
  })

  test("falls back transparently to in-process indexing on :memory: DBs and when worker startup is unavailable", async () => {
    // 1. :memory: database
    const memDb = new HavocDatabase(":memory:")
    cleanups.push(() => memDb.closeAsync())

    memDb.upsertSearchContent(
      "notes/mem.md",
      1000,
      "PERF113_MEMORY_FALLBACK_TOKEN",
      { ftsQuietDebounceMs: 0 }
    )
    await memDb.flushSearchIndexAsync()

    expect(memDb.hasActiveFtsWorker).toBe(false)
    expect(memDb.ftsWorkerIndexCount).toBe(0)
    expect(memDb.pendingFtsCount).toBe(0)
    expect(
      memDb.querySearchIndex("PERF113_MEMORY_FALLBACK_TOKEN").map((r) => r.path)
    ).toEqual(["notes/mem.md"])

    memDb.deleteSearchContent("notes/mem.md")
    expect(memDb.querySearchIndex("PERF113_MEMORY_FALLBACK_TOKEN")).toEqual([])
    expect(memDb.pendingFtsOrphanCount).toBe(0)

    // 2. Simulated worker unavailability on an on-disk WAL DB
    const vaultDir = makeTempVault("havoc-perf113-fallback-")
    const diskDb = new HavocDatabase(vaultDir)
    cleanups.push(() => diskDb.closeAsync())

    const internals = diskDb as unknown as { ftsWorkerUnavailable: boolean }
    internals.ftsWorkerUnavailable = true

    diskDb.upsertSearchContent(
      "notes/fallback.md",
      1000,
      "PERF113_UNAVAILABLE_FALLBACK_TOKEN",
      { ftsQuietDebounceMs: 0 }
    )
    await diskDb.flushSearchIndexAsync()

    expect(diskDb.hasActiveFtsWorker).toBe(false)
    expect(diskDb.ftsWorkerIndexCount).toBe(0)
    expect(diskDb.pendingFtsCount).toBe(0)
    expect(
      diskDb
        .querySearchIndex("PERF113_UNAVAILABLE_FALLBACK_TOKEN")
        .map((r) => r.path)
    ).toEqual(["notes/fallback.md"])

    diskDb.deleteSearchContent("notes/fallback.md")
    expect(diskDb.querySearchIndex("PERF113_UNAVAILABLE_FALLBACK_TOKEN")).toEqual([])
    expect(diskDb.pendingFtsOrphanCount).toBe(0)
  })

  test.runIf(existsSync(compiledDbJs) && existsSync(compiledFtsWorkerJs))(
    "compiled dist/ftsWorker.js indexes, deletes orphans, and shuts down cleanly",
    async () => {
      const distMod = (await import(
        pathToFileURL(compiledDbJs).href
      )) as typeof import("../db.js")

      const vaultDir = makeTempVault("havoc-perf113-dist-")
      const db = new distMod.HavocDatabase(vaultDir)
      cleanups.push(() => db.closeAsync())

      const docPath = "scripts/dist-worker.md"
      const content = buildLargeScript(120_000, {
        64: "PERF113_DIST_HEAD_TOKEN",
        110_000: "PERF113_DIST_TAIL_TOKEN",
      })
      db.persistDocumentSave({
        document: {
          path: docPath,
          title: "Dist Worker Doc",
          kind: "script",
          frontmatterJson: null,
          author: "tester",
        },
        mtimeMs: 1000,
        content,
        ftsQuietDebounceMs: 0,
      })

      await db.flushSearchIndexAsync()

      expect(db.hasActiveFtsWorker).toBe(true)
      expect(db.ftsWorkerIndexCount).toBeGreaterThanOrEqual(1)
      expect(db.pendingFtsCount).toBe(0)
      expect(
        (await db.querySearchIndexAsync("PERF113_DIST_TAIL_TOKEN")).map((r) => r.path)
      ).toEqual([docPath])

      db.deleteSearchContent(docPath)
      await db.flushSearchIndexAsync()

      expect(db.ftsWorkerDeleteCount).toBeGreaterThanOrEqual(1)
      expect(db.pendingFtsOrphanCount).toBe(0)
      expect(await db.querySearchIndexAsync("PERF113_DIST_HEAD_TOKEN")).toEqual([])

      await db.closeAsync()
      expect(db.hasActiveFtsWorker).toBe(false)
    }
  )
})
