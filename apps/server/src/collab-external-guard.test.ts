import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mergeExternalDiskContent } from "./collab.js"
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

describe("Batch 1C: external disk edit merge guard", () => {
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

  it("detects external disk edit inside vault path lock and does not overwrite it", async () => {
    const docPath = "notes/external.md"
    const absPath = path.join(vaultDir, docPath)
    mkdirSync(path.dirname(absPath), { recursive: true })
    const initialContent = "line 1\nline 2\nline 3\n"
    writeFileSync(absPath, initialContent, "utf8")
    const initialHash = sha256Hex(initialContent)

    // Simulate an external `git pull` modifying the file on disk while the room is open.
    const externalDiskContent = "line 1 (from git pull)\nline 2\nline 3\n"
    writeFileSync(absPath, externalDiskContent, "utf8")
    const externalHash = sha256Hex(externalDiskContent)

    const localContent = "line 1\nline 2\nline 3\nlocal edit line 4\n"

    // Guarded write detects the external conflict and leaves the disk file untouched.
    const result = await writeVaultDocumentWithQuotaAsync(
      vaultDir,
      db,
      docPath,
      localContent,
      TEST_QUOTAS,
      {
        author: "collab",
        expectedDiskHash: initialHash,
        returnContentHash: true,
      }
    )

    expect(result.externalConflict).toEqual({
      diskContent: externalDiskContent,
      diskHash: externalHash,
    })
    expect(readFileSync(absPath, "utf8")).toBe(externalDiskContent)

    // Save the external version as a revision and merge both sides.
    db.createRevision({
      docPath,
      message: "External disk edit",
      author: "disk",
      content: result.externalConflict!.diskContent,
      contentHash: result.externalConflict!.diskHash,
      force: true,
      includeContent: false,
    })

    const merged = mergeExternalDiskContent(localContent, externalDiskContent)
    expect(merged).toContain("line 1 (from git pull)")
    expect(merged).toContain("local edit line 4")

    const mergedWrite = await writeVaultDocumentWithQuotaAsync(
      vaultDir,
      db,
      docPath,
      merged,
      TEST_QUOTAS,
      {
        author: "collab",
        snapshotMessage: "Merged external disk edit",
        expectedDiskHash: externalHash,
        returnContentHash: true,
      }
    )

    expect(mergedWrite.externalConflict).toBeUndefined()
    expect(readFileSync(absPath, "utf8")).toBe(merged)

    const revisions = db.listRevisions(docPath)
    const extRev = revisions.find((r) => r.message === "External disk edit")
    expect(extRev).toBeDefined()
    expect(extRev?.author).toBe("disk")
  })

  it("allows consecutive Havoc writes when disk hash matches expectedDiskHash", async () => {
    const docPath = "notes/consecutive.md"
    const absPath = path.join(vaultDir, docPath)
    mkdirSync(path.dirname(absPath), { recursive: true })
    const initial = "hello\n"
    writeFileSync(absPath, initial, "utf8")
    let trackedHash = sha256Hex(initial)

    const first = await writeVaultDocumentWithQuotaAsync(
      vaultDir,
      db,
      docPath,
      "hello\nedit 1\n",
      TEST_QUOTAS,
      {
        author: "collab",
        expectedDiskHash: trackedHash,
        returnContentHash: true,
      }
    )
    expect(first.externalConflict).toBeUndefined()
    trackedHash = first.contentHash!

    const second = await writeVaultDocumentWithQuotaAsync(
      vaultDir,
      db,
      docPath,
      "hello\nedit 1\nedit 2\n",
      TEST_QUOTAS,
      {
        author: "collab",
        expectedDiskHash: trackedHash,
        returnContentHash: true,
      }
    )
    expect(second.externalConflict).toBeUndefined()
    expect(readFileSync(absPath, "utf8")).toBe("hello\nedit 1\nedit 2\n")
  })

  it("mergeExternalDiskContent preserves both sides without losing lines", () => {
    expect(
      mergeExternalDiskContent("a\nb\nc\nlocal", "a\nb\nc\nexternal")
    ).toBe("a\nb\nc\nexternal\nlocal")

    expect(mergeExternalDiskContent("same", "same")).toBe("same")
    expect(mergeExternalDiskContent("local", "")).toBe("local")
    expect(mergeExternalDiskContent("", "external")).toBe("external")
  })
})
