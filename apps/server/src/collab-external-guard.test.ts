import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { threeWayMergeLines } from "./collab.js"
import { HavocDatabase } from "./db.js"
import { writeVaultDocumentWithQuotaAsync, type VaultQuotaLimits } from "./vault.js"

const TEST_QUOTAS: VaultQuotaLimits = {
  maxVaultDocuments: 1000,
  maxVaultAssets: 1000,
  maxVaultTotalBytes: 10 * 1024 * 1024,
  maxVaultDirectories: 1000,
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex")
}

describe("Batch 1C: external disk edit merge guard (round 1 fixes)", () => {
  let tmpDir: string
  let vaultDir: string
  let dbPath: string
  let db: HavocDatabase

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), "havoc-ext-guard-"))
    vaultDir = path.join(tmpDir, "vault")
    mkdirSync(vaultDir, { recursive: true })
    dbPath = path.join(tmpDir, "havoc.db")
    db = new HavocDatabase(dbPath)
  })

  afterEach(() => {
    db.close()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it("threeWayMergeLines merges non-overlapping edits without duplicating lines", () => {
    const base = "line 1\nline 2\nline 3\nline 4\n"
    const external = "line 1 (from git pull)\nline 2\nline 3\nline 4\n"
    const local = "line 1\nline 2\nline 3\nline 4 (local)\n"

    const merged = threeWayMergeLines(base, local, external)
    expect(merged).toBe("line 1 (from git pull)\nline 2\nline 3\nline 4 (local)\n")
  })

  it("threeWayMergeLines preserves external deletions and emptied files", () => {
    const base = "a\nb\nc"
    expect(threeWayMergeLines(base, base, "a\nb")).toBe("a\nb")
    expect(threeWayMergeLines(base, base, "")).toBe("")
  })

  it("threeWayMergeLines handles frontmatter edit + body edit cleanly", () => {
    const base = "---\ntitle: Old\nstatus: draft\n---\nbody line\n"
    const external = "---\ntitle: New\nstatus: done\n---\nbody line\n"
    const local = "---\ntitle: Old\nstatus: draft\n---\nbody line edited\n"

    const merged = threeWayMergeLines(base, local, external)
    expect(merged).toBe("---\ntitle: New\nstatus: done\n---\nbody line edited\n")
  })

  it("threeWayMergeLines keeps both sides on genuinely overlapping edits", () => {
    const base = "a\nb\nc"
    const external = "a\nb-ext\nc"
    const local = "a\nb-local\nc"

    const merged = threeWayMergeLines(base, local, external)
    expect(merged).toBe("a\nb-ext\nb-local\nc")
  })

  it("invokes onDiskHashWritten immediately after writeFile even if DB save throws", async () => {
    const docPath = "notes/db-fail.md"
    const absPath = path.join(vaultDir, docPath)
    mkdirSync(path.dirname(absPath), { recursive: true })
    writeFileSync(absPath, "initial\n", "utf8")

    const origPersist = db.persistDocumentSaveAsync.bind(db)
    db.persistDocumentSaveAsync = async () => {
      throw new Error("database is locked")
    }

    let recordedHash: string | null = null
    let recordedContent: string | null = null
    await expect(
      writeVaultDocumentWithQuotaAsync(
        vaultDir,
        db,
        docPath,
        "hello w\n",
        TEST_QUOTAS,
        {
          author: "collab",
          expectedDiskHash: sha256Hex("initial\n"),
          onDiskHashWritten: (hash, content) => {
            recordedHash = hash
            recordedContent = content
          },
        }
      )
    ).rejects.toThrow("database is locked")

    db.persistDocumentSaveAsync = origPersist
    expect(recordedHash).toBe(sha256Hex("hello w\n"))
    expect(recordedContent).toBe("hello w\n")
    expect(readFileSync(absPath, "utf8")).toBe("hello w\n")
  })

  it("threeWayMergeLines handles multi-hunk edits with insertions and deletions without duplication", () => {
    const base = "line 1\nline 2\nline 3\nline 4\nline 5\n"
    const local = "inserted top\nline 1\nline 2\nline 3\nline 4\nline 5\n"
    const external = "line 1\nline 2\nline 4\nline 5 (ext)\n"

    const merged = threeWayMergeLines(base, local, external)
    expect(merged).toBe("inserted top\nline 1\nline 2\nline 4\nline 5 (ext)\n")
  })

  it("refuses to overwrite invalid UTF-8 files and returns invalidEncoding", async () => {
    const docPath = "notes/binary-utf16.md"
    const absPath = path.join(vaultDir, docPath)
    mkdirSync(path.dirname(absPath), { recursive: true })
    const invalidBytes = Buffer.from([0xff, 0xfe, 0x61, 0x00, 0x62, 0x00])
    writeFileSync(absPath, invalidBytes)

    const result = await writeVaultDocumentWithQuotaAsync(
      vaultDir,
      db,
      docPath,
      "replacement text\n",
      TEST_QUOTAS,
      {
        author: "collab",
        expectedDiskHash: sha256Hex("something"),
      }
    )

    expect(result.invalidEncoding).toBe(true)
    expect(readFileSync(absPath).equals(invalidBytes)).toBe(true)
  })
})
