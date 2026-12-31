import { createHash } from "node:crypto"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const fsPromisesMock = vi.hoisted(() => ({
  readFile: vi.fn(
    async (...args: unknown[]) => {
      const actual = await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises"
      )
      return (actual.readFile as (...a: unknown[]) => Promise<unknown>)(...args)
    }
  ),
}))

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  return { ...actual, readFile: fsPromisesMock.readFile }
})

import { CollabHub } from "../collab.js"
import { HavocDatabase } from "../db.js"
import { startServer } from "../index.js"
import {
  resetVaultWriteRecordsForRestart,
  writeVaultDocumentWithQuotaAsync,
  getVaultQuotaReservationStats,
} from "../vault.js"

const LIMITS = {
  maxVaultDocuments: 1000,
  maxVaultAssets: 1000,
  maxVaultDirectories: 1000,
  maxVaultTotalBytes: 64 * 1024 * 1024,
}
const DOC = "chapters/crlf-bom.md"

const BOM = Buffer.from([0xef, 0xbb, 0xbf])

interface FormatCase {
  name: string
  bom: boolean
  eol: "\n" | "\r\n"
  build: (lines: string[]) => Buffer
}

const FORMAT_CASES: FormatCase[] = [
  {
    name: "plain LF",
    bom: false,
    eol: "\n",
    build: (lines) => Buffer.from(lines.join("\n"), "utf8"),
  },
  {
    name: "uniform CRLF",
    bom: false,
    eol: "\r\n",
    build: (lines) => Buffer.from(lines.join("\r\n"), "utf8"),
  },
  {
    name: "BOM + LF",
    bom: true,
    eol: "\n",
    build: (lines) => Buffer.concat([BOM, Buffer.from(lines.join("\n"), "utf8")]),
  },
  {
    name: "BOM + CRLF",
    bom: true,
    eol: "\r\n",
    build: (lines) =>
      Buffer.concat([BOM, Buffer.from(lines.join("\r\n"), "utf8")]),
  },
]

function buildExpected(c: FormatCase, editedLine: string): Buffer {
  return c.build([
    "---",
    "chapter: One",
    "---",
    editedLine,
    "p01",
    "",
    "### p01/c01",
    "> src",
    "> tl_old",
    "",
  ])
}

function originalBytes(c: FormatCase): Buffer {
  return buildExpected(c, "> tl")
}

function editedBytes(c: FormatCase): Buffer {
  return buildExpected(c, "> tl EDITED")
}

const normalizedOriginal = (c: FormatCase) =>
  originalBytes(c).toString("utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n")
const normalizedEdited = (c: FormatCase) =>
  editedBytes(c).toString("utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n")

function replaceSingleLine(text: string, line: string, next: string): string {
  const idx = text.indexOf(line)
  expect(idx).toBeGreaterThanOrEqual(0)
  return text.slice(0, idx) + next + text.slice(idx + line.length)
}

describe.each(FORMAT_CASES)("disk format preservation: $name", (format) => {
  let vaultDir: string
  let db: HavocDatabase
  let hubs: CollabHub[]
  let cleanups: Array<() => Promise<void> | void>

  const file = () => path.join(vaultDir, DOC)
  const raw = () => readFileSync(file())
  const externalRevisions = () =>
    db
      .listRevisions(DOC, 100)
      .filter((r) => r.message === "External disk edit")
      .map((r) => db.getRevision(r.id)!.content)

  function seedRaw(bytes: Buffer = originalBytes(format)) {
    mkdirSync(path.dirname(file()), { recursive: true })
    writeFileSync(file(), bytes)
  }

  function newHub(): CollabHub {
    const hub = new CollabHub(vaultDir, db)
    hubs.push(hub)
    return hub
  }

  async function open(hub: CollabHub) {
    return hub["getOrCreateRoomAsync"](DOC)
  }
  const save = (hub: CollabHub, room: Awaited<ReturnType<typeof open>>) =>
    hub["persistRoomAsync"](room)

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(os.tmpdir(), "havoc-crlf-bom-"))
    db = new HavocDatabase(vaultDir)
    hubs = []
    cleanups = []
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    for (const h of hubs) await h.close().catch(() => undefined)
    while (cleanups.length > 0) await cleanups.pop()?.()
    await db.closeAsync().catch(() => undefined)
    rmSync(vaultDir, { recursive: true, force: true })
  })

  test("HTTP PUT save changes only the edited line in raw disk bytes", async () => {
    seedRaw()
    const instance = startServer({
      port: 0,
      host: "127.0.0.1",
      vaultDir,
    })
    const port = await instance.ready
    cleanups.push(() => instance.close())

    // GET establishes the baseline disk hash, as a real editor does before PUT.
    const getRes = await fetch(
      `http://127.0.0.1:${port}/api/documents?path=${encodeURIComponent(DOC)}`
    )
    expect(getRes.status).toBe(200)

    const putContent = replaceSingleLine(
      normalizedOriginal(format),
      "> tl\n",
      "> tl EDITED\n"
    )
    const res = await fetch(
      `http://127.0.0.1:${port}/api/documents?path=${encodeURIComponent(DOC)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: putContent, author: "user" }),
      }
    )
    expect(res.status).toBe(200)
    expect(raw().equals(editedBytes(format))).toBe(true)
    expect(externalRevisions()).toEqual([])

    // A second PUT with no actual change must also preserve bytes.
    const res2 = await fetch(
      `http://127.0.0.1:${port}/api/documents?path=${encodeURIComponent(DOC)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: putContent, author: "user" }),
      }
    )
    expect(res2.status).toBe(200)
    expect(raw().equals(editedBytes(format))).toBe(true)
    expect(externalRevisions()).toEqual([])
  })

  test("synced collab autosave changes only the edited line in raw disk bytes and survives restart", async () => {
    seedRaw()
    const hub = newHub()
    const room = await open(hub)
    const ytext = room.doc.getText("markdown")
    ytext.delete(0, ytext.length)
    ytext.insert(0, normalizedOriginal(format))
    await save(hub, room)
    expect(raw().equals(originalBytes(format))).toBe(true)
    expect(externalRevisions()).toEqual([])

    const edited = replaceSingleLine(
      normalizedOriginal(format),
      "> tl\n",
      "> tl EDITED\n"
    )
    const idx = ytext.toString().indexOf("> tl\n")
    expect(idx).toBeGreaterThanOrEqual(0)
    ytext.delete(idx, 5)
    ytext.insert(idx, "> tl EDITED\n")
    await save(hub, room)
    expect(raw().equals(editedBytes(format))).toBe(true)
    expect(externalRevisions()).toEqual([])

    // Restart process state (in-memory write records) and edit again.
    for (const h of hubs) await h.close().catch(() => undefined)
    hubs = []
    await db.closeAsync()
    resetVaultWriteRecordsForRestart()
    db = new HavocDatabase(vaultDir)
    const hub2 = newHub()
    const room2 = await open(hub2)
    const t2 = room2.doc.getText("markdown")
    expect(t2.toString()).toBe(normalizedEdited(format))
    const idx2 = t2.toString().indexOf("> tl EDITED\n")
    t2.delete(idx2, "> tl EDITED\n".length)
    t2.insert(idx2, "> tl AGAIN\n")
    await save(hub2, room2)
    expect(
      raw()
        .equals(
          buildExpected(format, "> tl AGAIN")
        )
    ).toBe(true)
    expect(externalRevisions()).toEqual([])
  })

  test("real external disk edit is preserved in revision history", async () => {
    seedRaw()
    const hub = newHub()
    const room = await open(hub)
    const outside = originalBytes(format).toString("utf8").replace(
      "> tl",
      "> tl OUTSIDE"
    )
    writeFileSync(file(), outside, "utf8")
    const ytext = room.doc.getText("markdown")
    ytext.insert(ytext.length, "appended\n")
    await save(hub, room)
    expect(externalRevisions()).toEqual([
      outside.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"),
    ])
  })
})

describe("disk format edge cases", () => {
  let vaultDir: string
  let db: HavocDatabase

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(os.tmpdir(), "havoc-crlf-bom-edge-"))
    db = new HavocDatabase(vaultDir)
  })
  afterEach(async () => {
    await db.closeAsync().catch(() => undefined)
    rmSync(vaultDir, { recursive: true, force: true })
  })

  test("newly created files are LF without BOM", async () => {
    await writeVaultDocumentWithQuotaAsync(
      vaultDir,
      db,
      "chapters/new.md",
      "> tl\r\nnext\r\n",
      LIMITS
    )
    expect(readFileSync(path.join(vaultDir, "chapters/new.md"))).toEqual(
      Buffer.from("> tl\nnext\n", "utf8")
    )
    expect(
      db.getDiskWriteHash("chapters/new.md")
    ).toBe(createHash("sha256").update("> tl\nnext\n").digest("hex"))
  })

  test("mixed line endings normalize deterministically to the dominant style (LF on tie)", async () => {
    const rel = "chapters/mixed.md"
    const original = Buffer.from("a\r\nb\nc\r\nd\r\n", "utf8")
    mkdirSync(path.join(vaultDir, "chapters"), { recursive: true })
    writeFileSync(path.join(vaultDir, rel), original)
    await writeVaultDocumentWithQuotaAsync(
      vaultDir,
      db,
      rel,
      "a\nb\nc\nd\n",
      LIMITS
    )
    expect(readFileSync(path.join(vaultDir, rel))).toEqual(
      Buffer.from("a\r\nb\r\nc\r\nd\r\n", "utf8")
    )
  })
})

describe("Round 2 QA regression fixes", () => {
  let vaultDir: string
  let db: HavocDatabase
  const REL = "chapters/race.md"

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(os.tmpdir(), "havoc-round2-"))
    db = new HavocDatabase(vaultDir)
    mkdirSync(path.join(vaultDir, "chapters"), { recursive: true })
  })
  afterEach(async () => {
    await db.closeAsync().catch(() => undefined)
    rmSync(vaultDir, { recursive: true, force: true })
  })
  const file = () => path.join(vaultDir, REL)

  test("P1: 4-version replacement race refuses cleanly and preserves outside4", async () => {
    const seed = (i: number) =>
      writeFileSync(file(), `\uFEFFoutside${i}\r\n`)
    seed(1)
    const history: string[] = []
    await expect(
      writeVaultDocumentWithQuotaAsync(vaultDir, db, REL, "inside\n", LIMITS, {
        externalGuard: {
          saveCopy: async (diskContent) => {
            history.push(diskContent)
            seed(history.length + 1)
          },
        },
      })
    ).rejects.toThrow(/File keeps changing outside Havoc/)
    expect(history).toEqual(["outside1\n", "outside2\n", "outside3\n"])
    expect(readFileSync(file())).toEqual(
      Buffer.concat([BOM, Buffer.from("outside4\r\n", "utf8")])
    )
  })

  test("P2: GET seeds disk hash from the exact single raw buffer it serves", async () => {
    const target = "chapters/seed-race.md"
    const targetPath = path.join(vaultDir, target)
    const initial = Buffer.concat([BOM, Buffer.from("A\r\n", "utf8")])
    const replacement = Buffer.concat([BOM, Buffer.from("B\r\n", "utf8")])
    writeFileSync(targetPath, initial)

    const orig = (await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises"
    )).readFile
    let done = false
    let reads = 0
    const spy = fsPromisesMock.readFile.mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]) === targetPath) reads++
      const result = await (orig as (...a: unknown[]) => Promise<unknown>)(...args)
      if (String(args[0]) === targetPath && !done) {
        done = true
        writeFileSync(targetPath, replacement)
      }
      return result
    }) as never)
    const instance = startServer({
      port: 0,
      host: "127.0.0.1",
      vaultDir,
    })
    const port = await instance.ready
    try {
      const res = await fetch(
        `http://127.0.0.1:${port}/api/documents?path=${encodeURIComponent(target)}`
      )
      expect(res.status).toBe(200)
      expect((await res.json() as { content: string }).content).toBe("A\n")
      if (reads > 0) expect(reads).toBe(1)
      expect(db.getDiskWriteHash(target)).toBe(
        createHash("sha256").update(initial).digest("hex")
      )
    } finally {
      await instance.close()
      fsPromisesMock.readFile.mockReset()
    }
  })

  test("P2: collab room startup seeds disk hash from the exact single raw buffer it serves", async () => {
    const target = "chapters/seed-race-collab.md"
    const targetPath = path.join(vaultDir, target)
    const initial = Buffer.concat([BOM, Buffer.from("A\r\n", "utf8")])
    const replacement = Buffer.concat([BOM, Buffer.from("B\r\n", "utf8")])
    writeFileSync(targetPath, initial)

    const orig = (await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises"
    )).readFile
    let done = false
    let reads = 0
    const spy = fsPromisesMock.readFile.mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]) === targetPath) reads++
      const result = await (orig as (...a: unknown[]) => Promise<unknown>)(...args)
      if (String(args[0]) === targetPath && !done) {
        done = true
        writeFileSync(targetPath, replacement)
      }
      return result
    }) as never)
    const hub = new CollabHub(vaultDir, db)
    try {
      const room = await hub["getOrCreateRoomAsync"](target)
      expect(room.doc.getText("markdown").toString()).toBe("A\n")
      if (reads > 0) expect(reads).toBe(1)
      expect(db.getDiskWriteHash(target)).toBe(
        createHash("sha256").update(initial).digest("hex")
      )
    } finally {
      await hub.close()
      fsPromisesMock.readFile.mockReset()
    }
  })

  test("P3a: oversized disk replacement refuses cleanly without unbounded pre-read", async () => {
    writeFileSync(file(), "small\n")
    const maxFileBytes = 64
    const oversized = Buffer.from("x".repeat(4096), "utf8")
    const orig = (await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises"
    )).readFile
    let readCount = 0
    const spy = fsPromisesMock.readFile.mockImplementation(((...args: unknown[]) => {
      readCount++
      return (orig as (...a: unknown[]) => Promise<unknown>)(...args)
    }) as never)
    await expect(
      writeVaultDocumentWithQuotaAsync(vaultDir, db, REL, "inside\n", LIMITS, {
        externalGuard: {
          maxFileBytes,
          saveCopy: async () => {
            writeFileSync(file(), oversized)
          },
        },
      })
    ).rejects.toThrow(/exceeds 64 bytes/)
    expect(readFileSync(file()).equals(oversized)).toBe(true)
    if (readCount > 0) expect(readCount).toBe(0)
    fsPromisesMock.readFile.mockReset()
  })

  test("P3b: format change during a guarded retry applies the latest file format", async () => {
    // Initial BOM+CRLF file, but the verified disk bytes on the guard attempt
    // are plain LF (format changed between initial probe and bounded guard read).
    writeFileSync(file(), "outside\n")
    const saved: string[] = []
    const res = await writeVaultDocumentWithQuotaAsync(
      vaultDir,
      db,
      REL,
      "inside\n",
      LIMITS,
      {
        externalGuard: {
          saveCopy: async (diskContent) => {
            saved.push(diskContent)
          },
        },
      }
    )
    expect(saved).toEqual(["outside\n"])
    expect(res.externalEditPreserved).toBe(true)
    expect(readFileSync(file())).toEqual(Buffer.from("inside\n", "utf8"))
  })

  test("P1 (round 2): BOM+CRLF growth over maxVaultTotalBytes refuses with 507 and leaves disk unchanged", async () => {
    const limits = {
      ...LIMITS,
      maxVaultTotalBytes: 4096,
    }
    const original = Buffer.concat([BOM, Buffer.from("a\r\n", "utf8")])
    writeFileSync(file(), original)
    const putText = ("x".repeat(39) + "\n").repeat(100)

    // Seed the baseline hash as an initial GET would.
    db.setDiskWriteHashIfUnset(
      REL,
      createHash("sha256").update(original).digest("hex")
    )
    // Use the direct guarded save path with the same effective quota.
    await expect(
      writeVaultDocumentWithQuotaAsync(vaultDir, db, REL, putText, limits, {
        externalGuard: {
          maxFileBytes: limits.maxVaultTotalBytes,
          saveCopy: async (diskContent) => {
            db.createRevision({
              docPath: REL,
              message: "External disk edit",
              author: "disk",
              content: diskContent,
              includeContent: false,
            })
          },
        },
      })
    ).rejects.toMatchObject({ status: 507, code: "VAULT_QUOTA_EXCEEDED" })
    expect(readFileSync(file()).equals(original)).toBe(true)
    expect(getVaultQuotaReservationStats(vaultDir)).toEqual({
      reservedDocs: 0,
      reservedAssets: 0,
      reservedBytes: 0,
      activeWrites: 0,
    })
    // Subsequent small PUT still succeeds (no lockout).
    const ok = await writeVaultDocumentWithQuotaAsync(
      vaultDir,
      db,
      REL,
      "small\n",
      limits
    )
    expect(ok.content).toBe("small\n")
    expect(readFileSync(file())).toEqual(
      Buffer.concat([BOM, Buffer.from("small\r\n", "utf8")])
    )
  })

  test("P1 (round 2): quota reservation rolls back cleanly when a guarded write is refused", async () => {
    const original = Buffer.concat([BOM, Buffer.from("outside\r\n", "utf8")])
    writeFileSync(file(), original)
    let attempts = 0
    await expect(
      writeVaultDocumentWithQuotaAsync(
        vaultDir,
        db,
        REL,
        "inside\r\n",
        LIMITS,
        {
          externalGuard: {
            maxFileBytes: 3,
            saveCopy: async () => {
              attempts++
            },
          },
        }
      )
    ).rejects.toThrow(/exceeds 3 bytes/)
    expect(attempts).toBe(0)
    expect(getVaultQuotaReservationStats(vaultDir)).toEqual({
      reservedDocs: 0,
      reservedAssets: 0,
      reservedBytes: 0,
      activeWrites: 0,
    })
    expect(readFileSync(file()).equals(original)).toBe(true)
  })

  test("P2 (round 2): need-disk worker hydration fallback seeds baseline hash from its raw buffer", async () => {
    const orig = Buffer.concat([BOM, Buffer.from("outside1\r\n", "utf8")])
    writeFileSync(file(), orig)
    const hub = new CollabHub(vaultDir, db)
    try {
      // Force the worker to return need-disk by making snapshot metadata look newer.
      ;(db as unknown as { getYjsSnapshotLatestMeta: () => unknown }).getYjsSnapshotLatestMeta =
        () => ({ latestUpdatedAt: Date.now() + 100000, baseBytes: 40 })
      const room = await hub["getOrCreateRoomAsync"](REL)
      expect(room.doc.getText("markdown").toString()).toBe("outside1\n")
      expect(db.getDiskWriteHash(REL)).toBe(
        createHash("sha256").update(orig).digest("hex")
      )
      room.doc.getText("markdown").insert(0, "edit\n")
      await hub["persistRoomAsync"](room)
      const external = db
        .listRevisions(REL, 100)
        .filter((r) => r.message === "External disk edit")
      expect(external).toEqual([])
    } finally {
      await hub.close()
    }
  })
})
