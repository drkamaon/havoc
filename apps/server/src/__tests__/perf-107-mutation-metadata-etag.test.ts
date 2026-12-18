import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { request as httpRequest } from "node:http"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, test } from "vitest"
import { startServer } from "../index.js"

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
    expect(parsedAfterRev.revisionCount).toBe(1)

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
})
