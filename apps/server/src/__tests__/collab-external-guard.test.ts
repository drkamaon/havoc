import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { CollabHub } from "../collab.js"
import { HavocDatabase, RevisionQuotaError } from "../db.js"
import {
  buildVaultTreeAsync,
  readVaultDocumentAsync,
  resetVaultWriteRecordsForRestart,
  writeVaultDocumentWithQuotaAsync,
} from "../vault.js"

const LIMITS = {
  maxVaultDocuments: 1000,
  maxVaultAssets: 1000,
  maxVaultDirectories: 1000,
  maxVaultTotalBytes: 64 * 1024 * 1024,
}
const DOC = "scripts/guard.md"
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/* eslint-disable @typescript-eslint/no-explicit-any */
describe.each([
  ["worker load path", false],
  ["main-thread load path", true],
])("autosave guard for outside edits (%s)", (_name, mainThread) => {
  let vaultDir: string
  let db: HavocDatabase
  let hubs: CollabHub[]
  const file = () => path.join(vaultDir, DOC)
  const disk = () => readFileSync(file(), "utf8")
  const external = () =>
    db
      .listRevisions(DOC, 100)
      .filter((r) => r.message === "External disk edit")
      .map((r) => ({ author: r.author, content: db.getRevision(r.id)!.content }))

  function newHub(): CollabHub {
    const hub = new CollabHub(vaultDir, db)
    if (mainThread) {
      vi.spyOn(hub as any, "canUseWorkerSqlite").mockReturnValue(false)
    }
    hubs.push(hub)
    return hub
  }
  async function seed(text: string) {
    await writeVaultDocumentWithQuotaAsync(vaultDir, db, DOC, text, LIMITS, {
      author: "seed",
    })
  }
  const open = (hub: CollabHub) => hub["getOrCreateRoomAsync"](DOC)
  const text = (room: Awaited<ReturnType<typeof open>>) =>
    room.doc.getText("markdown").toString()
  const append = (room: Awaited<ReturnType<typeof open>>, s: string) =>
    room.doc.transact(() => {
      const t = room.doc.getText("markdown")
      t.insert(t.length, s)
    })
  const save = (hub: CollabHub, room: Awaited<ReturnType<typeof open>>) =>
    hub["persistRoomAsync"](room)

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(os.tmpdir(), "havoc-extguard-"))
    db = new HavocDatabase(vaultDir)
    hubs = []
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    for (const h of hubs) await h.close().catch(() => undefined)
    await db.closeAsync().catch(() => undefined)
    rmSync(vaultDir, { recursive: true, force: true })
  })

  test("first save after opening keeps the outside version in history and the user's text in the file", async () => {
    await seed("one\n")
    const hub = newHub()
    const room = await open(hub)
    writeFileSync(file(), "one\nOUTSIDE\n")
    let updates = 0
    room.doc.on("update", () => updates++)
    append(room, "typed\n")
    updates = 0
    await save(hub, room)
    expect(updates).toBe(0)
    expect(disk()).toBe("one\ntyped\n")
    expect(text(room)).toBe("one\ntyped\n")
    expect(external()).toEqual([{ author: "disk", content: "one\nOUTSIDE\n" }])
  })

  test("later autosaves, and two outside edits in a row", async () => {
    await seed("a\n")
    const hub = newHub()
    const room = await open(hub)
    append(room, "b\n")
    await save(hub, room)
    append(room, "c\n")
    await save(hub, room)
    expect(external()).toEqual([])
    writeFileSync(file(), "OUT1\n")
    append(room, "d\n")
    await save(hub, room)
    writeFileSync(file(), "OUT2\n")
    append(room, "e\n")
    await save(hub, room)
    expect(disk()).toBe("a\nb\nc\nd\ne\n")
    expect(external().map((e) => e.content).sort()).toEqual(["OUT1\n", "OUT2\n"])
  })

  test("typing while the guarded save runs is not lost", async () => {
    await seed("a\n")
    const hub = newHub()
    const room = await open(hub)
    writeFileSync(file(), "OUT\n")
    append(room, "b\n")
    const p = save(hub, room)
    append(room, "during\n")
    await p
    await save(hub, room)
    expect(disk()).toBe("a\nb\nduring\n")
    expect(text(room)).toBe("a\nb\nduring\n")
    expect(external()).toEqual([{ author: "disk", content: "OUT\n" }])
  })

  test.each(["PUT", "restore"])(
    "open, type, %s, type: no outside entry and no repeated text",
    async (kind) => {
      await seed(Buffer.from([0xef, 0xbb, 0xbf]).toString("utf8") + "a\r\n")
      const hub = newHub()
      const room = await open(hub)
      append(room, "b\n")
      await save(hub, room)
      const saved = await writeVaultDocumentWithQuotaAsync(
        vaultDir,
        db,
        DOC,
        "api\n",
        LIMITS,
        { author: "user", snapshotMessage: kind === "PUT" ? undefined : "Restore" }
      )
      await hub.pushExternalContent(saved.path, saved.content)
      expect(text(room)).toBe("api\n")
      append(room, "c\n")
      await save(hub, room)
      expect(disk()).toBe("api\nc\n")
      expect(text(room)).toBe("api\nc\n")
      expect(external()).toEqual([])
    }
  )

  test("an autosave already waiting when a PUT arrives does not overwrite it", async () => {
    await seed("a\n")
    const hub = newHub()
    const room = await open(hub)
    append(room, "typed\n")
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const orig = hub["flushRoomSnapshotAsync"].bind(hub)
    vi.spyOn(hub as any, "flushRoomSnapshotAsync").mockImplementationOnce(
      (async (...args: unknown[]) => {
        await gate
        return (orig as (...a: unknown[]) => unknown)(...args)
      }) as any
    )
    const p = save(hub, room)
    await sleep(20)
    const saved = await writeVaultDocumentWithQuotaAsync(
      vaultDir,
      db,
      DOC,
      "PUT\n",
      LIMITS,
      { author: "user" }
    )
    release()
    await p
    expect(disk()).toBe("PUT\n")
    await hub.pushExternalContent(saved.path, saved.content)
    await sleep(900)
    expect(disk()).toBe("PUT\n")
    expect(external()).toEqual([])
  })

  test("history copy fails (locked database): file untouched, later try saves both", async () => {
    await seed("a\n")
    const hub = newHub()
    const room = await open(hub)
    writeFileSync(file(), "OUT\n")
    append(room, "b\n")
    vi.spyOn(db, "createRevision").mockImplementationOnce(() => {
      throw new Error("database is locked")
    })
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    await save(hub, room)
    expect(disk()).toBe("OUT\n")
    expect(text(room)).toBe("a\nb\n")
    await save(hub, room)
    expect(disk()).toBe("a\nb\n")
    expect(external()).toEqual([{ author: "disk", content: "OUT\n" }])
  })

  test("outside version over the revision size limit: file untouched", async () => {
    await seed("a\n")
    const hub = newHub()
    const room = await open(hub)
    writeFileSync(file(), "BIG\n")
    append(room, "b\n")
    vi.spyOn(db, "createRevision").mockImplementation(() => {
      throw new RevisionQuotaError("too big")
    })
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    await save(hub, room)
    expect(disk()).toBe("BIG\n")
    expect(text(room)).toBe("a\nb\n")
  })

  test("outside version that is not valid UTF-8: file untouched", async () => {
    await seed("a\n")
    const hub = newHub()
    const room = await open(hub)
    const bad = Buffer.from([0x61, 0xff, 0xfe, 0x0a])
    writeFileSync(file(), bad)
    append(room, "b\n")
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    await save(hub, room)
    expect(readFileSync(file()).equals(bad)).toBe(true)
    expect(external()).toEqual([])
  })

  test("a failed file write, then another save", async () => {
    await seed("a\n")
    const hub = newHub()
    const room = await open(hub)
    append(room, "b\n")
    chmodSync(file(), 0o444)
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    await save(hub, room)
    chmodSync(file(), 0o644)
    expect(text(room)).toBe("a\nb\n")
    await save(hub, room)
    expect(disk()).toBe("a\nb\n")
    expect(text(room)).toBe("a\nb\n")
  })

  async function restart(): Promise<CollabHub> {
    for (const h of hubs) await h.close().catch(() => undefined)
    hubs = []
    await db.closeAsync()
    resetVaultWriteRecordsForRestart()
    db = new HavocDatabase(vaultDir)
    return newHub()
  }

  test("save, restart normally, edit again: no false entry", async () => {
    await seed("a\n")
    const hub1 = newHub()
    const room1 = await open(hub1)
    append(room1, "b\n")
    await save(hub1, room1)
    const hub2 = await restart()
    const room2 = await open(hub2)
    append(room2, "c\n")
    await save(hub2, room2)
    expect(disk()).toBe("a\nb\nc\n")
    expect(external()).toEqual([])
  })

  test("save, stop, change the file outside, start, edit: outside version kept", async () => {
    await seed("a\n")
    const hub1 = newHub()
    const room1 = await open(hub1)
    append(room1, "b\n")
    await save(hub1, room1)
    await hub1.close()
    writeFileSync(file(), "OUTSIDE\n")
    const hub2 = await restart()
    const room2 = await open(hub2)
    append(room2, "c\n")
    await save(hub2, room2)
    expect(disk()).toContain("c\n")
    expect(external()).toEqual([{ author: "disk", content: "OUTSIDE\n" }])
  })

  test("outside edit that Havoc indexes or reads before a restart is still kept", async () => {
    await seed("a\n")
    const hub1 = newHub()
    const room1 = await open(hub1)
    append(room1, "b\n")
    await save(hub1, room1)
    await hub1.close()
    writeFileSync(file(), "OUTSIDE\n")
    const later = new Date(Date.now() + 5000)
    utimesSync(file(), later, later)
    await buildVaultTreeAsync(vaultDir, db)
    await readVaultDocumentAsync(vaultDir, DOC)
    db.upsertSearchContent(DOC, later.getTime(), "OUTSIDE\n")
    await db.flushSearchIndexAsync()
    const hub2 = await restart()
    const room2 = await open(hub2)
    append(room2, "c\n")
    await save(hub2, room2)
    expect(external().map((e) => e.content)).toContain("OUTSIDE\n")
  })

  test("snapshot newer than the file (server died before the file write): recovered text survives", async () => {
    await seed("old\n")
    const hub1 = newHub()
    const room1 = await open(hub1)
    append(room1, "recovered\n")
    await hub1["flushRoomSnapshotAsync"](room1, { mode: "compact" })
    // Die before the file write: skip the final persist, keep the old file.
    vi.spyOn(hub1 as any, "persistRoomAsync").mockResolvedValue(undefined)
    expect(disk()).toBe("old\n")
    const hub2 = await restart()
    const room2 = await open(hub2)
    expect(text(room2)).toBe("old\nrecovered\n")
    append(room2, "next\n")
    await save(hub2, room2)
    expect(disk()).toBe("old\nrecovered\nnext\n")
    expect(external()).toEqual([])
  })

  test("a database save that fails after the file write adds no false entry", async () => {
    await seed("a\n")
    const hub = newHub()
    const room = await open(hub)
    append(room, "b\n")
    vi.spyOn(db, "persistDocumentSaveAsync").mockRejectedValueOnce(
      new Error("db down")
    )
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    await save(hub, room)
    expect(disk()).toBe("a\nb\n")
    append(room, "c\n")
    await save(hub, room)
    expect(disk()).toBe("a\nb\nc\n")
    expect(external()).toEqual([])
  })

  test.each([
    ["byte order mark", "\uFEFFhead\nbody\n", "\uFEFFhead\nbody\nx\ny\nz\n"],
    ["CRLF", "head\r\nbody\r\n", "head\r\nbody\r\nx\r\ny\r\nz\r\n"],
  ])(
    "%s: no entry after Havoc has saved, mark kept",
    async (kind, raw, expected) => {
      mkdirSync(path.dirname(file()), { recursive: true })
      writeFileSync(file(), raw)
      const hub = newHub()
      const room = await open(hub)
      append(room, "x\n")
      await save(hub, room)
      const afterFirst = external().length
      expect(afterFirst).toBe(0)
      append(room, "y\n")
      await save(hub, room)
      append(room, "z\n")
      await save(hub, room)
      expect(external().length).toBe(afterFirst)
      expect(readFileSync(file(), "utf8")).toBe(expected)
      if (kind === "byte order mark") {
        expect(readFileSync(file())[0]).toBe(0xef)
      }
    }
  )

  test("autosaves in a row add no entries", async () => {
    await seed("a\n")
    const hub = newHub()
    const room = await open(hub)
    for (const s of ["b\n", "c\n", "d\n"]) {
      append(room, s)
      await save(hub, room)
    }
    expect(disk()).toBe("a\nb\nc\nd\n")
    expect(external()).toEqual([])
  })

  test("externalGuard with skipSnapshotOnExternalEdit keeps outside copy instead of evicting it", async () => {
    await seed("a\n")
    writeFileSync(file(), "OUTSIDE\n")
    const res = await writeVaultDocumentWithQuotaAsync(
      vaultDir,
      db,
      DOC,
      "NEW_USER_TEXT\n",
      LIMITS,
      {
        author: "user",
        snapshotMessage: "Auto-checkpoint",
        externalGuard: {
          skipSnapshotOnExternalEdit: true,
          saveCopy: async (diskContent) => {
            db.createRevision({
              docPath: DOC,
              message: "External disk edit",
              author: "disk",
              content: diskContent,
              includeContent: false,
            })
          },
        },
      }
    )
    expect(res.externalEditPreserved).toBe(true)
    expect(res.revision).toBeUndefined()
    expect(disk()).toBe("NEW_USER_TEXT\n")
    expect(external()).toEqual([{ author: "disk", content: "OUTSIDE\n" }])
  })

  test("oversized outside file is rejected via maxFileBytes before reading", async () => {
    await seed("a\n")
    writeFileSync(file(), "x".repeat(256))
    await expect(
      writeVaultDocumentWithQuotaAsync(
        vaultDir,
        db,
        DOC,
        "next\n",
        LIMITS,
        {
          author: "user",
          externalGuard: {
            maxFileBytes: 64,
            saveCopy: async () => undefined,
          },
        }
      )
    ).rejects.toThrow(/exceeds 64 bytes/i)
    expect(disk().length).toBe(256)
  })

  test("real refused teardown keeps unsavedLivePaths set; recovery flushes live text and closed-room PUT clears it", async () => {
    await seed("a\n")
    const hub = newHub()
    const room = await open(hub)
    append(room, "unsaved\n")
    // Invalid UTF-8 on disk causes a real refused teardown.
    const bad = Buffer.from([0xff, 0xfe, 0xfd])
    writeFileSync(file(), bad)
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    await hub.closeRoom(DOC)
    expect(hub["unsavedLivePaths"].has(DOC)).toBe(true)
    expect(readFileSync(file()).equals(bad)).toBe(true)

    // (a) Disk recovers: reopen keeps live snapshot text and flushes it to disk.
    writeFileSync(file(), "a\n")
    const reopenedA = await open(hub)
    expect(text(reopenedA)).toBe("a\nunsaved\n")
    await save(hub, reopenedA)
    expect(disk()).toBe("a\nunsaved\n")
    expect(hub["unsavedLivePaths"].has(DOC)).toBe(false)

    // (b) Another real refused teardown, then closed-room PUT clears unsavedLivePaths.
    append(reopenedA, "stale\n")
    writeFileSync(file(), bad)
    await hub.closeRoom(DOC)
    expect(hub["unsavedLivePaths"].has(DOC)).toBe(true)

    writeFileSync(file(), "NEW_PUT_CONTENT\n")
    const later = new Date(Date.now() + 2000)
    utimesSync(file(), later, later)
    await hub.pushExternalContent(DOC, "NEW_PUT_CONTENT\n")
    expect(hub["unsavedLivePaths"].has(DOC)).toBe(false)
    const reopenedB = await open(hub)
    expect(text(reopenedB)).toBe("NEW_PUT_CONTENT\n")
  })

  test("tight-quota maxRevisionsPerDoc=1 preserves outside edit across PUT notification and immediate edit", async () => {
    await db.closeAsync()
    db = new HavocDatabase(vaultDir, { maxRevisionsPerDoc: 1 })
    await seed("a\n")
    const hub = newHub()
    const room = await open(hub)
    room.lastAutoRevisionAt = 0

    // Outside edit on disk, then HTTP-style guarded PUT preserves it.
    writeFileSync(file(), "OUTSIDE_EDIT\n")
    const res = await writeVaultDocumentWithQuotaAsync(
      vaultDir,
      db,
      DOC,
      "PUT_TEXT\n",
      LIMITS,
      {
        author: "user",
        snapshotMessage: "Manual save",
        externalGuard: {
          skipSnapshotOnExternalEdit: true,
          saveCopy: async (diskContent) => {
            db.createRevision({
              docPath: DOC,
              message: "External disk edit",
              author: "disk",
              content: diskContent,
              includeContent: false,
            })
          },
        },
      }
    )
    expect(res.externalEditPreserved).toBe(true)
    await hub.pushExternalContent(DOC, "PUT_TEXT\n")
    hub.notifyExternalEditPreserved(DOC)

    // Immediate room edit must not fire Auto-checkpoint or evict the sole outside copy.
    append(room, "after\n")
    await save(hub, room)
    expect(external()).toEqual([{ author: "disk", content: "OUTSIDE_EDIT\n" }])
    expect(
      db.listRevisions(DOC, 10).filter((r) => r.message === "Auto-checkpoint")
    ).toEqual([])
  })

  test("notifyExternalEditPreserved resets room.lastAutoRevisionAt so next edit does not fire Auto-checkpoint", async () => {
    await seed("a\n")
    const hub = newHub()
    const room = await open(hub)
    room.lastAutoRevisionAt = 0
    hub.notifyExternalEditPreserved(DOC)
    expect(room.lastAutoRevisionAt).toBeGreaterThan(0)
    const resetAt = room.lastAutoRevisionAt
    append(room, "b\n")
    await save(hub, room)
    expect(room.lastAutoRevisionAt).toBe(resetAt)
    const autoCheckpoints = db
      .listRevisions(DOC, 100)
      .filter((r) => r.message === "Auto-checkpoint")
    expect(autoCheckpoints).toEqual([])
  })

  test("raw file opened in collab room without prior GET records baseline hash and adds no false entry", async () => {
    mkdirSync(path.dirname(file()), { recursive: true })
    writeFileSync(file(), "raw initial\n")
    const hub = newHub()
    const room = await open(hub)
    append(room, "edited\n")
    await save(hub, room)
    expect(disk()).toBe("raw initial\nedited\n")
    expect(external()).toEqual([])
  })

  test("setDiskWriteHashIfUnset never overwrites an existing hash", () => {
    db.setDiskWriteHashIfUnset(DOC, "first-hash")
    db.setDiskWriteHashIfUnset(DOC, "second-hash")
    expect(db.getDiskWriteHash(DOC)).toBe("first-hash")
  })

  test("hasActiveRoom returns true while room is in openingRooms", () => {
    const hub = newHub()
    expect(hub.hasActiveRoom(DOC)).toBe(false)
    hub["openingRooms"].set(DOC, Promise.resolve({} as any))
    expect(hub.hasActiveRoom(DOC)).toBe(true)
    hub["openingRooms"].delete(DOC)
    expect(hub.hasActiveRoom(DOC)).toBe(false)
  })

  test("refused teardown then withRoomDiscarded clears unsavedLivePaths so recreated file hydrates from disk", async () => {
    await seed("a\n")
    const hub = newHub()
    const room = await open(hub)
    append(room, "unsaved\n")
    const bad = Buffer.from([0xff, 0xfe, 0xfd])
    writeFileSync(file(), bad)
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    await hub.closeRoom(DOC)
    expect(hub["unsavedLivePaths"].has(DOC)).toBe(true)

    await hub.withRoomDiscarded(DOC, async () => {
      rmSync(file(), { force: true })
    })
    expect(hub["unsavedLivePaths"].has(DOC)).toBe(false)

    writeFileSync(file(), "RECREATED_CONTENT\n")
    const reopened = await open(hub)
    expect(text(reopened)).toBe("RECREATED_CONTENT\n")
  })

  test("failed withRoomDiscarded retains unsavedLivePaths for recovery", async () => {
    await seed("a\n")
    const hub = newHub()
    const room = await open(hub)
    append(room, "unsaved\n")
    const bad = Buffer.from([0xff, 0xfe, 0xfd])
    writeFileSync(file(), bad)
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    await hub.closeRoom(DOC)
    expect(hub["unsavedLivePaths"].has(DOC)).toBe(true)

    await expect(
      hub.withRoomDiscarded(DOC, async () => {
        throw new Error("delete failed")
      })
    ).rejects.toThrow("delete failed")
    expect(hub["unsavedLivePaths"].has(DOC)).toBe(true)
  })
})
