import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { readFile } from "node:fs/promises"
import { request as httpRequest } from "node:http"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, test, vi } from "vitest"
import { startServer } from "../index.js"

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  return {
    ...actual,
    readFile: vi.fn(actual.readFile),
  }
})

type RawResponse = {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
}

function rawGet(
  port: number,
  requestPath: string,
  headers: Record<string, string> = {}
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, path: requestPath, method: "GET", headers },
      (res) => {
        const chunks: Buffer[] = []
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)))
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          })
        )
      }
    )
    req.on("error", reject)
    req.end()
  })
}

describe("Issue #107 (91f2dec4): mutation metadata and document ETag validation", () => {
  const cleanups: Array<() => Promise<void> | void> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  async function boot() {
    const tmpVault = mkdtempSync(path.join(os.tmpdir(), "havoc-perf-107-"))
    const instance = startServer({
      port: 0,
      host: "127.0.0.1",
      vaultDir: tmpVault,
    })
    const port = await instance.ready
    const baseUrl = `http://127.0.0.1:${port}`
    cleanups.push(async () => {
      await instance.close()
      rmSync(tmpVault, { recursive: true, force: true })
    })
    return { instance, tmpVault, port, baseUrl }
  }

  test("GET /api/documents returns ETag + Cache-Control: no-cache, 304 with 0 bytes on match, and invalidates on content or revisionCount change", async () => {
    const { tmpVault, port, baseUrl } = await boot()
    const docPath = "notes/etag-target.md"

    // Seed a raw file on disk WITHOUT a DB documents row first to verify stable ETag fallback.
    writeFileSync(path.join(tmpVault, docPath), "# Raw disk doc\n", "utf8")
    const rawFirst = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(docPath)}`
    )
    expect(rawFirst.status).toBe(200)
    const rawEtag = String(rawFirst.headers["etag"] ?? "")
    expect(rawEtag).toMatch(/^W\/"[a-f0-9]{24}"$/)
    expect(rawFirst.headers["cache-control"]).toBe("no-cache")

    const rawSecond = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(docPath)}`,
      { "If-None-Match": rawEtag }
    )
    expect(rawSecond.status).toBe(304)
    expect(rawSecond.body.byteLength).toBe(0)
    expect(rawSecond.headers["etag"]).toBe(rawEtag)
    expect(rawSecond.headers["cache-control"]).toBe("no-cache")

    // Now persist via PUT (content change) -> ETag must change and return 200.
    const putRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "# Updated content v1\n",
          author: "Tester",
        }),
      }
    )
    expect(putRes.status).toBe(200)

    const afterContent = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(docPath)}`,
      { "If-None-Match": rawEtag }
    )
    expect(afterContent.status).toBe(200)
    const contentEtag = String(afterContent.headers["etag"] ?? "")
    expect(contentEtag).not.toBe(rawEtag)
    expect(afterContent.headers["cache-control"]).toBe("no-cache")
    const parsedAfterContent = JSON.parse(afterContent.body.toString("utf8")) as {
      revisionCount: number
    }

    // Re-read with updated ETag -> 304 with 0 body bytes.
    const hitAfterContent = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(docPath)}`,
      { "If-None-Match": contentEtag }
    )
    expect(hitAfterContent.status).toBe(304)
    expect(hitAfterContent.body.byteLength).toBe(0)

    // Create a revision via POST /api/documents/revisions without changing content -> revisionCount changes -> new ETag + 200.
    const revRes = await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(docPath)}&fields=metadata`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Manual snapshot without edit",
          author: "Tester",
        }),
      }
    )
    expect(revRes.status).toBe(201)

    const afterRev = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(docPath)}`,
      { "If-None-Match": contentEtag }
    )
    expect(afterRev.status).toBe(200)
    const revEtag = String(afterRev.headers["etag"] ?? "")
    expect(revEtag).not.toBe(contentEtag)
    const parsedAfterRev = JSON.parse(afterRev.body.toString("utf8")) as {
      revisionCount: number
    }
    expect(parsedAfterRev.revisionCount).toBe(
      parsedAfterContent.revisionCount + 1
    )

    // PUT with snapshotMessage also changes ETag.
    const snapPutRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}&fields=metadata`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "# Updated content v2\n",
          author: "Tester",
          snapshotMessage: "Snapshot v2",
        }),
      }
    )
    expect(snapPutRes.status).toBe(200)

    const afterSnapPut = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(docPath)}`,
      { "If-None-Match": revEtag }
    )
    expect(afterSnapPut.status).toBe(200)
    expect(String(afterSnapPut.headers["etag"] ?? "")).not.toBe(revEtag)
  })

  test("PUT /api/documents returns revision when snapshotMessage is provided (both fields=metadata and full) and omits it on autosave", async () => {
    const { baseUrl } = await boot()
    const docPath = "notes/save-rev.md"

    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: docPath,
        content: "# Initial\n",
        author: "Tester",
        snapshotMessage: "Seed",
      }),
    })
    expect(createRes.status).toBe(201)

    // 1. Autosave with fields=metadata omits revision.
    const autosaveMeta = (await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}&fields=metadata`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "# Autosave 1\n",
          author: "Tester",
        }),
      }
    ).then((r) => r.json())) as Record<string, unknown>
    expect(autosaveMeta).toEqual({
      path: docPath,
      kind: "note",
      revisionCount: 1,
    })
    expect("revision" in autosaveMeta).toBe(false)

    // 2. Autosave with full payload omits revision.
    const autosaveFull = (await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "# Autosave 2\n",
          author: "Tester",
        }),
      }
    ).then((r) => r.json())) as Record<string, unknown>
    expect(autosaveFull).toEqual({
      path: docPath,
      content: "# Autosave 2\n",
      kind: "note",
      revisionCount: 1,
    })
    expect("revision" in autosaveFull).toBe(false)

    // 3. Snapshot save with fields=metadata includes revision without content.
    const snapMeta = (await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}&fields=metadata`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "# Snapshot 1\n",
          author: "Alice",
          snapshotMessage: "Checkpoint 1",
        }),
      }
    ).then((r) => r.json())) as {
      path: string
      kind: string
      revisionCount: number
      revision?: Record<string, unknown>
    }
    expect(snapMeta.revisionCount).toBe(2)
    expect(snapMeta.revision).toEqual(
      expect.objectContaining({
        id: expect.any(Number),
        doc_path: docPath,
        message: "Checkpoint 1",
        author: "Alice",
        created_at: expect.any(Number),
        bytes: expect.any(Number),
        lines: expect.any(Number),
      })
    )
    expect("content" in (snapMeta.revision ?? {})).toBe(false)

    // 4. Snapshot save with full payload includes revision without content.
    const snapFull = (await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "# Snapshot 2\n",
          author: "Bob",
          snapshotMessage: "Checkpoint 2",
        }),
      }
    ).then((r) => r.json())) as {
      path: string
      content: string
      kind: string
      revisionCount: number
      revision?: Record<string, unknown>
    }
    expect(snapFull.content).toBe("# Snapshot 2\n")
    expect(snapFull.revisionCount).toBe(3)
    expect(snapFull.revision).toEqual(
      expect.objectContaining({
        id: expect.any(Number),
        doc_path: docPath,
        message: "Checkpoint 2",
        author: "Bob",
      })
    )
    expect("content" in (snapFull.revision ?? {})).toBe(false)
  })

  test("POST /api/documents/revisions/:id/restore returns the newly created revision summary", async () => {
    const { baseUrl } = await boot()
    const docPath = "notes/restore-rev.md"

    const created = (await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: docPath,
        content: "# Version 1\n",
        author: "Tester",
        snapshotMessage: "v1",
      }),
    }).then((r) => r.json())) as {
      revision?: { id: number }
    }
    const v1Id = created.revision!.id

    await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}&fields=metadata`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "# Version 2\n",
          author: "Tester",
          snapshotMessage: "v2",
        }),
      }
    )

    const restored = (await fetch(
      `${baseUrl}/api/documents/revisions/${v1Id}/restore?path=${encodeURIComponent(docPath)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ author: "Restorer" }),
      }
    ).then((r) => r.json())) as {
      path: string
      content: string
      kind: string
      revisionCount: number
      revision?: Record<string, unknown>
    }

    expect(restored.path).toBe(docPath)
    expect(restored.content).toBe("# Version 1\n")
    expect(restored.revisionCount).toBe(3)
    expect(restored.revision).toEqual(
      expect.objectContaining({
        id: expect.any(Number),
        doc_path: docPath,
        message: `Restored from #${v1Id} (v1)`,
        author: "Restorer",
        created_at: expect.any(Number),
        bytes: expect.any(Number),
        lines: expect.any(Number),
      })
    )
    expect("content" in (restored.revision ?? {})).toBe(false)

    // Verify returned revision matches top entry of GET /api/documents/revisions.
    const listed = (await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(docPath)}`
    ).then((r) => r.json())) as { revisions: Array<{ id: number; message: string }> }
    expect(listed.revisions[0]).toEqual(restored.revision)
  })

  test("POST /api/typer/profiles returns stored profile metadata matching GET /api/typer/profiles", async () => {
    const { baseUrl } = await boot()

    const payload = {
      id: "custom-typer-107",
      name: "Custom Export",
      version: "3.0.1",
      folders: [{ id: "f1", name: "Dialogue", parentId: null, order: 0 }],
      styles: [
        {
          id: "s1",
          name: "[n] Dialogue",
          folder: "f1",
          prefixes: ["[n]"],
          prefixColor: "#FFF3B0",
          fontName: "CCVictorySpeech",
          fontPostScriptName: "CCVictorySpeech",
          fontSize: 20,
          alignment: "center",
          syntheticBold: false,
          syntheticItalic: false,
          color: "#000000",
        },
      ],
      ignoreLinePrefixes: ["##"],
      ignoreTags: [],
    }

    const postRes = await fetch(`${baseUrl}/api/typer/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Renamed Custom Profile",
        json: payload,
        activate: true,
      }),
    })
    expect(postRes.status).toBe(201)
    const created = (await postRes.json()) as {
      ok: boolean
      id: string
      profile: {
        id: string
        name: string
        active: boolean
        updatedAt: number
        styles: unknown[]
      }
    }
    expect(created.ok).toBe(true)
    expect(created.id).toBe("renamed-custom-profile")
    expect(created.profile.id).toBe(created.id)
    expect(created.profile.name).toBe("Renamed Custom Profile")
    expect(created.profile.active).toBe(true)
    expect(typeof created.profile.updatedAt).toBe("number")
    expect(created.profile.updatedAt).toBeGreaterThan(0)

    const listed = (await fetch(`${baseUrl}/api/typer/profiles`).then((r) =>
      r.json()
    )) as { profiles: Array<typeof created.profile> }
    const matching = listed.profiles.find((p) => p.id === created.id)
    expect(matching).toEqual(created.profile)

    // Re-importing the already-active profile (same name -> same id) with activate: false preserves active=true in DB and response.
    const updateRes = await fetch(`${baseUrl}/api/typer/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Renamed Custom Profile",
        json: payload,
        activate: false,
      }),
    })
    expect(updateRes.status).toBe(201)
    const updated = (await updateRes.json()) as typeof created
    expect(updated.id).toBe(created.id)
    expect(updated.profile.name).toBe("Renamed Custom Profile")
    expect(updated.profile.active).toBe(true)
    expect(updated.profile.updatedAt).toBeGreaterThanOrEqual(
      created.profile.updatedAt
    )

    // Importing a brand-new profile with activate: false returns active=false.
    const inactiveRes = await fetch(`${baseUrl}/api/typer/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Inactive Profile",
        json: payload,
        activate: false,
      }),
    })
    expect(inactiveRes.status).toBe(201)
    const inactive = (await inactiveRes.json()) as typeof created
    expect(inactive.profile.id).toBe("inactive-profile")
    expect(inactive.profile.name).toBe("Inactive Profile")
    expect(inactive.profile.active).toBe(false)
    expect(typeof inactive.profile.updatedAt).toBe("number")
  })

  test("Issue #119: GET /api/documents skips fs/promises readFile on 304 hit, and reads on initial 200 and after invalidation", async () => {
    const { tmpVault, port, baseUrl } = await boot()
    const mockedReadFile = vi.mocked(readFile)
    const docPath = "notes/large-304-target.md"
    const initialBody = `# Large document\n${"line content for etag check\n".repeat(2000)}`

    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: docPath,
        content: initialBody,
        author: "BenchAuthor",
        snapshotMessage: "Initial",
      }),
    })
    expect(createRes.status).toBe(201)

    // Initial 200 MUST read the file body and return the exact expected JSON shape + weak ETag.
    mockedReadFile.mockClear()
    const first = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(docPath)}`
    )
    expect(first.status).toBe(200)
    const firstEtag = String(first.headers["etag"] ?? "")
    expect(firstEtag).toMatch(/^W\/"[a-f0-9]{24}"$/)
    expect(first.headers["cache-control"]).toBe("no-cache")
    const parsedFirst = JSON.parse(first.body.toString("utf8")) as {
      path: string
      content: string
      kind: string
      updatedAt: number
      lastAuthor: string | null
      revisionCount: number
    }
    expect(parsedFirst.path).toBe(docPath)
    expect(parsedFirst.content).toBe(initialBody)
    expect(parsedFirst.kind).toBe("note")
    expect(typeof parsedFirst.updatedAt).toBe("number")
    expect(parsedFirst.lastAuthor).toBe("BenchAuthor")
    expect(parsedFirst.revisionCount).toBe(1)
    expect(mockedReadFile).toHaveBeenCalledTimes(1)

    // 304 revalidation hit MUST NOT call readFile at all.
    mockedReadFile.mockClear()
    const hit = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(docPath)}`,
      { "If-None-Match": firstEtag }
    )
    expect(hit.status).toBe(304)
    expect(hit.body.byteLength).toBe(0)
    expect(hit.headers["etag"]).toBe(firstEtag)
    expect(hit.headers["cache-control"]).toBe("no-cache")
    expect(mockedReadFile).not.toHaveBeenCalled()

    // Raw disk file without a SQLite documents row also skips readFile on 304 hit.
    const rawDocPath = "notes/raw-no-row-304.md"
    writeFileSync(path.join(tmpVault, rawDocPath), "# Raw no DB row\n", "utf8")
    mockedReadFile.mockClear()
    const rawFirst = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(rawDocPath)}`
    )
    expect(rawFirst.status).toBe(200)
    const rawEtag = String(rawFirst.headers["etag"] ?? "")
    expect(rawEtag).toMatch(/^W\/"[a-f0-9]{24}"$/)
    expect(mockedReadFile).toHaveBeenCalledTimes(1)

    mockedReadFile.mockClear()
    const rawHit = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(rawDocPath)}`,
      { "If-None-Match": rawEtag }
    )
    expect(rawHit.status).toBe(304)
    expect(rawHit.body.byteLength).toBe(0)
    expect(rawHit.headers["etag"]).toBe(rawEtag)
    expect(mockedReadFile).not.toHaveBeenCalled()

    // After mutation, stale If-None-Match misses -> returns 200 and calls readFile once.
    const updatedBody = `${initialBody}Appended line\n`
    const putRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}&fields=metadata`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: updatedBody,
          author: "BenchAuthor",
        }),
      }
    )
    expect(putRes.status).toBe(200)

    mockedReadFile.mockClear()
    const afterUpdate = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(docPath)}`,
      { "If-None-Match": firstEtag }
    )
    expect(afterUpdate.status).toBe(200)
    const secondEtag = String(afterUpdate.headers["etag"] ?? "")
    expect(secondEtag).toMatch(/^W\/"[a-f0-9]{24}"$/)
    expect(secondEtag).not.toBe(firstEtag)
    expect(afterUpdate.headers["cache-control"]).toBe("no-cache")
    const parsedSecond = JSON.parse(afterUpdate.body.toString("utf8")) as {
      content: string
    }
    expect(parsedSecond.content).toBe(updatedBody)
    expect(mockedReadFile).toHaveBeenCalledTimes(1)

    // Revalidating with the new ETag hits 304 again with zero readFile calls.
    mockedReadFile.mockClear()
    const secondHit = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(docPath)}`,
      { "If-None-Match": secondEtag }
    )
    expect(secondHit.status).toBe(304)
    expect(secondHit.body.byteLength).toBe(0)
    expect(secondHit.headers["etag"]).toBe(secondEtag)
    expect(mockedReadFile).not.toHaveBeenCalled()
  })

  test("Issue #119: GET /api/documents invalidates ETag on external disk edits (raw and DB-tracked)", async () => {
    const { tmpVault, port, baseUrl } = await boot()
    const mockedReadFile = vi.mocked(readFile)

    // 1. Raw disk file (no SQLite documents row) edited externally.
    const rawRel = "notes/external-raw.md"
    const rawAbs = path.join(tmpVault, rawRel)
    writeFileSync(rawAbs, "# External raw v1\n", "utf8")

    const raw1 = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(rawRel)}`
    )
    expect(raw1.status).toBe(200)
    const rawEtag1 = String(raw1.headers["etag"] ?? "")
    expect(rawEtag1).toMatch(/^W\/"[a-f0-9]{24}"$/)

    // External edit changing byte size.
    writeFileSync(rawAbs, "# External raw v2 with extra bytes\n", "utf8")
    mockedReadFile.mockClear()
    const raw2 = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(rawRel)}`,
      { "If-None-Match": rawEtag1 }
    )
    expect(raw2.status).toBe(200)
    const rawEtag2 = String(raw2.headers["etag"] ?? "")
    expect(rawEtag2).not.toBe(rawEtag1)
    expect(
      (JSON.parse(raw2.body.toString("utf8")) as { content: string }).content
    ).toBe("# External raw v2 with extra bytes\n")
    expect(mockedReadFile).toHaveBeenCalledTimes(1)

    // External edit preserving exact byte length while advancing mtimeMs.
    const prevStat = statSync(rawAbs)
    writeFileSync(rawAbs, "# External raw v3 with extra bytes\n", "utf8")
    const bumpedTime = new Date(prevStat.mtimeMs + 2000)
    utimesSync(rawAbs, bumpedTime, bumpedTime)
    mockedReadFile.mockClear()
    const raw3 = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(rawRel)}`,
      { "If-None-Match": rawEtag2 }
    )
    expect(raw3.status).toBe(200)
    const rawEtag3 = String(raw3.headers["etag"] ?? "")
    expect(rawEtag3).not.toBe(rawEtag2)
    expect(
      (JSON.parse(raw3.body.toString("utf8")) as { content: string }).content
    ).toBe("# External raw v3 with extra bytes\n")
    expect(mockedReadFile).toHaveBeenCalledTimes(1)

    // 2. DB-tracked document modified directly on disk without going through the API.
    const trackedRel = "notes/external-tracked.md"
    const trackedAbs = path.join(tmpVault, trackedRel)
    const postRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: trackedRel,
        content: "# Tracked v1\n",
        author: "Tester",
      }),
    })
    expect(postRes.status).toBe(201)

    const tracked1 = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(trackedRel)}`
    )
    expect(tracked1.status).toBe(200)
    const trackedEtag1 = String(tracked1.headers["etag"] ?? "")

    writeFileSync(trackedAbs, "# Tracked modified directly on disk\n", "utf8")
    mockedReadFile.mockClear()
    const tracked2 = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(trackedRel)}`,
      { "If-None-Match": trackedEtag1 }
    )
    expect(tracked2.status).toBe(200)
    const trackedEtag2 = String(tracked2.headers["etag"] ?? "")
    expect(trackedEtag2).not.toBe(trackedEtag1)
    expect(
      (JSON.parse(tracked2.body.toString("utf8")) as { content: string })
        .content
    ).toBe("# Tracked modified directly on disk\n")
    expect(mockedReadFile).toHaveBeenCalledTimes(1)
  })

  test("Issue #119: GET /api/documents invalidates ETag when SQLite document metadata changes", async () => {
    const { tmpVault, port, baseUrl } = await boot()
    const mockedReadFile = vi.mocked(readFile)
    const docPath = "notes/sqlite-meta-etag.md"

    const postRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: docPath,
        content: "# Metadata ETag target\n",
        author: "InitialAuthor",
      }),
    })
    expect(postRes.status).toBe(201)

    const initial = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(docPath)}`
    )
    expect(initial.status).toBe(200)
    let prevEtag = String(initial.headers["etag"] ?? "")
    expect(prevEtag).toMatch(/^W\/"[a-f0-9]{24}"$/)

    const rawDb = new DatabaseSync(path.join(tmpVault, ".havoc", "havoc.db"))
    try {
      const mutations: Array<{
        label: string
        sql: string
        params: Array<string | number>
        assertBody?: (body: Record<string, unknown>) => void
      }> = [
        {
          label: "updated_at",
          sql: "UPDATE documents SET updated_at = updated_at + 5000 WHERE path = ?",
          params: [docPath],
        },
        {
          label: "last_author",
          sql: "UPDATE documents SET last_author = ? WHERE path = ?",
          params: ["MetadataAuthor", docPath],
          assertBody: (body) => {
            expect(body.lastAuthor).toBe("MetadataAuthor")
          },
        },
        {
          label: "title",
          sql: "UPDATE documents SET title = ? WHERE path = ?",
          params: ["Updated DB Title", docPath],
        },
        {
          label: "kind",
          sql: "UPDATE documents SET kind = ? WHERE path = ?",
          params: ["script", docPath],
        },
        {
          label: "frontmatter_json",
          sql: "UPDATE documents SET frontmatter_json = ? WHERE path = ?",
          params: ['{"chapter":"Chapter 42"}', docPath],
        },
      ]

      for (const mutation of mutations) {
        rawDb.prepare(mutation.sql).run(...mutation.params)

        mockedReadFile.mockClear()
        const miss = await rawGet(
          port,
          `/api/documents?path=${encodeURIComponent(docPath)}`,
          { "If-None-Match": prevEtag }
        )
        expect(miss.status, `mutation ${mutation.label} should invalidate ETag`).toBe(200)
        const nextEtag = String(miss.headers["etag"] ?? "")
        expect(nextEtag).toMatch(/^W\/"[a-f0-9]{24}"$/)
        expect(nextEtag, `mutation ${mutation.label} should change ETag`).not.toBe(prevEtag)
        expect(mockedReadFile).toHaveBeenCalledTimes(1)
        if (mutation.assertBody) {
          mutation.assertBody(
            JSON.parse(miss.body.toString("utf8")) as Record<string, unknown>
          )
        }

        mockedReadFile.mockClear()
        const hit = await rawGet(
          port,
          `/api/documents?path=${encodeURIComponent(docPath)}`,
          { "If-None-Match": nextEtag }
        )
        expect(hit.status).toBe(304)
        expect(hit.body.byteLength).toBe(0)
        expect(hit.headers["etag"]).toBe(nextEtag)
        expect(mockedReadFile).not.toHaveBeenCalled()
        prevEtag = nextEtag
      }
    } finally {
      rawDb.close()
    }
  })

  test("Issue #119: missing, symlink, directory, and invalid paths return 404/403/400 before DB or 304 check even with If-None-Match", async () => {
    const { instance, tmpVault, port, baseUrl } = await boot()
    const mockedReadFile = vi.mocked(readFile)
    const getDocumentSpy = vi.spyOn(instance.db, "getDocument")
    const countRevisionsSpy = vi.spyOn(instance.db, "countRevisions")

    // Seed a valid document, capture its ETag, then remove it from disk.
    const deletedRel = "notes/soon-missing.md"
    const postRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: deletedRel,
        content: "# Temporary doc\n",
        author: "Tester",
      }),
    })
    expect(postRes.status).toBe(201)
    const initial = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(deletedRel)}`
    )
    expect(initial.status).toBe(200)
    const validEtag = String(initial.headers["etag"] ?? "")
    rmSync(path.join(tmpVault, deletedRel), { force: true })

    // 1. Missing file (both deleted with stale ETag and never-existed with wildcard) -> 404 before DB or 304.
    mockedReadFile.mockClear()
    getDocumentSpy.mockClear()
    countRevisionsSpy.mockClear()
    const deletedRes = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent(deletedRel)}`,
      { "If-None-Match": validEtag }
    )
    expect(deletedRes.status).toBe(404)
    expect(JSON.parse(deletedRes.body.toString("utf8"))).toEqual(
      expect.objectContaining({ code: "DOCUMENT_NOT_FOUND" })
    )
    expect(getDocumentSpy).not.toHaveBeenCalled()
    expect(countRevisionsSpy).not.toHaveBeenCalled()
    expect(mockedReadFile).not.toHaveBeenCalled()

    const missingWildcard = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent("notes/never-existed.md")}`,
      { "If-None-Match": "*" }
    )
    expect(missingWildcard.status).toBe(404)
    expect(getDocumentSpy).not.toHaveBeenCalled()
    expect(countRevisionsSpy).not.toHaveBeenCalled()
    expect(mockedReadFile).not.toHaveBeenCalled()

    // 2. Directory ending in .md -> 400 NOT_A_FILE even with If-None-Match: *.
    mkdirSync(path.join(tmpVault, "notes", "dir-as-doc.md"), { recursive: true })
    const dirRes = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent("notes/dir-as-doc.md")}`,
      { "If-None-Match": "*" }
    )
    expect(dirRes.status).toBe(400)
    expect(JSON.parse(dirRes.body.toString("utf8"))).toEqual(
      expect.objectContaining({ code: "NOT_A_FILE" })
    )
    expect(getDocumentSpy).not.toHaveBeenCalled()
    expect(countRevisionsSpy).not.toHaveBeenCalled()
    expect(mockedReadFile).not.toHaveBeenCalled()

    // 3. Invalid paths (traversal and non-markdown) -> 400 even with If-None-Match: *.
    const traversalRes = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent("../escape.md")}`,
      { "If-None-Match": "*" }
    )
    expect(traversalRes.status).toBe(400)
    const nonMdRes = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent("notes/not-markdown.txt")}`,
      { "If-None-Match": "*" }
    )
    expect(nonMdRes.status).toBe(400)
    expect(getDocumentSpy).not.toHaveBeenCalled()
    expect(countRevisionsSpy).not.toHaveBeenCalled()
    expect(mockedReadFile).not.toHaveBeenCalled()

    // 4. Symlinked directory (and file symlink when OS permits) -> 403 SYMLINK_FORBIDDEN even with If-None-Match: *.
    const outsideDir = mkdtempSync(path.join(os.tmpdir(), "havoc-outside-119-"))
    cleanups.push(() => rmSync(outsideDir, { recursive: true, force: true }))
    writeFileSync(path.join(outsideDir, "secret.md"), "# Secret\n", "utf8")
    symlinkSync(
      outsideDir,
      path.join(tmpVault, "notes", "escape-link"),
      process.platform === "win32" ? "junction" : "dir"
    )

    const symlinkDirRes = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent("notes/escape-link/secret.md")}`,
      { "If-None-Match": "*" }
    )
    expect(symlinkDirRes.status).toBe(403)
    expect(JSON.parse(symlinkDirRes.body.toString("utf8"))).toEqual(
      expect.objectContaining({ code: "SYMLINK_FORBIDDEN" })
    )
    expect(getDocumentSpy).not.toHaveBeenCalled()
    expect(countRevisionsSpy).not.toHaveBeenCalled()
    expect(mockedReadFile).not.toHaveBeenCalled()

    const fileLinkAbs = path.join(tmpVault, "notes", "file-link.md")
    let createdFileSymlink = false
    try {
      symlinkSync(path.join(outsideDir, "secret.md"), fileLinkAbs, "file")
      createdFileSymlink = true
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== "EPERM" && code !== "EACCES" && code !== "ENOSYS") {
        throw err
      }
    }
    if (createdFileSymlink) {
      const symlinkFileRes = await rawGet(
        port,
        `/api/documents?path=${encodeURIComponent("notes/file-link.md")}`,
        { "If-None-Match": "*" }
      )
      expect(symlinkFileRes.status).toBe(403)
      expect(JSON.parse(symlinkFileRes.body.toString("utf8"))).toEqual(
        expect.objectContaining({ code: "SYMLINK_FORBIDDEN" })
      )
      expect(getDocumentSpy).not.toHaveBeenCalled()
      expect(countRevisionsSpy).not.toHaveBeenCalled()
      expect(mockedReadFile).not.toHaveBeenCalled()
    }
  })
})
