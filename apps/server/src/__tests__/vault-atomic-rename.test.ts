import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const renameHook = {
  targetAbs: "",
  remainingReplacements: 0,
  swappedOnWrite: false,
  replacementText: "EXTERNAL_ATOMIC_REPLACE\n",
  forceMismatchOnPostWriteStat: false,
}

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args)
      const p = String(args[0])
      const flags = args[1]
      if (
        (flags === "r+" || flags === "wx") &&
        renameHook.targetAbs &&
        path.basename(p) === path.basename(renameHook.targetAbs) &&
        renameHook.remainingReplacements > 0
      ) {
        const origWrite = handle.write.bind(handle)
        const origClose = handle.close.bind(handle)
        let pendingWindowsSwap = false
        handle.write = (async (
          ...writeArgs: Parameters<typeof handle.write>
        ) => {
          const result = await (origWrite as (...a: unknown[]) => Promise<unknown>)(
            ...writeArgs
          )
          if (renameHook.remainingReplacements > 0) {
            renameHook.remainingReplacements--
            renameHook.swappedOnWrite = true
            if (process.platform === "win32") {
              renameHook.forceMismatchOnPostWriteStat = true
              pendingWindowsSwap = true
            } else {
              const tmp = `${renameHook.targetAbs}.atomic-tmp-${Date.now()}-${Math.random().toString(16).slice(2)}`
              writeFileSync(tmp, renameHook.replacementText)
              renameSync(tmp, renameHook.targetAbs)
            }
          }
          return result
        }) as typeof handle.write
        handle.close = async () => {
          await origClose()
          if (pendingWindowsSwap) {
            pendingWindowsSwap = false
            const tmp = `${renameHook.targetAbs}.atomic-tmp-${Date.now()}-${Math.random().toString(16).slice(2)}`
            writeFileSync(tmp, renameHook.replacementText)
            renameSync(tmp, renameHook.targetAbs)
          }
        }
      }
      return handle
    },
    stat: async (...args: Parameters<typeof actual.stat>) => {
      const p = String(args[0])
      if (
        renameHook.forceMismatchOnPostWriteStat &&
        renameHook.targetAbs &&
        path.basename(p) === path.basename(renameHook.targetAbs)
      ) {
        renameHook.forceMismatchOnPostWriteStat = false
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" })
      }
      return await actual.stat(...args)
    },
  }
})

import { CollabHub } from "../collab.js"
import { HavocDatabase } from "../db.js"
import {
  ExternalEditGuardError,
  writeVaultDocumentWithQuotaAsync,
} from "../vault.js"

const LIMITS = {
  maxVaultDocuments: 1000,
  maxVaultAssets: 1000,
  maxVaultDirectories: 1000,
  maxVaultTotalBytes: 64 * 1024 * 1024,
}
const DOC = "scripts/atomic-rename.md"

describe("writeVaultDocumentWithQuotaAsync post-write atomic rename detection", () => {
  let vaultDir: string
  let db: HavocDatabase
  let targetPath: string

  beforeEach(() => {
    vaultDir = mkdtempSync(path.join(os.tmpdir(), "havoc-atomic-rename-"))
    db = new HavocDatabase(vaultDir)
    targetPath = path.join(vaultDir, DOC)
    mkdirSync(path.dirname(targetPath), { recursive: true })
    renameHook.targetAbs = targetPath
    renameHook.remainingReplacements = 0
    renameHook.swappedOnWrite = false
    renameHook.replacementText = "EXTERNAL_ATOMIC_REPLACE\n"
    renameHook.forceMismatchOnPostWriteStat = false
  })

  afterEach(async () => {
    renameHook.targetAbs = ""
    renameHook.remainingReplacements = 0
    renameHook.forceMismatchOnPostWriteStat = false
    await db.closeAsync()
    rmSync(vaultDir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  test("single atomic replacement after r+ write retries, preserves external copy, and writes Havoc text to live path", async () => {
    await writeVaultDocumentWithQuotaAsync(vaultDir, db, DOC, "initial\n", LIMITS, {
      author: "seed",
    })

    renameHook.remainingReplacements = 1
    renameHook.replacementText = "EXTERNAL_ATOMIC_REPLACE\n"

    const res = await writeVaultDocumentWithQuotaAsync(
      vaultDir,
      db,
      DOC,
      "HAVOC_TEXT\n",
      LIMITS,
      {
        author: "collab",
        externalGuard: {
          maxFileBytes: LIMITS.maxVaultTotalBytes,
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

    expect(renameHook.swappedOnWrite).toBe(true)
    expect(res.externalEditPreserved).toBe(true)
    expect(readFileSync(targetPath, "utf8")).toBe("HAVOC_TEXT\n")
    const externalRevs = db
      .listRevisions(DOC, 100)
      .filter((r) => r.message === "External disk edit")
      .map((r) => db.getRevision(r.id)!.content)
    expect(externalRevs).toEqual(["EXTERNAL_ATOMIC_REPLACE\n"])
  })

  test("exhausted atomic replacements throw ExternalEditGuardError and teardown retains unsavedLivePaths", async () => {
    await writeVaultDocumentWithQuotaAsync(vaultDir, db, DOC, "initial\n", LIMITS, {
      author: "seed",
    })

    renameHook.remainingReplacements = 5
    await expect(
      writeVaultDocumentWithQuotaAsync(
        vaultDir,
        db,
        DOC,
        "HAVOC_TEXT\n",
        LIMITS,
        {
          author: "collab",
          externalGuard: {
            maxFileBytes: LIMITS.maxVaultTotalBytes,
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
    ).rejects.toBeInstanceOf(ExternalEditGuardError)

    const hub = new CollabHub(vaultDir, db)
    try {
      const room = await hub["getOrCreateRoomAsync"](DOC)
      room.doc.getText("markdown").insert(0, "UNSAVED_")
      renameHook.remainingReplacements = 5
      vi.spyOn(console, "error").mockImplementation(() => undefined)
      await hub.closeRoom(DOC)
      expect(hub["unsavedLivePaths"].has(DOC)).toBe(true)
    } finally {
      await hub.close()
    }
  })

  test("single atomic replacement after wx write retries, preserves external copy, and writes Havoc text to live path", async () => {
    renameHook.remainingReplacements = 1
    renameHook.replacementText = "EXTERNAL_WX_REPLACE\n"

    const res = await writeVaultDocumentWithQuotaAsync(
      vaultDir,
      db,
      DOC,
      "HAVOC_WX_TEXT\n",
      LIMITS,
      {
        author: "collab",
        externalGuard: {
          maxFileBytes: LIMITS.maxVaultTotalBytes,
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

    expect(renameHook.swappedOnWrite).toBe(true)
    expect(res.externalEditPreserved).toBe(true)
    expect(readFileSync(targetPath, "utf8")).toBe("HAVOC_WX_TEXT\n")
    const externalRevs = db
      .listRevisions(DOC, 100)
      .filter((r) => r.message === "External disk edit")
      .map((r) => db.getRevision(r.id)!.content)
    expect(externalRevs).toEqual(["EXTERNAL_WX_REPLACE\n"])
  })

  test("exhausted wx post-write mismatches reject with ExternalEditGuardError and retain unsavedLivePaths", async () => {
    renameHook.remainingReplacements = 5
    await expect(
      writeVaultDocumentWithQuotaAsync(
        vaultDir,
        db,
        DOC,
        "HAVOC_WX_TEXT\n",
        LIMITS,
        {
          author: "collab",
          externalGuard: {
            maxFileBytes: LIMITS.maxVaultTotalBytes,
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
    ).rejects.toBeInstanceOf(ExternalEditGuardError)

    const hub = new CollabHub(vaultDir, db)
    try {
      const room = await hub["getOrCreateRoomAsync"](DOC)
      room.doc.getText("markdown").insert(0, "UNSAVED_WX_")
      renameHook.remainingReplacements = 5
      vi.spyOn(console, "error").mockImplementation(() => undefined)
      await hub.closeRoom(DOC)
      expect(hub["unsavedLivePaths"].has(DOC)).toBe(true)
    } finally {
      await hub.close()
    }
  })
})
