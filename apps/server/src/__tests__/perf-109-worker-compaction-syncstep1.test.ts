import { createServer, type Server } from "node:http"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath, pathToFileURL } from "node:url"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import { afterEach, describe, expect, test, vi } from "vitest"
import { WebSocket } from "ws"
import * as syncProtocol from "y-protocols/sync"
import * as Y from "yjs"
import { CollabHub, type CollabHubOptions } from "../collab.js"
import { HavocDatabase } from "../db.js"

const MESSAGE_SYNC = 0

function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix))
}

async function startCollabServer(
  hub: CollabHub
): Promise<{ server: Server; port: number; closeServer: () => Promise<void> }> {
  const server = createServer((_req, res) => {
    res.writeHead(404)
    res.end()
  })
  server.on("upgrade", (req, socket, head) => {
    if (!hub.handleUpgrade(req, socket, head)) {
      socket.destroy()
    }
  })
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : 0
  return {
    server,
    port,
    closeServer: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

async function connectYjsClient(url: string, doc: Y.Doc): Promise<WebSocket> {
  return await new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(url, { origin: "http://127.0.0.1:5173" })
    ws.binaryType = "arraybuffer"

    const onUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === "remote" || ws.readyState !== WebSocket.OPEN) return
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, MESSAGE_SYNC)
      syncProtocol.writeUpdate(encoder, update)
      ws.send(encoding.toUint8Array(encoder))
    }
    doc.on("update", onUpdate)

    ws.on("message", (raw: ArrayBuffer | Buffer) => {
      const bytes =
        raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw)
      const decoder = decoding.createDecoder(bytes)
      const messageType = decoding.readVarUint(decoder)
      if (messageType !== MESSAGE_SYNC) return
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, MESSAGE_SYNC)
      syncProtocol.readSyncMessage(decoder, encoder, doc, "remote")
      if (encoding.length(encoder) > 1 && ws.readyState === WebSocket.OPEN) {
        ws.send(encoding.toUint8Array(encoder))
      }
    })

    ws.on("close", () => {
      doc.off("update", onUpdate)
    })

    ws.once("open", () => {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, MESSAGE_SYNC)
      syncProtocol.writeSyncStep1(encoder, doc)
      ws.send(encoding.toUint8Array(encoder))
      resolve(ws)
    })
    ws.once("error", reject)
  })
}

async function openRawSocket(url: string): Promise<WebSocket> {
  return await new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(url, { origin: "http://127.0.0.1:5173" })
    ws.binaryType = "arraybuffer"
    ws.once("open", () => resolve(ws))
    ws.once("error", reject)
  })
}

function waitForClose(
  ws: WebSocket,
  timeoutMs = 3000
): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for socket close (${timeoutMs}ms)`)),
      timeoutMs
    )
    ws.once("close", (code, reasonBuf) => {
      clearTimeout(timer)
      resolve({ code, reason: reasonBuf.toString("utf8") })
    })
  })
}

describe("[#109] collabWorker off-thread Yjs compaction, WAL writes, and SyncStep1", () => {
  const cleanups: Array<() => Promise<void> | void> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      await fn()
    }
  })

  function setupWalEnv(options?: CollabHubOptions) {
    const root = makeTempDir("havoc-perf-109-")
    const vaultDir = path.join(root, "vault")
    mkdirSync(path.join(vaultDir, "notes"), { recursive: true })
    const db = new HavocDatabase(vaultDir)
    const hub = new CollabHub(vaultDir, db, options)
    cleanups.push(async () => {
      await hub.close().catch(() => undefined)
      db.close()
      rmSync(root, { recursive: true, force: true })
    })
    return { root, vaultDir, dbPath: db.dbPath, db, hub }
  }

  test("1. WAL DB offloads compact-and-save-room (no state copy back) and encode-sync-step1 off-thread with identical wire/error semantics", async () => {
    const { vaultDir, db, hub } = setupWalEnv({
      yjsSnapshotQuietMs: 50,
      yjsSnapshotMaxBytes: 1024,
      yjsSnapshotMinIntervalMs: 0,
      yjsCompactDeltaCount: 4,
      maxSyncStep1PerWindow: 4,
    })
    const { port, closeServer } = await startCollabServer(hub)
    cleanups.push(closeServer)

    const docPath = "notes/worker-wal.md"
    const seedText = `header\n${"x".repeat(4096)}\n`
    writeFileSync(path.join(vaultDir, docPath), seedText, "utf8")

    const saveSnapSpy = vi.spyOn(db, "saveYjsSnapshot")
    const workerCompactSpy = vi.spyOn(
      hub as unknown as {
        runWorkerCompactAndSaveOnce: (...args: unknown[]) => Promise<unknown>
      },
      "runWorkerCompactAndSaveOnce"
    )

    try {
      // Connect client 1 -> SyncStep1 must be served off-thread by collabWorker.
      const client1 = new Y.Doc()
      cleanups.push(() => client1.destroy())
      const ws1 = await connectYjsClient(
        `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`,
        client1
      )
      cleanups.push(() => {
        if (ws1.readyState === WebSocket.OPEN) ws1.close()
      })

      await vi.waitFor(() =>
        expect(client1.getText("markdown").toString()).toBe(seedText)
      )
      expect(hub.collabWorkerHydrationCount).toBeGreaterThanOrEqual(1)
      expect(hub.collabWorkerSyncStep1Count).toBeGreaterThanOrEqual(1)

      // Clear initial disk-reconcile snapshot call before exercising compaction.
      saveSnapSpy.mockClear()

      // Drive 4 delta flushes to trigger yjsCompactDeltaCount === 4 compaction in collabWorker.
      const room = hub["rooms"].get(docPath)!
      for (let i = 0; i < 4; i++) {
        room.doc.transact(() => {
          const t = room.doc.getText("markdown")
          t.insert(t.length, `line-${i}:${"z".repeat(1200)}\n`)
        }, "test-client")
        if (i < 3) {
          await vi.waitFor(() =>
            expect(db.getYjsSnapshotStats(docPath).deltaCount).toBe(i + 1)
          )
        }
      }

      await vi.waitFor(
        () => expect(hub.collabWorkerCompactionCount).toBeGreaterThanOrEqual(1),
        { timeout: 3000, interval: 20 }
      )

      // Main-thread saveYjsSnapshot was NOT called on WAL compaction.
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)
      expect(db.getYjsSnapshotStats(docPath).snapshotCount).toBe(1)
      expect(db.getYjsSnapshotStats(docPath).deltaCount).toBe(0)

      // Worker result returned ONLY compact stateVector (no multi-KB state buffer transferred back).
      expect(workerCompactSpy).toHaveBeenCalled()
      const workerResult = (await workerCompactSpy.mock.results[0]!
        .value) as { status: string; state?: Uint8Array; stateVector?: Uint8Array }
      expect(workerResult.status).toBe("ok")
      expect(workerResult.state).toBeUndefined()
      expect(workerResult.stateVector).toBeInstanceOf(Uint8Array)

      // Connect client 2 -> receives full compacted + edited doc via worker SyncStep1.
      const sync1Before = hub.collabWorkerSyncStep1Count
      const client2 = new Y.Doc()
      cleanups.push(() => client2.destroy())
      const ws2 = await connectYjsClient(
        `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`,
        client2
      )
      cleanups.push(() => {
        if (ws2.readyState === WebSocket.OPEN) ws2.close()
      })
      await vi.waitFor(() =>
        expect(client2.getText("markdown").toString()).toContain("line-3:")
      )
      expect(hub.collabWorkerSyncStep1Count).toBeGreaterThan(sync1Before)

      // Malformed SyncStep1 payload -> closed with 1003 ("Malformed message").
      const badWs = await openRawSocket(
        `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`
      )
      cleanups.push(() => badWs.terminate())
      const badClosed = waitForClose(badWs)
      // MESSAGE_SYNC (0), messageYjsSyncStep1 (0), followed by truncated varUint8Array length=100
      badWs.send(new Uint8Array([MESSAGE_SYNC, syncProtocol.messageYjsSyncStep1, 100]))
      expect(await badClosed).toEqual({ code: 1003, reason: "Malformed message" })

      // Rate-limited SyncStep1 burst (> maxSyncStep1PerWindow=4) -> closed with 1008.
      const floodWs = await openRawSocket(
        `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`
      )
      cleanups.push(() => floodWs.terminate())
      const floodClosed = waitForClose(floodWs)
      const enc = encoding.createEncoder()
      encoding.writeVarUint(enc, MESSAGE_SYNC)
      syncProtocol.writeSyncStep1(enc, new Y.Doc())
      const validStep1 = encoding.toUint8Array(enc)
      for (let i = 0; i < 6; i++) {
        floodWs.send(validStep1)
      }
      expect(await floodClosed).toEqual({
        code: 1008,
        reason: "Sync rate limit exceeded",
      })
    } finally {
      saveSnapSpy.mockRestore()
      workerCompactSpy.mockRestore()
    }
  })

  test("2. Delta ID fencing preserves concurrent deltas (both maxDeltaId > 0 and maxDeltaId === 0) with zero data loss", async () => {
    const { vaultDir, db, hub } = setupWalEnv({
      yjsSnapshotQuietMs: 60_000,
      yjsSnapshotMaxBytes: 1024 * 1024,
      yjsSnapshotMinIntervalMs: 0,
      yjsCompactDeltaCount: 64,
    })

    // Part A: maxDeltaId > 0 via real in-flight worker compaction race.
    const docPathA = "notes/fenced-gt-zero.md"
    writeFileSync(path.join(vaultDir, docPathA), "base\n", "utf8")
    const roomA = await hub["loadRoomAsync"](docPathA)

    // Persist 2 deltas into yjs_snapshot_updates so lastPersistedDeltaId > 0.
    roomA.doc.transact(() => {
      roomA.doc.getText("markdown").insert(5, "delta1\n")
    }, "test-client")
    await hub["appendRoomSnapshotUpdates"](roomA)
    roomA.doc.transact(() => {
      roomA.doc.getText("markdown").insert(roomA.doc.getText("markdown").length, "delta2\n")
    }, "test-client")
    await hub["appendRoomSnapshotUpdates"](roomA)

    const preFenceMaxId = roomA.lastPersistedDeltaId
    expect(preFenceMaxId).toBeGreaterThan(0)
    expect(db.getYjsSnapshotStats(docPathA).deltaCount).toBe(2)

    // Start async worker compaction (captures maxDeltaId = preFenceMaxId).
    const compactPromise = hub["compactRoomSnapshotAsync"](roomA)

    // Immediately append a concurrent delta while worker compaction is in flight!
    roomA.doc.transact(() => {
      roomA.doc
        .getText("markdown")
        .insert(roomA.doc.getText("markdown").length, "CONCURRENT_AFTER_FENCE\n")
    }, "test-client")
    const appendedConcurrent = await hub["appendRoomSnapshotUpdates"](roomA)
    expect(appendedConcurrent).toBe(true)
    expect(roomA.lastPersistedDeltaId).toBeGreaterThan(preFenceMaxId)

    const compactOk = await compactPromise
    expect(compactOk).toBe(true)
    expect(hub.collabWorkerCompactionCount).toBeGreaterThanOrEqual(1)

    // The concurrent delta (id > preFenceMaxId) MUST survive fenced pruning!
    const statsAfter = db.getYjsSnapshotStats(docPathA)
    expect(statsAfter.snapshotCount).toBe(1)
    expect(statsAfter.deltaCount).toBe(1)
    expect(roomA.uncompactedDeltaCount).toBe(1)

    // Replaying base + surviving delta from SQLite yields exact complete text!
    const bundleA = db.getYjsSnapshotWithUpdates(docPathA)
    expect(bundleA).not.toBeNull()
    expect(bundleA!.baseSnapshot).not.toBeNull()
    expect(bundleA!.updates.length).toBe(1)
    const verifyA = new Y.Doc()
    cleanups.push(() => verifyA.destroy())
    Y.applyUpdate(verifyA, bundleA!.baseSnapshot!)
    for (const u of bundleA!.updates) {
      Y.applyUpdate(verifyA, u)
    }
    expect(verifyA.getText("markdown").toString()).toBe(
      "base\ndelta1\ndelta2\nCONCURRENT_AFTER_FENCE\n"
    )

    // Part B: maxDeltaId === 0 preserves a concurrently appended delta (deletes ZERO rows).
    const docPathB = "notes/fenced-zero.md"
    const docB = new Y.Doc()
    cleanups.push(() => docB.destroy())
    docB.getText("markdown").insert(0, "seed-b\n")
    const baseStateB = Y.encodeStateAsUpdate(docB)

    // Simulate a delta arriving concurrently after compaction started with maxDeltaId === 0.
    let concurrentDeltaB: Uint8Array = new Uint8Array()
    docB.once("update", (u: Uint8Array) => {
      concurrentDeltaB = u
    })
    docB.getText("markdown").insert(7, "concurrent-zero-fence\n")
    db.appendYjsSnapshotUpdates(docPathB, [concurrentDeltaB], { requireBase: false })

    const txRes = db.saveYjsSnapshotFenced(docPathB, baseStateB, { maxDeltaId: 0 })
    expect(txRes.remainingDeltaCount).toBe(1)
    expect(txRes.remainingDeltaBytes).toBe(concurrentDeltaB.byteLength)

    const bundleB = db.getYjsSnapshotWithUpdates(docPathB)
    expect(bundleB).not.toBeNull()
    expect(bundleB!.updates.length).toBe(1)
    const verifyB = new Y.Doc()
    cleanups.push(() => verifyB.destroy())
    Y.applyUpdate(verifyB, bundleB!.baseSnapshot!)
    for (const u of bundleB!.updates) {
      Y.applyUpdate(verifyB, u)
    }
    expect(verifyB.getText("markdown").toString()).toBe(
      "seed-b\nconcurrent-zero-fence\n"
    )
  })

  test("3. Concurrent pendingSnapshotUpdates arriving during async compaction are retained and persisted", async () => {
    const { vaultDir, db, hub } = setupWalEnv({
      yjsSnapshotQuietMs: 60_000,
      yjsSnapshotMaxBytes: 1024 * 1024,
      yjsSnapshotMinIntervalMs: 0,
    })

    const docPath = "notes/concurrent-pending.md"
    writeFileSync(path.join(vaultDir, docPath), "initial\n", "utf8")
    const room = await hub["loadRoomAsync"](docPath)

    // Make pre-compaction edit, then launch async compaction.
    room.doc.transact(() => {
      room.doc.getText("markdown").insert(8, "pre-compact\n")
    }, "test-client")

    const compactPromise = hub["compactRoomSnapshotAsync"](room)
    expect(room.compactionPromise).not.toBeNull()

    // While compaction is in flight, apply another edit that stays in pendingSnapshotUpdates.
    room.doc.transact(() => {
      room.doc
        .getText("markdown")
        .insert(room.doc.getText("markdown").length, "DURING_COMPACTION_PENDING\n")
    }, "test-client")

    expect(room.pendingSnapshotUpdates.length).toBeGreaterThanOrEqual(1)

    const ok = await compactPromise
    expect(ok).toBe(true)

    // The concurrent edit MUST still be pending (NOT cleared by the finished compaction).
    expect(room.pendingSnapshotUpdates.length).toBeGreaterThanOrEqual(1)
    expect(room.snapshotDirty).toBe(true)

    // Flushing afterwards persists the concurrent edit cleanly.
    await hub["flushRoomSnapshotAsync"](room, { mode: "compact" })
    const bundle = db.getYjsSnapshotWithUpdates(docPath)
    expect(bundle).not.toBeNull()
    const verify = new Y.Doc()
    cleanups.push(() => verify.destroy())
    Y.applyUpdate(verify, bundle!.baseSnapshot!)
    for (const u of bundle!.updates) Y.applyUpdate(verify, u)
    expect(verify.getText("markdown").toString()).toBe(
      "initial\npre-compact\nDURING_COMPACTION_PENDING\n"
    )
  })

  test("4. Discard race safety: closeRoom({ discard: true }) and withRoomDiscarded leave zero snapshot rows", async () => {
    const { vaultDir, db, hub } = setupWalEnv({
      yjsSnapshotQuietMs: 60_000,
      yjsSnapshotMaxBytes: 1024 * 1024,
      yjsSnapshotMinIntervalMs: 0,
    })

    // Case A: closeRoom({ discard: true }) racing an in-flight worker compaction.
    const docPathA = "notes/discard-race-a.md"
    writeFileSync(path.join(vaultDir, docPathA), "discard-a\n", "utf8")
    const roomA = await hub["loadRoomAsync"](docPathA)
    roomA.doc.transact(() => {
      roomA.doc.getText("markdown").insert(10, "A".repeat(32 * 1024))
    }, "test-client")

    // Fire compaction and immediately discard without awaiting compaction first.
    const inflightA = hub["compactRoomSnapshotAsync"](roomA)
    await hub.closeRoom(docPathA, { discard: true })
    await inflightA.catch(() => false)
    // Wait briefly to confirm no late worker commit resurrects the row.
    await new Promise((r) => setTimeout(r, 80))

    expect(db.getYjsSnapshotWithUpdates(docPathA)).toBeNull()
    expect(db.getYjsSnapshotStats(docPathA)).toEqual({
      snapshotCount: 0,
      snapshotBytes: 0,
      deltaCount: 0,
      deltaBytes: 0,
      totalBytes: 0,
    })

    // Case B: withRoomDiscarded racing an in-flight worker compaction.
    const docPathB = "notes/discard-race-b.md"
    writeFileSync(path.join(vaultDir, docPathB), "discard-b\n", "utf8")
    const roomB = await hub["loadRoomAsync"](docPathB)
    roomB.doc.transact(() => {
      roomB.doc.getText("markdown").insert(10, "B".repeat(32 * 1024))
    }, "test-client")

    const inflightB = hub["compactRoomSnapshotAsync"](roomB)
    await hub.withRoomDiscarded(docPathB, async () => {
      db.deleteYjsSnapshot(docPathB)
    })
    await inflightB.catch(() => false)
    await new Promise((r) => setTimeout(r, 80))

    expect(db.getYjsSnapshotWithUpdates(docPathB)).toBeNull()
    expect(db.getYjsSnapshotStats(docPathB)).toEqual({
      snapshotCount: 0,
      snapshotBytes: 0,
      deltaCount: 0,
      deltaBytes: 0,
      totalBytes: 0,
    })
  })

  test("5. SQLITE_BUSY / transient lock handling retries cleanly via busy_timeout and needsCompaction without data loss", async () => {
    const { vaultDir, dbPath, db, hub } = setupWalEnv({
      yjsSnapshotQuietMs: 60,
      yjsSnapshotMaxBytes: 1024 * 1024,
      yjsSnapshotMinIntervalMs: 0,
    })

    const docPath = "notes/sqlite-busy.md"
    writeFileSync(path.join(vaultDir, docPath), "busy-seed\n", "utf8")
    const room = await hub["loadRoomAsync"](docPath)

    // Subcase A: Short external write lock held for 150ms -> worker's busy_timeout (5000ms) waits & commits cleanly.
    const locker = new DatabaseSync(dbPath, { timeout: 5000 })
    cleanups.push(() => {
      try {
        locker.close()
      } catch {
        // Already closed.
      }
    })
    locker.exec("BEGIN IMMEDIATE")
    locker.exec(
      "INSERT OR REPLACE INTO yjs_snapshots (doc_path, state, updated_at, bytes) VALUES ('notes/__lock_probe__.md', X'00', 1, 1)"
    )

    room.doc.transact(() => {
      room.doc.getText("markdown").insert(10, "after-short-lock\n")
    }, "test-client")

    const lockCompact = hub["compactRoomSnapshotAsync"](room)
    setTimeout(() => {
      try {
        locker.exec("ROLLBACK")
      } catch {
        // Ignore if already rolled back.
      }
    }, 150)

    expect(await lockCompact).toBe(true)
    expect(hub.collabWorkerCompactionCount).toBeGreaterThanOrEqual(1)
    locker.close()

    // Subcase B: Worker returns busy: true (transient SQLITE_BUSY past timeout) ->
    // sets needsCompaction = true, retains pending updates, schedules retry, and succeeds on retry.
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on("unhandledRejection", onUnhandled)

    const origRunWorker = (
      hub as unknown as {
        runWorkerCompactAndSaveOnce: (
          r: typeof room,
          p: { epoch: number; targetSeq: number; updatedAt: number }
        ) => Promise<unknown>
      }
    ).runWorkerCompactAndSaveOnce.bind(hub)

    let injectedBusy = false
    const spy = vi
      .spyOn(
        hub as unknown as {
          runWorkerCompactAndSaveOnce: (
            r: typeof room,
            p: { epoch: number; targetSeq: number; updatedAt: number }
          ) => Promise<unknown>
        },
        "runWorkerCompactAndSaveOnce"
      )
      .mockImplementation(async (r, p) => {
        if (!injectedBusy) {
          injectedBusy = true
          return {
            type: "compact-and-save-room-result",
            id: 999999,
            docPath: r.docPath,
            epoch: p.epoch,
            status: "ok",
            stateVector: Y.encodeStateVector(r.doc),
            bytes: 128,
            updatedAt: p.updatedAt,
            syncedSeq: p.targetSeq,
            remainingDeltaCount: 0,
            remainingDeltaBytes: 0,
            quotaExceeded: false,
            busy: true,
          }
        }
        return await origRunWorker(r, p)
      })

    try {
      room.doc.transact(() => {
        room.doc
          .getText("markdown")
          .insert(room.doc.getText("markdown").length, "RECOVERED_AFTER_BUSY\n")
      }, "test-client")

      const firstAttempt = await hub["compactRoomSnapshotAsync"](room)
      expect(firstAttempt).toBe(false)
      expect(room.needsCompaction).toBe(true)
      expect(room.snapshotDirty).toBe(true)
      expect(room.pendingSnapshotUpdates.length).toBeGreaterThanOrEqual(1)

      // Scheduled retry runs automatically and persists the exact state.
      await vi.waitFor(() => expect(room.needsCompaction).toBe(false), {
        timeout: 3000,
        interval: 25,
      })

      const bundle = db.getYjsSnapshotWithUpdates(docPath)
      expect(bundle).not.toBeNull()
      const verify = new Y.Doc()
      cleanups.push(() => verify.destroy())
      Y.applyUpdate(verify, bundle!.baseSnapshot!)
      for (const u of bundle!.updates) Y.applyUpdate(verify, u)
      expect(verify.getText("markdown").toString()).toBe(
        "busy-seed\nafter-short-lock\nRECOVERED_AFTER_BUSY\n"
      )
      expect(unhandled).toEqual([])
    } finally {
      spy.mockRestore()
      process.off("unhandledRejection", onUnhandled)
    }
  })

  test("6. :memory: DB and worker-unavailable fallback paths pass cleanly for compaction and SyncStep1", async () => {
    // Part A: :memory: DB fallback
    const memVault = makeTempDir("havoc-perf-109-mem-")
    mkdirSync(path.join(memVault, "notes"), { recursive: true })
    const memDb = new HavocDatabase(":memory:")
    const memHub = new CollabHub(memVault, memDb, {
      yjsSnapshotQuietMs: 40,
      yjsSnapshotMaxBytes: 32,
      yjsSnapshotMinIntervalMs: 0,
      yjsCompactDeltaCount: 2,
    })
    cleanups.push(async () => {
      await memHub.close().catch(() => undefined)
      memDb.close()
      rmSync(memVault, { recursive: true, force: true })
    })

    const { port: memPort, closeServer: closeMemServer } =
      await startCollabServer(memHub)
    cleanups.push(closeMemServer)

    const memDocPath = "notes/mem-fallback.md"
    writeFileSync(path.join(memVault, memDocPath), "mem-seed\n", "utf8")

    const memClient = new Y.Doc()
    cleanups.push(() => memClient.destroy())
    const memWs = await connectYjsClient(
      `ws://127.0.0.1:${memPort}/collab/${encodeURIComponent(memDocPath)}`,
      memClient
    )
    cleanups.push(() => {
      if (memWs.readyState === WebSocket.OPEN) memWs.close()
    })

    await vi.waitFor(() =>
      expect(memClient.getText("markdown").toString()).toBe("mem-seed\n")
    )
    expect(memHub.collabWorkerSyncStep1Count).toBe(0)

    const memSaveSpy = vi.spyOn(memDb, "saveYjsSnapshot")
    memClient.getText("markdown").insert(9, "edit-1-" + "m".repeat(48) + "\n")
    memClient
      .getText("markdown")
      .insert(memClient.getText("markdown").length, "edit-2-" + "m".repeat(48) + "\n")
    await vi.waitFor(() => expect(memSaveSpy).toHaveBeenCalled(), {
      timeout: 2000,
      interval: 20,
    })
    expect(memHub.collabWorkerCompactionCount).toBe(0)
    expect(memDb.getYjsSnapshotStats(memDocPath).deltaCount).toBe(0)
    memSaveSpy.mockRestore()

    // Part B: On-disk WAL DB with worker unavailable -> main-thread fallback
    const { vaultDir: walVault, db: walDb, hub: walHub } = setupWalEnv({
      yjsSnapshotQuietMs: 40,
      yjsSnapshotMaxBytes: 32,
      yjsSnapshotMinIntervalMs: 0,
      yjsCompactDeltaCount: 2,
    })
    ;(walHub as unknown as { collabWorkerUnavailable: boolean }).collabWorkerUnavailable =
      true
    const { port: walPort, closeServer: closeWalServer } =
      await startCollabServer(walHub)
    cleanups.push(closeWalServer)

    const walDocPath = "notes/no-worker.md"
    writeFileSync(path.join(walVault, walDocPath), "wal-no-worker\n", "utf8")

    const walClient = new Y.Doc()
    cleanups.push(() => walClient.destroy())
    const walWs = await connectYjsClient(
      `ws://127.0.0.1:${walPort}/collab/${encodeURIComponent(walDocPath)}`,
      walClient
    )
    cleanups.push(() => {
      if (walWs.readyState === WebSocket.OPEN) walWs.close()
    })

    await vi.waitFor(() =>
      expect(walClient.getText("markdown").toString()).toBe("wal-no-worker\n")
    )
    expect(walHub.collabWorkerSyncStep1Count).toBe(0)

    const walSaveSpy = vi.spyOn(walDb, "saveYjsSnapshot")
    walClient.getText("markdown").insert(14, "fb-1-" + "w".repeat(48) + "\n")
    walClient
      .getText("markdown")
      .insert(walClient.getText("markdown").length, "fb-2-" + "w".repeat(48) + "\n")
    await vi.waitFor(() => expect(walSaveSpy).toHaveBeenCalled(), {
      timeout: 2000,
      interval: 20,
    })
    expect(walHub.collabWorkerCompactionCount).toBe(0)
    expect(walDb.getYjsSnapshotStats(walDocPath).deltaCount).toBe(0)
    walSaveSpy.mockRestore()
  })

  test("7. close() drains/cancels in-flight worker writes before releasing DB locks and exiting cleanly", async () => {
    const root = makeTempDir("havoc-perf-109-close-")
    const vaultDir = path.join(root, "vault")
    mkdirSync(path.join(vaultDir, "notes"), { recursive: true })
    const db = new HavocDatabase(vaultDir)
    const hub = new CollabHub(vaultDir, db, {
      yjsSnapshotQuietMs: 60_000,
      yjsSnapshotMaxBytes: 1024 * 1024,
      yjsSnapshotMinIntervalMs: 0,
    })

    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on("unhandledRejection", onUnhandled)

    try {
      const paths = [
        "notes/close-1.md",
        "notes/close-2.md",
        "notes/close-3.md",
      ]
      const rooms = []
      for (const p of paths) {
        writeFileSync(path.join(vaultDir, p), `seed-${p}\n`, "utf8")
        rooms.push(await hub["loadRoomAsync"](p))
      }

      // Queue edits and kick off concurrent worker compactions across all rooms.
      const inflight: Array<Promise<boolean>> = []
      for (let i = 0; i < rooms.length; i++) {
        const room = rooms[i]!
        room.doc.transact(() => {
          room.doc
            .getText("markdown")
            .insert(room.doc.getText("markdown").length, `final-edit-${i}\n`)
        }, "test-client")
        inflight.push(hub["compactRoomSnapshotAsync"](room))
      }

      // Immediately shut down the hub while worker compactions are in flight.
      await hub.close()
      await Promise.allSettled(inflight)

      expect(hub.hasActiveCollabWorker).toBe(false)
      expect(hub.pendingCollabWorkerJobCount).toBe(0)
      expect(unhandled).toEqual([])

      // Every room's final state must be durably persisted in SQLite!
      for (let i = 0; i < paths.length; i++) {
        const p = paths[i]!
        const bundle = db.getYjsSnapshotWithUpdates(p)
        expect(bundle).not.toBeNull()
        const check = new Y.Doc()
        Y.applyUpdate(check, bundle!.baseSnapshot!)
        for (const u of bundle!.updates) Y.applyUpdate(check, u)
        expect(check.getText("markdown").toString()).toBe(
          `seed-${p}\nfinal-edit-${i}\n`
        )
        check.destroy()
      }

      // Closing DB and immediately removing temp dir must succeed with zero SQLite file-lock leaks on Windows.
      db.close()
      rmSync(root, { recursive: true, force: true })
    } finally {
      process.off("unhandledRejection", onUnhandled)
      try {
        await hub.close()
      } catch {
        // Already closed.
      }
      try {
        db.close()
      } catch {
        // Already closed.
      }
      rmSync(root, { recursive: true, force: true })
    }
  })

  const compiledDistDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../dist"
  )
  const compiledCollabJs = path.join(compiledDistDir, "collab.js")
  const compiledDbJs = path.join(compiledDistDir, "db.js")

  test.runIf(existsSync(compiledCollabJs) && existsSync(compiledDbJs))(
    "8. Compiled dist/collabWorker.js loads yjsSnapshotStore.js and runs compaction + SyncStep1 cleanly under Node v22",
    async () => {
      const distDbMod = (await import(
        pathToFileURL(compiledDbJs).href
      )) as typeof import("../db.js")
      const distCollabMod = (await import(
        pathToFileURL(compiledCollabJs).href
      )) as typeof import("../collab.js")

      const root = makeTempDir("havoc-perf-109-dist-")
      const vaultDir = path.join(root, "vault")
      mkdirSync(path.join(vaultDir, "notes"), { recursive: true })
      const docPath = "notes/compiled-dist.md"
      writeFileSync(path.join(vaultDir, docPath), "compiled-seed\n", "utf8")

      const db = new distDbMod.HavocDatabase(vaultDir)
      const hub = new distCollabMod.CollabHub(vaultDir, db, {
        yjsSnapshotQuietMs: 60_000,
        yjsSnapshotMaxBytes: 1024 * 1024,
        yjsSnapshotMinIntervalMs: 0,
      })

      try {
        const room = await hub["loadRoomAsync"](docPath)
        expect(hub.collabWorkerHydrationCount).toBe(1)

        room.doc.transact(() => {
          room.doc.getText("markdown").insert(14, "dist-edit-1\n")
        }, "test-client")
        await hub["appendRoomSnapshotUpdates"](room)

        room.doc.transact(() => {
          room.doc
            .getText("markdown")
            .insert(room.doc.getText("markdown").length, "dist-edit-2\n")
        }, "test-client")

        const compacted = await hub["compactRoomSnapshotAsync"](room)
        expect(compacted).toBe(true)
        expect(hub.collabWorkerCompactionCount).toBe(1)
        expect(db.getYjsSnapshotStats(docPath).deltaCount).toBe(0)
        expect(db.getYjsSnapshotStats(docPath).snapshotCount).toBe(1)

        const enc = encoding.createEncoder()
        syncProtocol.writeSyncStep1(enc, new Y.Doc())
        const fullFrame = encoding.toUint8Array(enc)
        const dec = decoding.createDecoder(fullFrame)
        decoding.readVarUint(dec)
        const payload = fullFrame.slice(dec.pos)

        const syncRes = await hub["runWorkerEncodeSyncStep1Once"](room, payload)
        expect(syncRes).not.toBeNull()
        expect(syncRes!.status).toBe("ok")
        if (syncRes!.status === "ok") {
          const clientDoc = new Y.Doc()
          try {
            const rDec = decoding.createDecoder(syncRes!.reply)
            expect(decoding.readVarUint(rDec)).toBe(MESSAGE_SYNC)
            const rEnc = encoding.createEncoder()
            syncProtocol.readSyncMessage(rDec, rEnc, clientDoc, "remote")
            expect(clientDoc.getText("markdown").toString()).toBe(
              "compiled-seed\ndist-edit-1\ndist-edit-2\n"
            )
          } finally {
            clientDoc.destroy()
          }
        }
      } finally {
        await hub.close()
        db.close()
        rmSync(root, { recursive: true, force: true })
      }
    }
  )
})
