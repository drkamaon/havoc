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
import { CollabHub } from "../collab.js"
import { HavocDatabase } from "../db.js"
import { startServer } from "../index.js"
import {
  resetVaultWriteRecordsForRestart,
  writeVaultDocumentWithQuotaAsync,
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
