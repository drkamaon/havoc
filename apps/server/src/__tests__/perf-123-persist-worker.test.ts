import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { afterEach, describe, expect, test, vi } from "vitest"
import { CollabHub } from "../collab.js"
import { HavocDatabase, RevisionQuotaError } from "../db.js"
import {
  VaultError,
  deleteVaultDocumentAsync,
  deleteVaultDocumentLockedAsync,
  writeVaultDocumentAsync,
  writeVaultDocumentWithQuotaAsync,
} from "../vault.js"

const testDir = path.dirname(fileURLToPath(import.meta.url))
const compiledDbJs = path.resolve(testDir, "../../dist/db.js")
const compiledPersistWorkerJs = path.resolve(
  testDir,
  "../../dist/persistWorker.js"
)

const DEFAULT_LIMITS = {
  maxVaultDocuments: 1000,
  maxVaultAssets: 1000,
  maxVaultDirectories: 1000,
  maxVaultTotalBytes: 64 * 1024 * 1024,
}

function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex")
}

function buildLargeDoc(targetBytes: number, markers: Record<number, string> = {}): string {
  const line =
    "Dialogue line with collaborative autosave content for worker persistence verification.\n"
  const chunks: string[] = []
  let bytes = 0
  let nextMarkerEntries = Object.entries(markers)
    .map(([offset, token]) => ({ offset: Number(offset), token }))
    .sort((a, b) => a.offset - b.offset)

  while (bytes < targetBytes) {
    while (nextMarkerEntries.length > 0 && bytes >= nextMarkerEntries[0]!.offset) {
      const m = nextMarkerEntries.shift()!
      const markerLine = `MARKER: ${m.token}\n`
      chunks.push(markerLine)
      bytes += Buffer.byteLength(markerLine, "utf8")
    }
    chunks.push(line)
    bytes += Buffer.byteLength(line, "utf8")
  }
  for (const m of nextMarkerEntries) {
    chunks.push(`MARKER: ${m.token}\n`)
  }
  return chunks.join("")
}

describe("perf-123: off-thread document persistence worker", () => {
  const tempDirs: string[] = []
  const cleanups: Array<() => void | Promise<void>> = []

  function makeTempVault(prefix = "havoc-perf123-"): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      try {
        await fn()
      } catch {
        // Ignore cleanup errors.
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // Ignore temp dir cleanup errors.
      }
    }
  })

  test("offloads persistDocumentSaveAsync and vault async writes to persistWorker without calling sync persistDocumentSave", async () => {
    const vaultDir = makeTempVault("havoc-perf123-basic-")
    const db = new HavocDatabase(vaultDir)
    cleanups.push(() => db.closeAsync())

    const syncSpy = vi.spyOn(db, "persistDocumentSave")

    const docPath = "scripts/worker-basic.md"
    const content = buildLargeDoc(120_000, {
      128: "PERF123_WORKER_HEAD_TOKEN",
      110_000: "PERF123_WORKER_TAIL_TOKEN",
    })
    const expectedHash = sha256Hex(content)

    const saved = await db.persistDocumentSaveAsync({
      document: {
        path: docPath,
        title: "Worker Basic",
        kind: "script",
        frontmatterJson: JSON.stringify({ chapter: 1 }),
        author: "collab",
      },
      mtimeMs: 123456.78,
      content,
      ftsQuietDebounceMs: 20,
      returnContentHash: true,
      revision: {
        message: "Auto-checkpoint",
        author: "collab",
        content,
      },
    })

    expect(syncSpy).not.toHaveBeenCalled()
    expect(db.hasActivePersistWorker).toBe(true)
    expect(db.persistWorkerSaveCount).toBe(1)
    expect(saved.revisionQuotaExceeded).toBe(false)
    expect(saved.revision).not.toBeNull()
    expect(saved.revision?.doc_path).toBe(docPath)
    expect(saved.revision?.message).toBe("Auto-checkpoint")
    expect(saved.contentHash).toBe(expectedHash)

    // Committed rows are immediately visible to main-thread reads & dirty-path search.
    const docRow = db.getDocument(docPath)
    expect(docRow?.title).toBe("Worker Basic")
    expect(docRow?.last_author).toBe("collab")
    const revRow = db.getRevision(saved.revision!.id)
    expect(revRow?.content_hash).toBe(expectedHash)
    expect(revRow?.content).toBe(content)

    const dirtyMatches = await db.querySearchIndexAsync("PERF123_WORKER_TAIL_TOKEN")
    expect(dirtyMatches.map((m) => m.path)).toEqual([docPath])

    // FTS worker drains and indexes the committed row cleanly.
    await db.flushSearchIndexAsync()
    expect(db.pendingFtsCount).toBe(0)
    expect(
      (await db.querySearchIndexAsync("PERF123_WORKER_HEAD_TOKEN")).map((m) => m.path)
    ).toEqual([docPath])

    // writeVaultDocumentWithQuotaAsync and writeVaultDocumentAsync also route via persistWorker.
    const quotaWritten = await writeVaultDocumentWithQuotaAsync(
      vaultDir,
      db,
      "notes/via-quota.md",
      "# Quota Note\n\nPERF123_QUOTA_WRITE_TOKEN\n",
      DEFAULT_LIMITS,
      {
        author: "editor",
        snapshotMessage: "Quota save",
        returnContentHash: true,
      }
    )
    expect(syncSpy).not.toHaveBeenCalled()
    expect(db.persistWorkerSaveCount).toBe(2)
    expect(quotaWritten.revision).not.toBeNull()
    expect(quotaWritten.contentHash).toBe(
      sha256Hex("# Quota Note\n\nPERF123_QUOTA_WRITE_TOKEN\n")
    )

    const plainWritten = await writeVaultDocumentAsync(
      vaultDir,
      db,
      "notes/via-plain.md",
      "# Plain Note\n\nPERF123_PLAIN_WRITE_TOKEN\n",
      {
        author: "editor",
        returnContentHash: true,
      }
    )
    expect(syncSpy).not.toHaveBeenCalled()
    expect(db.persistWorkerSaveCount).toBe(3)
    expect(plainWritten.contentHash).toBe(
      sha256Hex("# Plain Note\n\nPERF123_PLAIN_WRITE_TOKEN\n")
    )
  })

  test("rolls back atomically on SQL error without leaving partial rows or dirty FTS state", async () => {
    const vaultDir = makeTempVault("havoc-perf123-rollback-")
    const db = new HavocDatabase(vaultDir)
    cleanups.push(() => db.closeAsync())

    db.db.exec(`
      CREATE TRIGGER fail_perf123_rev
      BEFORE INSERT ON revisions
      WHEN NEW.doc_path = 'scripts/rollback-target.md'
      BEGIN
        SELECT RAISE(ABORT, 'simulated worker revision trigger failure');
      END;
    `)

    await expect(
      db.persistDocumentSaveAsync({
        document: {
          path: "scripts/rollback-target.md",
          title: "Should Rollback",
          kind: "script",
          frontmatterJson: null,
          author: "tester",
        },
        mtimeMs: 5000,
        content: "ROLLBACK_TOKEN_SHOULD_NOT_EXIST\n",
        ftsQuietDebounceMs: 0,
        revision: {
          message: "Trigger boom",
          author: "tester",
        },
      })
    ).rejects.toThrow(/simulated worker revision trigger failure/i)

    expect(db.getDocument("scripts/rollback-target.md")).toBeUndefined()
    expect(db.countRevisions("scripts/rollback-target.md")).toBe(0)
    expect(db.pendingFtsCount).toBe(0)
    expect(
      await db.querySearchIndexAsync("ROLLBACK_TOKEN_SHOULD_NOT_EXIST")
    ).toEqual([])
  })

  test("preserves RevisionQuotaError savepoint isolation, unisolated error reconstruction, deduplication, FIFO eviction, and vault quota checks", async () => {
    const vaultDir = makeTempVault("havoc-perf123-quota-")
    const db = new HavocDatabase(vaultDir, {
      maxRevisionsPerDoc: 3,
      maxTotalRevisions: 10,
      maxRevisionTotalBytes: 600,
    })
    cleanups.push(() => db.closeAsync())

    const docPath = "scripts/quota-doc.md"

    // 1. Seed revision #1.
    const r1 = await db.persistDocumentSaveAsync({
      document: {
        path: docPath,
        title: "Quota Doc",
        kind: "script",
        frontmatterJson: null,
        author: "alice",
      },
      mtimeMs: 1000,
      content: "alpha ".repeat(20),
      revision: { message: "v1", author: "alice" },
    })
    expect(r1.revision).not.toBeNull()
    expect(r1.revisionQuotaExceeded).toBe(false)

    // 2. Deduplication: same content + same message returns latest summary.
    const r1DupSameMsg = await db.persistDocumentSaveAsync({
      document: {
        path: docPath,
        title: "Quota Doc",
        kind: "script",
        frontmatterJson: null,
        author: "alice",
      },
      mtimeMs: 1001,
      content: "alpha ".repeat(20),
      revision: { message: "v1", author: "alice" },
    })
    expect(r1DupSameMsg.revision?.id).toBe(r1.revision!.id)
    expect(db.countRevisions(docPath)).toBe(1)

    // 3. Deduplication: same content + different message returns null unless force: true.
    const r1DupDiffMsg = await db.persistDocumentSaveAsync({
      document: {
        path: docPath,
        title: "Quota Doc",
        kind: "script",
        frontmatterJson: null,
        author: "alice",
      },
      mtimeMs: 1002,
      content: "alpha ".repeat(20),
      revision: { message: "v1-renamed", author: "alice" },
    })
    expect(r1DupDiffMsg.revision).toBeNull()
    expect(db.countRevisions(docPath)).toBe(1)

    // 4. Oversized revision is isolated via SAVEPOINT: doc & search content commit, revision skipped.
    const oversizedContent = "X".repeat(900) + "\nPERF123_OVERSIZED_DOC_TOKEN\n"
    const isolated = await db.persistDocumentSaveAsync({
      document: {
        path: docPath,
        title: "Quota Doc Oversized",
        kind: "script",
        frontmatterJson: null,
        author: "bob",
      },
      mtimeMs: 1003,
      content: oversizedContent,
      revision: { message: "too-big", author: "bob" },
    })
    expect(isolated.revision).toBeNull()
    expect(isolated.revisionQuotaExceeded).toBe(true)
    expect(db.getDocument(docPath)?.title).toBe("Quota Doc Oversized")
    expect(db.countRevisions(docPath)).toBe(1)
    expect(
      (await db.querySearchIndexAsync("PERF123_OVERSIZED_DOC_TOKEN")).map((r) => r.path)
    ).toEqual([docPath])

    // 5. Unisolated RevisionQuotaError reconstructs real RevisionQuotaError instance.
    await expect(
      db.persistDocumentSaveAsync({
        document: {
          path: "scripts/unisolated.md",
          title: "Unisolated",
          kind: "script",
          frontmatterJson: null,
          author: "bob",
        },
        mtimeMs: 1004,
        content: oversizedContent,
        revision: {
          message: "too-big-unisolated",
          author: "bob",
          isolateQuotaError: false,
        },
      })
    ).rejects.toBeInstanceOf(RevisionQuotaError)
    expect(db.getDocument("scripts/unisolated.md")).toBeUndefined()

    // 6. FIFO byte-quota eviction and per-doc retention cap (maxRevisionsPerDoc = 3).
    for (let i = 2; i <= 6; i++) {
      await db.persistDocumentSaveAsync({
        document: {
          path: docPath,
          title: `Quota Doc v${i}`,
          kind: "script",
          frontmatterJson: null,
          author: "alice",
        },
        mtimeMs: 1010 + i,
        content: `rev-${i}-` + "b".repeat(160),
        revision: { message: `v${i}`, author: "alice" },
      })
    }
    expect(db.countRevisions(docPath)).toBeLessThanOrEqual(3)
    expect(db.getTotalRevisionBytes()).toBeLessThanOrEqual(600)

    // 7. Vault byte quota rejection still returns VaultError(507, VAULT_QUOTA_EXCEEDED).
    await expect(
      writeVaultDocumentWithQuotaAsync(
        vaultDir,
        db,
        "notes/too-large-for-vault.md",
        "Z".repeat(5000),
        { ...DEFAULT_LIMITS, maxVaultTotalBytes: 256 }
      )
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof VaultError &&
        err.status === 507 &&
        err.code === "VAULT_QUOTA_EXCEEDED"
    )
  })

  test("handles concurrent autosaves, deletes, sync fencing, and ftsWorker indexing with zero SQLITE_BUSY errors and zero resurrected docs", async () => {
    const vaultDir = makeTempVault("havoc-perf123-concurrency-")
    const db = new HavocDatabase(vaultDir)
    cleanups.push(() => db.closeAsync())

    const busyErrors: unknown[] = []
    const recordError = (err: unknown) => {
      busyErrors.push(err)
    }

    // Launch a burst of concurrent async saves across multiple docs + interleaved deletes.
    const tasks: Array<Promise<void>> = []
    for (let i = 0; i < 16; i++) {
      const docPath = `notes/concurrent-${String(i).padStart(2, "0")}.md`
      tasks.push(
        (async () => {
          for (let v = 1; v <= 5; v++) {
            await writeVaultDocumentWithQuotaAsync(
              vaultDir,
              db,
              docPath,
              `---\nchapter: Doc ${i} v${v}\n---\n# Doc ${i} v${v}\n\nTOKEN_DOC_${i}_V${v}\n` +
                "payload ".repeat(200),
              DEFAULT_LIMITS,
              {
                author: "collab",
                snapshotMessage: v % 2 === 0 ? `checkpoint-${v}` : undefined,
                ftsQuietDebounceMs: 5,
              }
            )
          }
        })().catch(recordError)
      )
    }

    // Delete specific paths via both deleteVaultDocumentAsync and deleteVaultDocumentLockedAsync
    // while writes are flying, plus one sync deleteDocument fencing an in-flight persistDocumentSaveAsync.
    const deletedLockedPath = "notes/concurrent-03.md"
    const deletedAsyncPath = "notes/concurrent-07.md"
    const syncFencedPath = "notes/sync-fenced.md"

    const inFlightSyncFencedSaves = [
      db.persistDocumentSaveAsync({
        document: {
          path: syncFencedPath,
          title: "Fenced 1",
          kind: "note",
          frontmatterJson: null,
          author: "collab",
        },
        mtimeMs: 2001,
        content: "SYNC_FENCED_SHOULD_NOT_RESURRECT_1\n",
        ftsQuietDebounceMs: 0,
      }),
      db.persistDocumentSaveAsync({
        document: {
          path: syncFencedPath,
          title: "Fenced 2",
          kind: "note",
          frontmatterJson: null,
          author: "collab",
        },
        mtimeMs: 2002,
        content: "SYNC_FENCED_SHOULD_NOT_RESURRECT_2\n",
        ftsQuietDebounceMs: 0,
      }),
    ]
    // Sync deleteDocument must fence in-flight worker writes for syncFencedPath.
    db.deleteDocument(syncFencedPath)
    await Promise.all(inFlightSyncFencedSaves)

    await Promise.all(tasks)

    // Now delete locked & async targets and verify zero resurrection.
    await deleteVaultDocumentLockedAsync(vaultDir, db, deletedLockedPath)
    await deleteVaultDocumentAsync(vaultDir, db, deletedAsyncPath)

    await db.flushPersistWorkerAsync()
    await db.flushSearchIndexAsync()

    expect(busyErrors).toEqual([])
    expect(db.hasActivePersistWorker).toBe(true)
    expect(db.persistWorkerSaveCount).toBeGreaterThanOrEqual(70)

    expect(db.getDocument(syncFencedPath)).toBeUndefined()
    expect(db.getDocument(deletedLockedPath)).toBeUndefined()
    expect(db.getDocument(deletedAsyncPath)).toBeUndefined()
    expect(
      await db.querySearchIndexAsync("SYNC_FENCED_SHOULD_NOT_RESURRECT")
    ).toEqual([])
    expect(await db.querySearchIndexAsync("TOKEN_DOC_3_V5")).toEqual([])
    expect(await db.querySearchIndexAsync("TOKEN_DOC_7_V5")).toEqual([])

    // Surviving documents kept their latest version and are searchable.
    expect(db.getDocument("notes/concurrent-00.md")?.title).toBe("Doc 0 v5")
    expect(
      (await db.querySearchIndexAsync("TOKEN_DOC_0_V5")).map((r) => r.path)
    ).toEqual(["notes/concurrent-00.md"])
    expect(
      (await db.querySearchIndexAsync("TOKEN_DOC_15_V5")).map((r) => r.path)
    ).toEqual(["notes/concurrent-15.md"])
  })

  test("CollabHub persistRoomAsync skips redundant main-thread hashing via lastPersistedDocSeq and offloads hashing on length-changing edits", async () => {
    const vaultDir = makeTempVault("havoc-perf123-collab-")
    const db = new HavocDatabase(vaultDir)
    cleanups.push(() => db.closeAsync())

    const docPath = "scripts/collab-seq.md"
    const initialContent = "# Collab Seq Test\n\nInitial paragraph.\n"
    await writeVaultDocumentWithQuotaAsync(
      vaultDir,
      db,
      docPath,
      initialContent,
      DEFAULT_LIMITS,
      { author: "seed" }
    )

    const collab = new CollabHub(vaultDir, db)
    cleanups.push(() => collab.close())

    const syncPersistSpy = vi.spyOn(db, "persistDocumentSave")
    const room = await collab["getOrCreateRoomAsync"](docPath)
    const yTextToStringSpy = vi.spyOn(
      room.doc.getText("markdown") as { toString: () => string },
      "toString"
    )

    // 1. Unchanged room: persistRoomAsync skips Y.Text.toString() and main-thread SHA-256 completely.
    const skippedBefore = collab.persistRoomSkippedUnchangedCount
    const hashesBefore = collab.persistRoomMainThreadHashCount
    const workerSavesBefore = db.persistWorkerSaveCount

    await collab["persistRoomAsync"](room)

    expect(collab.persistRoomSkippedUnchangedCount).toBe(skippedBefore + 1)
    expect(collab.persistRoomMainThreadHashCount).toBe(hashesBefore)
    expect(yTextToStringSpy).not.toHaveBeenCalled()
    expect(db.persistWorkerSaveCount).toBe(workerSavesBefore)
    expect(syncPersistSpy).not.toHaveBeenCalled()

    // 2. Length-changing edit: persists via persistWorker with ZERO main-thread SHA-256!
    room.doc.transact(() => {
      room.doc.getText("markdown").insert(initialContent.length, "Added line via collab.\n")
    })
    await collab["persistRoomAsync"](room)

    expect(collab.persistRoomMainThreadHashCount).toBe(hashesBefore)
    expect(db.persistWorkerSaveCount).toBe(workerSavesBefore + 1)
    expect(syncPersistSpy).not.toHaveBeenCalled()
    expect(room.lastPersistedDocSeq).toBe(room.docSeq)
    expect(room.lastPersistedMarkdownHash).toBe(
      sha256Hex(initialContent + "Added line via collab.\n")
    )

    // 3. Subsequent persistRoomAsync with no further edits skips toString() & hashing again.
    yTextToStringSpy.mockClear()
    await collab["persistRoomAsync"](room)
    expect(collab.persistRoomSkippedUnchangedCount).toBe(skippedBefore + 2)
    expect(yTextToStringSpy).not.toHaveBeenCalled()
    expect(db.persistWorkerSaveCount).toBe(workerSavesBefore + 1)

    // 4. Type-and-undo (same byte length as saved): checks hash once on main thread and skips disk + DB write.
    room.doc.transact(() => {
      room.doc.getText("markdown").insert(0, "TEMP")
    })
    room.doc.transact(() => {
      room.doc.getText("markdown").delete(0, 4)
    })
    await collab["persistRoomAsync"](room)
    expect(collab.persistRoomMainThreadHashCount).toBe(hashesBefore + 1)
    expect(db.persistWorkerSaveCount).toBe(workerSavesBefore + 1)
    expect(room.lastPersistedDocSeq).toBe(room.docSeq)
    expect(
      readFileSync(path.join(vaultDir, docPath), "utf8")
    ).toBe(initialContent + "Added line via collab.\n")
  })

  test("falls back transparently on :memory: DB and cleanly terminates persistWorker before WAL truncate on closeAsync and close", async () => {
    // 1. :memory: DB falls back to synchronous persistDocumentSave without spawning persistWorker.
    const memDb = new HavocDatabase(":memory:")
    cleanups.push(() => memDb.closeAsync())

    const memRes = await memDb.persistDocumentSaveAsync({
      document: {
        path: "notes/mem.md",
        title: "Memory Doc",
        kind: "note",
        frontmatterJson: null,
        author: "tester",
      },
      mtimeMs: 1000,
      content: "MEM_FALLBACK_TOKEN\n",
      returnContentHash: true,
      revision: { message: "mem-v1", author: "tester" },
    })
    expect(memDb.hasActivePersistWorker).toBe(false)
    expect(memDb.persistWorkerSaveCount).toBe(0)
    expect(memRes.revision).not.toBeNull()
    expect(memRes.contentHash).toBe(sha256Hex("MEM_FALLBACK_TOKEN\n"))
    expect(memDb.getDocument("notes/mem.md")?.title).toBe("Memory Doc")

    // 2. File-backed WAL DB closeAsync flushes, terminates persistWorker, and truncates WAL.
    const asyncVault = makeTempVault("havoc-perf123-close-async-")
    const asyncDb = new HavocDatabase(asyncVault)
    const pendingAsync = asyncDb.persistDocumentSaveAsync({
      document: {
        path: "notes/close-async.md",
        title: "Close Async",
        kind: "note",
        frontmatterJson: null,
        author: "tester",
      },
      mtimeMs: 2000,
      content: "CLOSE_ASYNC_DURABLE_TOKEN\n",
      revision: { message: "v1", author: "tester" },
    })
    await asyncDb.closeAsync()
    await pendingAsync
    expect(asyncDb.hasActivePersistWorker).toBe(false)

    const asyncWalPath = path.join(asyncVault, ".havoc", "havoc.db-wal")
    if (existsSync(asyncWalPath)) {
      expect(statSync(asyncWalPath).size).toBe(0)
    }

    // Reopen and verify the write was durably persisted before closeAsync finished.
    const reopened = new HavocDatabase(asyncVault)
    cleanups.push(() => reopened.closeAsync())
    expect(reopened.getDocument("notes/close-async.md")?.title).toBe("Close Async")
    expect(reopened.countRevisions("notes/close-async.md")).toBe(1)

    // 3. File-backed WAL DB sync close() cleanly terminates persistWorker before WAL truncate.
    const syncVault = makeTempVault("havoc-perf123-close-sync-")
    const syncDb = new HavocDatabase(syncVault)
    await syncDb.persistDocumentSaveAsync({
      document: {
        path: "notes/close-sync.md",
        title: "Close Sync",
        kind: "note",
        frontmatterJson: null,
        author: "tester",
      },
      mtimeMs: 3000,
      content: "CLOSE_SYNC_TOKEN\n",
    })
    expect(syncDb.hasActivePersistWorker).toBe(true)
    syncDb.close()
    expect(syncDb.hasActivePersistWorker).toBe(false)
    const syncWalPath = path.join(syncVault, ".havoc", "havoc.db-wal")
    if (existsSync(syncWalPath)) {
      expect(statSync(syncWalPath).size).toBe(0)
    }
  })

  test.runIf(existsSync(compiledDbJs) && existsSync(compiledPersistWorkerJs))(
    "compiled dist/persistWorker.js persists documents, creates revisions, and shuts down cleanly",
    async () => {
      const distMod = (await import(
        pathToFileURL(compiledDbJs).href
      )) as typeof import("../db.js")

      const vaultDir = makeTempVault("havoc-perf123-dist-")
      const db = new distMod.HavocDatabase(vaultDir)
      cleanups.push(() => db.closeAsync())

      const docPath = "scripts/dist-persist.md"
      const content = buildLargeDoc(80_000, {
        64: "PERF123_DIST_PERSIST_TOKEN",
      })
      const saved = await db.persistDocumentSaveAsync({
        document: {
          path: docPath,
          title: "Dist Persist Doc",
          kind: "script",
          frontmatterJson: null,
          author: "tester",
        },
        mtimeMs: 4000,
        content,
        ftsQuietDebounceMs: 0,
        returnContentHash: true,
        revision: {
          message: "dist-v1",
          author: "tester",
        },
      })

      expect(db.hasActivePersistWorker).toBe(true)
      expect(db.persistWorkerSaveCount).toBe(1)
      expect(saved.revision).not.toBeNull()
      expect(saved.contentHash).toBe(sha256Hex(content))

      await db.flushSearchIndexAsync()
      expect(
        (await db.querySearchIndexAsync("PERF123_DIST_PERSIST_TOKEN")).map(
          (r) => r.path
        )
      ).toEqual([docPath])

      await db.closeAsync()
      expect(db.hasActivePersistWorker).toBe(false)
    }
  )
})
