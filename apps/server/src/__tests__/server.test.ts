import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { readdir, readFile, stat, writeFile } from "node:fs/promises"
import type { IncomingMessage } from "node:http"
import { request as httpRequest } from "node:http"
import { connect } from "node:net"
import type { Duplex } from "node:stream"
import { PassThrough } from "node:stream"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { gunzipSync } from "node:zlib"
import { afterEach, describe, expect, test, vi } from "vitest"
import { WebSocket } from "ws"
import * as awarenessProtocol from "y-protocols/awareness"
import * as syncProtocol from "y-protocols/sync"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import * as Y from "yjs"
import {
  applyMinimalYTextDiff,
  CollabDocTooLargeError,
  CollabHub,
  DEFAULT_YJS_COMPACT_DELTA_BYTES,
  DEFAULT_YJS_COMPACT_DELTA_COUNT,
} from "../collab.js"
import { loadConfig } from "../config.js"
import {
  computeRevisionEntryBytes,
  countLines,
  FTS_CHUNK_CHARS,
  FTS_CHUNK_OVERLAP_CHARS,
  HavocDatabase,
  MAX_AUTHOR_BYTES,
  MAX_PENDING_FTS_PATHS,
  MAX_REVISION_MESSAGE_BYTES,
  TyperProfileQuotaError,
  ValidationError,
  YjsSnapshotQuotaError,
} from "../db.js"
import {
  DEFAULT_STREAM_BATCH_BYTES,
  DEFAULT_STREAM_BATCH_ROWS,
  fetchCleanBodiesBatch,
  fetchDirtyBodiesBatch,
  getFtsCleanBodiesBatchSql,
  getFtsDirtyBodiesBatchSql,
  type SearchWorkerResponse,
} from "../searchWorker.js"
import type { SearchMatchRow } from "../searchMatches.js"
import { startServer } from "../index.js"
import {
  assertVaultAssetQuotaAsync,
  assertVaultDocumentQuotaAsync,
  buildVaultTreeAsync,
  buildVaultTreeWithMetaAsync,
  DEFAULT_VAULT_TREE_STAT_TTL_MS,
  deleteVaultDocument,
  deleteVaultDocumentLockedAsync,
  ensureVaultDir,
  ensureVaultDirAsync,
  findAssetPathAsync,
  getAssetIndexStats,
  getSearchSyncStats,
  getVaultQuotaReservationStats,
  MAX_VAULT_PATH_DEPTH,
  searchVaultDocumentsAsync,
  writeVaultAssetWithQuotaAsync,
  writeVaultDocumentAsync,
  writeVaultDocumentWithQuotaAsync,
} from "../vault.js"

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  return {
    ...actual,
    readdir: vi.fn(actual.readdir),
    readFile: vi.fn(actual.readFile),
    stat: vi.fn(actual.stat),
    writeFile: vi.fn(actual.writeFile),
  }
})

vi.mock("y-protocols/awareness", async (importOriginal) => {
  const actual = await importOriginal<typeof import("y-protocols/awareness")>()
  return {
    ...actual,
    encodeAwarenessUpdate: vi.fn(actual.encodeAwarenessUpdate),
  }
})

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SPEC_DEMO_DIR = path.resolve(__dirname, "../../../../test-fixtures/demo")

type RawResponse = {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out after ${ms}ms`)),
      ms
    )
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

/** Raw HTTP GET that does not auto-decompress, unlike `fetch`. */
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

/** Raw HTTP request allowing custom Host/Origin headers (e.g. DNS rebinding tests). */
function rawHttpRequest(
  port: number,
  method: string,
  requestPath: string,
  headers: Record<string, string> = {},
  body?: string
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const reqHeaders: Record<string, string> = { ...headers }
    if (body !== undefined && !reqHeaders["content-length"] && !reqHeaders["Content-Length"]) {
      reqHeaders["Content-Length"] = String(Buffer.byteLength(body, "utf8"))
    }
    const req = httpRequest(
      { host: "127.0.0.1", port, path: requestPath, method, headers: reqHeaders },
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
    if (body !== undefined) req.write(body)
    req.end()
  })
}

/** Sends a raw HTTP upgrade request and returns whatever the server wrote. */
function rawUpgradeHandshake(
  port: number,
  target: string,
  origin: string | null = "http://127.0.0.1:3001",
  hostHeader = `127.0.0.1:${port}`
): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1")
    let received = ""
    const finish = () => {
      clearTimeout(timer)
      socket.destroy()
      resolve(received)
    }
    const timer = setTimeout(finish, 4000)
    socket.on("connect", () => {
      const originLine = origin !== null ? `Origin: ${origin}\r\n` : ""
      socket.write(
        `GET ${target} HTTP/1.1\r\n` +
          `Host: ${hostHeader}\r\n` +
          originLine +
          `Connection: Upgrade\r\n` +
          `Upgrade: websocket\r\n` +
          `Sec-WebSocket-Version: 13\r\n` +
          `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`
      )
    })
    socket.on("data", (chunk) => {
      received += chunk.toString("utf8")
    })
    socket.on("close", finish)
    socket.on("error", finish)
  })
}

/**
 * Invokes `CollabHub.handleUpgrade` with a stub request and an in-memory duplex
 * socket, returning the raw HTTP response the hub wrote.
 */
async function callHandleUpgrade(
  collab: CollabHub,
  rawUrl: string,
  headers: Record<string, string | undefined> = {
    host: "127.0.0.1:3001",
    origin: "http://127.0.0.1:3001",
  }
): Promise<{ handled: boolean; response: string }> {
  const socket = new PassThrough()
  const chunks: string[] = []
  socket.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")))
  const ended = new Promise<void>((resolve) => socket.on("end", resolve))
  const handled = collab.handleUpgrade(
    { url: rawUrl, method: "GET", headers } as unknown as IncomingMessage,
    socket as unknown as Duplex,
    Buffer.alloc(0)
  )
  if (handled) {
    await withTimeout(ended, 2000)
  }
  return { handled, response: chunks.join("") }
}

function connectYjsClient(
  url: string,
  doc: Y.Doc,
  options?: { origin?: string | null }
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const origin =
      options && "origin" in options
        ? options.origin
        : "http://127.0.0.1:3001"
    const ws = new WebSocket(
      url,
      origin ? { headers: { Origin: origin } } : undefined
    )
    const awareness = new awarenessProtocol.Awareness(doc)

    ws.on("open", () => {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, 0)
      syncProtocol.writeSyncStep1(encoder, doc)
      ws.send(encoding.toUint8Array(encoder))
      resolve(ws)
    })

    ws.on("error", reject)

    ws.on("message", (raw: Buffer) => {
      const decoder = decoding.createDecoder(new Uint8Array(raw))
      const msgType = decoding.readVarUint(decoder)
      if (msgType === 0) {
        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, 0)
        syncProtocol.readSyncMessage(decoder, encoder, doc, "remote")
        if (encoding.length(encoder) > 1) {
          ws.send(encoding.toUint8Array(encoder))
        }
      } else if (msgType === 1) {
        awarenessProtocol.applyAwarenessUpdate(
          awareness,
          decoding.readVarUint8Array(decoder),
          "remote"
        )
      }
    })

    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === "remote" || ws.readyState !== WebSocket.OPEN) return
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, 0)
      syncProtocol.writeUpdate(encoder, update)
      ws.send(encoding.toUint8Array(encoder))
    })
  })
}

describe("havoc server", () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      await fn()
    }
  })

  test("seeds demo vault, manages documents, revisions, TypeR profiles, and assets", async () => {
    const tmpVault = mkdtempSync(path.join(os.tmpdir(), "havoc-vault-"))
    const instance = startServer({
      port: 0,
      host: "127.0.0.1",
      vaultDir: tmpVault,
      specDemoDir: SPEC_DEMO_DIR,
    })
    cleanups.push(async () => {
      await instance.close()
      rmSync(tmpVault, { recursive: true, force: true })
    })

    const port = await instance.ready
    const baseUrl = `http://127.0.0.1:${port}`

    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json())
    expect(health.ok).toBe(true)

    const treeRes = await fetch(`${baseUrl}/api/vault/tree`).then((r) => r.json())
    expect(JSON.stringify(treeRes.tree)).toContain("chapters/ch01.md")

    const searchRes = await fetch(
      `${baseUrl}/api/vault/search?q=${encodeURIComponent("Kei-chan")}`
    ).then((r) => r.json())
    expect(searchRes.results.length).toBeGreaterThanOrEqual(1)
    expect(searchRes.results[0].path).toBe("chapters/ch01.md")

    const traversal = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("../secret.md")}`
    )
    expect(traversal.status).toBe(400)

    const docRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("chapters/ch01.md")}`
    ).then((r) => r.json())
    expect(docRes.content).toContain("chapter: ch01")

    const proof = await fetch(
      `${baseUrl}/api/documents?path=chapters/ch01.md&fields=sha256`,
      { headers: { "If-None-Match": "*" } }
    )
    expect(proof.headers.get("cache-control")).toBe("no-store")
    expect(await proof.json()).toEqual({
      sha256: createHash("sha256").update(docRes.content).digest("hex"),
    })

    const putRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("chapters/ch01.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: `${docRes.content}\n%% edited %%`,
          author: "tester",
          snapshotMessage: "Second revision",
        }),
      }
    )
    expect(putRes.ok).toBe(true)

    const revs = await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent("chapters/ch01.md")}`
    ).then((r) => r.json())
    expect(revs.revisions.length).toBeGreaterThanOrEqual(2)

    const firstRev = revs.revisions[revs.revisions.length - 1]
    const restoreRes = await fetch(
      `${baseUrl}/api/documents/revisions/${firstRev.id}/restore?path=${encodeURIComponent("chapters/ch01.md")}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ author: "tester" }),
      }
    ).then((r) => r.json())
    expect(restoreRes.content).not.toContain("%% edited %%")

    const assetRes = await fetch(`${baseUrl}/api/assets/p01.jpg`)
    expect(assetRes.status).toBe(200)
    expect(assetRes.headers.get("content-type")).toBe("image/jpeg")

    const profiles = await fetch(`${baseUrl}/api/typer/profiles`).then((r) =>
      r.json()
    )
    expect(profiles.profiles.length).toBeGreaterThanOrEqual(1)
    expect(profiles.profiles[0].active).toBe(true)
  })

  test("syncs Yjs documents in real time between two WebSocket clients", async () => {
    const tmpVault = mkdtempSync(path.join(os.tmpdir(), "havoc-collab-"))
    const instance = startServer({
      port: 0,
      host: "127.0.0.1",
      vaultDir: tmpVault,
      specDemoDir: SPEC_DEMO_DIR,
    })

    const port = await instance.ready
    const wsUrl = `ws://127.0.0.1:${port}/collab/${encodeURIComponent("chapters/ch01.md")}`

    const docA = new Y.Doc()
    const docB = new Y.Doc()
    const wsA = await connectYjsClient(wsUrl, docA)
    const wsB = await connectYjsClient(wsUrl, docB)

    cleanups.push(async () => {
      wsA.close()
      wsB.close()
      await instance.close()
      rmSync(tmpVault, { recursive: true, force: true })
    })

    await new Promise((r) => setTimeout(r, 150))
    expect(docA.getText("markdown").toString()).toContain("chapter: ch01")
    expect(docB.getText("markdown").toString()).toContain("chapter: ch01")

    docA.getText("markdown").insert(docA.getText("markdown").length, "\n%% live sync %%")
    await new Promise((r) => setTimeout(r, 150))
    expect(docB.getText("markdown").toString()).toContain("%% live sync %%")
  })
})

describe("havoc server hardening", () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      await fn()
    }
  })

  async function boot(overrides: Record<string, unknown> = {}) {
    const tmpVault = mkdtempSync(path.join(os.tmpdir(), "havoc-hardened-"))
    const instance = startServer({
      port: 0,
      host: "127.0.0.1",
      vaultDir: tmpVault,
      specDemoDir: SPEC_DEMO_DIR,
      ...overrides,
    })
    const port = await instance.ready
    cleanups.push(async () => {
      await instance.close()
      rmSync(tmpVault, { recursive: true, force: true })
    })
    return { instance, tmpVault, port, baseUrl: `http://127.0.0.1:${port}` }
  }

  function tempDir(prefix: string): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
    cleanups.push(async () => {
      rmSync(dir, { recursive: true, force: true })
    })
    return dir
  }

  test("health omits vaultDir and responses carry security headers", async () => {
    const { tmpVault, baseUrl } = await boot()

    const res = await fetch(`${baseUrl}/api/health`)
    expect(res.status).toBe(200)
    expect(res.headers.get("x-frame-options")).toBe("DENY")
    expect(res.headers.get("x-content-type-options")).toBe("nosniff")
    expect(res.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'"
    )

    const health = (await res.json()) as Record<string, unknown>
    expect(Object.keys(health).sort()).toEqual(["ok", "timestamp"])
    expect(health.ok).toBe(true)
    expect(typeof health.timestamp).toBe("number")
    expect(JSON.stringify(health)).not.toContain(tmpVault)
  })

  test("asset caching: ETag/304 validators and hardened SVG responses", async () => {
    const { tmpVault, baseUrl } = await boot()

    writeFileSync(
      path.join(tmpVault, "assets", "diagram.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    )

    const svg = await fetch(`${baseUrl}/api/assets/diagram.svg`)
    expect(svg.status).toBe(200)
    expect(svg.headers.get("content-type")).toBe("image/svg+xml")
    expect(svg.headers.get("x-content-type-options")).toBe("nosniff")
    expect(svg.headers.get("content-security-policy")).toBe("sandbox")
    expect(svg.headers.get("content-disposition")).toBe("attachment")

    const jpg = await fetch(`${baseUrl}/api/assets/p01.jpg`)
    expect(jpg.status).toBe(200)
    const etag = jpg.headers.get("etag")
    expect(etag).toBeTruthy()
    expect(jpg.headers.get("cache-control")).toBe(
      "private, max-age=60, must-revalidate"
    )
    expect(jpg.headers.get("last-modified")).toBeTruthy()

    const fresh = await fetch(`${baseUrl}/api/assets/p01.jpg`, {
      headers: { "If-None-Match": etag! },
    })
    expect(fresh.status).toBe(304)
    expect(await fresh.text()).toBe("")
    expect(fresh.headers.get("etag")).toBe(etag)

    const stale = await fetch(`${baseUrl}/api/assets/p01.jpg`, {
      headers: { "If-None-Match": 'W/"deadbeef"' },
    })
    expect(stale.status).toBe(200)
    expect((await stale.arrayBuffer()).byteLength).toBeGreaterThan(0)
  })

  test("rejects SVG and arbitrary asset uploads, accepts raster", async () => {
    const { baseUrl } = await boot()

    const upload = (name: string) => {
      const form = new FormData()
      form.append(
        "file",
        new File([new Uint8Array([1, 2, 3, 4])], name, {
          type: "application/octet-stream",
        })
      )
      return fetch(`${baseUrl}/api/assets`, { method: "POST", body: form })
    }

    for (const name of ["evil.svg", "notes.txt", "page.svg.png.exe", ".hidden.png"]) {
      const res = await upload(name)
      expect(res.status, `expected ${name} to be rejected`).toBe(400)
    }

    const ok = await upload("page.png")
    expect(ok.status).toBe(201)
    const saved = (await ok.json()) as { path: string; name: string }
    expect(saved.path).toBe("assets/page.png")

    const served = await fetch(`${baseUrl}/api/assets/page.png`)
    expect(served.status).toBe(200)
    expect(served.headers.get("content-type")).toBe("image/png")
  })

  test("rejects dotfiles, non-markdown documents and directory documents", async () => {
    const { tmpVault, baseUrl } = await boot()

    const get = (relPath: string) =>
      fetch(`${baseUrl}/api/documents?path=${encodeURIComponent(relPath)}`)

    for (const relPath of [
      ".env",
      ".havoc/havoc.db",
      "notes/.hidden.md",
      "assets/p01.jpg",
    ]) {
      const res = await get(relPath)
      expect(res.status, `expected ${relPath} to be rejected`).toBe(400)
    }

    const put = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/evil.txt")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "# nope" }),
      }
    )
    expect(put.status).toBe(400)
    expect(existsSync(path.join(tmpVault, "notes", "evil.txt"))).toBe(false)

    const del = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/evil.txt")}`,
      { method: "DELETE" }
    )
    expect(del.status).toBe(400)

    mkdirSync(path.join(tmpVault, "notes", "folder.md"))
    const dirDoc = await get("notes/folder.md")
    expect(dirDoc.status).toBe(400)
    expect(directoryExists(path.join(tmpVault, "notes", "folder.md"))).toBe(true)

    const dirDelete = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/folder.md")}`,
      { method: "DELETE" }
    )
    expect(dirDelete.status).toBe(400)
  })

  test("blocks symlinked directories escaping the vault for reads and writes", async () => {
    const { tmpVault, baseUrl } = await boot()
    const outsideDir = tempDir("havoc-outside-")
    writeFileSync(path.join(outsideDir, "secret.md"), "# secret\n")

    const linkPath = path.join(tmpVault, "chapters", "escape")
    symlinkSync(
      outsideDir,
      linkPath,
      process.platform === "win32" ? "junction" : "dir"
    )
    expect(existsSync(linkPath)).toBe(true)

    const readRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("chapters/escape/secret.md")}`
    )
    expect([400, 403]).toContain(readRes.status)
    const readBody = await readRes.text()
    expect(readBody).not.toContain("# secret")
    expect(readBody).toContain("escapes vault directory")

    const writeRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("chapters/escape/planted.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "# planted" }),
      }
    )
    expect([400, 403]).toContain(writeRes.status)
    expect(existsSync(path.join(outsideDir, "planted.md"))).toBe(false)
    expect(readFileSync(path.join(outsideDir, "secret.md"), "utf8")).toBe(
      "# secret\n"
    )

    const assetRes = await fetch(
      `${baseUrl}/api/assets/${encodeURIComponent("escape/secret.md")}`
    )
    expect(assetRes.status).toBe(404)
  })

  test("listRevisions reports UTF-8 bytes and line counts without content", async () => {
    const { baseUrl } = await boot()
    const docPath = "notes/metrics.md"
    const content = "# Metrics\n\nケイ「テスト」\nline four\n"

    const put = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content,
          author: "metrics",
          snapshotMessage: "metrics snapshot",
        }),
      }
    )
    expect(put.status).toBe(200)
    const saved = (await put.json()) as { content: string }

    const revs = await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(docPath)}`
    ).then((r) => r.json())
    const revisions = revs.revisions as Array<Record<string, unknown>>
    expect(revisions.length).toBeGreaterThanOrEqual(1)

    for (const revision of revisions) {
      expect("content" in revision).toBe(false)
    }

    const target = revisions.find((rev) => rev.message === "metrics snapshot")
    expect(target).toBeTruthy()
    expect(target!.bytes).toBe(
      computeRevisionEntryBytes({
        docPath,
        message: "metrics snapshot",
        author: "metrics",
        content: saved.content,
      })
    )
    expect(target!.lines).toBe(saved.content.split("\n").length)
  })

  test("rejects oversized document payloads and excess collab rooms", async () => {
    const { tmpVault, baseUrl, port, instance } = await boot({
      maxCollabRooms: 1,
    })

    const oversized = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/huge.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "x".repeat(6 * 1024 * 1024) }),
      }
    )
    expect(oversized.status).toBe(413)
    expect(existsSync(path.join(tmpVault, "notes", "huge.md"))).toBe(false)

    // Occupy the single allowed room, then a second room must be refused.
    const wsA = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab/${encodeURIComponent("chapters/ch01.md")}`,
      new Y.Doc()
    )
    cleanups.push(async () => {
      if (wsA.readyState === WebSocket.OPEN) wsA.close()
    })

    const refused = await callHandleUpgrade(
      instance.collab,
      `/collab/${encodeURIComponent("notes/welcome.md")}`
    )
    expect(refused.handled).toBe(true)
    expect(refused.response).toContain("503 Service Unavailable")
  })

  test("malformed WebSocket upgrades are rejected without crashing the server", async () => {
    const { instance, tmpVault, port, baseUrl } = await boot()
    mkdirSync(path.join(tmpVault, "notes", "folder.md"), { recursive: true })

    // Malformed absolute URL: `new URL` itself throws.
    const badUrl = await callHandleUpgrade(instance.collab, "//[::1")
    expect(badUrl.handled).toBe(true)
    expect(badUrl.response).toContain("400 Bad Request")

    // Valid URLs whose room path must be refused.
    for (const rawUrl of [
      "/collab/notes/secret.txt",
      "/collab/.env",
      "/collab/notes/folder.md",
      "/collab/%E0%A4%A",
    ]) {
      const result = await callHandleUpgrade(instance.collab, rawUrl)
      expect(result.handled, rawUrl).toBe(true)
      expect(result.response, rawUrl).toContain("400 Bad Request")
    }

    const unrelated = await callHandleUpgrade(instance.collab, "/other/path")
    expect(unrelated.handled).toBe(false)

    // Real socket: malformed percent-encoding in the room path.
    const rawResponse = await rawUpgradeHandshake(
      port,
      "/collab/%E0%A4%A"
    )
    expect(rawResponse).toContain("400 Bad Request")

    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json())
    expect(health.ok).toBe(true)
  })

  test("malformed collaborative frames close only the offending socket", async () => {
    const { tmpVault, port, baseUrl } = await boot()
    const wsUrl = `ws://127.0.0.1:${port}/collab/${encodeURIComponent("chapters/ch01.md")}`

    const docA = new Y.Doc()
    const wsA = await connectYjsClient(wsUrl, docA)
    const docB = new Y.Doc()
    const wsB = await connectYjsClient(wsUrl, docB)

    cleanups.push(async () => {
      wsB.close()
      if (wsA.readyState === WebSocket.OPEN) wsA.close()
    })

    const closed = new Promise<number>((resolve) => {
      wsA.on("close", (code) => resolve(code))
    })
    // Lone continuation byte: `lib0` cannot decode the varuint message type.
    wsA.send(Buffer.from([0x80]))
    expect(await withTimeout(closed, 4000)).toBe(1003)

    expect(wsB.readyState).toBe(WebSocket.OPEN)
    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json())
    expect(health.ok).toBe(true)
    expect(existsSync(path.join(tmpVault, "chapters", "ch01.md"))).toBe(true)
  })

  test("serves production static files with validators, SPA fallback, and gzip", async () => {
    const distDir = tempDir("havoc-dist-")
    mkdirSync(path.join(distDir, "assets"), { recursive: true })
    const padding = "<p>Havoc proof table padding</p>".repeat(80)
    writeFileSync(
      path.join(distDir, "index.html"),
      `<!doctype html><html><body>${padding}</body></html>`
    )
    writeFileSync(
      path.join(distDir, "assets", "index-abc123.js"),
      `console.log(${JSON.stringify("x".repeat(2000))})`
    )

    const previousNodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = "production"
    let booted: Awaited<ReturnType<typeof boot>>
    try {
      booted = await boot({ webDistDir: distDir })
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previousNodeEnv
    }
    const { baseUrl, port } = booted

    const root = await fetch(`${baseUrl}/`)
    expect(root.status).toBe(200)
    expect(root.headers.get("cache-control")).toBe("no-cache")
    expect(root.headers.get("etag")).toBeTruthy()
    expect(root.headers.get("last-modified")).toBeTruthy()
    expect(root.text()).toBeDefined()

    const rootEtag = root.headers.get("etag")!
    const notModified = await fetch(`${baseUrl}/`, {
      headers: { "If-None-Match": rootEtag },
    })
    expect(notModified.status).toBe(304)
    expect(await notModified.text()).toBe("")

    const js = await fetch(`${baseUrl}/assets/index-abc123.js`)
    expect(js.status).toBe(200)
    expect(js.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable"
    )
    expect(js.headers.get("etag")).toBeTruthy()

    const head = await fetch(`${baseUrl}/`, { method: "HEAD" })
    expect(head.status).toBe(200)
    expect(head.headers.get("etag")).toBeTruthy()

    const fallback = await fetch(`${baseUrl}/unknown/spa/route`)
    expect(fallback.status).toBe(200)
    expect(fallback.headers.get("cache-control")).toBe("no-cache")
    expect(await fallback.text()).toContain("<!doctype html>")

    // Raw HTTP so the response is not transparently decompressed.
    const gzipped = await rawGet(port, "/assets/index-abc123.js", {
      "accept-encoding": "gzip",
    })
    expect(gzipped.headers["content-encoding"]).toBe("gzip")
    expect(gzipped.headers["vary"]).toContain("Accept-Encoding")
    expect(gunzipSync(gzipped.body).toString("utf8")).toContain("console.log")

    // Large JSON API responses negotiate gzip as well.
    const bigContent = `# big\n\n${"row of text\n".repeat(400)}`
    const put = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/big.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: bigContent }),
      }
    )
    expect(put.status).toBe(200)

    const apiRes = await rawGet(
      port,
      `/api/documents?path=${encodeURIComponent("notes/big.md")}`,
      { "accept-encoding": "gzip" }
    )
    expect(apiRes.headers["content-encoding"]).toBe("gzip")
    const decoded = JSON.parse(gunzipSync(apiRes.body).toString("utf8")) as {
      content: string
    }
    expect(decoded.content).toContain("row of text")
  })

  test("rejects in-vault symlinks to .env/.havoc and omits raw OS paths from errors", async () => {
    const { tmpVault, baseUrl } = await boot()
    writeFileSync(path.join(tmpVault, ".env"), "SECRET_TOKEN=supersecret\n")

    const junctionPath = path.join(tmpVault, "notes", "havoc-link")
    symlinkSync(
      path.join(tmpVault, ".havoc"),
      junctionPath,
      process.platform === "win32" ? "junction" : "dir"
    )

    const envFileLink = path.join(tmpVault, "notes", "env-alias.md")
    let createdFileSymlink = false
    try {
      symlinkSync(path.join(tmpVault, ".env"), envFileLink, "file")
      createdFileSymlink = true
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== "EPERM" && code !== "EACCES" && code !== "ENOSYS") {
        throw err
      }
    }

    const treeRes = await fetch(`${baseUrl}/api/vault/tree`).then((r) => r.json())
    const treeJson = JSON.stringify(treeRes.tree)
    expect(treeJson).not.toContain("havoc-link")
    expect(treeJson).not.toContain("env-alias")

    const searchRes = await fetch(
      `${baseUrl}/api/vault/search?q=${encodeURIComponent("supersecret")}`
    ).then((r) => r.json())
    expect(searchRes.results).toEqual([])

    const junctionDoc = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/havoc-link/schema.md")}`
    )
    expect(junctionDoc.status).toBe(403)
    const junctionBody = await junctionDoc.text()
    expect(junctionBody).not.toContain(tmpVault)
    expect(junctionBody).not.toContain("D:\\")

    if (createdFileSymlink) {
      const aliasRes = await fetch(
        `${baseUrl}/api/documents?path=${encodeURIComponent("notes/env-alias.md")}`
      )
      expect(aliasRes.status).toBe(403)
      const aliasBody = await aliasRes.text()
      expect(aliasBody).not.toContain("supersecret")
      expect(aliasBody).not.toContain(tmpVault)
    }

    const missingRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/does-not-exist.md")}`
    )
    expect(missingRes.status).toBe(404)
    const missingJson = (await missingRes.json()) as { error: string; code: string }
    expect(missingJson.code).toBe("DOCUMENT_NOT_FOUND")
    expect(missingJson.error).not.toContain(tmpVault)
    expect(missingJson.error).not.toContain("does-not-exist.md")

    mkdirSync(path.join(tmpVault, "notes", "dir-as-doc.md"))
    const dirRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/dir-as-doc.md")}`
    )
    expect(dirRes.status).toBe(400)
    const dirJson = (await dirRes.json()) as { error: string; code: string }
    expect(dirJson.error).not.toContain(tmpVault)
    expect(dirJson.error).not.toContain("EISDIR")
  })

  test("enforces extension allowlists on assets and revision endpoints", async () => {
    const { tmpVault, baseUrl, instance } = await boot()

    writeFileSync(path.join(tmpVault, "notes", "data.json"), '{"secret":1}\n')
    writeFileSync(path.join(tmpVault, "assets", "vault.db"), "sqlite-bytes\n")

    for (const assetPath of [
      "chapters/ch01.md",
      "notes/data.json",
      "assets/vault.db",
      "vault.db",
      ".env",
    ]) {
      const res = await fetch(
        `${baseUrl}/api/assets/${encodeURIComponent(assetPath)}`
      )
      expect(res.status, `expected ${assetPath} to be blocked`).toBe(404)
      const text = await res.text()
      expect(text).not.toContain("sqlite-bytes")
      expect(text).not.toContain("chapter: ch01")
    }

    for (const nonMd of ["notes/data.json", "assets/p01.jpg", "notes/plain.txt"]) {
      const listRes = await fetch(
        `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(nonMd)}`
      )
      expect(listRes.status, `GET revisions ${nonMd}`).toBe(400)

      const postRes = await fetch(
        `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(nonMd)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "bad", content: "hacked" }),
        }
      )
      expect(postRes.status, `POST revisions ${nonMd}`).toBe(400)
    }

    // Even if a non-.md revision row exists in SQLite, restore must refuse it.
    const badRev = instance.db.createRevision({
      docPath: "notes/planted.txt",
      message: "seeded",
      author: "attacker",
      content: "evil",
      force: true,
    })
    expect(badRev).toBeTruthy()
    const restoreBad = await fetch(
      `${baseUrl}/api/documents/revisions/${badRev!.id}/restore`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ author: "attacker" }),
      }
    )
    expect(restoreBad.status).toBe(400)
    expect(existsSync(path.join(tmpVault, "notes", "planted.txt"))).toBe(false)
  })

  test("enforces origin allowlist on CORS, HTTP mutations, and WebSocket upgrades", async () => {
    const { baseUrl, port, instance } = await boot()

    for (const allowed of [
      "http://localhost:5173",
      "http://127.0.0.1:5173",
      "http://localhost:3001",
      "http://127.0.0.1:3001",
    ]) {
      const res = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: allowed },
      })
      expect(res.status).toBe(200)
      expect(res.headers.get("access-control-allow-origin")).toBe(allowed)
    }

    // Previously hardcoded Tailscale Funnel origin must be rejected by default.
    const tailscaleGet = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: "https://imazise.tail3be15.ts.net" },
    })
    expect(tailscaleGet.status).toBe(200)
    expect(tailscaleGet.headers.get("access-control-allow-origin")).toBeNull()

    const tailscalePut = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/tailscale-blocked.md")}`,
      {
        method: "PUT",
        headers: {
          Origin: "https://imazise.tail3be15.ts.net",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ content: "# blocked" }),
      }
    )
    expect(tailscalePut.status).toBe(403)
    expect(
      await rawUpgradeHandshake(
        port,
        `/collab/${encodeURIComponent("chapters/ch01.md")}`,
        "https://imazise.tail3be15.ts.net"
      )
    ).toContain("403 Forbidden")

    // Opting in via allowedOrigins permits the remote origin.
    const optedIn = await boot({
      allowedOrigins: ["https://imazise.tail3be15.ts.net"],
    })
    const tailscaleOptInGet = await fetch(`${optedIn.baseUrl}/api/health`, {
      headers: { Origin: "https://imazise.tail3be15.ts.net" },
    })
    expect(tailscaleOptInGet.headers.get("access-control-allow-origin")).toBe(
      "https://imazise.tail3be15.ts.net"
    )
    const tailscaleOptInPut = await fetch(
      `${optedIn.baseUrl}/api/documents?path=${encodeURIComponent("notes/tailscale-ok.md")}`,
      {
        method: "PUT",
        headers: {
          Origin: "https://imazise.tail3be15.ts.net",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ content: "# allowed" }),
      }
    )
    expect(tailscaleOptInPut.status).toBe(200)

    // DNS rebinding defense: Origin matching Host must still be rejected with 403.
    const rebindHttp = await rawHttpRequest(
      port,
      "PUT",
      `/api/documents?path=${encodeURIComponent("notes/rebind.md")}`,
      {
        Host: "evil.example",
        Origin: "http://evil.example",
        "Content-Type": "application/json",
      },
      JSON.stringify({ content: "# pwned" })
    )
    expect(rebindHttp.status).toBe(403)

    const rebindGet = await rawHttpRequest(port, "GET", "/api/health", {
      Host: "evil.example",
      Origin: "http://evil.example",
    })
    expect(rebindGet.headers["access-control-allow-origin"]).toBeUndefined()

    const rebindWsRaw = await rawUpgradeHandshake(
      port,
      `/collab/${encodeURIComponent("chapters/ch01.md")}`,
      "http://evil.example",
      "evil.example"
    )
    expect(rebindWsRaw).toContain("403 Forbidden")

    const rebindWsStub = await callHandleUpgrade(
      instance.collab,
      `/collab/${encodeURIComponent("chapters/ch01.md")}`,
      { host: "evil.example", origin: "http://evil.example" }
    )
    expect(rebindWsStub.handled).toBe(true)
    expect(rebindWsStub.response).toContain("403 Forbidden")

    const evilGet = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: "https://evil.example" },
    })
    expect(evilGet.status).toBe(200)
    expect(evilGet.headers.get("access-control-allow-origin")).toBeNull()

    const evilPreflight = await fetch(`${baseUrl}/api/documents`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://evil.example",
        "Access-Control-Request-Method": "PUT",
      },
    })
    expect(evilPreflight.headers.get("access-control-allow-origin")).toBeNull()

    for (const method of ["POST", "PUT", "DELETE"] as const) {
      const blocked = await fetch(
        `${baseUrl}/api/documents?path=${encodeURIComponent("notes/origin-test.md")}`,
        {
          method,
          headers: {
            Origin: "https://evil.example",
            "Content-Type": "application/json",
          },
          body:
            method === "DELETE"
              ? undefined
              : JSON.stringify({ path: "notes/origin-test.md", content: "# hi" }),
        }
      )
      expect(blocked.status, `${method} with evil origin`).toBe(403)
    }

    const allowedPut = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/origin-ok.md")}`,
      {
        method: "PUT",
        headers: {
          Origin: "http://localhost:5173",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ content: "# allowed" }),
      }
    )
    expect(allowedPut.status).toBe(200)
    expect(allowedPut.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:5173"
    )

    // Missing or untrusted Origin on WebSocket upgrades must be rejected with 403.
    const wsTarget = `/collab/${encodeURIComponent("chapters/ch01.md")}`
    expect(await rawUpgradeHandshake(port, wsTarget, null)).toContain(
      "403 Forbidden"
    )
    expect(
      await rawUpgradeHandshake(port, wsTarget, "https://evil.example")
    ).toContain("403 Forbidden")

    const wsStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${wsTarget}`, {
        headers: { Origin: "https://evil.example" },
      })
      ws.on("unexpected-response", (_req, res) => {
        res.resume()
        ws.terminate()
        resolve(res.statusCode ?? 0)
      })
      ws.on("open", () => {
        ws.close()
        reject(new Error("Expected 403 rejection"))
      })
      ws.on("error", () => {
        // Closed after unexpected-response.
      })
    })
    expect(wsStatus).toBe(403)
  })

  test("backfills revision bytes/lines and serves listRevisions from stored metadata", async () => {
    const legacyVault = tempDir("havoc-legacy-db-")
    mkdirSync(path.join(legacyVault, ".havoc"), { recursive: true })
    const dbFile = path.join(legacyVault, ".havoc", "havoc.db")

    const rawDb = new DatabaseSync(dbFile)
    rawDb.exec(`
      CREATE TABLE revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        doc_path TEXT NOT NULL,
        message TEXT NOT NULL,
        author TEXT NOT NULL,
        content TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `)
    const legacyContent = "alpha\nケイ「テスト」\ngamma"
    rawDb
      .prepare(
        `INSERT INTO revisions (doc_path, message, author, content, content_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run("notes/legacy.md", "legacy snap", "tester", legacyContent, "hash1", 1000)
    rawDb.close()

    const db = new HavocDatabase(legacyVault)
    cleanups.push(async () => {
      db.close()
    })

    const cols = (
      db.db.prepare(`PRAGMA table_info(revisions)`).all() as Array<{ name: string }>
    ).map((c) => c.name)
    expect(cols).toContain("bytes")
    expect(cols).toContain("lines")

    const indexes = (
      db.db.prepare(`PRAGMA index_list(revisions)`).all() as Array<{ name: string }>
    ).map((idx) => idx.name)
    expect(indexes).toContain("idx_revisions_doc_summary")
    expect(indexes).not.toContain("idx_revisions_fifo")
    for (const query of [
      "SELECT SUM(bytes) FROM revisions INDEXED BY idx_revisions_fifo_bytes",
      "SELECT id, bytes FROM revisions ORDER BY created_at ASC, id ASC",
    ]) {
      const plan = db.db.prepare(`EXPLAIN QUERY PLAN ${query}`).all()
      expect(plan.map((row) => row.detail).join(" ")).toContain("COVERING INDEX idx_revisions_fifo_bytes")
    }
    const legacyBytes = computeRevisionEntryBytes({
      docPath: "notes/legacy.md",
      message: "legacy snap",
      author: "tester",
      content: legacyContent,
    })
    expect(db.getTotalRevisionBytes()).toBe(legacyBytes)

    const listed = db.listRevisions("notes/legacy.md")
    expect(listed).toHaveLength(1)
    expect(listed[0]).toEqual({
      id: 1,
      doc_path: "notes/legacy.md",
      message: "legacy snap",
      author: "tester",
      created_at: 1000,
      bytes: legacyBytes,
      lines: 3,
    })
    expect("content" in listed[0]).toBe(false)

    // Mutating `content` directly in SQLite without changing `bytes`/`lines`
    // proves `listRevisions` reads stored metadata instead of scanning `content`.
    db.db
      .prepare(`UPDATE revisions SET content = ? WHERE id = 1`)
      .run("changed-body")
    const afterContentEdit = db.listRevisions("notes/legacy.md")
    expect(afterContentEdit[0].bytes).toBe(legacyBytes)
    expect(afterContentEdit[0].lines).toBe(3)
    expect(db.getTotalRevisionBytes()).toBe(legacyBytes)
    const content = "é漢🙂"
    const created = db.createRevision({ docPath: "new.md", message: "new", author: "tester", content })
    const createdBytes = computeRevisionEntryBytes({
      docPath: "new.md",
      message: "new",
      author: "tester",
      content,
    })
    expect(created?.bytes).toBe(createdBytes)
    expect(db.getTotalRevisionBytes()).toBe(legacyBytes + createdBytes)
  })

  test("clamps Yjs caps to the vault limit and forwards the snapshot cap to SQLite", async () => {
    vi.stubEnv("HAVOC_MAX_YJS_SNAPSHOT_BYTES", undefined)
    try {
      expect(loadConfig({ maxVaultTotalBytes: 1024 }).maxYjsSnapshotTotalBytes).toBe(1024)
      expect(loadConfig({ maxVaultTotalBytes: 128 * 1024 * 1024 }).maxYjsSnapshotTotalBytes).toBe(64 * 1024 * 1024)
      vi.stubEnv("HAVOC_MAX_YJS_SNAPSHOT_BYTES", "2048")
      expect(loadConfig({ maxVaultTotalBytes: 4096 }).maxYjsSnapshotTotalBytes).toBe(2048)
      const { instance } = await boot({ maxVaultTotalBytes: 1024, maxYjsDocBytes: 4096 })
      expect(instance.config.maxYjsDocBytes).toBe(1024)
      expect(instance.db.maxYjsSnapshotTotalBytes).toBe(1024)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  test("backfills legacy snapshot bytes and evicts other snapshots by timestamp then path", () => {
    const root = tempDir("havoc-yjs-quota-")
    mkdirSync(path.join(root, ".havoc"))
    const legacy = new DatabaseSync(path.join(root, ".havoc", "havoc.db"))
    try {
      legacy.exec(`
        CREATE TABLE yjs_snapshots (doc_path TEXT PRIMARY KEY, state BLOB NOT NULL, updated_at INTEGER NOT NULL);
        INSERT INTO yjs_snapshots VALUES ('kept.md', X'010203', 1), ('b.md', X'010203', 2), ('a.md', X'010203', 2);
      `)
    } finally {
      legacy.close()
    }
    const db = new HavocDatabase(root, { maxYjsSnapshotTotalBytes: 9 })
    cleanups.push(async () => db.close())
    const total = () => db.db.prepare("SELECT SUM(bytes) AS total FROM yjs_snapshots").get()?.total
    expect(total()).toBe(9)

    const sameSize = Uint8Array.of(4, 5, 6)
    db.saveYjsSnapshot("kept.md", sameSize)
    expect(total()).toBe(9)
    const larger = Uint8Array.of(0, 7, 8, 9, 10, 11, 12, 0).subarray(1, 7)
    db.saveYjsSnapshot("kept.md", larger)
    expect(db.getYjsSnapshot("a.md")).toBeNull()
    expect(db.getYjsSnapshot("b.md")).not.toBeNull()
    expect(db.getYjsSnapshot("kept.md")).toEqual(larger)
    expect(total()).toBe(9)

    expect(() => db.saveYjsSnapshot("kept.md", new Uint8Array(10))).toThrow(YjsSnapshotQuotaError)
    expect(db.getYjsSnapshot("kept.md")).toEqual(larger)
    expect(db.getYjsSnapshot("b.md")).not.toBeNull()
    expect(total()).toBe(9)
    db.saveYjsSnapshot("new.md", new Uint8Array(9))
    expect(db.getYjsSnapshot("kept.md")).toBeNull()
    expect(db.getYjsSnapshot("b.md")).toBeNull()
    expect(total()).toBe(9)
  })

  test("POST releases a new chapter path and its quota when SQLite persistence fails", async () => {
    const { baseUrl, tmpVault, instance } = await boot({ maxVaultDocuments: 3 })
    const chapter = "chapters/retry-create.md"
    const create = (docPath: string) =>
      fetch(baseUrl + "/api/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: docPath, content: "Chapter" }),
      })
    const persist = vi.spyOn(instance.db, "persistDocumentSaveAsync")
      .mockRejectedValueOnce(new Error("Simulated persistence failure"))
    try {
      expect((await create(chapter)).status).toBe(500)
      expect(existsSync(path.join(tmpVault, chapter))).toBe(false)
      expect(instance.db.countRevisions(chapter)).toBe(0)

      persist.mockRejectedValueOnce(new Error("Simulated persistence failure"))
      expect((await create("chapters/other.md")).status).toBe(500)
      expect((await create(chapter)).status).toBe(201)
      expect(instance.db.countRevisions(chapter)).toBe(1)
    } finally {
      persist.mockRestore()
    }
  })

  test("POST creates a chapter once and preserves its contents on conflict", async () => {
    const { baseUrl, tmpVault, instance } = await boot()
    const chapter = "chapters/create-once.md"
    const create = (content: string) =>
      fetch(baseUrl + "/api/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: chapter, content }),
      })

    const responses = await Promise.all([create("First"), create("Second")])
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409])
    const created = await responses.find((response) => response.status === 201)!.json()
    const conflict = await responses.find((response) => response.status === 409)!.json()
    expect(conflict).toMatchObject({
      code: "DOCUMENT_ALREADY_EXISTS",
      error: expect.stringContaining("already exists"),
    })
    expect((await create("Replacement")).status).toBe(409)
    expect(readFileSync(path.join(tmpVault, chapter), "utf8")).toBe(created.content)
    expect(instance.db.countRevisions(chapter)).toBe(1)
  })

  test("rejects missing-file collab rooms with 404 and caps cumulative Yjs doc growth", async () => {
    const { tmpVault, port, baseUrl, instance } = await boot({
      maxYjsDocBytes: 1500,
    })

    // Missing document must return 404 and never create a file or room.
    const missingStub = await callHandleUpgrade(
      instance.collab,
      "/collab/does-not-exist.md"
    )
    expect(missingStub.handled).toBe(true)
    expect(missingStub.response).toContain("404 Not Found")

    const missingWsStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${port}/collab/does-not-exist.md`,
        { headers: { Origin: "http://127.0.0.1:3001" } }
      )
      ws.on("unexpected-response", (_req, res) => {
        res.resume()
        ws.terminate()
        resolve(res.statusCode ?? 0)
      })
      ws.on("open", () => {
        ws.close()
        reject(new Error("Expected 404 rejection for missing document"))
      })
      ws.on("error", () => {
        // Expected after unexpected-response.
      })
    })
    expect(missingWsStatus).toBe(404)
    expect(existsSync(path.join(tmpVault, "does-not-exist.md"))).toBe(false)
    expect(instance.db.getYjsSnapshot("does-not-exist.md")).toBeNull()

    // Create a small existing document and connect two clients.
    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "notes/bounded.md", content: "start\n" }),
    })
    expect(createRes.status).toBe(201)

    const wsUrl = `ws://127.0.0.1:${port}/collab/${encodeURIComponent("notes/bounded.md")}`
    const docA = new Y.Doc()
    const docB = new Y.Doc()
    const wsA = await connectYjsClient(wsUrl, docA)
    const wsB = await connectYjsClient(wsUrl, docB)
    cleanups.push(async () => {
      if (wsA.readyState === WebSocket.OPEN) wsA.close()
      if (wsB.readyState === WebSocket.OPEN) wsB.close()
    })

    await new Promise((r) => setTimeout(r, 120))
    expect(docB.getText("markdown").toString()).toBe("start\n")

    const closedCode = new Promise<number>((resolve) => {
      wsA.on("close", (code) => resolve(code))
    })

    // Send cumulative 400-byte chunks until the 1500-byte cap is tripped.
    for (let i = 0; i < 6; i++) {
      if (wsA.readyState !== WebSocket.OPEN) break
      const yText = docA.getText("markdown")
      yText.insert(yText.length, `chunk-${i}-${"a".repeat(390)}\n`)
      await new Promise((r) => setTimeout(r, 40))
    }

    expect(await withTimeout(closedCode, 4000)).toBe(1009)
    expect(wsB.readyState).toBe(WebSocket.OPEN)
    expect(Y.encodeStateAsUpdate(docB).byteLength).toBeLessThanOrEqual(1500)
    expect(
      Buffer.byteLength(docB.getText("markdown").toString(), "utf8")
    ).toBeLessThanOrEqual(1500)
  })

  test("applyMinimalYTextDiff edits only the changed slice and lazy disk reconciliation avoids cold Yjs writes", async () => {
    const unitDoc = new Y.Doc()
    const yText = unitDoc.getText("markdown")
    yText.insert(0, "hello 😀 world")
    expect(applyMinimalYTextDiff(yText, "hello 😀 world")).toBe(false)

    let deltaOps: unknown[] = []
    yText.observe((event) => {
      deltaOps = event.delta
    })
    let changed = false
    unitDoc.transact(() => {
      changed = applyMinimalYTextDiff(yText, "hello 😁 world")
    })
    expect(changed).toBe(true)
    expect(yText.toString()).toBe("hello 😁 world")
    expect(deltaOps).toEqual([
      { retain: 6 },
      { delete: 2 },
      { insert: "😁" },
    ])
    unitDoc.destroy()

    const { baseUrl, port, instance } = await boot()

    // REST write when no room is open must NOT create a yjs_snapshots row.
    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "notes/lazy.md", content: "v1 text" }),
    })
    expect(createRes.status).toBe(201)
    expect(instance.db.getYjsSnapshotWithMeta("notes/lazy.md")).toBeUndefined()

    // Open and close room so an initial snapshot is persisted.
    const wsUrl = `ws://127.0.0.1:${port}/collab/${encodeURIComponent("notes/lazy.md")}`
    const doc1 = new Y.Doc()
    const ws1 = await connectYjsClient(wsUrl, doc1)
    await new Promise((r) => setTimeout(r, 120))
    expect(doc1.getText("markdown").toString()).toBe("v1 text")
    const ws1Closed = new Promise<void>((resolve) => ws1.on("close", () => resolve()))
    ws1.close()
    await withTimeout(ws1Closed, 2000)
    await new Promise((r) => setTimeout(r, 80))

    const snapBefore = instance.db.getYjsSnapshotWithMeta("notes/lazy.md")
    expect(snapBefore).toBeDefined()

    // Wait a tick and update via REST while no room is open.
    await new Promise((r) => setTimeout(r, 25))
    const putRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/lazy.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "v2 text from REST" }),
      }
    )
    expect(putRes.status).toBe(200)

    // Snapshot timestamp should remain untouched until a room actually opens.
    const snapAfterColdPut = instance.db.getYjsSnapshotWithMeta("notes/lazy.md")
    expect(snapAfterColdPut?.updated_at).toBe(snapBefore?.updated_at)

    // Next client opening the room lazily reconciles against newer disk content.
    const doc2 = new Y.Doc()
    const ws2 = await connectYjsClient(wsUrl, doc2)
    cleanups.push(async () => {
      if (ws2.readyState === WebSocket.OPEN) ws2.close()
    })
    await new Promise((r) => setTimeout(r, 150))
    expect(doc2.getText("markdown").toString()).toBe("v2 text from REST")
  })

  test("pre-parses and lazily backfills TypeR profile summaries without re-parsing json_data", async () => {
    const legacyVault = tempDir("havoc-legacy-typer-")
    mkdirSync(path.join(legacyVault, ".havoc"), { recursive: true })
    const dbFile = path.join(legacyVault, ".havoc", "havoc.db")

    const samplePayload = JSON.stringify({
      version: "3.0",
      profileName: "Legacy Studio",
      folders: [{ id: "f1", name: "Main", parentId: null }],
      styles: [
        {
          id: "s1",
          name: "Normal",
          folder: "f1",
          prefixes: ["[n]"],
          prefixColor: "#ffffff",
          textProps: {
            layerText: {
              textStyleRange: [{ textStyle: { fontName: "AnimeAce", size: 22 } }],
            },
          },
        },
      ],
    })

    const rawDb = new DatabaseSync(dbFile)
    rawDb.exec(`
      CREATE TABLE typer_profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        json_data TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
    `)
    rawDb
      .prepare(
        `INSERT INTO typer_profiles (id, name, json_data, active, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run("legacy-studio", "Legacy Studio", samplePayload, 1, 2000)
    rawDb.close()

    const booted = await boot({ vaultDir: legacyVault })
    const cols = (
      booted.instance.db.db
        .prepare(`PRAGMA table_info(typer_profiles)`)
        .all() as Array<{ name: string }>
    ).map((col) => col.name)
    expect(cols).toContain("summary_json")

    const first = (await fetch(`${booted.baseUrl}/api/typer/profiles`).then((r) =>
      r.json()
    )) as { profiles: Array<Record<string, unknown>> }
    const legacyProfile = first.profiles.find((p) => p.id === "legacy-studio")
    expect(legacyProfile).toBeTruthy()
    expect(legacyProfile!.name).toBe("Legacy Studio")
    expect("raw" in legacyProfile!).toBe(false)

    // Corrupt json_data directly in SQLite to prove subsequent GETs read cached summary_json.
    booted.instance.db.db
      .prepare(`UPDATE typer_profiles SET json_data = ? WHERE id = ?`)
      .run("{not-valid-json", "legacy-studio")

    const second = (await fetch(`${booted.baseUrl}/api/typer/profiles`).then((r) =>
      r.json()
    )) as { profiles: Array<Record<string, unknown>> }
    const cachedProfile = second.profiles.find((p) => p.id === "legacy-studio")
    expect(cachedProfile).toBeTruthy()
    expect(cachedProfile!.name).toBe("Legacy Studio")
  })

  test("streams assets with Content-Length, batch-indexes vault tree, and caps async search results", async () => {
    const { tmpVault, baseUrl, instance } = await boot()

    // Streaming asset returns exact Content-Length matching on-disk size.
    const diskBytes = readFileSync(path.join(tmpVault, "assets", "p01.jpg"))
    const assetRes = await fetch(`${baseUrl}/api/assets/p01.jpg`)
    expect(assetRes.status).toBe(200)
    expect(assetRes.headers.get("content-length")).toBe(String(diskBytes.byteLength))
    const bodyBytes = Buffer.from(await assetRes.arrayBuffer())
    expect(bodyBytes.equals(diskBytes)).toBe(true)

    // Drop unindexed markdown files directly onto disk and build tree asynchronously.
    for (let i = 1; i <= 5; i++) {
      writeFileSync(
        path.join(tmpVault, "notes", `batch-${i}.md`),
        `# Batch ${i}\nneedle line A\nneedle line B\n`
      )
    }
    const tree = await buildVaultTreeAsync(tmpVault, instance.db)
    expect(JSON.stringify(tree)).toContain("notes/batch-5.md")
    expect(instance.db.getDocument("notes/batch-5.md")?.kind).toBe("note")

    // Async search respects maxResults early stop across multiple files.
    const limited = await searchVaultDocumentsAsync(tmpVault, "needle", {
      maxResults: 3,
      concurrency: 2,
    })
    const totalFound = limited.reduce((acc, item) => acc + item.matches.length, 0)
    expect(totalFound).toBe(3)
  })

  test("production static handler blocks file and directory symlinks escaping webDistDir", async () => {
    const distDir = tempDir("havoc-dist-symlink-")
    const outsideDir = tempDir("havoc-dist-outside-")
    const sentinel = "SENTINEL_OUTSIDE_SECRET_TOKEN_98765"
    const sentinelPath = path.join(outsideDir, "sentinel.txt")
    writeFileSync(sentinelPath, sentinel)
    writeFileSync(path.join(distDir, "index.html"), "<!doctype html><html><body>ok</body></html>")

    const dirLink = path.join(distDir, "escape-dir")
    symlinkSync(
      outsideDir,
      dirLink,
      process.platform === "win32" ? "junction" : "dir"
    )

    const fileLink = path.join(distDir, "escape-file.txt")
    let createdFileSymlink = false
    try {
      symlinkSync(sentinelPath, fileLink, "file")
      createdFileSymlink = true
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== "EPERM" && code !== "EACCES" && code !== "ENOSYS") {
        throw err
      }
    }

    const previousNodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = "production"
    let booted: Awaited<ReturnType<typeof boot>>
    try {
      booted = await boot({ webDistDir: distDir })
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previousNodeEnv
    }

    const dirRes = await fetch(`${booted.baseUrl}/escape-dir/sentinel.txt`)
    expect([403, 404]).toContain(dirRes.status)
    const dirBody = await dirRes.text()
    expect(dirBody).not.toContain(sentinel)

    if (createdFileSymlink) {
      const fileRes = await fetch(`${booted.baseUrl}/escape-file.txt`)
      expect([403, 404]).toContain(fileRes.status)
      const fileBody = await fileRes.text()
      expect(fileBody).not.toContain(sentinel)
    }

    const okRes = await fetch(`${booted.baseUrl}/`)
    expect(okRes.status).toBe(200)
    expect(await okRes.text()).toContain("ok")
  })

  test("bounds CollabHub awareness state size, client count, and enforces client-ID ownership", async () => {
    const { port } = await boot({
      maxAwarenessClientsPerConn: 2,
      maxAwarenessStateBytes: 256,
      maxRoomAwarenessBytes: 400,
    })

    const wsUrl = `ws://127.0.0.1:${port}/collab/${encodeURIComponent("chapters/ch01.md")}`

    function encodeRawAwarenessMessage(
      entries: Array<{ clientID: number; clock: number; state: unknown }>
    ): Uint8Array {
      const inner = encoding.createEncoder()
      encoding.writeVarUint(inner, entries.length)
      for (const entry of entries) {
        encoding.writeVarUint(inner, entry.clientID)
        encoding.writeVarUint(inner, entry.clock)
        encoding.writeVarString(inner, JSON.stringify(entry.state))
      }
      const outer = encoding.createEncoder()
      encoding.writeVarUint(outer, 1)
      encoding.writeVarUint8Array(outer, encoding.toUint8Array(inner))
      return encoding.toUint8Array(outer)
    }

    async function connectWithAwareness(): Promise<{
      ws: WebSocket
      doc: Y.Doc
      awareness: awarenessProtocol.Awareness
    }> {
      const doc = new Y.Doc()
      const awareness = new awarenessProtocol.Awareness(doc)
      const ws = await new Promise<WebSocket>((resolve, reject) => {
        const socket = new WebSocket(wsUrl, {
          headers: { Origin: "http://127.0.0.1:3001" },
        })
        socket.on("open", () => resolve(socket))
        socket.on("error", reject)
        socket.on("message", (raw: Buffer) => {
          const dec = decoding.createDecoder(new Uint8Array(raw))
          const msgType = decoding.readVarUint(dec)
          if (msgType === 1) {
            awarenessProtocol.applyAwarenessUpdate(
              awareness,
              decoding.readVarUint8Array(dec),
              "remote"
            )
          }
        })
      })
      cleanups.push(async () => {
        if (ws.readyState === WebSocket.OPEN) ws.close()
        awareness.destroy()
        doc.destroy()
      })
      return { ws, doc, awareness }
    }

    // Peer A sets legitimate presence under clientID 101; observer receives it while sender gets zero echo.
    const peerA = await connectWithAwareness()
    const peerObserver = await connectWithAwareness()
    peerA.ws.send(
      encodeRawAwarenessMessage([
        { clientID: 101, clock: 1, state: { user: "Alice", pad: "x".repeat(120) } },
      ])
    )
    await new Promise((r) => setTimeout(r, 80))
    expect(peerA.awareness.getStates().has(101)).toBe(false)
    expect(peerObserver.awareness.getStates().get(101)).toEqual({
      user: "Alice",
      pad: "x".repeat(120),
    })

    // (a) Oversized single awareness state (> 256 bytes) closes with 1009 without polluting room.
    const peerOversized = await connectWithAwareness()
    const oversizedClosed = new Promise<number>((resolve) =>
      peerOversized.ws.on("close", (code) => resolve(code))
    )
    peerOversized.ws.send(
      encodeRawAwarenessMessage([
        { clientID: 201, clock: 1, state: { user: "Spam", blob: "z".repeat(300) } },
      ])
    )
    expect(await withTimeout(oversizedClosed, 4000)).toBe(1009)
    await new Promise((r) => setTimeout(r, 60))
    expect(peerObserver.awareness.getStates().has(201)).toBe(false)

    // (b) Exceeding maxAwarenessClientsPerConn (2) closes with 1008.
    const peerMany = await connectWithAwareness()
    const manyClosed = new Promise<number>((resolve) =>
      peerMany.ws.on("close", (code) => resolve(code))
    )
    peerMany.ws.send(
      encodeRawAwarenessMessage([
        { clientID: 301, clock: 1, state: { u: "1" } },
        { clientID: 302, clock: 1, state: { u: "2" } },
      ])
    )
    await new Promise((r) => setTimeout(r, 60))
    peerMany.ws.send(
      encodeRawAwarenessMessage([
        { clientID: 303, clock: 1, state: { u: "3" } },
      ])
    )
    expect(await withTimeout(manyClosed, 4000)).toBe(1008)
    await new Promise((r) => setTimeout(r, 60))
    expect(peerObserver.awareness.getStates().has(303)).toBe(false)

    // (c) Forging peer A's clientID (101) is ignored without closing the socket and preserves Alice's state.
    const peerSpoof = await connectWithAwareness()
    let spoofClosed = false
    peerSpoof.ws.on("close", () => {
      spoofClosed = true
    })
    peerSpoof.ws.send(
      encodeRawAwarenessMessage([
        { clientID: 101, clock: 99, state: { user: "Mallory" } },
      ])
    )
    await new Promise((r) => setTimeout(r, 120))
    expect(spoofClosed).toBe(false)
    expect(peerSpoof.ws.readyState).toBe(WebSocket.OPEN)
    expect(peerObserver.awareness.getStates().get(101)).toEqual({
      user: "Alice",
      pad: "x".repeat(120),
    })

    // (d) Room aggregate awareness byte cap (> 400 bytes across peers) closes with 1009.
    const peerB = await connectWithAwareness()
    peerB.ws.send(
      encodeRawAwarenessMessage([
        { clientID: 401, clock: 1, state: { user: "Bob", pad: "y".repeat(150) } },
      ])
    )
    await new Promise((r) => setTimeout(r, 60))
    const peerC = await connectWithAwareness()
    const roomCapClosed = new Promise<number>((resolve) =>
      peerC.ws.on("close", (code) => resolve(code))
    )
    peerC.ws.send(
      encodeRawAwarenessMessage([
        { clientID: 501, clock: 1, state: { user: "Carol", pad: "w".repeat(180) } },
      ])
    )
    expect(await withTimeout(roomCapClosed, 4000)).toBe(1009)
    expect(peerA.ws.readyState).toBe(WebSocket.OPEN)
  })

  test("bounds SQLite writes on plugins, TypeR profiles, and revisions", async () => {
    const { tmpVault, baseUrl, instance } = await boot({
      maxPluginSettingsBytes: 128,
      maxTyperProfiles: 3,
      maxTyperProfileBytes: 2048,
      maxRevisionsPerDoc: 3,
      maxTotalRevisions: 5,
    })

    // Unknown plugin ID is rejected with 404 + UNKNOWN_PLUGIN.
    const unknownPlugin = await fetch(`${baseUrl}/api/plugins/evil-plugin`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true, settings: { a: 1 } }),
    })
    expect(unknownPlugin.status).toBe(404)
    const unknownJson = (await unknownPlugin.json()) as { code?: string }
    expect(unknownJson.code).toBe("UNKNOWN_PLUGIN")

    // Allowed plugin ID succeeds with small settings, rejects oversized settings with 413.
    const okPlugin = await fetch(`${baseUrl}/api/plugins/obsidian-markdown`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true, settings: { fold: true } }),
    })
    expect(okPlugin.status).toBe(200)

    const bigPlugin = await fetch(`${baseUrl}/api/plugins/obsidian-markdown`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        enabled: true,
        settings: { payload: "x".repeat(256) },
      }),
    })
    expect(bigPlugin.status).toBe(413)

    // TypeR profile size cap (413) and count cap (429 for new ID, 201 for existing ID update).
    const makeProfileJson = (name: string, extra = "") =>
      JSON.stringify({
        version: "3.0",
        profileName: name,
        folders: [{ id: "f1", name: "Main", parentId: null }],
        styles: [
          {
            id: "s1",
            name: `Normal${extra}`,
            folder: "f1",
            prefixes: ["[n]"],
            prefixColor: "#ffffff",
            textProps: {
              layerText: {
                textStyleRange: [{ textStyle: { fontName: "AnimeAce", size: 20 } }],
              },
            },
          },
        ],
      })

    const hugeProfile = await fetch(`${baseUrl}/api/typer/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Huge",
        json: makeProfileJson("Huge", "x".repeat(2500)),
      }),
    })
    expect(hugeProfile.status).toBe(413)

    // Demo vault seeds 2 profiles; adding a 3rd reaches maxTyperProfiles=3.
    const thirdProfile = await fetch(`${baseUrl}/api/typer/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Studio Three",
        json: makeProfileJson("Studio Three"),
      }),
    })
    expect(thirdProfile.status).toBe(201)

    // Updating an existing profile ID is still permitted at the cap.
    const updateExisting = await fetch(`${baseUrl}/api/typer/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Studio Three",
        json: makeProfileJson("Studio Three", " Updated"),
      }),
    })
    expect(updateExisting.status).toBe(201)

    // Adding a 4th distinct profile ID is rejected with 429.
    const fourthProfile = await fetch(`${baseUrl}/api/typer/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Studio Four",
        json: makeProfileJson("Studio Four"),
      }),
    })
    expect(fourthProfile.status).toBe(429)

    // Ensure target documents exist on disk before posting revisions.
    writeFileSync(path.join(tmpVault, "notes", "dedup.md"), "# Same\n")
    writeFileSync(path.join(tmpVault, "notes", "cap-a.md"), "seed-a\n")
    writeFileSync(path.join(tmpVault, "notes", "cap-b.md"), "seed-b\n")

    // Revision deduplication: consecutive identical manual snapshots return the same revision ID.
    const rev1 = (await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent("notes/dedup.md")}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Same snap", content: "# Same\n" }),
      }
    ).then((r) => r.json())) as { revision: { id: number } }

    const rev2 = (await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent("notes/dedup.md")}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Same snap", content: "# Same\n" }),
      }
    ).then((r) => r.json())) as { revision: { id: number } }

    expect(rev2.revision.id).toBe(rev1.revision.id)
    expect(instance.db.listRevisions("notes/dedup.md")).toHaveLength(1)

    // Per-doc revision cap (3) prunes oldest revisions.
    for (let i = 1; i <= 5; i++) {
      const res = await fetch(
        `${baseUrl}/api/documents/revisions?path=${encodeURIComponent("notes/cap-a.md")}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: `snap-${i}`,
            content: `content-${i}\n`,
          }),
        }
      )
      expect(res.status).toBe(201)
    }
    const capARevs = instance.db.listRevisions("notes/cap-a.md", 20)
    expect(capARevs).toHaveLength(3)
    expect(capARevs.map((r) => r.message)).toEqual(["snap-5", "snap-4", "snap-3"])

    // Total vault revision cap (5) prunes oldest revisions across documents.
    for (let i = 1; i <= 4; i++) {
      const res = await fetch(
        `${baseUrl}/api/documents/revisions?path=${encodeURIComponent("notes/cap-b.md")}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: `b-${i}`,
            content: `b-content-${i}\n`,
          }),
        }
      )
      expect(res.status).toBe(201)
    }
    const totalCount = (
      instance.db.db.prepare(`SELECT COUNT(*) AS cnt FROM revisions`).get() as {
        cnt: number
      }
    ).cnt
    expect(totalCount).toBeLessThanOrEqual(5)
  })

  test("CollabHub deduplicates concurrent async room opens and flushes async saves cleanly on close", async () => {
    const { tmpVault, port, baseUrl } = await boot()
    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "notes/concurrent.md", content: "initial line\n" }),
    })
    expect(createRes.status).toBe(201)

    const wsUrl = `ws://127.0.0.1:${port}/collab/${encodeURIComponent("notes/concurrent.md")}`
    const docA = new Y.Doc()
    const docB = new Y.Doc()
    const docC = new Y.Doc()

    // Open three sockets simultaneously against a cold room so getOrCreateRoomAsync deduplicates.
    const [wsA, wsB, wsC] = await Promise.all([
      connectYjsClient(wsUrl, docA),
      connectYjsClient(wsUrl, docB),
      connectYjsClient(wsUrl, docC),
    ])
    cleanups.push(async () => {
      for (const ws of [wsA, wsB, wsC]) {
        if (ws.readyState === WebSocket.OPEN) ws.close()
      }
      docA.destroy()
      docB.destroy()
      docC.destroy()
    })

    await new Promise((r) => setTimeout(r, 120))
    expect(docA.getText("markdown").toString()).toBe("initial line\n")
    expect(docB.getText("markdown").toString()).toBe("initial line\n")
    expect(docC.getText("markdown").toString()).toBe("initial line\n")

    docA.getText("markdown").insert(docA.getText("markdown").length, "async persisted edit\n")
    await new Promise((r) => setTimeout(r, 120))
    expect(docC.getText("markdown").toString()).toContain("async persisted edit")

    const closedAll = Promise.all(
      [wsA, wsB, wsC].map(
        (ws) =>
          new Promise<void>((resolve) => {
            ws.on("close", () => resolve())
            ws.close()
          })
      )
    )
    await withTimeout(closedAll, 3000)
    await new Promise((r) => setTimeout(r, 150))

    expect(
      readFileSync(path.join(tmpVault, "notes", "concurrent.md"), "utf8")
    ).toContain("async persisted edit")
  })

  test("indexed SQLite vault search handles case sensitivity, short queries, CJK/multilingual, PUT updates, and DELETE removals", async () => {
    const { tmpVault, baseUrl, instance } = await boot()
    expect(instance.db.hasFts5Trigram).toBe(true)

    // Seeded demo files are indexed immediately via writeVaultDocument.
    const ciRes = (await fetch(
      `${baseUrl}/api/vault/search?q=${encodeURIComponent("kei-chan")}`
    ).then((r) => r.json())) as {
      results: Array<{ path: string; matches: Array<{ line: number; text: string }> }>
    }
    expect(ciRes.results.map((r) => r.path)).toContain("chapters/ch01.md")

    // Case-sensitive search distinguishes "Kei-chan" vs "kei-chan".
    const csHit = (await fetch(
      `${baseUrl}/api/vault/search?q=${encodeURIComponent("Kei-chan")}&caseSensitive=1`
    ).then((r) => r.json())) as { results: Array<{ path: string }> }
    expect(csHit.results.map((r) => r.path)).toContain("chapters/ch01.md")

    const csMiss = (await fetch(
      `${baseUrl}/api/vault/search?q=${encodeURIComponent("kei-chan")}&caseSensitive=1`
    ).then((r) => r.json())) as { results: Array<{ path: string }> }
    expect(csMiss.results).toEqual([])

    // CJK and Vietnamese diacritic substrings (both >=3 chars via FTS5 trigram and 1-2 char fallback).
    const cjkTri = (await fetch(
      `${baseUrl}/api/vault/search?q=${encodeURIComponent("こちょこちょ")}`
    ).then((r) => r.json())) as { results: Array<{ path: string }> }
    expect(cjkTri.results.map((r) => r.path)).toContain("chapters/ch01.md")

    const cjkShort = (await fetch(
      `${baseUrl}/api/vault/search?q=${encodeURIComponent("ケイ")}`
    ).then((r) => r.json())) as { results: Array<{ path: string }> }
    expect(cjkShort.results.map((r) => r.path)).toContain("chapters/ch01.md")

    const viCi = (await fetch(
      `${baseUrl}/api/vault/search?q=${encodeURIComponent("tấn công")}`
    ).then((r) => r.json())) as { results: Array<{ path: string }> }
    expect(viCi.results.map((r) => r.path)).toContain("chapters/ch01.md")

    // PUT /api/documents updates the index (new term found, replaced old term removed).
    const put1 = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/indexed-doc.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "# Doc\nAlphaUniqueToken line\n" }),
      }
    )
    expect(put1.status).toBe(200)

    const foundAlpha = (await fetch(
      `${baseUrl}/api/vault/search?q=${encodeURIComponent("AlphaUniqueToken")}`
    ).then((r) => r.json())) as {
      results: Array<{ path: string; matches: Array<{ line: number; text: string }> }>
    }
    expect(foundAlpha.results).toEqual([
      {
        path: "notes/indexed-doc.md",
        matches: [{ line: 2, text: "AlphaUniqueToken line" }],
      },
    ])

    const put2 = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/indexed-doc.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "# Doc\nBetaReplacementToken line\n" }),
      }
    )
    expect(put2.status).toBe(200)

    const alphaAfterPut = (await fetch(
      `${baseUrl}/api/vault/search?q=${encodeURIComponent("AlphaUniqueToken")}`
    ).then((r) => r.json())) as { results: Array<{ path: string }> }
    expect(alphaAfterPut.results).toEqual([])

    const betaAfterPut = (await fetch(
      `${baseUrl}/api/vault/search?q=${encodeURIComponent("BetaReplacementToken")}`
    ).then((r) => r.json())) as { results: Array<{ path: string }> }
    expect(betaAfterPut.results.map((r) => r.path)).toEqual(["notes/indexed-doc.md"])

    // DELETE /api/documents removes the document from the search index.
    const delRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/indexed-doc.md")}`,
      { method: "DELETE" }
    )
    expect(delRes.status).toBe(200)

    const betaAfterDel = (await fetch(
      `${baseUrl}/api/vault/search?q=${encodeURIComponent("BetaReplacementToken")}`
    ).then((r) => r.json())) as { results: Array<{ path: string }> }
    expect(betaAfterDel.results).toEqual([])

    // External disk drop is lazily indexed, while nested dirs are traversed safely.
    mkdirSync(path.join(tmpVault, "notes", "sub", "deep"), { recursive: true })
    writeFileSync(
      path.join(tmpVault, "notes", "sub", "deep", "dropped.md"),
      "line one\nExternalDroppedToken テスト\n"
    )
    const droppedRes = await searchVaultDocumentsAsync(
      tmpVault,
      instance.db,
      "ExternalDroppedToken",
      { forceSync: true }
    )
    expect(droppedRes).toEqual([
      {
        path: "notes/sub/deep/dropped.md",
        matches: [{ line: 2, text: "ExternalDroppedToken テスト" }],
      },
    ])
  })

  test("DELETE /api/documents closes and discards active CollabHub room without resurrecting file", async () => {
    const { tmpVault, port, baseUrl, instance } = await boot()
    const docPath = "notes/delete-active-room.md"

    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: docPath, content: "initial content\n" }),
    })
    expect(createRes.status).toBe(201)

    const wsUrl = `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`
    const clientDoc = new Y.Doc()
    const ws = await connectYjsClient(wsUrl, clientDoc)
    cleanups.push(async () => {
      if (ws.readyState === WebSocket.OPEN) ws.close()
      clientDoc.destroy()
    })

    await new Promise((r) => setTimeout(r, 80))
    expect(clientDoc.getText("markdown").toString()).toBe("initial content\n")

    // Mutate via Yjs to arm the 600ms debounced save timer.
    clientDoc
      .getText("markdown")
      .insert(clientDoc.getText("markdown").length, "unsaved ghost edit\n")
    await new Promise((r) => setTimeout(r, 60))

    const closedEvent = new Promise<{ code: number; reason: string }>(
      (resolve) => {
        ws.once("close", (code, reason) =>
          resolve({ code, reason: reason.toString("utf8") })
        )
      }
    )

    const delRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
      { method: "DELETE" }
    )
    expect(delRes.status).toBe(200)

    const closed = await withTimeout(closedEvent, 2000)
    expect(closed.code).toBe(1001)
    expect(closed.reason).toBe("Document deleted")

    // New WS upgrade to deleted doc must fail with 404 Not Found.
    const upgradeResp = await rawUpgradeHandshake(
      port,
      `/collab/${encodeURIComponent(docPath)}`
    )
    expect(upgradeResp).toContain("404 Not Found")

    // Wait past the 600ms CollabHub save debounce to confirm no resurrection.
    await new Promise((r) => setTimeout(r, 750))
    expect(existsSync(path.join(tmpVault, "notes", "delete-active-room.md"))).toBe(
      false
    )
    expect(instance.db.getDocument(docPath)).toBeUndefined()
    expect(instance.db.getYjsSnapshot(docPath)).toBeNull()
    expect(instance.db.listRevisions(docPath)).toEqual([])
    expect(instance.db.querySearchIndex("unsaved ghost edit")).toEqual([])
  })

  test("CollabHub enforces per-room and hub-wide WebSocket connection caps atomically", async () => {
    const { port, baseUrl } = await boot({
      maxConnectionsPerRoom: 2,
      maxTotalConnections: 3,
    })

    for (const docPath of ["notes/cap-room-a.md", "notes/cap-room-b.md"]) {
      const res = await fetch(`${baseUrl}/api/documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: docPath, content: "hello\n" }),
      })
      expect(res.status).toBe(201)
    }

    const urlA = `ws://127.0.0.1:${port}/collab/${encodeURIComponent("notes/cap-room-a.md")}`
    const urlB = `ws://127.0.0.1:${port}/collab/${encodeURIComponent("notes/cap-room-b.md")}`

    const docs: Y.Doc[] = []
    const sockets: WebSocket[] = []
    cleanups.push(async () => {
      for (const ws of sockets) {
        if (ws.readyState === WebSocket.OPEN) ws.close()
      }
      for (const d of docs) d.destroy()
    })

    // Concurrent burst of 4 connections to room A (limit 2): exactly 2 succeed, 2 get 503.
    const burst = await Promise.allSettled(
      Array.from({ length: 4 }, async () => {
        const d = new Y.Doc()
        docs.push(d)
        const ws = await connectYjsClient(urlA, d)
        sockets.push(ws)
        return ws
      })
    )
    const succeededA = burst.filter((r) => r.status === "fulfilled")
    const rejectedA = burst.filter((r) => r.status === "rejected")
    expect(succeededA).toHaveLength(2)
    expect(rejectedA).toHaveLength(2)

    // Sequential excess to room A explicitly returns HTTP 503.
    const excessRoomResp = await rawUpgradeHandshake(
      port,
      `/collab/${encodeURIComponent("notes/cap-room-a.md")}`
    )
    expect(excessRoomResp).toContain("503 Service Unavailable")

    // Room B can take 1 connection (reaching hub total 3/3), then 2nd fails with 503.
    const docB1 = new Y.Doc()
    docs.push(docB1)
    const wsB1 = await connectYjsClient(urlB, docB1)
    sockets.push(wsB1)

    const excessTotalResp = await rawUpgradeHandshake(
      port,
      `/collab/${encodeURIComponent("notes/cap-room-b.md")}`
    )
    expect(excessTotalResp).toContain("503 Service Unavailable")

    // Closing one socket frees a slot so a subsequent connection succeeds.
    const closedOne = new Promise<void>((resolve) => {
      wsB1.once("close", () => resolve())
      wsB1.close()
    })
    await withTimeout(closedOne, 2000)
    await new Promise((r) => setTimeout(r, 60))

    const docB2 = new Y.Doc()
    docs.push(docB2)
    const wsB2 = await connectYjsClient(urlB, docB2)
    sockets.push(wsB2)
    expect(wsB2.readyState).toBe(WebSocket.OPEN)
  })

  test("enforces vault document, asset, and total-byte quotas with 507 VAULT_QUOTA_EXCEEDED", async () => {
    // Demo seed writes 2 docs + 2 assets; set tight ceilings above seeded state.
    const { baseUrl } = await boot({
      maxVaultDocuments: 3,
      maxVaultAssets: 3,
      maxVaultTotalBytes: 16 * 1024 * 1024,
    })

    // 3rd document succeeds.
    const okDoc = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "notes/quota-1.md", content: "small\n" }),
    })
    expect(okDoc.status).toBe(201)

    // 4th document exceeds maxVaultDocuments (3).
    const overDoc = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "notes/quota-2.md", content: "small\n" }),
    })
    expect(overDoc.status).toBe(507)
    expect(await overDoc.json()).toMatchObject({ code: "VAULT_QUOTA_EXCEEDED" })

    // Overwriting an existing document still succeeds (count delta = 0).
    const updateExisting = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/quota-1.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "updated small\n" }),
      }
    )
    expect(updateExisting.status).toBe(200)

    // 3rd asset succeeds, 4th asset exceeds maxVaultAssets (3).
    const tinyPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    const form1 = new FormData()
    form1.append("file", new File([tinyPng], "q-one.png", { type: "image/png" }))
    const okAsset = await fetch(`${baseUrl}/api/assets`, {
      method: "POST",
      body: form1,
    })
    expect(okAsset.status).toBe(201)

    const form2 = new FormData()
    form2.append("file", new File([tinyPng], "q-two.png", { type: "image/png" }))
    const overAsset = await fetch(`${baseUrl}/api/assets`, {
      method: "POST",
      body: form2,
    })
    expect(overAsset.status).toBe(507)
    expect(await overAsset.json()).toMatchObject({
      code: "VAULT_QUOTA_EXCEEDED",
    })

    // Tight total-byte quota rejects oversized PUT delta while allowing shrinking.
    const { baseUrl: tightUrl } = await boot({
      maxVaultDocuments: 50,
      maxVaultAssets: 50,
      maxVaultTotalBytes: 2500,
      specDemoDir: path.join(os.tmpdir(), "havoc-nonexistent-spec-dir-quota"),
    })
    const seedDoc = await fetch(`${tightUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "notes/byte-cap.md",
        content: "a".repeat(200),
      }),
    })
    expect(seedDoc.status).toBe(201)

    const overBytes = await fetch(
      `${tightUrl}/api/documents?path=${encodeURIComponent("notes/byte-cap.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "b".repeat(2000) }),
      }
    )
    expect(overBytes.status).toBe(507)
    expect(await overBytes.json()).toMatchObject({
      code: "VAULT_QUOTA_EXCEEDED",
    })

    const shrinkBytes = await fetch(
      `${tightUrl}/api/documents?path=${encodeURIComponent("notes/byte-cap.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "tiny" }),
      }
    )
    expect(shrinkBytes.status).toBe(200)
  })

  test("tree walks cache vault usage without a second quota walk", async () => {
    const root = tempDir("havoc-tree-usage-")
    const db = new HavocDatabase(root)
    cleanups.push(async () => db.close())
    writeFileSync(path.join(root, "one.md"), "é\r\n")
    writeFileSync(path.join(root, "panel.png"), Buffer.alloc(3))
    writeFileSync(path.join(root, "other.bin"), Buffer.alloc(2))
    writeFileSync(path.join(root, ".ignored"), Buffer.alloc(100))
    const hydrate = vi.spyOn(db, "upsertSearchContentsChunkedAsync")
    await buildVaultTreeAsync(root, db)
    expect(hydrate).toHaveBeenCalledTimes(1)

    const walks = vi.mocked(readdir)
    walks.mockClear()
    const limits = { maxVaultDocuments: 2, maxVaultAssets: 2, maxVaultTotalBytes: 10 }
    await expect(assertVaultDocumentQuotaAsync(root, "two.md", "x", limits)).resolves.toBeUndefined()
    await expect(assertVaultDocumentQuotaAsync(root, "two.md", "xx", limits)).rejects.toThrow("storage quota")
    await expect(assertVaultDocumentQuotaAsync(root, "two.md", "x", { ...limits, maxVaultDocuments: 1 })).rejects.toThrow("document limit")
    await expect(assertVaultAssetQuotaAsync(root, "two.png", 1, { ...limits, maxVaultAssets: 1 })).rejects.toThrow("asset limit")
    expect(walks).not.toHaveBeenCalled()
  })

  test("a tree walk cannot overwrite quota usage updated by a concurrent write", async () => {
    const root = tempDir("havoc-tree-generation-")
    const db = new HavocDatabase(root)
    cleanups.push(async () => db.close())
    const limits = { maxVaultDocuments: 3, maxVaultAssets: 2, maxVaultTotalBytes: 10 }
    writeFileSync(path.join(root, "hydrate.md"), "y")
    await writeVaultDocumentWithQuotaAsync(root, db, "one.md", "x", limits)
    const hydrate = db.upsertSearchContentsChunkedAsync.bind(db)
    vi.spyOn(db, "upsertSearchContentsChunkedAsync").mockImplementationOnce(async (entries) => {
      await writeVaultDocumentWithQuotaAsync(root, db, "one.md", "123456789", limits)
      await hydrate(entries)
    })
    await buildVaultTreeAsync(root, db)
    await expect(assertVaultDocumentQuotaAsync(root, "new.md", "xx", limits)).rejects.toThrow("storage quota")
  })

  test("concurrent cold quota checks share one usage scan", async () => {
    const root = tempDir("havoc-usage-coalesce-")
    writeFileSync(path.join(root, "existing.md"), "abcd")
    const walks = vi.mocked(readdir)
    walks.mockClear()
    const limits = { maxVaultDocuments: 2, maxVaultAssets: 2, maxVaultTotalBytes: 5 }
    const outcomes = await Promise.allSettled([
      assertVaultDocumentQuotaAsync(root, "new.md", "x", limits),
      assertVaultAssetQuotaAsync(root, "new.png", 2, limits),
      assertVaultDocumentQuotaAsync(root, "another.md", "x", limits),
    ])
    expect(outcomes.map(({ status }) => status)).toEqual(["fulfilled", "rejected", "fulfilled"])
    expect(walks).toHaveBeenCalledTimes(1)
  })

  test("concurrent expired search requests share one sync walk and chunked hydration", async () => {
    const root = tempDir("havoc-search-coalesce-")
    const db = new HavocDatabase(root)
    cleanups.push(async () => db.close())
    writeFileSync(path.join(root, "one.md"), "CoalescedToken first")
    await searchVaultDocumentsAsync(root, db, "CoalescedToken")
    await new Promise((r) => setTimeout(r, 25))
    writeFileSync(path.join(root, "two.md"), "CoalescedToken second")
    const walks = vi.mocked(readdir)
    walks.mockClear()
    const hydrate = vi.spyOn(db, "upsertSearchContentsChunkedAsync")
    const staleResults = await Promise.all(Array.from({ length: 6 }, () =>
      searchVaultDocumentsAsync(root, db, "CoalescedToken", { syncTtlMs: 0 })
    ))
    for (const hits of staleResults) expect(hits.map(({ path }) => path)).toEqual(["one.md"])
    const deadline = Date.now() + 3000
    while (getSearchSyncStats(root, db).syncCount < 2 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(walks).toHaveBeenCalledTimes(1)
    expect(hydrate).toHaveBeenCalledTimes(1)
    expect(getSearchSyncStats(root, db).syncCount).toBe(2)
    const freshResults = await searchVaultDocumentsAsync(root, db, "CoalescedToken")
    expect(freshResults.map(({ path }) => path)).toEqual(["one.md", "two.md"])
  })

  test("steady-state search avoids disk re-walks and querySearchIndex bounds 1-2 char non-ASCII rows", async () => {
    const { tmpVault, instance } = await boot()

    // Hydrate once on first search, then subsequent searches avoid re-walking disk.
    const first = await searchVaultDocumentsAsync(tmpVault, instance.db, "Kei")
    expect(first.length).toBeGreaterThan(0)
    const statsAfterFirst = getSearchSyncStats(tmpVault, instance.db)
    expect(statsAfterFirst.syncCount).toBe(1)

    // Drop a file externally without forceSync: steady-state search must NOT re-walk disk.
    writeFileSync(
      path.join(tmpVault, "notes", "steady-skip.md"),
      "SteadyStateUnwalkedToken\n"
    )
    for (let i = 0; i < 4; i++) {
      await searchVaultDocumentsAsync(tmpVault, instance.db, "Kei")
    }
    expect(getSearchSyncStats(tmpVault, instance.db).syncCount).toBe(1)
    const skipped = await searchVaultDocumentsAsync(
      tmpVault,
      instance.db,
      "SteadyStateUnwalkedToken"
    )
    expect(skipped).toEqual([])
    expect(getSearchSyncStats(tmpVault, instance.db).syncCount).toBe(1)

    // Populate 15 docs with 1-2 char non-ASCII text and verify SQL LIMIT bounds rows.
    const batch = Array.from({ length: 15 }, (_, idx) => ({
      path: `notes/cjk-${String(idx).padStart(2, "0")}.md`,
      mtimeMs: Date.now(),
      content: `Line ${idx} ケイ Ế text\n`,
    }))
    instance.db.upsertSearchContentsBatch(batch)
    instance.db.flushSearchIndex()

    const boundedCjk = instance.db.querySearchIndex("ケイ", { limit: 4 })
    expect(boundedCjk).toHaveLength(4)

    const boundedUnicodeCase = instance.db.querySearchIndex("ế", { limit: 3 })
    expect(boundedUnicodeCase).toHaveLength(3)
    expect(boundedUnicodeCase.every((r) => r.content.includes("Ế"))).toBe(true)

    const boundedCaseSensitive = instance.db.querySearchIndex("ế", {
      caseSensitive: true,
      limit: 5,
    })
    expect(boundedCaseSensitive).toEqual([])
  })

  test("indexed asset path cache serves repeated nested lookups without re-walking and registers uploads", async () => {
    const { tmpVault, baseUrl } = await boot()
    const nestedDir = path.join(tmpVault, "chapters", "ch99", "panels")
    mkdirSync(nestedDir, { recursive: true })
    const nestedFile = path.join(nestedDir, "deep_panel.png")
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])
    writeFileSync(nestedFile, pngBytes)

    // First lookup misses cache and populates index with 1 walk.
    const first = await findAssetPathAsync(tmpVault, "deep_panel.png")
    expect(first).toBeTruthy()
    const afterFirst = getAssetIndexStats(tmpVault)
    expect(afterFirst.walks).toBe(1)
    expect(afterFirst.misses).toBe(1)

    // Repeated lookups (and HTTP 304 revalidations) hit the cache with zero extra walks.
    for (let i = 0; i < 3; i++) {
      const again = await findAssetPathAsync(tmpVault, "deep_panel.png")
      expect(again).toBe(first)
    }
    const httpRes1 = await fetch(`${baseUrl}/api/assets/deep_panel.png`)
    expect(httpRes1.status).toBe(200)
    const etag = httpRes1.headers.get("etag")!
    const httpRes304 = await fetch(`${baseUrl}/api/assets/deep_panel.png`, {
      headers: { "If-None-Match": etag },
    })
    expect(httpRes304.status).toBe(304)

    const afterCached = getAssetIndexStats(tmpVault)
    expect(afterCached.walks).toBe(1)
    expect(afterCached.hits).toBeGreaterThanOrEqual(5)

    // Newly uploaded asset via POST /api/assets is immediately discoverable.
    const form = new FormData()
    form.append(
      "file",
      new File([pngBytes], "fresh_upload.png", { type: "image/png" })
    )
    const uploadRes = await fetch(`${baseUrl}/api/assets`, {
      method: "POST",
      body: form,
    })
    expect(uploadRes.status).toBe(201)
    const fetchUploaded = await fetch(`${baseUrl}/api/assets/fresh_upload.png`)
    expect(fetchUploaded.status).toBe(200)
    expect(getAssetIndexStats(tmpVault).walks).toBe(1)

    // Removing a cached file invalidates its stale entry cleanly.
    rmSync(nestedFile)
    expect(await findAssetPathAsync(tmpVault, "deep_panel.png")).toBeNull()
  })

  test("chunked hydration yields and batched pending search sees coalesced FTS updates", async () => {
    const db = new HavocDatabase(tempDir("havoc-chunked-fts-"))
    cleanups.push(async () => db.close())
    expect(db.hasFts5Trigram).toBe(true)
    const entries = Array.from({ length: 5 }, (_, i) => ({
      path: `note-${i}.md`, mtimeMs: 1, content: "HydrationToken",
    }))
    const hydrated = db.upsertSearchContentsChunkedAsync(entries, { chunkSize: 2 })
    expect(db.countSearchIndexRows()).toBe(2)
    await hydrated
    expect(db.querySearchIndex("HydrationToken").map((row) => row.path)).toEqual(entries.map((entry) => entry.path))
    db.flushSearchIndex()
    const baseline = db.ftsIndexRebuildCount

    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    try {
      db.upsertSearchContent("note-0.md", 2, "DiscardedToken")
      vi.advanceTimersByTime(100)
      db.upsertSearchContent("note-0.md", 3, "LatestToken")
      db.upsertSearchContent("note-2.md", 3, "LatestToken")
      vi.advanceTimersByTime(149)
      expect(db.pendingFtsCount).toBe(2)
      expect(db.ftsIndexRebuildCount).toBe(baseline)
      expect(db.querySearchIndex("DiscardedToken")).toEqual([])
      expect(db.querySearchIndex("LatestToken").map((row) => row.path)).toEqual(["note-0.md", "note-2.md"])
      expect(db.querySearchIndex("HydrationToken").map((row) => row.path)).toEqual(["note-1.md", "note-3.md", "note-4.md"])
      vi.advanceTimersByTime(1)
      // On-disk WAL DB dispatches ready paths to the background FTS5 worker.
      const waitDeadline = performance.now() + 5000
      while (db.pendingFtsCount > 0) {
        if (performance.now() >= waitDeadline) {
          throw new Error("Timed out waiting for background FTS5 worker")
        }
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      expect(db.pendingFtsCount).toBe(0)
      expect(db.ftsIndexRebuildCount).toBe(baseline + 2)
      expect(db.querySearchIndex("LatestToken")).toHaveLength(2)
    } finally {
      db.flushSearchIndex()
      vi.useRealTimers()
    }
  })

  test("decoupled async FTS5 indexing keeps writes immediately searchable and flushes cleanly on close", async () => {
    const tmpVault = mkdtempSync(path.join(os.tmpdir(), "havoc-fts-async-"))
    cleanups.push(async () => {
      rmSync(tmpVault, { recursive: true, force: true })
    })

    const db = new HavocDatabase(tmpVault)
    expect(db.hasFts5Trigram).toBe(true)

    // Write document -> queued in pendingFtsPaths (not blocking write with sync FTS5).
    db.upsertSearchContent(
      "notes/async-fts.md",
      Date.now(),
      "ImmediateAlphaToken content"
    )
    expect(db.pendingFtsCount).toBe(1)

    // Immediately searchable even BEFORE flushSearchIndex() runs.
    const immediateHits = db.querySearchIndex("ImmediateAlphaToken")
    expect(immediateHits.map((r) => r.path)).toEqual(["notes/async-fts.md"])

    // Flush populates FTS5 table cleanly.
    db.flushSearchIndex()
    expect(db.pendingFtsCount).toBe(0)
    expect(
      db.querySearchIndex("ImmediateAlphaToken").map((r) => r.path)
    ).toEqual(["notes/async-fts.md"])

    // Update content -> old token must NOT appear as stale hit while pending, new token must.
    db.upsertSearchContent(
      "notes/async-fts.md",
      Date.now() + 1,
      "UpdatedBetaToken content"
    )
    expect(db.pendingFtsCount).toBe(1)
    expect(db.querySearchIndex("ImmediateAlphaToken")).toEqual([])
    expect(db.querySearchIndex("UpdatedBetaToken").map((r) => r.path)).toEqual([
      "notes/async-fts.md",
    ])

    // Closing with pending FTS updates flushes and closes cleanly without errors.
    expect(() => db.close()).not.toThrow()

    // Re-open DB to verify flushed FTS5 state persisted cleanly.
    const reopened = new HavocDatabase(tmpVault)
    try {
      expect(
        reopened.querySearchIndex("UpdatedBetaToken").map((r) => r.path)
      ).toEqual(["notes/async-fts.md"])
    } finally {
      reopened.close()
    }
  })

  test("serializes vault quota enforcement across concurrent writes, revision restores, and CollabHub persistence", async () => {
    // 1. Concurrent POST /api/documents burst cannot bypass maxVaultDocuments.
    const { tmpVault: docCapVault, baseUrl: docCapUrl } = await boot({
      maxVaultDocuments: 4, // demo vault seeds 2 docs -> at most 2 more allowed
      maxVaultAssets: 50,
      maxVaultTotalBytes: 10 * 1024 * 1024,
    })

    const docBurst = await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        fetch(`${docCapUrl}/api/documents`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            path: `notes/burst-doc-${idx}.md`,
            content: `doc ${idx}\n`,
          }),
        })
      )
    )
    const createdCount = docBurst.filter((r) => r.status === 201).length
    const quotaCount = docBurst.filter((r) => r.status === 507).length
    expect(createdCount).toBe(2)
    expect(quotaCount).toBe(10)
    const createdOnDisk = Array.from({ length: 12 }, (_, idx) =>
      existsSync(path.join(docCapVault, "notes", `burst-doc-${idx}.md`))
    ).filter(Boolean).length
    expect(createdOnDisk).toBe(2)

    // 2. Concurrent POST /api/documents burst cannot bypass maxVaultTotalBytes.
    const { tmpVault: byteCapVault, baseUrl: byteCapUrl } = await boot({
      maxVaultDocuments: 50,
      maxVaultAssets: 50,
      maxVaultTotalBytes: 3500,
      specDemoDir: path.join(os.tmpdir(), "havoc-nonexistent-spec-dir-burst"),
    })
    const byteBurst = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        fetch(`${byteCapUrl}/api/documents`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            path: `notes/byte-burst-${idx}.md`,
            content: "x".repeat(1000),
          }),
        })
      )
    )
    const byteCreated = byteBurst.filter((r) => r.status === 201).length
    const byteRejected = byteBurst.filter((r) => r.status === 507).length
    // Demo vault seeds ~1300 bytes of markdown even without specDemoDir images -> at most 2x1000 fits in 3500.
    expect(byteCreated).toBeGreaterThanOrEqual(1)
    expect(byteCreated).toBeLessThanOrEqual(2)
    expect(byteCreated + byteRejected).toBe(8)

    // Verify actual disk bytes stay <= 3500.
    let diskBytes = 0
    for (const rel of [
      "chapters/ch01.md",
      "notes/welcome.md",
      ...Array.from({ length: 8 }, (_, idx) => `notes/byte-burst-${idx}.md`),
    ]) {
      const full = path.join(byteCapVault, rel)
      if (existsSync(full)) diskBytes += statSync(full).size
    }
    expect(diskBytes).toBeLessThanOrEqual(3500)

    // 3. POST /api/documents/revisions/:id/restore enforces maxVaultTotalBytes.
    const { tmpVault: restoreVault, baseUrl: restoreUrl } = await boot({
      maxVaultDocuments: 50,
      maxVaultAssets: 50,
      maxVaultTotalBytes: 4000,
      specDemoDir: path.join(os.tmpdir(), "havoc-nonexistent-spec-dir-restore"),
    })
    const largeCreate = await fetch(`${restoreUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "notes/restore-target.md",
        content: "R".repeat(1800),
        snapshotMessage: "large rev",
      }),
    })
    expect(largeCreate.status).toBe(201)
    const revsJson = (await fetch(
      `${restoreUrl}/api/documents/revisions?path=${encodeURIComponent("notes/restore-target.md")}`
    ).then((r) => r.json())) as { revisions: Array<{ id: number }> }
    const largeRevId = revsJson.revisions[0].id

    // Shrink target doc, then occupy remaining vault quota with another doc.
    const shrinkRes = await fetch(
      `${restoreUrl}/api/documents?path=${encodeURIComponent("notes/restore-target.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "tiny\n" }),
      }
    )
    expect(shrinkRes.status).toBe(200)

    const fillerRes = await fetch(`${restoreUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "notes/restore-filler.md",
        content: "F".repeat(1800),
      }),
    })
    expect(fillerRes.status).toBe(201)

    const restoreAttempt = await fetch(
      `${restoreUrl}/api/documents/revisions/${largeRevId}/restore?path=${encodeURIComponent("notes/restore-target.md")}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ author: "tester" }),
      }
    )
    expect(restoreAttempt.status).toBe(507)
    expect(await restoreAttempt.json()).toMatchObject({
      code: "VAULT_QUOTA_EXCEEDED",
    })
    expect(
      readFileSync(path.join(restoreVault, "notes", "restore-target.md"), "utf8")
    ).toBe("tiny\n")

    // 4. CollabHub disk persistence refuses writes exceeding maxVaultTotalBytes.
    const {
      tmpVault: collabVault,
      port: collabPort,
      baseUrl: collabUrl,
    } = await boot({
      maxVaultDocuments: 50,
      maxVaultAssets: 50,
      maxVaultTotalBytes: 3000,
      maxYjsDocBytes: 1024 * 1024,
      specDemoDir: path.join(os.tmpdir(), "havoc-nonexistent-spec-dir-collabq"),
    })
    const seedCollab = await fetch(`${collabUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "notes/collab-quota.md",
        content: "initial\n",
      }),
    })
    expect(seedCollab.status).toBe(201)

    const wsDoc = new Y.Doc()
    const ws = await connectYjsClient(
      `ws://127.0.0.1:${collabPort}/collab/${encodeURIComponent("notes/collab-quota.md")}`,
      wsDoc
    )
    cleanups.push(async () => {
      if (ws.readyState === WebSocket.OPEN) ws.close()
      wsDoc.destroy()
    })
    await new Promise((r) => setTimeout(r, 80))
    wsDoc.getText("markdown").insert(wsDoc.getText("markdown").length, "Z".repeat(4000))
    // Wait past the 600ms CollabHub persistence debounce.
    await new Promise((r) => setTimeout(r, 800))
    expect(
      readFileSync(path.join(collabVault, "notes", "collab-quota.md"), "utf8")
    ).toBe("initial\n")
  })

  test("bounds vault search query length, scan bytes, and concurrent search requests", async () => {
    const { tmpVault, baseUrl, instance } = await boot({
      maxConcurrentSearches: 2,
    })

    // Empty and >256 char queries return 400.
    const emptyRes = await fetch(`${baseUrl}/api/vault/search?q=`)
    expect(emptyRes.status).toBe(400)
    const blankRes = await fetch(`${baseUrl}/api/vault/search?q=%20%20%20`)
    expect(blankRes.status).toBe(400)
    const tooLongRes = await fetch(
      `${baseUrl}/api/vault/search?q=${encodeURIComponent("a".repeat(257))}`
    )
    expect(tooLongRes.status).toBe(400)
    expect(await tooLongRes.json()).toMatchObject({
      code: "SEARCH_QUERY_TOO_LONG",
    })

    // Exact 256 char query is accepted.
    const okLenRes = await fetch(
      `${baseUrl}/api/vault/search?q=${encodeURIComponent("a".repeat(256))}`
    )
    expect(okLenRes.status).toBe(200)

    // Short 1-2 char queries work accurately while respecting maxScanBytes.
    const batch = Array.from({ length: 10 }, (_, idx) => ({
      path: `notes/budget-${String(idx).padStart(2, "0")}.md`,
      mtimeMs: Date.now(),
      content: `Line 1 header\nLine 2 zx match ${idx} ${"p".repeat(480)}\nLine 3 zx again`,
    }))
    instance.db.upsertSearchContentsBatch(batch)
    instance.db.flushSearchIndex()

    // With a tight 1200-byte scan budget (~500 bytes/doc), only the first ~2 docs are scanned.
    const boundedShort = await searchVaultDocumentsAsync(
      tmpVault,
      instance.db,
      "zx",
      { maxScanBytes: 1200 }
    )
    expect(boundedShort.length).toBeGreaterThanOrEqual(1)
    expect(boundedShort.length).toBeLessThanOrEqual(2)
    expect(boundedShort[0].matches).toEqual([
      { line: 2, text: `Line 2 zx match 0 ${"p".repeat(480)}` },
      { line: 3, text: "Line 3 zx again" },
    ])

    // Unflushed pendingFtsPaths also obey the same per-request scan byte budget.
    for (let i = 0; i < 6; i++) {
      instance.db.upsertSearchContent(
        `notes/dirty-${String(i).padStart(2, "0")}.md`,
        Date.now(),
        `DirtyPendingToken ${i} ${"q".repeat(500)}\n`
      )
    }
    const boundedDirty = instance.db.querySearchIndex("DirtyPendingToken", {
      maxScanBytes: 1200,
    })
    expect(boundedDirty.length).toBeGreaterThanOrEqual(1)
    expect(boundedDirty.length).toBeLessThanOrEqual(2)

    // Concurrent search semaphore rejects overflow with 503 SEARCH_BUSY and recovers cleanly.
    const burst = await Promise.all(
      Array.from({ length: 16 }, () =>
        fetch(`${baseUrl}/api/vault/search?q=${encodeURIComponent("Kei")}`)
      )
    )
    const statuses = burst.map((r) => r.status)
    expect(statuses).toContain(200)
    expect(statuses).toContain(503)
    const busyResp = burst.find((r) => r.status === 503)!
    expect(await busyResp.json()).toMatchObject({ code: "SEARCH_BUSY" })

    // After burst completes, semaphore is released and searches succeed again.
    const afterBurst = await fetch(
      `${baseUrl}/api/vault/search?q=${encodeURIComponent("Kei")}`
    )
    expect(afterBurst.status).toBe(200)
  })

  async function openCollabSocket(port: number, docPath: string): Promise<WebSocket> {
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`,
      { headers: { Origin: "http://127.0.0.1:3001" } }
    )
    cleanups.push(async () => ws.terminate())
    await withTimeout(new Promise<void>((resolve, reject) => {
      ws.once("open", resolve)
      ws.once("error", reject)
    }), 2000)
    return ws
  }

  function collabCloseInfo(ws: WebSocket) {
    return new Promise<{ code: number; reason: string }>((resolve) => {
      ws.once("close", (code, reason) => resolve({ code, reason: reason.toString() }))
    })
  }

  function sendCollabUpdate(ws: WebSocket, update: Uint8Array): void {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, 0)
    syncProtocol.writeUpdate(encoder, update)
    ws.send(encoding.toUint8Array(encoder))
  }

  test("defers UTF-8 scans during a burst of 2500 single-character collaboration deletes", async () => {
    const { instance, port, tmpVault } = await boot({
      maxUpdatesPerConnPerWindow: 3000,
      maxUpdatesPerRoomPerWindow: 3000,
    })
    const docPath = "delete-burst.md"
    const size = 768 * 1024
    const deletes = 2500
    writeFileSync(path.join(tmpVault, docPath), "x".repeat(size))

    const client = new Y.Doc()
    cleanups.push(async () => client.destroy())
    const ws = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab/${docPath}`,
      client
    )
    cleanups.push(async () => ws.terminate())
    const text = client.getText("markdown")
    await vi.waitFor(() => expect(text.length).toBe(size))

    const room = instance.collab["rooms"].get(docPath)!
    const serverText = room.doc.getText("markdown")
    const originalToString = serverText.toString
    const scan = vi.fn(originalToString.bind(serverText))
    serverText.toString = scan
    try {
      const start = performance.now()
      for (let i = 0; i < deletes; i++) text.delete(0, 1)
      await vi.waitFor(() => expect(serverText.length).toBe(size - deletes), { interval: 5 })
      expect(performance.now() - start).toBeLessThan(2000)
      expect(scan).not.toHaveBeenCalled()
      expect(room.textBytesDirty).toBe(true)
      expect(room.textBytes).toBe(size)

      await instance.collab["persistRoomAsync"](room)
      expect(scan).toHaveBeenCalledTimes(1)
      expect(room.textBytesDirty).toBe(false)
      expect(room.textBytes).toBe(size - deletes)
      expect(statSync(path.join(tmpVault, docPath)).size).toBe(size - deletes)
    } finally {
      serverText.toString = originalToString
    }
  })

  test("rejects an unexpected Yjs root atomically under a small vault quota", async () => {
    const { instance, port, tmpVault } = await boot({ maxVaultTotalBytes: 64 * 1024 })
    const docPath = "shared-root.md"
    writeFileSync(path.join(tmpVault, docPath), "")
    const peer = await openCollabSocket(port, docPath)
    const ws = await openCollabSocket(port, docPath)
    const closed = collabCloseInfo(ws)
    const client = new Y.Doc()
    cleanups.push(async () => client.destroy())
    client.getText("markdown").insert(0, "not accepted")
    client.getArray("junk").push(["other root"])
    sendCollabUpdate(ws, Y.encodeStateAsUpdate(client))
    expect(await withTimeout(closed, 2000)).toEqual({
      code: 1008, reason: "Unsupported shared type",
    })
    expect(peer.readyState).toBe(WebSocket.OPEN)

    const room = instance.collab["rooms"].get(docPath)!
    expect([...room.doc.share.keys()]).toEqual(["markdown"])
    expect(room.doc.getText("markdown").length).toBe(0)
    await instance.collab["persistRoomAsync"](room, { flushSnapshot: true })
    expect(instance.db.getYjsSnapshot(docPath)).toEqual(Y.encodeStateAsUpdate(new Y.Doc()))
    expect(instance.config.maxYjsDocBytes).toBe(64 * 1024)
    expect(instance.config.maxYjsSnapshotTotalBytes).toBe(64 * 1024)
  })

  test("enforces the snapshot storage quota even when the markdown string is empty", async () => {
    const { instance, port, tmpVault } = await boot({
      maxVaultTotalBytes: 64 * 1024,
      maxYjsSnapshotTotalBytes: 1024,
    })
    const docPath = "empty-markdown.md"
    writeFileSync(path.join(tmpVault, docPath), "")
    const ws = await openCollabSocket(port, docPath)
    const room = instance.collab["rooms"].get(docPath)!
    const client = new Y.Doc()
    cleanups.push(async () => client.destroy())
    client.getText("markdown").insertEmbed(0, { label: "x".repeat(2048) })
    sendCollabUpdate(ws, Y.encodeStateAsUpdate(client))
    await vi.waitFor(() => expect(room.doc.getText("markdown").length).toBe(1))
    expect(room.doc.getText("markdown").toString()).toBe("")
    expect(Y.encodeStateAsUpdate(room.doc).byteLength).toBeGreaterThan(1024)

    await instance.collab["persistRoomAsync"](room, { flushSnapshot: true })
    expect(instance.db.getYjsSnapshot(docPath)).toBeNull()
    expect(ws.readyState).toBe(WebSocket.OPEN)
  })

  test("limits SyncStep1 replies per socket and closes before encoding another reply", async () => {
    const { port } = await boot()
    const ws = await openCollabSocket(port, "chapters/ch01.md")
    const peer = await openCollabSocket(port, "chapters/ch01.md")
    const client = new Y.Doc()
    cleanups.push(async () => client.destroy())
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, 0)
    syncProtocol.writeSyncStep1(encoder, client)
    const frame = encoding.toUint8Array(encoder)
    let replies = 0
    ws.on("message", (raw: Buffer) => {
      const decoder = decoding.createDecoder(raw)
      if (decoding.readVarUint(decoder) === 0 &&
          decoding.readVarUint(decoder) === syncProtocol.messageYjsSyncStep2) replies++
    })
    const closed = collabCloseInfo(ws)
    for (let i = 0; i < 11; i++) ws.send(frame)
    expect(await withTimeout(closed, 2000)).toEqual({
      code: 1008, reason: "Sync rate limit exceeded",
    })
    expect(replies).toBe(10)
    expect(peer.readyState).toBe(WebSocket.OPEN)
  })

  test("closes a stalled outbound socket without queueing another message", async () => {
    const { instance, port } = await boot()
    const docPath = "chapters/ch01.md"
    const ws = await openCollabSocket(port, docPath)
    const serverSocket = instance.collab["rooms"].get(docPath)!.conns.keys().next().value!
    const buffered = vi.spyOn(serverSocket, "bufferedAmount", "get").mockReturnValue(2 * 1024 * 1024 - 1)
    const send = vi.spyOn(serverSocket, "send")
    try {
      const closed = collabCloseInfo(ws)
      await instance.collab.pushExternalContent(docPath, "replacement")
      expect(await withTimeout(closed, 2000)).toEqual({
        code: 1008, reason: "Outbound buffer limit exceeded",
      })
      expect(send).not.toHaveBeenCalled()
    } finally {
      buffered.mockRestore()
      send.mockRestore()
    }
  })

  test("tracks exact UTF-8 text bytes on 1.5 MiB ASCII docs and rate-limits near-cap probes", async () => {
    const { port, baseUrl } = await boot({
      maxYjsDocBytes: 4 * 1024 * 1024,
      maxJsonBodyBytes: 5 * 1024 * 1024,
      maxVaultTotalBytes: 32 * 1024 * 1024,
    })

    // Seed a 1.5 MiB ASCII document (would previously trip yText.length * 3 >= 4 MiB).
    const initialBody = `${"a".repeat(1_500_000)}\n`
    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "notes/large-ascii.md",
        content: initialBody,
      }),
    })
    expect(createRes.status).toBe(201)

    const wsUrl = `ws://127.0.0.1:${port}/collab/${encodeURIComponent("notes/large-ascii.md")}`
    const docA = new Y.Doc()
    const docB = new Y.Doc()
    const wsA = await connectYjsClient(wsUrl, docA)
    const wsB = await connectYjsClient(wsUrl, docB)
    cleanups.push(async () => {
      if (wsA.readyState === WebSocket.OPEN) wsA.close()
      if (wsB.readyState === WebSocket.OPEN) wsB.close()
      docA.destroy()
      docB.destroy()
    })

    // Wait for initial sync of 1.5 MiB doc.
    const syncStart = Date.now()
    while (
      docA.getText("markdown").length < 1_500_000 ||
      docB.getText("markdown").length < 1_500_000
    ) {
      if (Date.now() - syncStart > 5000) {
        throw new Error("Timed out syncing 1.5 MiB ASCII document")
      }
      await new Promise((r) => setTimeout(r, 25))
    }

    // 40 rapid small edits must complete quickly without stalling or closing.
    const editStart = Date.now()
    const textA = docA.getText("markdown")
    for (let i = 0; i < 40; i++) {
      textA.insert(textA.length, `e${i}-`)
    }
    const marker = "END_FAST_EDITS"
    textA.insert(textA.length, marker)

    while (!docB.getText("markdown").toString().endsWith(marker)) {
      if (Date.now() - editStart > 5000) {
        throw new Error("Timed out waiting for rapid small edits to sync")
      }
      await new Promise((r) => setTimeout(r, 20))
    }
    const elapsed = Date.now() - editStart
    expect(elapsed).toBeLessThan(4000)
    expect(wsA.readyState).toBe(WebSocket.OPEN)
    expect(wsB.readyState).toBe(WebSocket.OPEN)

    // Near-cap repeated probe spam is rate-limited with close code 1008.
    const { port: capPort, baseUrl: capUrl } = await boot({
      maxYjsDocBytes: 1200,
    })
    const nearCapCreate = await fetch(`${capUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "notes/near-cap.md",
        content: "x".repeat(1100),
      }),
    })
    expect(nearCapCreate.status).toBe(201)

    const capDoc = new Y.Doc()
    const capWs = await connectYjsClient(
      `ws://127.0.0.1:${capPort}/collab/${encodeURIComponent("notes/near-cap.md")}`,
      capDoc
    )
    cleanups.push(async () => {
      if (capWs.readyState === WebSocket.OPEN) capWs.close()
      capDoc.destroy()
    })
    await new Promise((r) => setTimeout(r, 100))

    const closeInfo = new Promise<{ code: number; reason: string }>(
      (resolve) => {
        capWs.once("close", (code, reason) =>
          resolve({ code, reason: reason.toString("utf8") })
        )
      }
    )

    // Spam tiny 1-char deletes near cap so each hits the near-cap probe path inside the 2s window.
    for (let i = 0; i < 12; i++) {
      if (capWs.readyState !== WebSocket.OPEN) break
      capDoc.getText("markdown").delete(0, 1)
      await new Promise((r) => setTimeout(r, 10))
    }
    const closed = await withTimeout(closeInfo, 4000)
    expect(closed.code).toBe(1008)
    expect(closed.reason).toBe("Rate limit exceeded")

    // Updates genuinely exceeding maxYjsDocBytes are still rejected with 1009.
    const overDoc = new Y.Doc()
    const overWs = await connectYjsClient(
      `ws://127.0.0.1:${capPort}/collab/${encodeURIComponent("notes/near-cap.md")}`,
      overDoc
    )
    cleanups.push(async () => {
      if (overWs.readyState === WebSocket.OPEN) overWs.close()
      overDoc.destroy()
    })
    await new Promise((r) => setTimeout(r, 100))
    const overClosed = new Promise<number>((resolve) => {
      overWs.once("close", (code) => resolve(code))
    })
    overDoc.getText("markdown").insert(0, "Q".repeat(600))
    expect(await withTimeout(overClosed, 4000)).toBe(1009)
  })

  test("enforces document existence and total byte quota on SQLite revisions", async () => {
    const { baseUrl, instance } = await boot({
      maxRevisionTotalBytes: 1500,
      maxVaultTotalBytes: 10 * 1024 * 1024,
      maxRevisionsPerDoc: 50,
      maxTotalRevisions: 50,
    })

    // Non-existent document path must return 404 even when content is provided.
    const missingRev = await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent("notes/does-not-exist.md")}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "ghost",
          content: "should not be stored\n",
        }),
      }
    )
    expect(missingRev.status).toBe(404)
    expect(instance.db.listRevisions("notes/does-not-exist.md")).toEqual([])

    // Create a real document for revision tests.
    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "notes/rev-quota.md",
        content: "seed\n",
      }),
    })
    expect(createRes.status).toBe(201)

    // Repeated 500-byte revisions must prune oldest FIFO so total bytes stay <= 1500.
    for (let i = 1; i <= 6; i++) {
      const res = await fetch(
        `${baseUrl}/api/documents/revisions?path=${encodeURIComponent("notes/rev-quota.md")}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: `snap-${i}`,
            content: `${String(i).padStart(4, "0")}-${"R".repeat(495)}`,
          }),
        }
      )
      expect(res.status).toBe(201)
      expect(instance.db.getTotalRevisionBytes()).toBeLessThanOrEqual(1500)
    }

    // Each revision stores 500B content + 28B metadata (docPath + message + author) = 528B,
    // so only 2 fit under maxRevisionTotalBytes = 1500 (3 would be 1584B).
    const retained = instance.db.listRevisions("notes/rev-quota.md", 20)
    expect(retained.map((r) => r.message)).toEqual([
      "snap-6",
      "snap-5",
    ])
    expect(instance.db.getTotalRevisionBytes()).toBeLessThanOrEqual(1500)

    // Single revision exceeding maxRevisionTotalBytes is rejected with REVISION_QUOTA_EXCEEDED.
    const oversized = await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent("notes/rev-quota.md")}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "too-big",
          content: "X".repeat(2000),
        }),
      }
    )
    expect([413, 507]).toContain(oversized.status)
    expect(await oversized.json()).toMatchObject({
      code: "REVISION_QUOTA_EXCEEDED",
    })
    expect(instance.db.getTotalRevisionBytes()).toBeLessThanOrEqual(1500)
  })

  test("holds CollabHub discard guard across vault deletion so racing WS reconnects cannot resurrect deleted files", async () => {
    const { tmpVault, port, baseUrl, instance } = await boot()
    const docPath = "notes/race-delete.md"

    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: docPath, content: "original content\n" }),
    })
    expect(createRes.status).toBe(201)

    // Direct guard verification: while withRoomDiscarded holds the guard (even
    // while the file still exists on disk), incoming WS upgrades are rejected.
    const guardObserved = await instance.collab.withRoomDiscarded(
      docPath,
      async () => {
        expect(existsSync(path.join(tmpVault, "notes", "race-delete.md"))).toBe(
          true
        )
        return callHandleUpgrade(
          instance.collab,
          `/collab/${encodeURIComponent(docPath)}`
        )
      }
    )
    expect(guardObserved.handled).toBe(true)
    expect(guardObserved.response).toContain("404 Not Found")

    // Now open an active WS connection, mutate, and race reconnect attempts against DELETE.
    const wsUrl = `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`
    const initialDoc = new Y.Doc()
    const initialWs = await connectYjsClient(wsUrl, initialDoc)
    cleanups.push(async () => {
      if (initialWs.readyState === WebSocket.OPEN) initialWs.close()
      initialDoc.destroy()
    })
    await new Promise((r) => setTimeout(r, 80))
    initialDoc
      .getText("markdown")
      .insert(initialDoc.getText("markdown").length, "ghost race edit\n")

    const racerSockets: WebSocket[] = []
    cleanups.push(async () => {
      for (const s of racerSockets) {
        try {
          s.terminate()
        } catch {
          // ignore
        }
      }
    })

    // Launch DELETE and concurrent WS reconnect attempts simultaneously.
    const deletePromise = fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
      { method: "DELETE" }
    )
    const reconnectAttempts = Array.from({ length: 12 }, (_, idx) =>
      new Promise<void>((resolve) => {
        setTimeout(() => {
          const ws = new WebSocket(wsUrl, {
            headers: { Origin: "http://127.0.0.1:3001" },
          })
          racerSockets.push(ws)
          ws.on("open", () => {
            const encoder = encoding.createEncoder()
            encoding.writeVarUint(encoder, 0)
            const tmp = new Y.Doc()
            tmp.getText("markdown").insert(0, `resurrect-${idx}\n`)
            syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(tmp))
            tmp.destroy()
            try {
              ws.send(encoding.toUint8Array(encoder))
            } catch {
              // ignore if closed
            }
          })
          ws.on("unexpected-response", (_req, res) => {
            res.resume()
            ws.terminate()
            resolve()
          })
          ws.on("close", () => resolve())
          ws.on("error", () => resolve())
        }, idx * 2)
      })
    )

    const delRes = await deletePromise
    expect(delRes.status).toBe(200)
    await Promise.all(reconnectAttempts)

    // Wait past the 600ms CollabHub save debounce to ensure no file resurrection.
    await new Promise((r) => setTimeout(r, 750))
    expect(existsSync(path.join(tmpVault, "notes", "race-delete.md"))).toBe(
      false
    )
    expect(instance.db.getDocument(docPath)).toBeUndefined()
    expect(instance.db.getYjsSnapshot(docPath)).toBeNull()
    expect(instance.db.listRevisions(docPath)).toEqual([])
  })

  test("deduplicates and cooldown-limits asset index walks on repeated 404 misses while serving new uploads", async () => {
    const { tmpVault, baseUrl } = await boot()

    // Concurrent missing-asset burst deduplicates into a single vault walk.
    const concurrentMisses = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        fetch(`${baseUrl}/api/assets/missing-concurrent-${idx}.png`)
      )
    )
    for (const res of concurrentMisses) {
      expect(res.status).toBe(404)
    }
    expect(getAssetIndexStats(tmpVault).walks).toBe(1)

    // 20 sequential 404 requests inside cooldown trigger zero additional walks.
    for (let i = 0; i < 20; i++) {
      const res = await fetch(`${baseUrl}/api/assets/missing-${i}.png`)
      expect(res.status).toBe(404)
    }
    expect(getAssetIndexStats(tmpVault).walks).toBe(1)

    // Newly uploaded asset via POST /api/assets is immediately discoverable during cooldown.
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])
    const form = new FormData()
    form.append(
      "file",
      new File([pngBytes], "cooldown_upload.png", { type: "image/png" })
    )
    const uploadRes = await fetch(`${baseUrl}/api/assets`, {
      method: "POST",
      body: form,
    })
    expect(uploadRes.status).toBe(201)

    const fetched = await fetch(`${baseUrl}/api/assets/cooldown_upload.png`)
    expect(fetched.status).toBe(200)
    expect(getAssetIndexStats(tmpVault).walks).toBe(1)
  })

  test("rejects multi-client mixed shared-root updates atomically and recovers from corrupted snapshots", async () => {
    const { instance, port, tmpVault } = await boot()
    const docPath = "notes/mixed-root-atomic.md"
    mkdirSync(path.join(tmpVault, "notes"), { recursive: true })
    writeFileSync(path.join(tmpVault, docPath), "initial\n")

    const peer = await openCollabSocket(port, docPath)
    const ws = await openCollabSocket(port, docPath)
    // Drain initial sync frames before listening for unexpected broadcasts.
    await new Promise((r) => setTimeout(r, 80))

    let peerUpdateCount = 0
    peer.on("message", (raw: Buffer) => {
      const decoder = decoding.createDecoder(new Uint8Array(raw))
      const msgType = decoding.readVarUint(decoder)
      if (msgType === 0) {
        const syncType = decoding.readVarUint(decoder)
        if (syncType === syncProtocol.messageYjsUpdate) {
          peerUpdateCount++
        }
      }
    })

    // Build a merged multi-client update: client1 edits valid `markdown`, client2 creates disallowed `evil` map.
    const client1 = new Y.Doc()
    const client2 = new Y.Doc()
    cleanups.push(async () => {
      client1.destroy()
      client2.destroy()
    })
    client1.getText("markdown").insert(0, "should not land ")
    client2.getMap("evil").set("k", "v")
    const merged = Y.mergeUpdates([
      Y.encodeStateAsUpdate(client1),
      Y.encodeStateAsUpdate(client2),
    ])

    const closed = collabCloseInfo(ws)
    sendCollabUpdate(ws, merged)
    expect(await withTimeout(closed, 2000)).toEqual({
      code: 1008,
      reason: "Unsupported shared type",
    })
    await new Promise((r) => setTimeout(r, 60))

    const room = instance.collab["rooms"].get(docPath)!
    expect([...room.doc.share.keys()]).toEqual(["markdown"])
    expect(room.doc.getText("markdown").toString()).toBe("initial\n")
    expect(peerUpdateCount).toBe(0)
    expect(peer.readyState).toBe(WebSocket.OPEN)

    // Corrupted persisted snapshot containing an unsupported shared root must fall back cleanly to disk.
    const corruptPath = "notes/corrupt-root-snapshot.md"
    writeFileSync(path.join(tmpVault, corruptPath), "clean disk fallback\n")
    const corruptDoc = new Y.Doc()
    cleanups.push(async () => corruptDoc.destroy())
    corruptDoc.getText("markdown").insert(0, "stale corrupt text\n")
    corruptDoc.getArray("corruptRoot").push(["bad"])
    instance.db.saveYjsSnapshot(corruptPath, Y.encodeStateAsUpdate(corruptDoc))

    const recoveryClient = new Y.Doc()
    cleanups.push(async () => recoveryClient.destroy())
    const recoveryWs = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab/${encodeURIComponent(corruptPath)}`,
      recoveryClient
    )
    cleanups.push(async () => recoveryWs.terminate())
    await vi.waitFor(() =>
      expect(recoveryClient.getText("markdown").toString()).toBe(
        "clean disk fallback\n"
      )
    )
    const recoveredRoom = instance.collab["rooms"].get(corruptPath)!
    expect([...recoveredRoom.doc.share.keys()]).toEqual(["markdown"])
  })

  test("reopens unmodified persisted snapshot without redundant Y.encodeStateAsUpdate", async () => {
    const { instance, port, tmpVault } = await boot()
    const docPath = "notes/reopen-no-reencode.md"
    mkdirSync(path.join(tmpVault, "notes"), { recursive: true })
    writeFileSync(path.join(tmpVault, docPath), "hello snapshot\n")

    // Seed a valid persisted snapshot created with gc:false containing deleted content so its
    // encoded byteLength is strictly larger than a freshly re-encoded gc:true doc.
    const uncompacted = new Y.Doc({ gc: false })
    cleanups.push(async () => uncompacted.destroy())
    uncompacted.getText("markdown").insert(0, "Z".repeat(256))
    uncompacted.getText("markdown").delete(0, 256)
    uncompacted.getText("markdown").insert(0, "hello snapshot\n")
    const rawSnapshot = Y.encodeStateAsUpdate(uncompacted)
    // Ensure snapshot updated_at is strictly after file mtime so diskIsNewer is false.
    await new Promise((r) => setTimeout(r, 25))
    instance.db.saveYjsSnapshot(docPath, rawSnapshot)

    const snapMeta = instance.db.getYjsSnapshotWithMeta(docPath)
    expect(snapMeta).toBeDefined()
    expect(snapMeta!.state).toBeInstanceOf(Uint8Array)
    expect(snapMeta!.state.byteLength).toBe(rawSnapshot.byteLength)

    const ws = await openCollabSocket(port, docPath)
    const reopenedRoom = instance.collab["rooms"].get(docPath)!
    const reencodedBytes = Y.encodeStateAsUpdate(reopenedRoom.doc).byteLength
    expect(rawSnapshot.byteLength).toBeGreaterThan(reencodedBytes)
    // Reusing snapshotMeta.state.byteLength avoids a redundant full-doc Y.encodeStateAsUpdate on open.
    expect(reopenedRoom.encodedStateBytes).toBe(rawSnapshot.byteLength)
    expect(reopenedRoom.doc.getText("markdown").toString()).toBe("hello snapshot\n")

    ws.close()
    await vi.waitFor(() => expect(instance.collab["rooms"].has(docPath)).toBe(false))
  })

  test("skips redundant disk and snapshot writes on clean, post-autosave, and type-and-undo disconnects", async () => {
    const { instance, port, tmpVault } = await boot()
    const docPath = "notes/digest-guard.md"
    const absPath = path.join(tmpVault, docPath)
    mkdirSync(path.join(tmpVault, "notes"), { recursive: true })
    writeFileSync(absPath, "seed content\n")

    // Seed an aligned disk file + SQLite snapshot.
    const seedClient = new Y.Doc()
    cleanups.push(async () => seedClient.destroy())
    const seedWs = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`,
      seedClient
    )
    await vi.waitFor(() =>
      expect(seedClient.getText("markdown").toString()).toBe("seed content\n")
    )
    seedClient.getText("markdown").insert(0, "saved ")
    await vi.waitFor(() =>
      expect(
        instance.collab["rooms"].get(docPath)?.doc.getText("markdown").toString()
      ).toBe("saved seed content\n")
    )
    seedWs.close()
    await vi.waitFor(() => {
      expect(instance.collab["rooms"].has(docPath)).toBe(false)
      expect(instance.collab["closingPersists"].has(docPath)).toBe(false)
    })
    expect(readFileSync(absPath, "utf8")).toBe("saved seed content\n")

    const persistSaveAsyncSpy = vi.spyOn(
      instance.db,
      "persistDocumentSaveAsync"
    )
    const persistSaveSyncSpy = vi.spyOn(instance.db, "persistDocumentSave")
    const upsertDocSpy = vi.spyOn(instance.db, "upsertDocument")
    const upsertSearchSpy = vi.spyOn(instance.db, "upsertSearchContent")
    const saveSnapSpy = vi.spyOn(instance.db, "saveYjsSnapshot")
    const workerCompactsBefore = instance.collab.collabWorkerCompactionCount
    const encodesBefore = instance.collab.yjsFullSnapshotEncodeCount
    try {
      // 1. Clean read-only connect -> disconnect triggers 0 disk writes and 0 snapshot writes.
      const mtimeBefore = statSync(absPath).mtimeMs
      const roClient = new Y.Doc()
      cleanups.push(async () => roClient.destroy())
      const roWs = await connectYjsClient(
        `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`,
        roClient
      )
      await vi.waitFor(() =>
        expect(roClient.getText("markdown").toString()).toBe("saved seed content\n")
      )
      roWs.close()
      await vi.waitFor(() => {
        expect(instance.collab["rooms"].has(docPath)).toBe(false)
        expect(instance.collab["closingPersists"].has(docPath)).toBe(false)
      })
      expect(persistSaveAsyncSpy).not.toHaveBeenCalled()
      expect(persistSaveSyncSpy).not.toHaveBeenCalled()
      expect(upsertDocSpy).not.toHaveBeenCalled()
      expect(upsertSearchSpy).not.toHaveBeenCalled()
      expect(saveSnapSpy).not.toHaveBeenCalled()
      expect(instance.collab.collabWorkerCompactionCount).toBe(workerCompactsBefore)
      expect(statSync(absPath).mtimeMs).toBe(mtimeBefore)

      // 2. Edit -> autosave persistRoomAsync -> disconnect triggers 0 redundant writes on disconnect.
      const editClient = new Y.Doc()
      cleanups.push(async () => editClient.destroy())
      const editWs = await connectYjsClient(
        `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`,
        editClient
      )
      await vi.waitFor(() =>
        expect(editClient.getText("markdown").toString()).toBe("saved seed content\n")
      )
      editClient.getText("markdown").insert(editClient.getText("markdown").length, "v2\n")
      const editRoom = instance.collab["rooms"].get(docPath)!
      await vi.waitFor(() =>
        expect(editRoom.doc.getText("markdown").toString()).toBe(
          "saved seed content\nv2\n"
        )
      )
      await instance.collab["persistRoomAsync"](editRoom)
      expect(persistSaveAsyncSpy).toHaveBeenCalledTimes(1)
      expect(persistSaveSyncSpy).not.toHaveBeenCalled()
      expect(upsertDocSpy).not.toHaveBeenCalled()
      expect(upsertSearchSpy).not.toHaveBeenCalled()
      // Non-teardown autosave defers Yjs snapshot persistence until quiet period or teardown.
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)
      expect(instance.collab.collabWorkerCompactionCount).toBe(workerCompactsBefore)

      editWs.close()
      await vi.waitFor(() => {
        expect(instance.collab["rooms"].has(docPath)).toBe(false)
        expect(instance.collab["closingPersists"].has(docPath)).toBe(false)
      })
      expect(persistSaveAsyncSpy).toHaveBeenCalledTimes(1)
      expect(persistSaveSyncSpy).not.toHaveBeenCalled()
      expect(upsertDocSpy).not.toHaveBeenCalled()
      expect(upsertSearchSpy).not.toHaveBeenCalled()
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)
      expect(instance.collab.collabWorkerCompactionCount).toBe(workerCompactsBefore + 1)
      expect(instance.collab.yjsFullSnapshotEncodeCount).toBe(encodesBefore + 1)

      // 3. Type-and-undo back to saved markdown skips disk & FTS write while persisting updated CRDT state vector.
      persistSaveAsyncSpy.mockClear()
      persistSaveSyncSpy.mockClear()
      upsertDocSpy.mockClear()
      upsertSearchSpy.mockClear()
      saveSnapSpy.mockClear()
      const undoClient = new Y.Doc()
      cleanups.push(async () => undoClient.destroy())
      const undoWs = await connectYjsClient(
        `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`,
        undoClient
      )
      await vi.waitFor(() =>
        expect(undoClient.getText("markdown").toString()).toBe(
          "saved seed content\nv2\n"
        )
      )
      undoClient.getText("markdown").insert(0, "TEMP")
      const undoRoom = instance.collab["rooms"].get(docPath)!
      await vi.waitFor(() =>
        expect(undoRoom.doc.getText("markdown").toString()).toBe(
          "TEMPsaved seed content\nv2\n"
        )
      )
      undoClient.getText("markdown").delete(0, 4)
      await vi.waitFor(() =>
        expect(undoRoom.doc.getText("markdown").toString()).toBe(
          "saved seed content\nv2\n"
        )
      )
      undoWs.close()
      await vi.waitFor(() => {
        expect(instance.collab["rooms"].has(docPath)).toBe(false)
        expect(instance.collab["closingPersists"].has(docPath)).toBe(false)
      })
      expect(persistSaveAsyncSpy).not.toHaveBeenCalled()
      expect(persistSaveSyncSpy).not.toHaveBeenCalled()
      expect(upsertDocSpy).not.toHaveBeenCalled()
      expect(upsertSearchSpy).not.toHaveBeenCalled()
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)
      expect(instance.collab.collabWorkerCompactionCount).toBe(workerCompactsBefore + 2)
      expect(instance.collab.yjsFullSnapshotEncodeCount).toBe(encodesBefore + 2)
      expect(readFileSync(absPath, "utf8")).toBe("saved seed content\nv2\n")

      // 4. Real edit persists reliably on CollabHub.close().
      persistSaveAsyncSpy.mockClear()
      persistSaveSyncSpy.mockClear()
      upsertDocSpy.mockClear()
      saveSnapSpy.mockClear()
      const closeClient = new Y.Doc()
      cleanups.push(async () => closeClient.destroy())
      const closeWs = await connectYjsClient(
        `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`,
        closeClient
      )
      cleanups.push(async () => closeWs.terminate())
      await vi.waitFor(() =>
        expect(closeClient.getText("markdown").toString()).toBe(
          "saved seed content\nv2\n"
        )
      )
      closeClient.getText("markdown").insert(0, "final ")
      await vi.waitFor(() =>
        expect(
          instance.collab["rooms"].get(docPath)?.doc.getText("markdown").toString()
        ).toBe("final saved seed content\nv2\n")
      )
      await instance.collab.close()
      expect(readFileSync(absPath, "utf8")).toBe("final saved seed content\nv2\n")
      expect(persistSaveAsyncSpy).toHaveBeenCalledTimes(1)
      expect(persistSaveSyncSpy).not.toHaveBeenCalled()
      expect(saveSnapSpy).toHaveBeenCalledTimes(1)
    } finally {
      persistSaveAsyncSpy.mockRestore()
      persistSaveSyncSpy.mockRestore()
      upsertDocSpy.mockRestore()
      upsertSearchSpy.mockRestore()
      saveSnapSpy.mockRestore()
    }
  })

  test("cleans up staged asset temp files on quota rejection and accounts accurately under concurrent doc + asset writes", async () => {
    const maxVaultTotalBytes = 4096
    const { tmpVault, baseUrl } = await boot({
      specDemoDir: path.join(os.tmpdir(), "havoc-nonexistent-spec-dir-staged"),
      maxVaultTotalBytes,
      maxVaultDocuments: 20,
      maxVaultAssets: 20,
    })

    // Measure seeded demo vault bytes (chapters/ch01.md + notes/welcome.md).
    const seededBytes =
      statSync(path.join(tmpVault, "chapters", "ch01.md")).size +
      statSync(path.join(tmpVault, "notes", "welcome.md")).size
    expect(seededBytes).toBeLessThan(maxVaultTotalBytes - 1500)

    // Asset upload within clamped maxAssetUploadBytes (<= maxVaultTotalBytes) but
    // exceeding remaining vault quota is rejected with 507 and leaves zero temp files.
    const oversizedPng = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      Buffer.alloc(maxVaultTotalBytes - 24, 0x41),
    ])
    const oversizedForm = new FormData()
    oversizedForm.append(
      "file",
      new File([oversizedPng], "too-big.png", { type: "image/png" })
    )
    const rejectedRes = await fetch(`${baseUrl}/api/assets`, {
      method: "POST",
      body: oversizedForm,
    })
    expect(rejectedRes.status).toBe(507)
    expect(await rejectedRes.json()).toMatchObject({
      code: "VAULT_QUOTA_EXCEEDED",
    })
    const assetsDir = path.join(tmpVault, "assets")
    if (directoryExists(assetsDir)) {
      const leftover = (await readdir(assetsDir)).filter((name) =>
        name.startsWith(".havoc-upload-")
      )
      expect(leftover).toEqual([])
    }

    // Concurrent document save + asset upload within remaining budget both succeed with exact quota accounting.
    const docBody = "D".repeat(600)
    const assetBytes = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      Buffer.alloc(592, 0x42),
    ]) // 600 bytes exact
    const assetForm = new FormData()
    assetForm.append(
      "file",
      new File([assetBytes], "concurrent-fit.png", { type: "image/png" })
    )

    const [docRes, assetRes] = await Promise.all([
      fetch(`${baseUrl}/api/documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: "notes/concurrent-doc.md",
          content: docBody,
        }),
      }),
      fetch(`${baseUrl}/api/assets`, {
        method: "POST",
        body: assetForm,
      }),
    ])
    expect(docRes.status).toBe(201)
    expect(assetRes.status).toBe(201)
    expect(
      readFileSync(path.join(tmpVault, "notes", "concurrent-doc.md"), "utf8")
    ).toBe(docBody)
    expect(
      readFileSync(path.join(tmpVault, "assets", "concurrent-fit.png"))
    ).toEqual(assetBytes)

    // Remaining budget is exact: remaining + 1 bytes must fail 507, remaining bytes must succeed.
    const remainingBytes = maxVaultTotalBytes - seededBytes - 1200
    expect(remainingBytes).toBeGreaterThan(0)
    const overRemaining = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "notes/over-by-one.md",
        content: "E".repeat(remainingBytes + 1),
      }),
    })
    expect(overRemaining.status).toBe(507)

    const exactFit = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "notes/exact-fit.md",
        content: "F".repeat(remainingBytes),
      }),
    })
    expect(exactFit.status).toBe(201)

    const leftoverAfter = (await readdir(assetsDir)).filter((name) =>
      name.startsWith(".havoc-upload-")
    )
    expect(leftoverAfter).toEqual([])
  })

  test("defers FTS5 rebuilds for active collab rooms, promotes on teardown, and bounds MAX_PENDING_FTS_PATHS", async () => {
    // Part A: DB-level quiet debounce, promotePendingFtsPath, and MAX_PENDING_FTS_PATHS cap.
    const db = new HavocDatabase(tempDir("havoc-collab-fts-defer-"))
    cleanups.push(async () => db.close())
    expect(db.hasFts5Trigram).toBe(true)
    db.flushSearchIndex()
    const baseline = db.ftsIndexRebuildCount

    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    try {
      for (let i = 0; i < 6; i++) {
        db.upsertSearchContent(
          "notes/collab-burst.md",
          1000 + i,
          `BurstToken${i} content`,
          { ftsQuietDebounceMs: 5000 }
        )
        if (i < 5) {
          vi.advanceTimersByTime(600)
        }
      }

      // 6 edits over 3000ms stay pending (0 FTS5 rebuilds) while latest text is immediately searchable.
      expect(db.ftsIndexRebuildCount).toBe(baseline)
      expect(db.pendingFtsCount).toBe(1)
      expect(
        db.querySearchIndex("BurstToken5").map((r) => r.path)
      ).toEqual(["notes/collab-burst.md"])
      expect(db.querySearchIndex("BurstToken0")).toEqual([])

      // Promoting on teardown drains promptly at ~150ms instead of waiting 5000ms.
      db.promotePendingFtsPath("notes/collab-burst.md")
      vi.advanceTimersByTime(149)
      expect(db.pendingFtsCount).toBe(1)
      vi.advanceTimersByTime(20)
      const waitDeadline = performance.now() + 5000
      while (db.pendingFtsCount > 0) {
        if (performance.now() >= waitDeadline) {
          throw new Error("Timed out waiting for background FTS5 worker")
        }
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      expect(db.pendingFtsCount).toBe(0)
      expect(db.ftsIndexRebuildCount).toBe(baseline + 1)
      expect(
        db.querySearchIndex("BurstToken5").map((r) => r.path)
      ).toEqual(["notes/collab-burst.md"])

      // Exceeding MAX_PENDING_FTS_PATHS stays non-blocking (no synchronous FTS eviction)
      // while search falls back cleanly to document_search_content until drained.
      const totalDocs = MAX_PENDING_FTS_PATHS + 10
      const rebuildsBeforeOverflow = db.ftsIndexRebuildCount
      for (let i = 0; i < totalDocs; i++) {
        db.upsertSearchContent(
          `notes/cap-${i}.md`,
          2000 + i,
          `CapUniqueToken${String(i).padStart(2, "0")}`,
          { ftsQuietDebounceMs: 5000 }
        )
      }
      expect(db.pendingFtsCount).toBe(totalDocs)
      expect(db.ftsIndexRebuildCount).toBe(rebuildsBeforeOverflow)
      for (let i = 0; i < totalDocs; i++) {
        expect(
          db
            .querySearchIndex(`CapUniqueToken${String(i).padStart(2, "0")}`)
            .map((r) => r.path)
        ).toEqual([`notes/cap-${i}.md`])
      }
    } finally {
      db.flushSearchIndex()
      vi.useRealTimers()
    }

    // Part B: CollabHub integration — autosave defers FTS5 (5000ms), disconnect promotes to ~150ms.
    const { instance, port, tmpVault } = await boot()
    const docPath = "notes/collab-fts-live.md"
    mkdirSync(path.join(tmpVault, "notes"), { recursive: true })
    writeFileSync(path.join(tmpVault, docPath), "initial fts seed\n")
    instance.db.flushSearchIndex()

    const client = new Y.Doc()
    cleanups.push(async () => client.destroy())
    const ws = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`,
      client
    )
    await vi.waitFor(() =>
      expect(client.getText("markdown").toString()).toBe("initial fts seed\n")
    )
    client.getText("markdown").insert(0, "CollabDeferredTokenAlpha ")
    const room = instance.collab["rooms"].get(docPath)!
    await vi.waitFor(() =>
      expect(room.doc.getText("markdown").toString()).toBe(
        "CollabDeferredTokenAlpha initial fts seed\n"
      )
    )

    // Non-teardown autosave queues path with 5000ms quiet debounce.
    await instance.collab["persistRoomAsync"](room)
    expect(instance.db.pendingFtsCount).toBeGreaterThanOrEqual(1)
    expect(
      instance.db
        .querySearchIndex("CollabDeferredTokenAlpha")
        .map((r) => r.path)
    ).toEqual([docPath])

    // Disconnecting promotes the pending FTS path even though markdown digest is unchanged.
    ws.close()
    await vi.waitFor(() => expect(instance.collab["rooms"].has(docPath)).toBe(false))
    await vi.waitFor(
      () => expect(instance.db.pendingFtsCount).toBe(0),
      { timeout: 1500, interval: 25 }
    )
    expect(
      instance.db
        .querySearchIndex("CollabDeferredTokenAlpha")
        .map((r) => r.path)
    ).toEqual([docPath])
  })

  test("bounds TypeR profile metadata, per-profile bytes, and aggregate profile quota", async () => {
    vi.stubEnv("HAVOC_MAX_TYPER_PROFILE_TOTAL_BYTES", undefined)
    try {
      expect(loadConfig({ maxVaultTotalBytes: 32 * 1024 }).maxTyperProfileBytes).toBe(
        32 * 1024
      )
      expect(
        loadConfig({ maxVaultTotalBytes: 32 * 1024 }).maxTyperProfileTotalBytes
      ).toBe(32 * 1024)
      vi.stubEnv("HAVOC_MAX_TYPER_PROFILE_TOTAL_BYTES", "16384")
      expect(
        loadConfig({ maxVaultTotalBytes: 32 * 1024 }).maxTyperProfileTotalBytes
      ).toBe(16384)
      expect(
        loadConfig({ maxVaultTotalBytes: 8192 }).maxTyperProfileTotalBytes
      ).toBe(8192)
    } finally {
      vi.unstubAllEnvs()
    }

    // Booting with a 64 KiB vault cap must not fail on oversized demo profiles,
    // and oversized name/profileName/id payloads must be rejected without bloating SQLite.
    const lowCap = await boot({ maxVaultTotalBytes: 64 * 1024 })
    const initialLowCapProfiles = lowCap.instance.db.listTyperProfileSummaries()
    expect(
      initialLowCapProfiles.some((p) => p.id === "custom-scanlation")
    ).toBe(false)

    const hugeNameRes = await fetch(`${lowCap.baseUrl}/api/typer/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "A".repeat(1_000_000),
        json: { styles: [] },
      }),
    })
    expect([400, 413]).toContain(hugeNameRes.status)
    expect(lowCap.instance.db.listTyperProfileSummaries()).toHaveLength(
      initialLowCapProfiles.length
    )

    const hugeProfileNameRes = await fetch(`${lowCap.baseUrl}/api/typer/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        json: { profileName: "P".repeat(300), styles: [] },
      }),
    })
    expect(hugeProfileNameRes.status).toBe(400)

    const longValidName = "k".repeat(200)
    const longValidRes = await fetch(`${lowCap.baseUrl}/api/typer/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: longValidName,
        json: { styles: [] },
      }),
    })
    expect(longValidRes.status).toBe(201)
    const longValidBody = (await longValidRes.json()) as { id: string }
    expect(Buffer.byteLength(longValidBody.id, "utf8")).toBeLessThanOrEqual(128)

    // Aggregate quota enforcement across multiple profiles + in-place replacement within budget.
    const quotaBoot = await boot({
      maxVaultTotalBytes: 200 * 1024,
      maxTyperProfileBytes: 2500,
      maxTyperProfileTotalBytes: 4000,
    })

    const makeProfileJson = (padLen: number) => ({
      styles: [
        {
          id: "s1",
          name: "Normal",
          prefix: "[n]",
          note: "x".repeat(padLen),
        },
      ],
    })

    const saveP1 = await fetch(`${quotaBoot.baseUrl}/api/typer/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Profile One",
        json: makeProfileJson(900),
      }),
    })
    expect(saveP1.status).toBe(201)

    const saveP2 = await fetch(`${quotaBoot.baseUrl}/api/typer/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Profile Two",
        json: makeProfileJson(900),
      }),
    })
    expect(saveP2.status).toBe(201)

    // Updating an existing profile (same resolved id "profile-one") replaces its stored bytes and stays within 4000B.
    const updateP1 = await fetch(`${quotaBoot.baseUrl}/api/typer/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Profile One",
        json: makeProfileJson(910),
      }),
    })
    expect(updateP1.status).toBe(201)

    // A third profile pushes total stored bytes over 4000B -> 507 TYPER_PROFILE_QUOTA_EXCEEDED.
    const saveP3 = await fetch(`${quotaBoot.baseUrl}/api/typer/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Profile Three",
        json: makeProfileJson(900),
      }),
    })
    expect(saveP3.status).toBe(507)
    expect(await saveP3.json()).toMatchObject({
      code: "TYPER_PROFILE_QUOTA_EXCEEDED",
    })

    // Single profile exceeding maxTyperProfileBytes (2500B) is rejected with 413.
    const tooLargeSingle = await fetch(`${quotaBoot.baseUrl}/api/typer/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Too Big",
        json: makeProfileJson(2600),
      }),
    })
    expect(tooLargeSingle.status).toBe(413)

    // Direct DB helper also enforces TyperProfileQuotaError and ValidationError (name & id bounds).
    expect(() =>
      quotaBoot.instance.db.upsertTyperProfile({
        id: "p4",
        name: "N".repeat(257),
        jsonData: "{}",
        summaryJson: "{}",
      })
    ).toThrow(ValidationError)
    expect(() =>
      quotaBoot.instance.db.upsertTyperProfile({
        id: "i".repeat(129),
        name: "Valid Name",
        jsonData: "{}",
        summaryJson: "{}",
      })
    ).toThrow(ValidationError)
    expect(() =>
      quotaBoot.instance.db.upsertTyperProfile({
        id: "p4",
        name: "Overflow",
        jsonData: "Z".repeat(2500),
        summaryJson: "{}",
      })
    ).toThrow(TyperProfileQuotaError)
  })

  test("bounds revision author and message metadata, clamps restore messages, and counts metadata in quota", async () => {
    const { baseUrl, instance, tmpVault } = await boot({
      maxRevisionTotalBytes: 1200,
      maxVaultTotalBytes: 10 * 1024 * 1024,
    })
    const docPath = "notes/meta-bounds.md"

    // POST /api/documents rejects oversized author and snapshotMessage.
    const badCreateAuthor = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: docPath,
        content: "hello\n",
        author: "B".repeat(100_000),
      }),
    })
    expect([400, 413]).toContain(badCreateAuthor.status)

    const badCreateMsg = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: docPath,
        content: "hello\n",
        snapshotMessage: "M".repeat(200_000),
      }),
    })
    expect([400, 413]).toContain(badCreateMsg.status)

    // Valid document creation succeeds.
    const created = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: docPath,
        content: "initial body\n",
        author: "editor",
        snapshotMessage: "created",
      }),
    })
    expect(created.status).toBe(201)

    // PUT /api/documents rejects oversized author and snapshotMessage.
    const badPutAuthor = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "updated\n",
          author: "A".repeat(MAX_AUTHOR_BYTES + 1),
        }),
      }
    )
    expect(badPutAuthor.status).toBe(400)

    const badPutMsg = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "updated\n",
          snapshotMessage: "S".repeat(MAX_REVISION_MESSAGE_BYTES + 1),
        }),
      }
    )
    expect(badPutMsg.status).toBe(400)

    // POST /api/documents/revisions rejects oversized message and author.
    const badRevMsg = await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(docPath)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "A".repeat(200_000),
          content: "small\n",
        }),
      }
    )
    expect([400, 413]).toContain(badRevMsg.status)

    const badRevAuthor = await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(docPath)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          author: "B".repeat(100_000),
          message: "ok",
          content: "small\n",
        }),
      }
    )
    expect([400, 413]).toContain(badRevAuthor.status)

    // Content alone fits under 1200B, but content + message + author + docPath exceeds 1200B.
    const metaQuotaOverflow = await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(docPath)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          author: "a".repeat(120),
          message: "m".repeat(500),
          content: "c".repeat(600),
        }),
      }
    )
    expect([413, 507]).toContain(metaQuotaOverflow.status)
    expect(await metaQuotaOverflow.json()).toMatchObject({
      code: "REVISION_QUOTA_EXCEEDED",
    })

    // Save a revision with a full 512-byte UTF-8 message and restore it:
    // the auto-generated restore message must be clamped <= MAX_REVISION_MESSAGE_BYTES.
    const nearMaxMsg = "é".repeat(256) // 512 UTF-8 bytes
    expect(Buffer.byteLength(nearMaxMsg, "utf8")).toBe(MAX_REVISION_MESSAGE_BYTES)
    const revRes = await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(docPath)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: nearMaxMsg,
          author: "tester",
          content: "restorable body\n",
        }),
      }
    )
    expect(revRes.status).toBe(201)
    const { revision } = (await revRes.json()) as { revision: { id: number } }

    // Write a newer body so restoring `revision.id` creates a distinct restore snapshot.
    const editRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "intervening edit\n",
          author: "editor",
          snapshotMessage: "edit before restore",
        }),
      }
    )
    expect(editRes.status).toBe(200)

    const badRestoreAuthor = await fetch(
      `${baseUrl}/api/documents/revisions/${revision.id}/restore`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ author: "Z".repeat(MAX_AUTHOR_BYTES + 1) }),
      }
    )
    expect(badRestoreAuthor.status).toBe(400)

    const restoreRes = await fetch(
      `${baseUrl}/api/documents/revisions/${revision.id}/restore`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ author: "restorer" }),
      }
    )
    expect(restoreRes.status).toBe(200)
    const afterRestore = instance.db.listRevisions(docPath, 10)
    const restoreEntry = afterRestore.find((r) => r.author === "restorer")
    expect(restoreEntry).toBeTruthy()
    expect(
      Buffer.byteLength(restoreEntry!.message, "utf8")
    ).toBeLessThanOrEqual(MAX_REVISION_MESSAGE_BYTES)
    expect(restoreEntry!.message.startsWith(`Restored from #${revision.id}`)).toBe(true)

    // Direct DB and vault helpers reject oversized author/message with ValidationError.
    expect(() =>
      instance.db.upsertDocument({
        path: docPath,
        title: "t",
        kind: "note",
        frontmatterJson: null,
        author: "X".repeat(MAX_AUTHOR_BYTES + 1),
      })
    ).toThrow(ValidationError)
    expect(() =>
      instance.db.createRevision({
        docPath,
        message: "Y".repeat(MAX_REVISION_MESSAGE_BYTES + 1),
        author: "ok",
        content: "x",
      })
    ).toThrow(ValidationError)
    await expect(
      writeVaultDocumentAsync(tmpVault, instance.db, docPath, "x\n", {
        author: "ok",
        snapshotMessage: "Y".repeat(MAX_REVISION_MESSAGE_BYTES + 1),
      })
    ).rejects.toThrow(ValidationError)
  })

  test("enforces room, global, bandwidth, and upgrade rate limits across reconnects on CollabHub", async () => {
    const makeSyncStep1Frame = () => {
      const doc = new Y.Doc()
      try {
        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, 0)
        syncProtocol.writeSyncStep1(encoder, doc)
        return encoding.toUint8Array(encoder)
      } finally {
        doc.destroy()
      }
    }

    const countSyncStep2 = (ws: WebSocket) => {
      let replies = 0
      ws.on("message", (raw: Buffer) => {
        const decoder = decoding.createDecoder(raw)
        if (
          decoding.readVarUint(decoder) === 0 &&
          decoding.readVarUint(decoder) === syncProtocol.messageYjsSyncStep2
        ) {
          replies++
        }
      })
      return () => replies
    }

    // 1) Per-room SyncStep1 budget persists across socket disconnects and full room teardown.
    const roomCap = await boot({
      maxRoomSyncStep1PerWindow: 12,
      maxGlobalSyncStep1PerWindow: 64,
      maxRoomUpgradesPerWindow: 32,
    })
    const docPath = "chapters/ch01.md"
    const frame = makeSyncStep1Frame()

    const ws1 = await openCollabSocket(roomCap.port, docPath)
    const getReplies1 = countSyncStep2(ws1)
    for (let i = 0; i < 10; i++) ws1.send(frame)
    await vi.waitFor(() => expect(getReplies1()).toBe(10))
    ws1.close()
    await vi.waitFor(() =>
      expect(roomCap.instance.collab["rooms"].has(docPath)).toBe(false)
    )

    // New socket after room teardown only gets the remaining 2 replies in the 10s window.
    const ws2 = await openCollabSocket(roomCap.port, docPath)
    const getReplies2 = countSyncStep2(ws2)
    const ws2Closed = collabCloseInfo(ws2)
    for (let i = 0; i < 3; i++) ws2.send(frame)
    expect(await withTimeout(ws2Closed, 2000)).toEqual({
      code: 1008,
      reason: "Sync rate limit exceeded",
    })
    expect(getReplies2()).toBe(2)

    // 2) Global SyncStep1 budget across distinct rooms.
    const globalCap = await boot({
      maxRoomSyncStep1PerWindow: 10,
      maxGlobalSyncStep1PerWindow: 6,
      maxRoomUpgradesPerWindow: 32,
    })
    const wsG1 = await openCollabSocket(globalCap.port, "chapters/ch01.md")
    const getG1 = countSyncStep2(wsG1)
    for (let i = 0; i < 4; i++) wsG1.send(frame)
    await vi.waitFor(() => expect(getG1()).toBe(4))

    const wsG2 = await openCollabSocket(globalCap.port, "notes/welcome.md")
    const getG2 = countSyncStep2(wsG2)
    const wsG2Closed = collabCloseInfo(wsG2)
    for (let i = 0; i < 3; i++) wsG2.send(frame)
    expect(await withTimeout(wsG2Closed, 2000)).toEqual({
      code: 1008,
      reason: "Sync rate limit exceeded",
    })
    expect(getG2()).toBe(2)

    // 3) Outbound SyncStep2 byte budget per room.
    const bwCap = await boot({
      maxRoomSyncStep1PerWindow: 24,
      maxGlobalSyncStep1PerWindow: 64,
      maxRoomSyncStep2BytesPerWindow: 1024,
    })
    const bwDoc = "notes/bw-check.md"
    const bwCreate = await fetch(`${bwCap.baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: bwDoc, content: "B".repeat(700) }),
    })
    expect(bwCreate.status).toBe(201)
    const wsBw = await openCollabSocket(bwCap.port, bwDoc)
    const getBwReplies = countSyncStep2(wsBw)
    const wsBwClosed = collabCloseInfo(wsBw)
    wsBw.send(frame)
    await vi.waitFor(() => expect(getBwReplies()).toBe(1))
    wsBw.send(frame)
    expect(await withTimeout(wsBwClosed, 2000)).toEqual({
      code: 1008,
      reason: "Sync rate limit exceeded",
    })
    expect(getBwReplies()).toBe(1)

    // 4) Per-room upgrade rate limit returns HTTP 429 with Retry-After: 10.
    const upgCap = await boot({ maxRoomUpgradesPerWindow: 2 })
    const wsU1 = await openCollabSocket(upgCap.port, "chapters/ch01.md")
    wsU1.close()
    const wsU2 = await openCollabSocket(upgCap.port, "chapters/ch01.md")
    wsU2.close()
    const limited = await callHandleUpgrade(
      upgCap.instance.collab,
      `/collab/${encodeURIComponent("chapters/ch01.md")}`
    )
    expect(limited.handled).toBe(true)
    expect(limited.response).toContain("429 Too Many Requests")
    expect(limited.response).toContain("Retry-After: 10")

    // 5) Normal multi-client initial sync remains unaffected under defaults.
    const normal = await boot()
    const docA = new Y.Doc()
    const docB = new Y.Doc()
    cleanups.push(async () => {
      docA.destroy()
      docB.destroy()
    })
    const connA = await connectYjsClient(
      `ws://127.0.0.1:${normal.port}/collab/${encodeURIComponent("notes/welcome.md")}`,
      docA
    )
    const connB = await connectYjsClient(
      `ws://127.0.0.1:${normal.port}/collab/${encodeURIComponent("notes/welcome.md")}`,
      docB
    )
    cleanups.push(async () => {
      if (connA.readyState === WebSocket.OPEN) connA.close()
      if (connB.readyState === WebSocket.OPEN) connB.close()
    })
    await vi.waitFor(() => {
      expect(docA.getText("markdown").toString()).toContain("Havoc Workspace Guide")
      expect(docB.getText("markdown").toString()).toContain("Havoc Workspace Guide")
    })
  })

  test("caches vault tree with ETag/304, coalesces scans, and invalidates on external FS changes via ?refresh=1 and vaultTreeStatTtlMs=0", async () => {
    const { baseUrl, instance, tmpVault } = await boot()
    const listKindsSpy = vi.spyOn(instance.db, "listDocumentKinds")
    const mockedReaddir = vi.mocked(readdir)
    const mockedStat = vi.mocked(stat)

    const first = await fetch(`${baseUrl}/api/vault/tree`)
    expect(first.status).toBe(200)
    const firstEtag = first.headers.get("etag")
    expect(firstEtag).toMatch(/^W\/"[0-9a-f]+-[0-9a-f]{16}"$/)
    expect(first.headers.get("cache-control")).toBe("no-cache")
    const firstBody = (await first.json()) as {
      tree: Array<{ name: string; path: string; children?: Array<{ path: string }> }>
    }
    expect(firstBody.tree.length).toBeGreaterThan(0)

    // Warm cache hit within TTL: If-None-Match returns 304 with zero stat, readdir, and listDocumentKinds calls.
    mockedStat.mockClear()
    mockedReaddir.mockClear()
    listKindsSpy.mockClear()
    const notModified = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": firstEtag! },
    })
    expect(notModified.status).toBe(304)
    expect(notModified.headers.get("etag")).toBe(firstEtag)
    expect(notModified.headers.get("cache-control")).toBe("no-cache")
    expect(await notModified.text()).toBe("")
    expect(mockedStat).not.toHaveBeenCalled()
    expect(mockedReaddir).not.toHaveBeenCalled()
    expect(listKindsSpy).not.toHaveBeenCalled()

    // Warm cache hit without If-None-Match still returns 200 with zero stat/readdir/DB queries.
    const warm200 = await fetch(`${baseUrl}/api/vault/tree`)
    expect(warm200.status).toBe(200)
    expect(warm200.headers.get("etag")).toBe(firstEtag)
    expect(await warm200.json()).toEqual(firstBody)
    expect(mockedStat).not.toHaveBeenCalled()
    expect(mockedReaddir).not.toHaveBeenCalled()
    expect(listKindsSpy).not.toHaveBeenCalled()

    // External FS addition inside the default 5s TTL is skipped on unforced check,
    // then detected immediately via ?refresh=1 and rescans only the dirty dir.
    await new Promise((r) => setTimeout(r, 25))
    const externalRel = "notes/external-tree-add.md"
    const externalAbs = path.join(tmpVault, "notes", "external-tree-add.md")
    writeFileSync(externalAbs, "# External Note\n")

    mockedStat.mockClear()
    mockedReaddir.mockClear()
    listKindsSpy.mockClear()
    const cachedWithinTtl = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": firstEtag! },
    })
    expect(cachedWithinTtl.status).toBe(304)
    expect(cachedWithinTtl.headers.get("etag")).toBe(firstEtag)
    expect(mockedStat).not.toHaveBeenCalled()
    expect(mockedReaddir).not.toHaveBeenCalled()
    expect(listKindsSpy).not.toHaveBeenCalled()

    mockedReaddir.mockClear()
    const afterAdd = await fetch(`${baseUrl}/api/vault/tree?refresh=1`, {
      headers: { "If-None-Match": firstEtag! },
    })
    expect(afterAdd.status).toBe(200)
    const addEtag = afterAdd.headers.get("etag")
    expect(addEtag).toBeTruthy()
    expect(addEtag).not.toBe(firstEtag)
    const addBody = (await afterAdd.json()) as {
      tree: Array<{ path: string; children?: Array<{ path: string }> }>
    }
    const notesFolderAfterAdd = addBody.tree.find((n) => n.path === "notes")
    expect(notesFolderAfterAdd?.children?.some((c) => c.path === externalRel)).toBe(true)
    const scannedPaths = mockedReaddir.mock.calls.map((c) => String(c[0]))
    expect(scannedPaths.some((p) => p.endsWith(`${path.sep}notes`))).toBe(true)
    expect(scannedPaths.some((p) => p.endsWith(`${path.sep}chapters`))).toBe(false)

    // External FS removal inside TTL is detected immediately via ?refresh=1 with a new ETag.
    await new Promise((r) => setTimeout(r, 25))
    rmSync(externalAbs)

    const afterRemove = await fetch(`${baseUrl}/api/vault/tree?refresh=1`, {
      headers: { "If-None-Match": addEtag! },
    })
    expect(afterRemove.status).toBe(200)
    const removeEtag = afterRemove.headers.get("etag")
    expect(removeEtag).toBeTruthy()
    expect(removeEtag).not.toBe(addEtag)
    const removeBody = (await afterRemove.json()) as {
      tree: Array<{ path: string; children?: Array<{ path: string }> }>
    }
    const notesFolderAfterRemove = removeBody.tree.find((n) => n.path === "notes")
    expect(notesFolderAfterRemove?.children?.some((c) => c.path === externalRel)).toBe(false)

    // Concurrent calls coalesce and return identical sorted trees and ETags.
    await new Promise((r) => setTimeout(r, 25))
    writeFileSync(path.join(tmpVault, "notes", "coalesce.md"), "# Coalesce\n")
    const [c1, c2, c3] = await Promise.all([
      buildVaultTreeWithMetaAsync(tmpVault, instance.db, { statTtlMs: 0 }),
      buildVaultTreeWithMetaAsync(tmpVault, instance.db, { statTtlMs: 0 }),
      buildVaultTreeWithMetaAsync(tmpVault, instance.db, { statTtlMs: 0 }),
    ])
    expect(c1.etag).toBe(c2.etag)
    expect(c2.etag).toBe(c3.etag)
    expect(c1.tree).toEqual(c2.tree)
    expect(c2.tree).toEqual(c3.tree)
    expect(
      c1.tree
        .find((n) => n.path === "notes")
        ?.children?.some((c) => c.path === "notes/coalesce.md")
    ).toBe(true)

    // Strict per-request stat mode (vaultTreeStatTtlMs: 0) detects external FS add & remove without ?refresh=1.
    const zeroTtl = await boot({ vaultTreeStatTtlMs: 0 })
    const zeroInitial = await fetch(`${zeroTtl.baseUrl}/api/vault/tree`)
    expect(zeroInitial.status).toBe(200)
    const zeroEtag = zeroInitial.headers.get("etag")!

    await new Promise((r) => setTimeout(r, 25))
    const zeroExtAbs = path.join(zeroTtl.tmpVault, "notes", "zero-ttl-ext.md")
    writeFileSync(zeroExtAbs, "# Zero TTL External\n")

    const zeroAfterAdd = await fetch(`${zeroTtl.baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": zeroEtag },
    })
    expect(zeroAfterAdd.status).toBe(200)
    const zeroAddEtag = zeroAfterAdd.headers.get("etag")!
    expect(zeroAddEtag).not.toBe(zeroEtag)

    await new Promise((r) => setTimeout(r, 25))
    rmSync(zeroExtAbs)

    const zeroAfterRemove = await fetch(`${zeroTtl.baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": zeroAddEtag },
    })
    expect(zeroAfterRemove.status).toBe(200)
    expect(zeroAfterRemove.headers.get("etag")).not.toBe(zeroAddEtag)
  })

  test("preserves vault tree cache and ETag on content-only edits while invalidating on docKind, creation, deletion, and unchanged rescans", async () => {
    const { baseUrl, instance, tmpVault } = await boot()
    const listKindsSpy = vi.spyOn(instance.db, "listDocumentKinds")
    const listSearchMetaSpy = vi.spyOn(instance.db, "listSearchIndexMeta")
    const mockedReaddir = vi.mocked(readdir)
    const mockedStat = vi.mocked(stat)

    type TreeNode = {
      name: string
      path: string
      kind: "folder" | "doc" | "asset"
      docKind?: "script" | "note"
      children?: TreeNode[]
    }
    const findNode = (nodes: TreeNode[], targetPath: string): TreeNode | undefined => {
      for (const node of nodes) {
        if (node.path === targetPath) return node
        if (node.children) {
          const found = findNode(node.children, targetPath)
          if (found) return found
        }
      }
      return undefined
    }

    const initialRes = await fetch(`${baseUrl}/api/vault/tree`)
    expect(initialRes.status).toBe(200)
    const initialEtag = initialRes.headers.get("etag")
    expect(initialEtag).toMatch(/^W\/"[0-9a-f]+-[0-9a-f]{16}"$/)
    const initialBody = (await initialRes.json()) as { tree: TreeNode[] }
    expect(findNode(initialBody.tree, "notes/welcome.md")?.docKind).toBe("note")

    // 1. Content-only PUT edit returns 304 with same ETag and zero stat / DB table scans / readdir calls.
    const editRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/welcome.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "# Havoc Workspace Guide\n\nUpdated body text only.\n",
          author: "Tester",
        }),
      }
    )
    expect(editRes.status).toBe(200)

    mockedStat.mockClear()
    mockedReaddir.mockClear()
    listKindsSpy.mockClear()
    listSearchMetaSpy.mockClear()
    const afterContentEdit = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": initialEtag! },
    })
    expect(afterContentEdit.status).toBe(304)
    expect(afterContentEdit.headers.get("etag")).toBe(initialEtag)
    expect(await afterContentEdit.text()).toBe("")
    expect(mockedStat).not.toHaveBeenCalled()
    expect(mockedReaddir).not.toHaveBeenCalled()
    expect(listKindsSpy).not.toHaveBeenCalled()
    expect(listSearchMetaSpy).not.toHaveBeenCalled()

    // A second content-only edit also hits the fast path after lastWriteGen advanced.
    const editRes2 = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/welcome.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "# Havoc Workspace Guide\n\nSecond content-only body edit.\n",
          author: "Tester",
        }),
      }
    )
    expect(editRes2.status).toBe(200)

    mockedStat.mockClear()
    mockedReaddir.mockClear()
    listKindsSpy.mockClear()
    listSearchMetaSpy.mockClear()
    const afterSecondContentEdit = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": initialEtag! },
    })
    expect(afterSecondContentEdit.status).toBe(304)
    expect(afterSecondContentEdit.headers.get("etag")).toBe(initialEtag)
    expect(mockedStat).not.toHaveBeenCalled()
    expect(mockedReaddir).not.toHaveBeenCalled()
    expect(listKindsSpy).not.toHaveBeenCalled()
    expect(listSearchMetaSpy).not.toHaveBeenCalled()

    // 2. Frontmatter docKind flip (note -> script -> note) returns 200 with a new ETag and updated docKind.
    const toScriptRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/welcome.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: [
            "---",
            "chapter: ch99",
            "src: ja",
            "tgt: vi",
            "tags:",
            "  - comic-tl",
            "---",
            "",
            "## Page 01",
            "",
          ].join("\n"),
          author: "Tester",
        }),
      }
    )
    expect(toScriptRes.status).toBe(200)

    const afterScriptFlip = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": initialEtag! },
    })
    expect(afterScriptFlip.status).toBe(200)
    const scriptEtag = afterScriptFlip.headers.get("etag")
    expect(scriptEtag).toMatch(/^W\/"[0-9a-f]+-[0-9a-f]{16}"$/)
    expect(scriptEtag).not.toBe(initialEtag)
    const scriptBody = (await afterScriptFlip.json()) as { tree: TreeNode[] }
    expect(findNode(scriptBody.tree, "notes/welcome.md")?.docKind).toBe("script")

    const toNoteRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/welcome.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "# Havoc Workspace Guide\n\nConverted back to a plain note.\n",
          author: "Tester",
        }),
      }
    )
    expect(toNoteRes.status).toBe(200)

    const afterNoteFlip = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": scriptEtag! },
    })
    expect(afterNoteFlip.status).toBe(200)
    const noteAgainEtag = afterNoteFlip.headers.get("etag")
    expect(noteAgainEtag).toMatch(/^W\/"[0-9a-f]+-[0-9a-f]{16}"$/)
    expect(noteAgainEtag).not.toBe(scriptEtag)
    const noteAgainBody = (await afterNoteFlip.json()) as { tree: TreeNode[] }
    expect(findNode(noteAgainBody.tree, "notes/welcome.md")?.docKind).toBe("note")

    // 3. New file creation and deletion via API return 200 with a new ETag immediately inside TTL.
    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "notes/etag-lifecycle.md",
        content: "# Created\n",
        author: "Tester",
      }),
    })
    expect(createRes.status).toBe(201)

    const afterCreate = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": noteAgainEtag! },
    })
    expect(afterCreate.status).toBe(200)
    const createdEtag = afterCreate.headers.get("etag")
    expect(createdEtag).toMatch(/^W\/"[0-9a-f]+-[0-9a-f]{16}"$/)
    expect(createdEtag).not.toBe(noteAgainEtag)
    const createdBody = (await afterCreate.json()) as { tree: TreeNode[] }
    expect(findNode(createdBody.tree, "notes/etag-lifecycle.md")?.docKind).toBe("note")

    const deleteRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/etag-lifecycle.md")}`,
      { method: "DELETE" }
    )
    expect(deleteRes.status).toBe(200)

    const afterDelete = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": createdEtag! },
    })
    expect(afterDelete.status).toBe(200)
    const deletedEtag = afterDelete.headers.get("etag")
    expect(deletedEtag).toMatch(/^W\/"[0-9a-f]+-[0-9a-f]{16}"$/)
    expect(deletedEtag).not.toBe(createdEtag)
    const deletedBody = (await afterDelete.json()) as { tree: TreeNode[] }
    expect(findNode(deletedBody.tree, "notes/etag-lifecycle.md")).toBeUndefined()

    // 4a. External directory mtimeMs touch inside TTL skips stat on unforced check,
    // and rescans via ?refresh=1 yet preserves ETag (304) when the tree is unchanged.
    const notesDir = path.join(tmpVault, "notes")
    const dirStatBefore = statSync(notesDir)
    const bumpedTime = new Date(dirStatBefore.mtimeMs + 5000)
    utimesSync(notesDir, bumpedTime, bumpedTime)

    mockedStat.mockClear()
    mockedReaddir.mockClear()
    const afterTouchWithinTtl = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": deletedEtag! },
    })
    expect(afterTouchWithinTtl.status).toBe(304)
    expect(afterTouchWithinTtl.headers.get("etag")).toBe(deletedEtag)
    expect(mockedStat).not.toHaveBeenCalled()
    expect(mockedReaddir).not.toHaveBeenCalled()

    mockedStat.mockClear()
    mockedReaddir.mockClear()
    const afterTouchRefresh = await fetch(`${baseUrl}/api/vault/tree?refresh=1`, {
      headers: { "If-None-Match": deletedEtag! },
    })
    expect(afterTouchRefresh.status).toBe(304)
    expect(afterTouchRefresh.headers.get("etag")).toBe(deletedEtag)
    expect(mockedStat).toHaveBeenCalled()
    expect(
      mockedReaddir.mock.calls.some((call) => String(call[0]).endsWith(`${path.sep}notes`))
    ).toBe(true)

    // 4b. Write-log overflow (>128 content-only writes) falls back to rescan yet preserves ETag (304).
    for (let i = 0; i < 130; i++) {
      await writeVaultDocumentAsync(
        tmpVault,
        instance.db,
        "notes/welcome.md",
        `# Overflow Write ${i}\n`
      )
    }

    mockedReaddir.mockClear()
    const afterOverflow = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": deletedEtag! },
    })
    expect(afterOverflow.status).toBe(304)
    expect(afterOverflow.headers.get("etag")).toBe(deletedEtag)
    expect(mockedReaddir).toHaveBeenCalled()

    // External file creation before a PUT edit (prevKind === undefined) still invalidates and appears in the tree.
    writeFileSync(path.join(tmpVault, "notes", "ext-before-put.md"), "# External Seed\n")
    const putExternalRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/ext-before-put.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "# External Seed Edited via PUT\n",
          author: "Tester",
        }),
      }
    )
    expect(putExternalRes.status).toBe(200)

    const afterExternalPut = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": deletedEtag! },
    })
    expect(afterExternalPut.status).toBe(200)
    const externalPutEtag = afterExternalPut.headers.get("etag")
    expect(externalPutEtag).not.toBe(deletedEtag)
    const externalPutBody = (await afterExternalPut.json()) as { tree: TreeNode[] }
    expect(findNode(externalPutBody.tree, "notes/ext-before-put.md")?.docKind).toBe("note")
  })

  test("parses HAVOC_VAULT_TREE_STAT_TTL_MS and detects external additions/removals on TTL expiry and ?refresh=1 without extending lastStatAt on clean fast-path hits", async () => {
    const prevEnv = process.env.HAVOC_VAULT_TREE_STAT_TTL_MS
    try {
      delete process.env.HAVOC_VAULT_TREE_STAT_TTL_MS
      expect(loadConfig().vaultTreeStatTtlMs).toBe(DEFAULT_VAULT_TREE_STAT_TTL_MS)
      expect(loadConfig().vaultTreeStatTtlMs).toBe(5_000)

      process.env.HAVOC_VAULT_TREE_STAT_TTL_MS = "0"
      expect(loadConfig().vaultTreeStatTtlMs).toBe(0)

      process.env.HAVOC_VAULT_TREE_STAT_TTL_MS = " 250 "
      expect(loadConfig().vaultTreeStatTtlMs).toBe(250)

      for (const invalid of ["", "   ", "-1", "abc", "12.5", "50ms"]) {
        process.env.HAVOC_VAULT_TREE_STAT_TTL_MS = invalid
        expect(loadConfig().vaultTreeStatTtlMs).toBe(DEFAULT_VAULT_TREE_STAT_TTL_MS)
      }

      process.env.HAVOC_VAULT_TREE_STAT_TTL_MS = "9999"
      expect(loadConfig({ vaultTreeStatTtlMs: 0 }).vaultTreeStatTtlMs).toBe(0)
      expect(loadConfig({ vaultTreeStatTtlMs: 120 }).vaultTreeStatTtlMs).toBe(120)
    } finally {
      if (prevEnv === undefined) {
        delete process.env.HAVOC_VAULT_TREE_STAT_TTL_MS
      } else {
        process.env.HAVOC_VAULT_TREE_STAT_TTL_MS = prevEnv
      }
    }

    const ttlMs = 90
    const { baseUrl, instance, tmpVault } = await boot({
      vaultTreeStatTtlMs: ttlMs,
    })
    const listKindsSpy = vi.spyOn(instance.db, "listDocumentKinds")
    const mockedStat = vi.mocked(stat)
    const mockedReaddir = vi.mocked(readdir)

    const initialRes = await fetch(`${baseUrl}/api/vault/tree`)
    expect(initialRes.status).toBe(200)
    const initialEtag = initialRes.headers.get("etag")!

    // External addition immediately after warm build:
    // intermediate clean check at ~35ms must skip stat AND must NOT overwrite lastStatAt.
    const notesDir = path.join(tmpVault, "notes")
    const addedAbs = path.join(notesDir, "ttl-expire-add.md")
    writeFileSync(addedAbs, "# Added externally\n")
    const bumpedAdd = new Date(Date.now() + 2000)
    utimesSync(notesDir, bumpedAdd, bumpedAdd)

    await new Promise((r) => setTimeout(r, 35))
    mockedStat.mockClear()
    mockedReaddir.mockClear()
    listKindsSpy.mockClear()
    const midWindow = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": initialEtag },
    })
    expect(midWindow.status).toBe(304)
    expect(midWindow.headers.get("etag")).toBe(initialEtag)
    expect(mockedStat).not.toHaveBeenCalled()
    expect(mockedReaddir).not.toHaveBeenCalled()
    expect(listKindsSpy).not.toHaveBeenCalled()

    // Wait past the original 90ms TTL (~35ms + 70ms = ~105ms > 90ms, while < 90ms after midWindow).
    // If midWindow had mistakenly overwritten lastStatAt, this would still return 304.
    await new Promise((r) => setTimeout(r, 70))
    const afterTtlAdd = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": initialEtag },
    })
    expect(afterTtlAdd.status).toBe(200)
    const addedEtag = afterTtlAdd.headers.get("etag")!
    expect(addedEtag).not.toBe(initialEtag)
    const addedBody = (await afterTtlAdd.json()) as {
      tree: Array<{ path: string; children?: Array<{ path: string }> }>
    }
    expect(
      addedBody.tree
        .find((n) => n.path === "notes")
        ?.children?.some((c) => c.path === "notes/ttl-expire-add.md")
    ).toBe(true)

    // External removal detected automatically once TTL expires.
    rmSync(addedAbs)
    const bumpedRemove = new Date(Date.now() + 4000)
    utimesSync(notesDir, bumpedRemove, bumpedRemove)
    await new Promise((r) => setTimeout(r, ttlMs + 25))
    const afterTtlRemove = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": addedEtag },
    })
    expect(afterTtlRemove.status).toBe(200)
    const removedEtag = afterTtlRemove.headers.get("etag")!
    expect(removedEtag).not.toBe(addedEtag)
    const removedBody = (await afterTtlRemove.json()) as {
      tree: Array<{ path: string; children?: Array<{ path: string }> }>
    }
    expect(
      removedBody.tree
        .find((n) => n.path === "notes")
        ?.children?.some((c) => c.path === "notes/ttl-expire-add.md")
    ).toBe(false)

    // External add & remove inside a long TTL are both detected immediately via ?refresh=1 / ?refresh=true.
    const longTtl = await boot({ vaultTreeStatTtlMs: 60_000 })
    const longInit = await fetch(`${longTtl.baseUrl}/api/vault/tree`)
    expect(longInit.status).toBe(200)
    const longEtag = longInit.headers.get("etag")!
    const longNotesDir = path.join(longTtl.tmpVault, "notes")
    const forcedAbs = path.join(longNotesDir, "forced-refresh.md")
    writeFileSync(forcedAbs, "# Forced Refresh\n")
    const bumpedForcedAdd = new Date(Date.now() + 6000)
    utimesSync(longNotesDir, bumpedForcedAdd, bumpedForcedAdd)

    const forcedAddRes = await fetch(
      `${longTtl.baseUrl}/api/vault/tree?refresh=1`,
      { headers: { "If-None-Match": longEtag } }
    )
    expect(forcedAddRes.status).toBe(200)
    const forcedAddEtag = forcedAddRes.headers.get("etag")!
    expect(forcedAddEtag).not.toBe(longEtag)

    rmSync(forcedAbs)
    const bumpedForcedRm = new Date(Date.now() + 8000)
    utimesSync(longNotesDir, bumpedForcedRm, bumpedForcedRm)

    const forcedRmRes = await fetch(
      `${longTtl.baseUrl}/api/vault/tree?refresh=true`,
      { headers: { "If-None-Match": forcedAddEtag } }
    )
    expect(forcedRmRes.status).toBe(200)
    expect(forcedRmRes.headers.get("etag")).not.toBe(forcedAddEtag)
  })

  test("invalidates vault tree immediately inside a long stat TTL on create, delete, asset upload, and docKind change while running zero stat/readdir/listDocumentKinds on warm and content-only 304s", async () => {
    const { baseUrl, instance } = await boot({ vaultTreeStatTtlMs: 60_000 })
    const listKindsSpy = vi.spyOn(instance.db, "listDocumentKinds")
    const mockedStat = vi.mocked(stat)
    const mockedReaddir = vi.mocked(readdir)

    type TreeNode = {
      path: string
      kind: "folder" | "doc" | "asset"
      docKind?: "script" | "note"
      children?: TreeNode[]
    }
    const findNode = (nodes: TreeNode[], targetPath: string): TreeNode | undefined => {
      for (const node of nodes) {
        if (node.path === targetPath) return node
        if (node.children) {
          const found = findNode(node.children, targetPath)
          if (found) return found
        }
      }
      return undefined
    }

    const warmRes = await fetch(`${baseUrl}/api/vault/tree`)
    expect(warmRes.status).toBe(200)
    let currentEtag = warmRes.headers.get("etag")!

    // 1. Warm 304 inside 60s TTL -> 0 stat, 0 readdir, 0 listDocumentKinds.
    mockedStat.mockClear()
    mockedReaddir.mockClear()
    listKindsSpy.mockClear()
    const warm304 = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": currentEtag },
    })
    expect(warm304.status).toBe(304)
    expect(warm304.headers.get("etag")).toBe(currentEtag)
    expect(warm304.headers.get("cache-control")).toBe("no-cache")
    expect(mockedStat).not.toHaveBeenCalled()
    expect(mockedReaddir).not.toHaveBeenCalled()
    expect(listKindsSpy).not.toHaveBeenCalled()

    // 2. Content-only PUT inside 60s TTL -> 304 with 0 stat, 0 readdir, 0 listDocumentKinds.
    const putSameKind = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/welcome.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "# Welcome\n\nContent-only edit inside 60s TTL.\n",
          author: "Tester",
        }),
      }
    )
    expect(putSameKind.status).toBe(200)

    mockedStat.mockClear()
    mockedReaddir.mockClear()
    listKindsSpy.mockClear()
    const afterPut304 = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": currentEtag },
    })
    expect(afterPut304.status).toBe(304)
    expect(afterPut304.headers.get("etag")).toBe(currentEtag)
    expect(mockedStat).not.toHaveBeenCalled()
    expect(mockedReaddir).not.toHaveBeenCalled()
    expect(listKindsSpy).not.toHaveBeenCalled()

    // 3a. In-process document create invalidates immediately inside 60s TTL.
    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "notes/ttl-created.md",
        content: "# Created Inside TTL\n",
        author: "Tester",
      }),
    })
    expect(createRes.status).toBe(201)

    const afterCreate = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": currentEtag },
    })
    expect(afterCreate.status).toBe(200)
    const createEtag = afterCreate.headers.get("etag")!
    expect(createEtag).not.toBe(currentEtag)
    const createBody = (await afterCreate.json()) as { tree: TreeNode[] }
    expect(findNode(createBody.tree, "notes/ttl-created.md")?.docKind).toBe("note")
    currentEtag = createEtag

    // 3b. In-process docKind change invalidates immediately inside 60s TTL.
    const kindChangeRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/ttl-created.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: [
            "---",
            "chapter: ch77",
            "src: ja",
            "tgt: en",
            "tags:",
            "  - comic-tl",
            "---",
            "",
            "## Page 01",
            "",
          ].join("\n"),
          author: "Tester",
        }),
      }
    )
    expect(kindChangeRes.status).toBe(200)

    const afterKindChange = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": currentEtag },
    })
    expect(afterKindChange.status).toBe(200)
    const kindEtag = afterKindChange.headers.get("etag")!
    expect(kindEtag).not.toBe(currentEtag)
    const kindBody = (await afterKindChange.json()) as { tree: TreeNode[] }
    expect(findNode(kindBody.tree, "notes/ttl-created.md")?.docKind).toBe("script")
    currentEtag = kindEtag

    // 3c. In-process asset upload invalidates immediately inside 60s TTL.
    const form = new FormData()
    form.append(
      "file",
      new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "ttl-asset.png", {
        type: "image/png",
      })
    )
    const uploadRes = await fetch(`${baseUrl}/api/assets`, {
      method: "POST",
      body: form,
    })
    expect(uploadRes.status).toBe(201)

    const afterUpload = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": currentEtag },
    })
    expect(afterUpload.status).toBe(200)
    const uploadEtag = afterUpload.headers.get("etag")!
    expect(uploadEtag).not.toBe(currentEtag)
    const uploadBody = (await afterUpload.json()) as { tree: TreeNode[] }
    expect(findNode(uploadBody.tree, "assets/ttl-asset.png")?.kind).toBe("asset")
    currentEtag = uploadEtag

    // 3d. In-process document delete invalidates immediately inside 60s TTL.
    const deleteRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/ttl-created.md")}`,
      { method: "DELETE" }
    )
    expect(deleteRes.status).toBe(200)

    const afterDelete = await fetch(`${baseUrl}/api/vault/tree`, {
      headers: { "If-None-Match": currentEtag },
    })
    expect(afterDelete.status).toBe(200)
    const deleteEtag = afterDelete.headers.get("etag")!
    expect(deleteEtag).not.toBe(currentEtag)
    const deleteBody = (await afterDelete.json()) as { tree: TreeNode[] }
    expect(findNode(deleteBody.tree, "notes/ttl-created.md")).toBeUndefined()
  })

  test("never coalesces a forceStat (?refresh=1) request onto an unforced in-flight vault tree refresh", async () => {
    const { baseUrl, tmpVault } = await boot({ vaultTreeStatTtlMs: 60_000 })
    const mockedReaddir = vi.mocked(readdir)
    const originalReaddirImpl = mockedReaddir.getMockImplementation()!

    // Warm the cache so lastStatAt is fresh inside the 60s TTL.
    const warmRes = await fetch(`${baseUrl}/api/vault/tree`)
    expect(warmRes.status).toBe(200)
    const warmEtag = warmRes.headers.get("etag")!

    // Create an in-process file in `notes/` so the next unforced GET /api/vault/tree
    // enters refreshVaultTreeCacheAsync with forceStat=false and scans ONLY `notes/`.
    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "notes/in-flight-trigger.md",
        content: "# Trigger\n",
        author: "Tester",
      }),
    })
    expect(createRes.status).toBe(201)

    let markUnforcedInFlight!: () => void
    const unforcedInFlight = new Promise<void>((resolve) => {
      markUnforcedInFlight = resolve
    })
    let releaseUnforced!: () => void
    const unforcedGate = new Promise<void>((resolve) => {
      releaseUnforced = resolve
    })
    let intercepted = false

    mockedReaddir.mockImplementation((async (...args: Parameters<typeof readdir>) => {
      const target = String(args[0])
      if (!intercepted && target.endsWith(`${path.sep}notes`)) {
        intercepted = true
        markUnforcedInFlight()
        await unforcedGate
      }
      return originalReaddirImpl(...args)
    }) as typeof readdir)

    try {
      // Start unforced request (forceStat=false) and wait until it is paused mid-refresh.
      const unforcedPromise = fetch(`${baseUrl}/api/vault/tree`, {
        headers: { "If-None-Match": warmEtag },
      })
      await withTimeout(unforcedInFlight, 3000)

      // While unforced refresh is in flight, add an external file in `chapters/`
      // (a directory the unforced refresh is NOT stat-sweeping).
      const chaptersDir = path.join(tmpVault, "chapters")
      writeFileSync(
        path.join(chaptersDir, "external-during-unforced.md"),
        "# External During Unforced\n"
      )
      const bumpedChapters = new Date(Date.now() + 5000)
      utimesSync(chaptersDir, bumpedChapters, bumpedChapters)

      // Issue a forced ?refresh=1 request while the unforced refresh is still in flight.
      const forcedPromise = fetch(`${baseUrl}/api/vault/tree?refresh=1`, {
        headers: { "If-None-Match": warmEtag },
      })
      // Give the forced request time to enter buildVaultTreeWithMetaAsync and observe cache.inFlight.
      await new Promise((r) => setTimeout(r, 25))

      releaseUnforced()

      const [unforcedRes, forcedRes] = await Promise.all([
        unforcedPromise,
        forcedPromise,
      ])

      expect(unforcedRes.status).toBe(200)
      expect(forcedRes.status).toBe(200)

      const unforcedEtag = unforcedRes.headers.get("etag")!
      const forcedEtag = forcedRes.headers.get("etag")!
      const unforcedBody = (await unforcedRes.json()) as {
        tree: Array<{ path: string; children?: Array<{ path: string }> }>
      }
      const forcedBody = (await forcedRes.json()) as {
        tree: Array<{ path: string; children?: Array<{ path: string }> }>
      }

      // Unforced refresh only scanned dirty `notes/` and did NOT see the external file in `chapters/`.
      expect(
        unforcedBody.tree
          .find((n) => n.path === "notes")
          ?.children?.some((c) => c.path === "notes/in-flight-trigger.md")
      ).toBe(true)
      expect(
        unforcedBody.tree
          .find((n) => n.path === "chapters")
          ?.children?.some((c) => c.path === "chapters/external-during-unforced.md")
      ).toBe(false)

      // Forced ?refresh=1 did NOT coalesce onto the unforced result: it ran a full stat sweep
      // after the unforced refresh finished and returned the external file with a newer ETag.
      expect(forcedEtag).not.toBe(unforcedEtag)
      expect(
        forcedBody.tree
          .find((n) => n.path === "notes")
          ?.children?.some((c) => c.path === "notes/in-flight-trigger.md")
      ).toBe(true)
      expect(
        forcedBody.tree
          .find((n) => n.path === "chapters")
          ?.children?.some((c) => c.path === "chapters/external-during-unforced.md")
      ).toBe(true)
    } finally {
      releaseUnforced()
      mockedReaddir.mockImplementation(originalReaddirImpl)
    }
  })

  test("document endpoints include accurate revisionCount for lazy SCM badge loading", async () => {
    const { baseUrl } = await boot()
    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "chapters/rev-count.md",
        content: "# Initial\n",
        author: "Tester",
        snapshotMessage: "Init",
      }),
    })
    expect(createRes.status).toBe(201)
    const created = (await createRes.json()) as { revisionCount?: number }
    expect(created.revisionCount).toBe(1)

    const getRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("chapters/rev-count.md")}`
    )
    expect(getRes.status).toBe(200)
    const loaded = (await getRes.json()) as { revisionCount?: number }
    expect(loaded.revisionCount).toBe(1)

    const saveRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("chapters/rev-count.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "# Updated\n",
          author: "Tester",
          snapshotMessage: "Second snapshot",
        }),
      }
    )
    expect(saveRes.status).toBe(200)
    const saved = (await saveRes.json()) as { revisionCount?: number }
    expect(saved.revisionCount).toBe(2)

    const revListRes = await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent("chapters/rev-count.md")}`
    )
    const revList = (await revListRes.json()) as {
      revisions: Array<{ id: number }>
    }
    expect(revList.revisions).toHaveLength(2)

    const restoreRes = await fetch(
      `${baseUrl}/api/documents/revisions/${revList.revisions[1].id}/restore`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: "chapters/rev-count.md",
          author: "Tester",
        }),
      }
    )
    expect(restoreRes.status).toBe(200)
    const restored = (await restoreRes.json()) as { revisionCount?: number }
    expect(restored.revisionCount).toBe(3)
  })

  test("runs chunked async SQL short searches for ASCII, CJK, and Unicode and cancels cleanly on AbortSignal", async () => {
    const tmpVault = tempDir("havoc-chunked-search-")
    mkdirSync(path.join(tmpVault, "chapters"), { recursive: true })
    const db = new HavocDatabase(tmpVault)
    cleanups.push(async () => db.close())

    const entries: Array<{ path: string; mtimeMs: number; content: string }> = []
    for (let i = 0; i < 90; i++) {
      const idx = String(i).padStart(3, "0")
      let content = `Line filler ${idx}\n`
      if (i === 5) content += "Scene P1 opening\n"
      if (i === 40) content += "Scene p1 lowercase\n"
      if (i === 55) content += "ケイ「こちょこちょ」\n"
      if (i === 72) content += "Vietnamese Ế uppercase accent\n"
      if (i === 85) content += "Late P1 marker\n"
      entries.push({ path: `chapters/doc-${idx}.md`, mtimeMs: 1000 + i, content })
      writeFileSync(path.join(tmpVault, `chapters/doc-${idx}.md`), content)
    }
    db.upsertSearchContentsBatch(entries)
    db.flushSearchIndex()

    // Case-insensitive 2-char ASCII short search via async SQL filtering.
    const ciMatches = await searchVaultDocumentsAsync(tmpVault, db, "p1", {
      caseSensitive: false,
      scanChunkSize: 10,
    })
    expect(ciMatches.map((r) => r.path)).toEqual([
      "chapters/doc-005.md",
      "chapters/doc-040.md",
      "chapters/doc-085.md",
    ])

    // Case-sensitive 2-char ASCII short search.
    const csMatches = await searchVaultDocumentsAsync(tmpVault, db, "P1", {
      caseSensitive: true,
      scanChunkSize: 10,
    })
    expect(csMatches.map((r) => r.path)).toEqual([
      "chapters/doc-005.md",
      "chapters/doc-085.md",
    ])

    // 2-char Japanese katakana short search.
    const cjkMatches = await searchVaultDocumentsAsync(tmpVault, db, "ケイ", {
      caseSensitive: false,
      scanChunkSize: 10,
    })
    expect(cjkMatches.map((r) => r.path)).toEqual(["chapters/doc-055.md"])

    // 1-char Unicode accented letter (case-insensitive JS fallback).
    const uniMatches = await searchVaultDocumentsAsync(tmpVault, db, "ế", {
      caseSensitive: false,
      scanChunkSize: 10,
    })
    expect(uniMatches.map((r) => r.path)).toEqual(["chapters/doc-072.md"])

    // Aborting mid-scan stops before reading remaining pages.
    const controller = new AbortController()
    const visited: string[] = []
    const scanResult = await db.forEachSearchCandidateAsync(
      "p1",
      {
        caseSensitive: false,
        signal: controller.signal,
        scanChunkSize: 10,
      },
      (row) => {
        visited.push(row.path)
        controller.abort()
      }
    )
    expect(scanResult.aborted).toBe(true)
    expect(visited).toEqual(["chapters/doc-005.md"])

    // Already-aborted signal returns empty immediately.
    const alreadyAborted = new AbortController()
    alreadyAborted.abort()
    const emptyResults = await searchVaultDocumentsAsync(tmpVault, db, "p1", {
      signal: alreadyAborted.signal,
    })
    expect(emptyResults).toEqual([])
  })

  test("defers Yjs snapshot persistence across autosaves and flushes on quiet period, byte threshold, and teardown", async () => {
    const { instance, port, tmpVault, baseUrl } = await boot({
      yjsSnapshotQuietMs: 250,
      yjsSnapshotMaxAgeMs: 5_000,
      yjsSnapshotMaxBytes: 4096,
    })

    const docPath = "notes/deferred-snapshot.md"
    const absPath = path.join(tmpVault, docPath)
    mkdirSync(path.dirname(absPath), { recursive: true })
    writeFileSync(absPath, "seed\n")

    const client = new Y.Doc()
    cleanups.push(async () => client.destroy())
    const ws = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`,
      client
    )
    await vi.waitFor(() =>
      expect(client.getText("markdown").toString()).toBe("seed\n")
    )
    const room = instance.collab["rooms"].get(docPath)!

    const saveSnapSpy = vi.spyOn(instance.db, "saveYjsSnapshot")
    const appendDeltaSpy = vi.spyOn(instance.db, "appendYjsSnapshotUpdates")
    try {
      // Active autosaves flush incremental Yjs deltas before writing markdown to disk
      // so a hard kill/restart never loads a stale snapshot alongside newer disk text,
      // while full snapshot compaction remains deferred.
      client.getText("markdown").insert(5, "edit-1\n")
      await vi.waitFor(() =>
        expect(room.doc.getText("markdown").toString()).toBe("seed\nedit-1\n")
      )
      await instance.collab["persistRoomAsync"](room)
      expect(readFileSync(absPath, "utf8")).toBe("seed\nedit-1\n")
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)
      expect(appendDeltaSpy).toHaveBeenCalledTimes(1)

      client.getText("markdown").insert(12, "edit-2\n")
      await vi.waitFor(() =>
        expect(room.doc.getText("markdown").toString()).toBe(
          "seed\nedit-1\nedit-2\n"
        )
      )
      await instance.collab["persistRoomAsync"](room)
      expect(readFileSync(absPath, "utf8")).toBe("seed\nedit-1\nedit-2\n")
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)
      expect(appendDeltaSpy).toHaveBeenCalledTimes(2)

      // Waiting past yjsSnapshotQuietMs does not trigger full re-encode compaction.
      await new Promise((r) => setTimeout(r, 150))
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)

      // External REST update into open room also defers delta flush rather than writing synchronously.
      saveSnapSpy.mockClear()
      appendDeltaSpy.mockClear()
      const putRes = await fetch(
        `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: "seed\nedit-1\nedit-2\nrest-edit\n" }),
        }
      )
      expect(putRes.status).toBe(200)
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)
      expect(appendDeltaSpy).toHaveBeenCalledTimes(0)

      // Exceeding yjsSnapshotMaxBytes triggers an immediate incremental delta flush.
      const largeChunk = "B".repeat(4200)
      client
        .getText("markdown")
        .insert(client.getText("markdown").length, largeChunk)
      await vi.waitFor(() => expect(appendDeltaSpy).toHaveBeenCalledTimes(1), {
        timeout: 1500,
        interval: 25,
      })
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)

      // Final edit followed immediately by disconnect compacts exact latest state on teardown.
      saveSnapSpy.mockClear()
      appendDeltaSpy.mockClear()
      client
        .getText("markdown")
        .insert(client.getText("markdown").length, "\nFINAL_MARKER")
      await vi.waitFor(() =>
        expect(room.doc.getText("markdown").toString()).toContain("FINAL_MARKER")
      )
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)
      expect(appendDeltaSpy).toHaveBeenCalledTimes(0)

      ws.close()
      await vi.waitFor(() => {
        expect(instance.collab["rooms"].has(docPath)).toBe(false)
        expect(instance.collab["closingPersists"].has(docPath)).toBe(false)
      })
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)
      expect(instance.collab.collabWorkerCompactionCount).toBe(1)
      expect(instance.db.getYjsSnapshotStats(docPath).deltaCount).toBe(0)
      expect(instance.db.getYjsSnapshotStats(docPath).snapshotCount).toBe(1)

      // Reopening the room reconciles the exact latest text with zero data loss.
      const reopened = new Y.Doc()
      cleanups.push(async () => reopened.destroy())
      const ws2 = await connectYjsClient(
        `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`,
        reopened
      )
      cleanups.push(async () => {
        if (ws2.readyState === WebSocket.OPEN) ws2.close()
      })
      await vi.waitFor(() =>
        expect(reopened.getText("markdown").toString()).toContain("FINAL_MARKER")
      )
      expect(reopened.getText("markdown").toString()).toContain(largeChunk)
    } finally {
      saveSnapSpy.mockRestore()
      appendDeltaSpy.mockRestore()
    }
  })

  test("parallelizes distinct-path vault writes with quota reservations, releases on disk failure, and serializes same-path writes/deletes", async () => {
    const tmpVault = tempDir("havoc-per-path-locks-")
    mkdirSync(path.join(tmpVault, "chapters"), { recursive: true })
    const db = new HavocDatabase(tmpVault)
    cleanups.push(async () => db.close())

    const actualFs = await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises"
    )
    const writeFileMock = vi.mocked(writeFile)

    try {
      // 1. Concurrent writes to distinct paths run disk I/O in parallel while enforcing byte quota.
      let inFlight = 0
      let peakInFlight = 0
      let releaseFirstPair!: () => void
      let bothEntered!: () => void
      const bothEnteredPromise = new Promise<void>((resolve) => {
        bothEntered = resolve
      })
      const firstPairGate = new Promise<void>((resolve) => {
        releaseFirstPair = resolve
      })

      writeFileMock.mockImplementation(async (filePath, data, options) => {
        const p = String(filePath)
        if (p.endsWith("parallel-a.md") || p.endsWith("parallel-b.md")) {
          inFlight++
          peakInFlight = Math.max(peakInFlight, inFlight)
          if (inFlight === 2) bothEntered()
          try {
            await firstPairGate
            return await actualFs.writeFile(filePath, data, options)
          } finally {
            inFlight--
          }
        }
        return await actualFs.writeFile(filePath, data, options)
      })

      const limits = {
        maxVaultDocuments: 10,
        maxVaultAssets: 10,
        maxVaultTotalBytes: 250,
      }
      const payload100 = "x".repeat(100)

      const writeA = writeVaultDocumentWithQuotaAsync(
        tmpVault,
        db,
        "chapters/parallel-a.md",
        payload100,
        limits
      )
      const writeB = writeVaultDocumentWithQuotaAsync(
        tmpVault,
        db,
        "chapters/parallel-b.md",
        payload100,
        limits
      )

      // Both distinct-path writes enter writeFile concurrently!
      await withTimeout(bothEnteredPromise, 2000)
      expect(peakInFlight).toBe(2)

      // While both 100-byte writes are reserved (200/250), a 3rd 100-byte write is rejected immediately.
      const statsMidFlight = getVaultQuotaReservationStats(tmpVault)
      expect(statsMidFlight.reservedDocs).toBe(2)
      expect(statsMidFlight.reservedBytes).toBe(200)
      expect(statsMidFlight.activeWrites).toBe(2)

      await expect(
        writeVaultDocumentWithQuotaAsync(
          tmpVault,
          db,
          "chapters/parallel-c.md",
          payload100,
          limits
        )
      ).rejects.toMatchObject({ status: 507, code: "VAULT_QUOTA_EXCEEDED" })

      releaseFirstPair()
      await Promise.all([writeA, writeB])

      expect(getVaultQuotaReservationStats(tmpVault)).toEqual({
        reservedDocs: 0,
        reservedAssets: 0,
        reservedBytes: 0,
        activeWrites: 0,
      })

      // 2. A failed disk write releases its reservation immediately so a subsequent write succeeds.
      writeFileMock.mockImplementationOnce(async () => {
        throw Object.assign(new Error("Simulated disk write failure"), {
          code: "EIO",
        })
      })
      const tightLimits = {
        maxVaultDocuments: 3,
        maxVaultAssets: 10,
        maxVaultTotalBytes: 250,
      }
      await expect(
        writeVaultDocumentWithQuotaAsync(
          tmpVault,
          db,
          "chapters/fail-then-retry.md",
          "y".repeat(40),
          tightLimits
        )
      ).rejects.toThrow("Simulated disk write failure")

      expect(getVaultQuotaReservationStats(tmpVault)).toEqual({
        reservedDocs: 0,
        reservedAssets: 0,
        reservedBytes: 0,
        activeWrites: 0,
      })

      const retryRes = await writeVaultDocumentWithQuotaAsync(
        tmpVault,
        db,
        "chapters/fail-then-retry.md",
        "y".repeat(40),
        tightLimits
      )
      expect(retryRes.content).toBe("y".repeat(40))

      // 3. Same-path writes and delete stay strictly serialized (no overlapping writeFile or delete).
      let samePathActive = 0
      let samePathPeak = 0
      let samePathEntered!: () => void
      let releaseSamePath!: () => void
      const samePathEnteredPromise = new Promise<void>((resolve) => {
        samePathEntered = resolve
      })
      const samePathGate = new Promise<void>((resolve) => {
        releaseSamePath = resolve
      })
      let gatedOnce = false
      writeFileMock.mockImplementation(async (filePath, data, options) => {
        if (String(filePath).endsWith("same-path.md")) {
          samePathActive++
          samePathPeak = Math.max(samePathPeak, samePathActive)
          if (!gatedOnce) {
            gatedOnce = true
            samePathEntered()
            await samePathGate
          } else {
            await new Promise((r) => setTimeout(r, 15))
          }
          try {
            return await actualFs.writeFile(filePath, data, options)
          } finally {
            samePathActive--
          }
        }
        return await actualFs.writeFile(filePath, data, options)
      })

      const generousLimits = {
        maxVaultDocuments: 20,
        maxVaultAssets: 10,
        maxVaultTotalBytes: 10_000,
      }
      const w1 = writeVaultDocumentWithQuotaAsync(
        tmpVault,
        db,
        "chapters/same-path.md",
        "version-1",
        generousLimits
      )
      await withTimeout(samePathEnteredPromise, 2000)

      let deleteFinished = false
      const del = deleteVaultDocumentLockedAsync(
        tmpVault,
        db,
        "chapters/same-path.md"
      ).then(() => {
        deleteFinished = true
      })
      await new Promise((r) => setTimeout(r, 25))
      expect(deleteFinished).toBe(false)

      releaseSamePath()
      await Promise.all([w1, del])
      expect(samePathPeak).toBe(1)
      expect(deleteFinished).toBe(true)
      expect(existsSync(path.join(tmpVault, "chapters/same-path.md"))).toBe(false)
    } finally {
      writeFileMock.mockImplementation(actualFs.writeFile)
    }
  })

  test("indexes large documents incrementally by 8KB overlapping FTS5 chunks, re-indexes only changed chunks, and migrates legacy FTS5 schema", async () => {
    const tmpVault = tempDir("havoc-chunked-fts-")
    mkdirSync(path.join(tmpVault, ".havoc"), { recursive: true })
    const dbPath = path.join(tmpVault, ".havoc", "havoc.db")

    // 1. Seed a legacy single-row FTS5 table (path UNINDEXED, content) and verify auto-migration.
    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      CREATE TABLE document_search_content (
        path TEXT PRIMARY KEY,
        mtime_ms INTEGER NOT NULL,
        content TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE document_search_fts USING fts5(
        path UNINDEXED,
        content,
        tokenize='trigram'
      );
      INSERT INTO document_search_content (path, mtime_ms, content)
      VALUES ('notes/legacy-migrated.md', 1000, 'LegacyMigrationTokenAlpha');
    `)
    legacy.close()

    const db = new HavocDatabase(tmpVault)
    cleanups.push(async () => db.close())
    db.flushSearchIndex()
    expect(
      db.querySearchIndex("LegacyMigrationTokenAlpha").map((r) => r.path)
    ).toEqual(["notes/legacy-migrated.md"])

    // 2. Build a >24KB document with a unique token straddling the 8KB chunk boundary
    //    and another token inside the 256-char overlap region (appears in two chunks).
    const step = FTS_CHUNK_CHARS - FTS_CHUNK_OVERLAP_CHARS
    const boundaryToken = "BOUNDARY_CROSS_TOKEN_999"
    const overlapToken = "OVERLAP_DEDUP_TOKEN_777"
    const tailToken = "TAIL_SECTION_TOKEN_444"
    const filler = "a".repeat(FTS_CHUNK_CHARS * 3 + 1024)
    const boundaryPos = FTS_CHUNK_CHARS - 10
    const overlapPos = step + 40
    const tailPos = FTS_CHUNK_CHARS * 3 + 100

    const patchString = (base: string, at: number, insert: string): string =>
      base.slice(0, at) + insert + base.slice(at + insert.length)

    let largeDoc = patchString(filler, boundaryPos, boundaryToken)
    largeDoc = patchString(largeDoc, overlapPos, overlapToken)
    largeDoc = patchString(largeDoc, tailPos, tailToken)

    db.upsertSearchContent("chapters/huge.md", 2000, largeDoc)
    db.flushSearchIndex()

    const initialChunkCount = db.countFtsChunks("chapters/huge.md")
    expect(initialChunkCount).toBeGreaterThanOrEqual(4)

    // Boundary-crossing term matches cleanly.
    expect(db.querySearchIndex(boundaryToken).map((r) => r.path)).toEqual([
      "chapters/huge.md",
    ])
    // Overlap term present in two chunks is deduplicated to a single candidate row.
    expect(db.querySearchIndex(overlapToken).map((r) => r.path)).toEqual([
      "chapters/huge.md",
    ])

    // 3. Editing only the tail chunk re-indexes only the changed chunk (not all 4+ chunks).
    const writesBeforeEdit = db.ftsChunkWriteCount
    const editedDoc = patchString(largeDoc, tailPos, "TAIL_SECTION_EDITED_555")
    db.upsertSearchContent("chapters/huge.md", 2001, editedDoc)
    db.flushSearchIndex()

    const writesForTailEdit = db.ftsChunkWriteCount - writesBeforeEdit
    expect(writesForTailEdit).toBe(1)
    expect(
      db.querySearchIndex("TAIL_SECTION_EDITED_555").map((r) => r.path)
    ).toEqual(["chapters/huge.md"])
    expect(db.querySearchIndex(tailToken)).toEqual([])
    expect(db.querySearchIndex(boundaryToken).map((r) => r.path)).toEqual([
      "chapters/huge.md",
    ])

    // 4. Shrinking the document deletes stale trailing chunks.
    const deletesBeforeShrink = db.ftsChunkDeleteCount
    db.upsertSearchContent(
      "chapters/huge.md",
      2002,
      "ShortenedDocTokenOnlyOneChunk"
    )
    db.flushSearchIndex()
    expect(db.countFtsChunks("chapters/huge.md")).toBe(1)
    expect(db.ftsChunkDeleteCount - deletesBeforeShrink).toBe(
      initialChunkCount - 1
    )
    expect(
      db.querySearchIndex("ShortenedDocTokenOnlyOneChunk").map((r) => r.path)
    ).toEqual(["chapters/huge.md"])
    expect(db.querySearchIndex("TAIL_SECTION_EDITED_555")).toEqual([])

    // 5. Deleting the document removes all FTS chunks.
    db.deleteSearchContent("chapters/huge.md")
    expect(db.countFtsChunks("chapters/huge.md")).toBe(0)
    expect(db.querySearchIndex("ShortenedDocTokenOnlyOneChunk")).toEqual([])
  })

  test("enforces vault path depth cap, maxVaultDirectories quota (including concurrent bursts), and prunes empty ancestor dirs on delete", async () => {
    expect(MAX_VAULT_PATH_DEPTH).toBe(12)

    // 1. Path depth > 12 segments returns 400 INVALID_PATH; 12 segments succeeds.
    const deepServer = await boot({
      maxVaultDirectories: 50,
      specDemoDir: path.join(os.tmpdir(), "havoc-nonexistent-spec-dir-depth"),
    })
    const tooDeepPath = `${Array.from({ length: 12 }, (_, i) => `d${i + 1}`).join("/")}/leaf.md` // 13 segments
    const tooDeepRes = await fetch(`${deepServer.baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: tooDeepPath, content: "nope" }),
    })
    expect(tooDeepRes.status).toBe(400)
    expect(await tooDeepRes.json()).toMatchObject({ code: "INVALID_PATH" })
    expect(existsSync(path.join(deepServer.tmpVault, "d1"))).toBe(false)

    const exactDepthPath = `${Array.from({ length: 11 }, (_, i) => `a${i + 1}`).join("/")}/ok.md` // 12 segments
    const exactDepthRes = await fetch(`${deepServer.baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: exactDepthPath, content: "ok" }),
    })
    expect(exactDepthRes.status).toBe(201)

    // 2. Directory quota (3 default dirs: chapters, notes, assets -> maxVaultDirectories = 5 allows 2 new dirs).
    const { baseUrl, tmpVault, instance } = await boot({
      maxVaultDirectories: 5,
      maxVaultDocuments: 50,
      maxVaultAssets: 50,
      specDemoDir: path.join(os.tmpdir(), "havoc-nonexistent-spec-dir-dirs"),
    })

    // Creating chapters/arc1/vol1/ch1.md creates 2 new directories (5/5 total).
    const okNested = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "chapters/arc1/vol1/ch1.md",
        content: "# Ch 1\n",
      }),
    })
    expect(okNested.status).toBe(201)
    expect(directoryExists(path.join(tmpVault, "chapters/arc1/vol1"))).toBe(true)

    // Another doc in the same existing directory creates 0 new directories -> succeeds.
    const okSibling = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "chapters/arc1/vol1/ch2.md",
        content: "# Ch 2\n",
      }),
    })
    expect(okSibling.status).toBe(201)

    // New directory beyond quota returns 507 VAULT_QUOTA_EXCEEDED without creating dir on disk.
    const overDirDoc = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "chapters/arc2/ch3.md",
        content: "# Ch 3\n",
      }),
    })
    expect(overDirDoc.status).toBe(507)
    expect(await overDirDoc.json()).toMatchObject({
      code: "VAULT_QUOTA_EXCEEDED",
    })
    expect(existsSync(path.join(tmpVault, "chapters/arc2"))).toBe(false)

    // Asset write into a new directory beyond quota also rejects 507 without creating dir on disk.
    const tinyPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    await expect(
      writeVaultAssetWithQuotaAsync(tmpVault, "assets/extra/p.png", tinyPng, {
        maxVaultDocuments: 50,
        maxVaultAssets: 50,
        maxVaultDirectories: 5,
        maxVaultTotalBytes: 1024 * 1024,
      })
    ).rejects.toMatchObject({ status: 507, code: "VAULT_QUOTA_EXCEEDED" })
    expect(existsSync(path.join(tmpVault, "assets/extra"))).toBe(false)

    // 3. Delete prunes empty non-default ancestors from disk & /api/vault/tree, preserving defaults & non-empty dirs.
    const warmTreeRes = await fetch(`${baseUrl}/api/vault/tree`)
    expect(warmTreeRes.status).toBe(200)
    const warmTreeJson = (await warmTreeRes.json()) as {
      tree: Array<{ path: string; children?: Array<{ path: string }> }>
    }
    const chaptersNodeBefore = warmTreeJson.tree.find(
      (n) => n.path === "chapters"
    )
    expect(
      chaptersNodeBefore?.children?.some((c) => c.path === "chapters/arc1")
    ).toBe(true)

    // Deleting ch1 leaves ch2 -> chapters/arc1/vol1 stays intact.
    const delFirst = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("chapters/arc1/vol1/ch1.md")}`,
      { method: "DELETE" }
    )
    expect(delFirst.status).toBe(200)
    expect(directoryExists(path.join(tmpVault, "chapters/arc1/vol1"))).toBe(true)

    // Deleting ch2 empties vol1 and arc1 -> both are pruned, while default `chapters` survives.
    const delSecond = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("chapters/arc1/vol1/ch2.md")}`,
      { method: "DELETE" }
    )
    expect(delSecond.status).toBe(200)
    expect(existsSync(path.join(tmpVault, "chapters/arc1/vol1"))).toBe(false)
    expect(existsSync(path.join(tmpVault, "chapters/arc1"))).toBe(false)
    expect(directoryExists(path.join(tmpVault, "chapters"))).toBe(true)
    expect(directoryExists(path.join(tmpVault, "notes"))).toBe(true)
    expect(directoryExists(path.join(tmpVault, "assets"))).toBe(true)

    const treeAfterPruneRes = await fetch(`${baseUrl}/api/vault/tree`)
    expect(treeAfterPruneRes.status).toBe(200)
    const treeAfterPrune = (await treeAfterPruneRes.json()) as {
      tree: Array<{ path: string; children?: Array<{ path: string }> }>
    }
    const chaptersNodeAfter = treeAfterPrune.tree.find(
      (n) => n.path === "chapters"
    )
    expect(
      chaptersNodeAfter?.children?.some((c) => c.path === "chapters/arc1")
    ).toBe(false)

    // Freed directory quota is reusable immediately; non-default top-level folders also prune cleanly.
    const customCreate = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "custom/nested/leaf.md",
        content: "# Custom\n",
      }),
    })
    expect(customCreate.status).toBe(201)
    const customDel = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("custom/nested/leaf.md")}`,
      { method: "DELETE" }
    )
    expect(customDel.status).toBe(200)
    expect(existsSync(path.join(tmpVault, "custom/nested"))).toBe(false)
    expect(existsSync(path.join(tmpVault, "custom"))).toBe(false)
    expect(directoryExists(tmpVault)).toBe(true)

    // Sync deleteVaultDocument also prunes empty non-default ancestors and preserves defaults.
    const syncNestedRel = "notes/sync-outer/sync-inner/doc.md"
    const syncCreate = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: syncNestedRel, content: "# Sync\n" }),
    })
    expect(syncCreate.status).toBe(201)
    deleteVaultDocument(tmpVault, instance.db, syncNestedRel)
    expect(existsSync(path.join(tmpVault, "notes/sync-outer/sync-inner"))).toBe(
      false
    )
    expect(existsSync(path.join(tmpVault, "notes/sync-outer"))).toBe(false)
    expect(directoryExists(path.join(tmpVault, "notes"))).toBe(true)

    // 4. Concurrent burst cannot race past maxVaultDirectories or create rejected directories on disk.
    const burstServer = await boot({
      maxVaultDirectories: 5, // 3 default dirs + 2 available slots
      maxVaultDocuments: 50,
      maxVaultAssets: 50,
      specDemoDir: path.join(os.tmpdir(), "havoc-nonexistent-spec-dir-burst"),
    })
    const burstPaths = Array.from(
      { length: 8 },
      (_, idx) => `chapters/burst-${idx}/doc.md`
    )
    const burstResponses = await Promise.all(
      burstPaths.map((docPath) =>
        fetch(`${burstServer.baseUrl}/api/documents`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: docPath, content: "burst" }),
        })
      )
    )
    const okIndices: number[] = []
    const rejectedIndices: number[] = []
    for (let i = 0; i < burstResponses.length; i++) {
      if (burstResponses[i]!.status === 201) {
        okIndices.push(i)
      } else {
        expect(burstResponses[i]!.status).toBe(507)
        rejectedIndices.push(i)
      }
    }
    expect(okIndices.length).toBe(2)
    expect(rejectedIndices.length).toBe(6)
    for (const idx of okIndices) {
      expect(
        directoryExists(path.join(burstServer.tmpVault, `chapters/burst-${idx}`))
      ).toBe(true)
    }
    for (const idx of rejectedIndices) {
      expect(
        existsSync(path.join(burstServer.tmpVault, `chapters/burst-${idx}`))
      ).toBe(false)
    }
  })

  test("bounds CollabHub roomGenerations to in-flight opens and preserves cancellation for closeRoom", async () => {
    const { baseUrl, instance } = await boot()

    // 1. 2,000 DELETE /api/documents requests for nonexistent paths leave roomGenerations empty.
    const totalDeletes = 2000
    const batchSize = 50
    for (let offset = 0; offset < totalDeletes; offset += batchSize) {
      const batch = Array.from({ length: batchSize }, (_, i) => {
        const docPath = `notes/nonexistent-gen-${offset + i}.md`
        return fetch(
          `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
          { method: "DELETE" }
        )
      })
      const responses = await Promise.all(batch)
      for (const res of responses) {
        expect(res.status).toBe(200)
      }
    }
    expect(instance.collab["roomGenerations"].size).toBe(0)

    // 2. Concurrent closeRoom (both discard: true and discard: false) while loadRoomAsync is
    //    awaiting disk I/O cancels room registration and leaves roomGenerations empty after settling.
    const actualFs = await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises"
    )
    const readFileMock = vi.mocked(readFile)

    const verifyMidLoadCancellation = async (
      docPath: string,
      discard: boolean
    ): Promise<void> => {
      const createRes = await fetch(`${baseUrl}/api/documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: docPath, content: `content for ${docPath}` }),
      })
      expect(createRes.status).toBe(201)

      let enteredRead!: () => void
      let releaseRead!: () => void
      const enteredPromise = new Promise<void>((resolve) => {
        enteredRead = resolve
      })
      const gatePromise = new Promise<void>((resolve) => {
        releaseRead = resolve
      })
      const targetBase = path.posix.basename(docPath)

      readFileMock.mockImplementation(async (filePath, options) => {
        if (String(filePath).endsWith(targetBase)) {
          enteredRead()
          await gatePromise
        }
        return await actualFs.readFile(filePath, options as never)
      })

      try {
        const openPromise = instance.collab["getOrCreateRoomAsync"](docPath)
        await withTimeout(enteredPromise, 2000)
        expect(instance.collab["openingRooms"].has(docPath)).toBe(true)

        const closePromise = instance.collab.closeRoom(docPath, { discard })
        expect(instance.collab["roomGenerations"].has(docPath)).toBe(true)

        releaseRead()
        await expect(openPromise).rejects.toThrow("Room discarded")
        await closePromise

        expect(instance.collab["rooms"].has(docPath)).toBe(false)
        expect(instance.collab["openingRooms"].has(docPath)).toBe(false)
        expect(instance.collab["roomGenerations"].size).toBe(0)
      } finally {
        readFileMock.mockImplementation(actualFs.readFile)
      }
    }

    await verifyMidLoadCancellation("notes/cancel-discard-true.md", true)
    await verifyMidLoadCancellation("notes/cancel-discard-false.md", false)

    // 3. CollabHub.close() clears roomGenerations unconditionally.
    instance.collab["roomGenerations"].set("notes/manual-stale.md", 7)
    expect(instance.collab["roomGenerations"].size).toBe(1)
    await instance.collab.close()
    expect(instance.collab["roomGenerations"].size).toBe(0)
  })

  test("clamps maxAssetUploadBytes, sweeps startup orphan upload temps, guards upload concurrency, and enforces peak staging quota", async () => {
    // 1. Config clamping & upload concurrency bounds.
    expect(
      loadConfig({
        maxVaultTotalBytes: 4096,
        maxAssetUploadBytes: 1024 * 1024,
      }).maxAssetUploadBytes
    ).toBe(4096)
    expect(
      loadConfig({ maxVaultTotalBytes: 4096 }).maxAssetUploadBytes
    ).toBe(4096)
    expect(
      loadConfig({ maxConcurrentAssetUploads: 0 }).maxConcurrentAssetUploads
    ).toBe(1)
    expect(
      loadConfig({ maxConcurrentAssetUploads: 3 }).maxConcurrentAssetUploads
    ).toBe(3)

    // 2. Startup ensureVaultDir & ensureVaultDirAsync sweep orphan .havoc-upload-*.tmp files under assets/.
    const syncVault = tempDir("havoc-orphan-sync-")
    mkdirSync(path.join(syncVault, "assets/nested"), { recursive: true })
    const syncOrphanTop = path.join(
      syncVault,
      "assets/.havoc-upload-99991-top.tmp"
    )
    const syncOrphanNested = path.join(
      syncVault,
      "assets/nested/.havoc-upload-99991-nested.tmp"
    )
    const syncKeep = path.join(syncVault, "assets/keep.png")
    writeFileSync(syncOrphanTop, Buffer.alloc(64, 0xaa))
    writeFileSync(syncOrphanNested, Buffer.alloc(64, 0xbb))
    writeFileSync(syncKeep, Buffer.from([137, 80, 78, 71]))
    ensureVaultDir(syncVault)
    expect(existsSync(syncOrphanTop)).toBe(false)
    expect(existsSync(syncOrphanNested)).toBe(false)
    expect(existsSync(syncKeep)).toBe(true)

    const asyncVault = tempDir("havoc-orphan-async-")
    mkdirSync(path.join(asyncVault, "assets/nested"), { recursive: true })
    const asyncOrphanTop = path.join(
      asyncVault,
      "assets/.havoc-upload-99992-top.tmp"
    )
    const asyncOrphanNested = path.join(
      asyncVault,
      "assets/nested/.havoc-upload-99992-nested.tmp"
    )
    const asyncKeep = path.join(asyncVault, "assets/keep.png")
    writeFileSync(asyncOrphanTop, Buffer.alloc(64, 0xcc))
    writeFileSync(asyncOrphanNested, Buffer.alloc(64, 0xdd))
    writeFileSync(asyncKeep, Buffer.from([137, 80, 78, 71]))
    await ensureVaultDirAsync(asyncVault)
    expect(existsSync(asyncOrphanTop)).toBe(false)
    expect(existsSync(asyncOrphanNested)).toBe(false)
    expect(existsSync(asyncKeep)).toBe(true)

    const makePngBytes = (
      totalBytes: number,
      fill = 0x42
    ): Uint8Array<ArrayBuffer> => {
      const header = [137, 80, 78, 71, 13, 10, 26, 10]
      const out = new Uint8Array(Math.max(header.length, totalBytes))
      out.set(header, 0)
      out.fill(fill, header.length)
      return out
    }
    const makeAssetForm = (
      filename: string,
      bytes: Uint8Array<ArrayBuffer>
    ): FormData => {
      const form = new FormData()
      form.append("file", new File([bytes], filename, { type: "image/png" }))
      return form
    }

    // 3. Concurrent POST /api/assets exceeding maxConcurrentAssetUploads returns 503 and recovers.
    const actualFs = await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises"
    )
    const writeFileMock = vi.mocked(writeFile)
    const concServer = await boot({
      maxConcurrentAssetUploads: 2,
      specDemoDir: path.join(os.tmpdir(), "havoc-nonexistent-spec-dir-conc-up"),
    })

    let enteredCount = 0
    let bothEntered!: () => void
    let releaseUploads!: () => void
    const bothEnteredPromise = new Promise<void>((resolve) => {
      bothEntered = resolve
    })
    const uploadGate = new Promise<void>((resolve) => {
      releaseUploads = resolve
    })

    writeFileMock.mockImplementation(async (filePath, data, options) => {
      if (String(filePath).includes(".havoc-upload-")) {
        enteredCount++
        if (enteredCount === 2) bothEntered()
        if (enteredCount <= 2) {
          await uploadGate
        }
      }
      return await actualFs.writeFile(filePath, data, options)
    })

    try {
      const u1 = fetch(`${concServer.baseUrl}/api/assets`, {
        method: "POST",
        body: makeAssetForm("u1.png", makePngBytes(64)),
      })
      const u2 = fetch(`${concServer.baseUrl}/api/assets`, {
        method: "POST",
        body: makeAssetForm("u2.png", makePngBytes(64)),
      })
      await withTimeout(bothEnteredPromise, 2000)

      // 3rd concurrent upload is rejected immediately with 503 UPLOAD_BUSY.
      const u3 = await fetch(`${concServer.baseUrl}/api/assets`, {
        method: "POST",
        body: makeAssetForm("u3.png", makePngBytes(64)),
      })
      expect(u3.status).toBe(503)
      expect(await u3.json()).toMatchObject({ code: "UPLOAD_BUSY" })
      expect(existsSync(path.join(concServer.tmpVault, "assets/u3.png"))).toBe(
        false
      )

      releaseUploads()
      const [r1, r2] = await Promise.all([u1, u2])
      expect(r1.status).toBe(201)
      expect(r2.status).toBe(201)

      // Recovers cleanly once in-flight uploads finish.
      const u4 = await fetch(`${concServer.baseUrl}/api/assets`, {
        method: "POST",
        body: makeAssetForm("u4.png", makePngBytes(64)),
      })
      expect(u4.status).toBe(201)
    } finally {
      writeFileMock.mockImplementation(actualFs.writeFile)
    }

    // 4. Peak staging quota & concurrent uploads exceeding maxVaultTotalBytes return 507 with zero leftover temps.
    const quotaServer = await boot({
      maxVaultTotalBytes: 3000,
      maxVaultDocuments: 20,
      maxVaultAssets: 20,
      maxConcurrentAssetUploads: 8,
      specDemoDir: path.join(os.tmpdir(), "havoc-nonexistent-spec-dir-peak"),
    })
    const seededBytes =
      statSync(path.join(quotaServer.tmpVault, "chapters/ch01.md")).size +
      statSync(path.join(quotaServer.tmpVault, "notes/welcome.md")).size
    const freeBytes = 3000 - seededBytes
    expect(freeBytes).toBeGreaterThan(800)

    // Upload an existing asset occupying >50% of free budget.
    const halfPlus = Math.floor(freeBytes * 0.6)
    const firstUpload = await fetch(`${quotaServer.baseUrl}/api/assets`, {
      method: "POST",
      body: makeAssetForm("peak.png", makePngBytes(halfPlus)),
    })
    expect(firstUpload.status).toBe(201)

    // Overwriting peak.png with the same size would exceed maxVaultTotalBytes during staging -> 507.
    const overStagingOverwrite = await fetch(
      `${quotaServer.baseUrl}/api/assets`,
      {
        method: "POST",
        body: makeAssetForm("peak.png", makePngBytes(halfPlus)),
      }
    )
    expect(overStagingOverwrite.status).toBe(507)
    expect(await overStagingOverwrite.json()).toMatchObject({
      code: "VAULT_QUOTA_EXCEEDED",
    })

    // Upload larger than clamped maxAssetUploadBytes (3000) is rejected with 413.
    const overUploadLimit = await fetch(`${quotaServer.baseUrl}/api/assets`, {
      method: "POST",
      body: makeAssetForm("too-large-single.png", makePngBytes(3064)),
    })
    expect(overUploadLimit.status).toBe(413)

    // Concurrent burst of uploads exceeding remaining quota returns 507 for excess with zero temp files left.
    const remainingAfterFirst = freeBytes - halfPlus
    const chunkSize = Math.max(64, Math.floor(remainingAfterFirst / 2) - 8)
    const concurrentUploads = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        fetch(`${quotaServer.baseUrl}/api/assets`, {
          method: "POST",
          body: makeAssetForm(`burst-asset-${idx}.png`, makePngBytes(chunkSize)),
        })
      )
    )
    const succeeded = concurrentUploads.filter((r) => r.status === 201)
    const quotaRejected = concurrentUploads.filter((r) => r.status === 507)
    expect(succeeded.length).toBeGreaterThanOrEqual(1)
    expect(succeeded.length).toBeLessThanOrEqual(2)
    expect(succeeded.length + quotaRejected.length).toBe(5)

    const leftoverTemps = (
      await readdir(path.join(quotaServer.tmpVault, "assets"))
    ).filter((name) => name.startsWith(".havoc-upload-"))
    expect(leftoverTemps).toEqual([])
  })

  test("stale-while-revalidate search sync returns immediately on warm TTL expiry, caches dir mtimes, skips assets/, and handles DB closure safely", async () => {
    const root = tempDir("havoc-swr-search-")
    mkdirSync(path.join(root, "chapters"), { recursive: true })
    mkdirSync(path.join(root, "notes"), { recursive: true })
    mkdirSync(path.join(root, "assets", "nested"), { recursive: true })
    writeFileSync(path.join(root, "chapters", "ch1.md"), "SwrToken initial chapter\n")
    writeFileSync(path.join(root, "notes", "n1.md"), "SwrToken initial note\n")
    writeFileSync(path.join(root, "assets", "img.png"), Buffer.from([137, 80, 78, 71]))
    writeFileSync(path.join(root, "assets", "nested", "img2.png"), Buffer.from([137, 80, 78, 71]))

    const db = new HavocDatabase(root)
    cleanups.push(async () => db.close())

    const readdirMock = vi.mocked(readdir)
    const actualFs = await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises"
    )
    readdirMock.mockClear()

    // 1. Cold start blocks and returns fresh indexed results while skipping assets/.
    const coldHits = await searchVaultDocumentsAsync(root, db, "SwrToken")
    expect(coldHits.map((r) => r.path)).toEqual(["chapters/ch1.md", "notes/n1.md"])
    expect(getSearchSyncStats(root, db).syncCount).toBe(1)
    const coldDirs = readdirMock.mock.calls.map((c) => String(c[0]))
    expect(coldDirs.some((p) => p.includes(`${path.sep}assets`) || p.endsWith("assets"))).toBe(false)

    // 2. Warm expired-TTL returns immediately from SQLite without blocking on background disk walk.
    await new Promise((r) => setTimeout(r, 25))
    const addedNotePath = path.join(root, "notes", "ext-added.md")
    writeFileSync(addedNotePath, "SwrToken external addition\n")

    let releaseWalk!: () => void
    const walkGate = new Promise<void>((resolve) => {
      releaseWalk = resolve
    })
    let walkStartedCount = 0
    readdirMock.mockClear()
    readdirMock.mockImplementation(((...args: Parameters<typeof actualFs.readdir>) => {
      walkStartedCount++
      return walkGate.then(() => actualFs.readdir(...args))
    }) as typeof actualFs.readdir)

    try {
      const concurrentWarm = await Promise.all(
        Array.from({ length: 4 }, () =>
          searchVaultDocumentsAsync(root, db, "SwrToken", { syncTtlMs: 0 })
        )
      )
      // All 4 warm requests resolved immediately BEFORE walkGate was released.
      for (const hits of concurrentWarm) {
        expect(hits.map((r) => r.path)).toEqual(["chapters/ch1.md", "notes/n1.md"])
      }
      expect(getSearchSyncStats(root, db).syncCount).toBe(1)

      // Allow the single coalesced background sync to finish.
      releaseWalk()
      const deadline = Date.now() + 3000
      while (getSearchSyncStats(root, db).syncCount < 2 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10))
      }
      expect(getSearchSyncStats(root, db).syncCount).toBe(2)
      expect(walkStartedCount).toBe(1)

      // Directory mtime cache skipped unchanged chapters/ and skipped assets/.
      const warmDirs = readdirMock.mock.calls.map((c) => String(c[0]))
      expect(warmDirs.some((p) => p.endsWith(`${path.sep}notes`))).toBe(true)
      expect(warmDirs.some((p) => p.endsWith(`${path.sep}chapters`))).toBe(false)
      expect(warmDirs.some((p) => p.includes(`${path.sep}assets`))).toBe(false)
    } finally {
      releaseWalk()
      readdirMock.mockImplementation(actualFs.readdir)
    }

    // Subsequent search sees the newly indexed out-of-band file.
    const afterBgAdd = await searchVaultDocumentsAsync(root, db, "SwrToken")
    expect(afterBgAdd.map((r) => r.path)).toEqual([
      "chapters/ch1.md",
      "notes/ext-added.md",
      "notes/n1.md",
    ])

    // 3. Out-of-band deletion is picked up on subsequent background sync.
    await new Promise((r) => setTimeout(r, 25))
    rmSync(addedNotePath)
    await searchVaultDocumentsAsync(root, db, "SwrToken", { syncTtlMs: 0 })
    const delDeadline = Date.now() + 3000
    while (getSearchSyncStats(root, db).syncCount < 3 && Date.now() < delDeadline) {
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(getSearchSyncStats(root, db).syncCount).toBe(3)
    const afterBgDel = await searchVaultDocumentsAsync(root, db, "SwrToken")
    expect(afterBgDel.map((r) => r.path)).toEqual(["chapters/ch1.md", "notes/n1.md"])

    // 4. forceSync: true still blocks and returns fresh files on the very first call.
    writeFileSync(path.join(root, "chapters", "forced.md"), "SwrToken forced fresh\n")
    const forcedHits = await searchVaultDocumentsAsync(root, db, "SwrToken", {
      forceSync: true,
    })
    expect(forcedHits.map((r) => r.path)).toEqual([
      "chapters/ch1.md",
      "chapters/forced.md",
      "notes/n1.md",
    ])
    expect(getSearchSyncStats(root, db).syncCount).toBe(4)

    // 5. Closing DB during an active background sync stops cleanly with zero errors.
    await new Promise((r) => setTimeout(r, 25))
    writeFileSync(path.join(root, "notes", "close-race.md"), "SwrToken closing\n")
    let releaseCloseGate!: () => void
    const closeGate = new Promise<void>((resolve) => {
      releaseCloseGate = resolve
    })
    readdirMock.mockImplementation(((...args: Parameters<typeof actualFs.readdir>) =>
      closeGate.then(() => actualFs.readdir(...args))) as typeof actualFs.readdir)
    try {
      const beforeClose = await searchVaultDocumentsAsync(root, db, "SwrToken", {
        syncTtlMs: 0,
      })
      expect(beforeClose.length).toBeGreaterThan(0)
      db.close()
      expect(db.isClosed()).toBe(true)
      releaseCloseGate()
      await new Promise((r) => setTimeout(r, 40))
      expect(await searchVaultDocumentsAsync(root, db, "SwrToken")).toEqual([])
    } finally {
      releaseCloseGate()
      readdirMock.mockImplementation(actualFs.readdir)
    }
  })

  test("FTS5 body batches spend bytes in request order before reading or filtering content", () => {
    const db = new DatabaseSync(":memory:")
    try {
      const bodiesRead = new Set<string>()
      db.function("read_body", (content) => {
        bodiesRead.add(String(content))
        return content
      })
      // Rowid order differs from candidate order. SQLite also sorts the last
      // three paths differently from the JS-sorted pending paths.
      db.exec(`
        CREATE TABLE docs(path TEXT PRIMARY KEY, content TEXT, content_bytes INTEGER);
        INSERT INTO docs(rowid, path, content, content_bytes) VALUES
          (5, 'a', 'ABC', 3), (4, 'b', 'abcé', 5), (3, '😀', 'abc', 3),
          (2, '\uE000', 'abc4', 4), (1, '\uE001', 'abc5', 4);
        CREATE VIEW document_search_content AS
          SELECT rowid AS rowid, path, content_bytes, read_body(content) AS content FROM docs;
      `)
      const prepare = (sql: string) => db.prepare(sql)
      // Missing rows cost nothing. Even a case-sensitive miss spends bytes.
      // The third body fits exactly, then only the overflow size is needed.
      for (const caseSensitive of [false, true]) {
        bodiesRead.clear()
        const ids = [5, 99, 4, 3, 2, 1]
        const rows = fetchCleanBodiesBatch(prepare, caseSensitive, "abc", 11, ids)
        expect(
          rows.map((r) => [r.doc_rowid, r.byte_len, r.matched_content])
        ).toEqual([
          [5, 3, caseSensitive ? null : "ABC"],
          [4, 5, "abcé"],
          [3, 3, "abc"],
          [2, 4, null],
        ])
        expect(bodiesRead).toEqual(new Set(["ABC", "abcé", "abc"]))
      }
      for (const mode of ["exact", "ascii-lower", "js-unicode-lower"] as const) {
        bodiesRead.clear()
        const paths = ["a", "absent", "b", "😀", "\uE000", "\uE001"]
        const rows = fetchDirtyBodiesBatch(prepare, mode, "abc", 11, paths)
        expect(rows.map((r) => [r.path, r.byte_len, r.matched_content])).toEqual([
          ["a", 3, mode === "exact" ? null : "ABC"],
          ["b", 5, "abcé"],
          ["😀", 3, "abc"],
          ["\uE000", 4, null],
        ])
        expect(bodiesRead).toEqual(new Set(["ABC", "abcé", "abc"]))
      }
    } finally {
      db.close()
    }
  })

  test("two-phase FTS5 search sorts rowids before lazy body fetch across CI, CS, and pending-FTS paths", async () => {
    const root = tempDir("havoc-two-phase-fts-")
    const db = new HavocDatabase(root)
    cleanups.push(async () => db.close())

    const pad = "x".repeat(1800)
    const entries = Array.from({ length: 12 }, (_, idx) => {
      const num = String(idx + 1).padStart(2, "0")
      // Only docs 09..12 contain exact-case "TwoPhaseToken"; docs 01..08 contain lowercase.
      const token = idx >= 8 ? "TwoPhaseToken" : "twophasetoken"
      return {
        path: `notes/doc-${num}.md`,
        mtimeMs: 1000 + idx,
        content: `Header ${num} ${token} ${pad}\n`,
      }
    })
    db.upsertSearchContentsBatch(entries)
    db.flushSearchIndex()

    // Spy on internal stmt() to inspect exact SQL strings and verify batched Phase 2 body fetches.
    const seenSql: string[] = []
    let nPlusOneCount = 0
    let cleanBatchFetchCount = 0
    let dirtyBatchFetchCount = 0
    const dbInternal = db as unknown as {
      stmt: (sql: string) => {
        get: (...args: unknown[]) => unknown
        all: (...args: unknown[]) => unknown[]
        iterate: (...args: unknown[]) => IterableIterator<unknown>
      }
      db: DatabaseSync
    }
    const origStmt = dbInternal.stmt.bind(db)
    const stmtSpy = vi.spyOn(dbInternal, "stmt").mockImplementation((sql: string) => {
      seenSql.push(sql)
      const prepared = origStmt(sql)
      if (
        /FROM document_search_content\s+WHERE (?:rowid|path) = \?/i.test(sql)
      ) {
        return {
          ...prepared,
          get: (...args: unknown[]) => {
            nPlusOneCount++
            return prepared.get(...args)
          },
          all: (...args: unknown[]) => {
            nPlusOneCount++
            return prepared.all(...args)
          },
          iterate: (...args: unknown[]) => prepared.iterate(...args),
        }
      }
      if (
        sql === getFtsCleanBodiesBatchSql(true) ||
        sql === getFtsCleanBodiesBatchSql(false)
      ) {
        return {
          ...prepared,
          get: (...args: unknown[]) => prepared.get(...args),
          all: (...args: unknown[]) => {
            cleanBatchFetchCount++
            return prepared.all(...args)
          },
          iterate: (...args: unknown[]) => prepared.iterate(...args),
        }
      }
      if (
        sql === getFtsDirtyBodiesBatchSql("exact") ||
        sql === getFtsDirtyBodiesBatchSql("ascii-lower")
      ) {
        return {
          ...prepared,
          get: (...args: unknown[]) => prepared.get(...args),
          all: (...args: unknown[]) => {
            dirtyBatchFetchCount++
            return prepared.all(...args)
          },
          iterate: (...args: unknown[]) => prepared.iterate(...args),
        }
      }
      return prepared
    })

    try {
      // 1. Case-insensitive, pendingCount === 0: tight maxScanBytes stops early before fetching later batches.
      seenSql.length = 0
      nPlusOneCount = 0
      cleanBatchFetchCount = 0
      const ciCollected: string[] = []
      const ciRes = db.forEachSearchCandidate(
        "TwoPhaseToken",
        { maxScanBytes: 4200, limit: 12, scanChunkSize: 2 },
        (row) => {
          ciCollected.push(row.path)
        }
      )
      expect(ciRes.budgetExhausted).toBe(true)
      expect(ciCollected).toEqual(["notes/doc-01.md", "notes/doc-02.md"])
      expect(nPlusOneCount).toBe(0)
      // Batch 1 fetched doc-01..02, Batch 2 checked doc-03 (exceeded budget) -> never fetched docs 05..12.
      expect(cleanBatchFetchCount).toBe(2)

      const phase1CiSql = seenSql.find((s) => /FROM document_search_fts/i.test(s))
      expect(phase1CiSql).toBeTruthy()
      expect(phase1CiSql).not.toMatch(/c\.content/i)
      expect(phase1CiSql).not.toMatch(/OCTET_LENGTH/i)
      expect(phase1CiSql).toMatch(/\bLIMIT\s+\?/i)

      const ciPlan = dbInternal.db
        .prepare(`EXPLAIN QUERY PLAN ${phase1CiSql}`)
        .all(`"TwoPhaseToken"`, 12) as Array<{ detail: string }>
      const ciPlanText = ciPlan.map((r) => r.detail).join(" | ")
      expect(ciPlanText).toMatch(/document_search_fts/i)
      expect(ciPlanText).toMatch(/INTEGER PRIMARY KEY/i)

      // 2. Visitor early-stop fetches only 1 batch.
      nPlusOneCount = 0
      cleanBatchFetchCount = 0
      const stoppedCollected: string[] = []
      db.forEachSearchCandidate(
        "TwoPhaseToken",
        { limit: 12, scanChunkSize: 2 },
        (row) => {
          stoppedCollected.push(row.path)
          return false
        }
      )
      expect(stoppedCollected).toEqual(["notes/doc-01.md"])
      expect(nPlusOneCount).toBe(0)
      expect(cleanBatchFetchCount).toBe(1)

      // 3. Case-sensitive, pendingCount === 0: keyset-paginates in bounded batches past safeLimit=2.
      seenSql.length = 0
      nPlusOneCount = 0
      cleanBatchFetchCount = 0
      const csCollected: string[] = []
      const csRes = db.forEachSearchCandidate(
        "TwoPhaseToken",
        { caseSensitive: true, limit: 2, scanChunkSize: 4 },
        (row) => {
          csCollected.push(row.path)
        }
      )
      expect(csRes.budgetExhausted).toBe(false)
      expect(csCollected).toEqual(["notes/doc-09.md", "notes/doc-10.md"])
      expect(nPlusOneCount).toBe(0)
      // Keyset batches: [1..4], [5..8], [9..12] -> 3 batched body queries instead of 10 N+1 queries.
      expect(cleanBatchFetchCount).toBe(3)

      const phase1CsSql = seenSql.find((s) => /FROM document_search_fts/i.test(s))
      expect(phase1CsSql).toBeTruthy()
      expect(phase1CsSql).not.toMatch(/c\.content/i)
      expect(phase1CsSql).not.toMatch(/INSTR\(/i)
      expect(phase1CsSql).toMatch(/\bLIMIT\s+\?/i)
      expect(seenSql.some((s) => /c\.path\s*>\s*\?/i.test(s))).toBe(true)

      // Case-sensitive misses count toward maxScanBytes (ef214b57) and stop immediately on budget exhaustion.
      nPlusOneCount = 0
      cleanBatchFetchCount = 0
      const csTightCollected: string[] = []
      const csTightRes = db.forEachSearchCandidate(
        "TwoPhaseToken",
        { caseSensitive: true, maxScanBytes: 2200, limit: 10, scanChunkSize: 2 },
        (row) => {
          csTightCollected.push(row.path)
        }
      )
      expect(csTightRes.budgetExhausted).toBe(true)
      expect(csTightCollected).toEqual([])
      expect(nPlusOneCount).toBe(0)
      // Doc-01 (miss, ~1825 B) + Doc-02 (exceeded 2200 B) both resolved in batch 1 -> never fetched docs 03..12.
      expect(cleanBatchFetchCount).toBe(1)

      // With budget covering docs 01..09 (~16.4 KiB) but not doc-10 (~18.3 KiB), emits doc-09 and stops before later batches.
      nPlusOneCount = 0
      cleanBatchFetchCount = 0
      const csBudgetCollected: string[] = []
      const csBudgetRes = db.forEachSearchCandidate(
        "TwoPhaseToken",
        { caseSensitive: true, maxScanBytes: 17000, limit: 10, scanChunkSize: 4 },
        (row) => {
          csBudgetCollected.push(row.path)
        }
      )
      expect(csBudgetRes.budgetExhausted).toBe(true)
      expect(csBudgetCollected).toEqual(["notes/doc-09.md"])
      expect(nPlusOneCount).toBe(0)
      expect(cleanBatchFetchCount).toBe(3)

      // 4. pendingCount > 0 (both CI and CS): merges pending dirty paths in path ASC order using bounded/batched queries.
      db.upsertSearchContent(
        "notes/doc-00.md",
        2000,
        `Dirty first TwoPhaseToken ${pad}\n`,
        { ftsQuietDebounceMs: 60_000 }
      )
      db.upsertSearchContent(
        "notes/doc-09b.md",
        2001,
        `Dirty mid TwoPhaseToken ${pad}\n`,
        { ftsQuietDebounceMs: 60_000 }
      )

      seenSql.length = 0
      nPlusOneCount = 0
      cleanBatchFetchCount = 0
      dirtyBatchFetchCount = 0
      const pendingCiCollected: string[] = []
      const pendingCiRes = db.forEachSearchCandidate(
        "TwoPhaseToken",
        { maxScanBytes: 4200, limit: 12, scanChunkSize: 2 },
        (row) => {
          pendingCiCollected.push(row.path)
        }
      )
      expect(pendingCiRes.budgetExhausted).toBe(true)
      expect(pendingCiCollected).toEqual(["notes/doc-00.md", "notes/doc-01.md"])
      expect(nPlusOneCount).toBe(0)
      expect(dirtyBatchFetchCount).toBe(1)
      // Dirty doc-00 consumed 1st slot, FTS batch [doc-01, doc-02] emitted doc-01 and exhausted on doc-02 -> 1 clean batch!
      expect(cleanBatchFetchCount).toBe(1)
      const phase1PendingCiSql = seenSql.find((s) => /FROM document_search_fts/i.test(s))
      expect(phase1PendingCiSql).toBeTruthy()
      expect(phase1PendingCiSql).not.toMatch(/c\.content/i)
      expect(phase1PendingCiSql).toMatch(/\bLIMIT\s+\?/i)

      seenSql.length = 0
      nPlusOneCount = 0
      cleanBatchFetchCount = 0
      dirtyBatchFetchCount = 0
      const pendingCsCollected: string[] = []
      const pendingCsRes = db.forEachSearchCandidate(
        "TwoPhaseToken",
        { caseSensitive: true, limit: 3, scanChunkSize: 4 },
        (row) => {
          pendingCsCollected.push(row.path)
        }
      )
      expect(pendingCsRes.budgetExhausted).toBe(false)
      expect(pendingCsCollected).toEqual([
        "notes/doc-00.md",
        "notes/doc-09.md",
        "notes/doc-09b.md",
      ])
      expect(nPlusOneCount).toBe(0)
      expect(dirtyBatchFetchCount).toBe(1)
      expect(cleanBatchFetchCount).toBe(3)
      const phase1PendingCsSql = seenSql.find((s) => /FROM document_search_fts/i.test(s))
      expect(phase1PendingCsSql).toBeTruthy()
      expect(phase1PendingCsSql).not.toMatch(/c\.content/i)
      expect(phase1PendingCsSql).toMatch(/\bLIMIT\s+\?/i)
    } finally {
      stmtSpy.mockRestore()
    }
  })

  test("CollabHub skips awareness sender echo, short-circuits single-client encoding, and maintains O(1) quotas across updates, removals, and disconnects", async () => {
    const { port } = await boot({
      maxAwarenessClientsPerConn: 2,
      maxAwarenessStateBytes: 256,
      maxRoomAwarenessBytes: 300,
    })
    const wsUrl = `ws://127.0.0.1:${port}/collab/${encodeURIComponent("chapters/ch01.md")}`

    function encodeAwarenessFrame(
      entries: Array<{ clientID: number; clock: number; state: unknown }>
    ): Uint8Array {
      const inner = encoding.createEncoder()
      encoding.writeVarUint(inner, entries.length)
      for (const entry of entries) {
        encoding.writeVarUint(inner, entry.clientID)
        encoding.writeVarUint(inner, entry.clock)
        encoding.writeVarString(inner, JSON.stringify(entry.state))
      }
      const outer = encoding.createEncoder()
      encoding.writeVarUint(outer, 1)
      encoding.writeVarUint8Array(outer, encoding.toUint8Array(inner))
      return encoding.toUint8Array(outer)
    }

    async function connectPeer(): Promise<{
      ws: WebSocket
      doc: Y.Doc
      awareness: awarenessProtocol.Awareness
      receivedAwarenessFrames: number[]
    }> {
      const doc = new Y.Doc()
      const awareness = new awarenessProtocol.Awareness(doc)
      const receivedAwarenessFrames: number[] = []
      const ws = await new Promise<WebSocket>((resolve, reject) => {
        const socket = new WebSocket(wsUrl, {
          headers: { Origin: "http://127.0.0.1:3001" },
        })
        socket.on("open", () => resolve(socket))
        socket.on("error", reject)
        socket.on("message", (raw: Buffer) => {
          const dec = decoding.createDecoder(new Uint8Array(raw))
          const msgType = decoding.readVarUint(dec)
          if (msgType === 1) {
            const payload = decoding.readVarUint8Array(dec)
            receivedAwarenessFrames.push(payload.byteLength)
            awarenessProtocol.applyAwarenessUpdate(awareness, payload, "remote")
          }
        })
      })
      cleanups.push(async () => {
        if (ws.readyState === WebSocket.OPEN) ws.close()
        awareness.destroy()
        doc.destroy()
      })
      return { ws, doc, awareness, receivedAwarenessFrames }
    }

    // (a) Single-client room: 0% sender echo and 0 encodeAwarenessUpdate calls on updates/removals.
    const peer1 = await connectPeer()
    await new Promise((r) => setTimeout(r, 50))
    const initialFramesPeer1 = peer1.receivedAwarenessFrames.length
    const encodeSpy = vi.mocked(awarenessProtocol.encodeAwarenessUpdate)
    encodeSpy.mockClear()

    peer1.ws.send(
      encodeAwarenessFrame([
        { clientID: 1001, clock: 1, state: { user: "Solo", pad: "a".repeat(120) } },
      ])
    )
    peer1.ws.send(
      encodeAwarenessFrame([
        { clientID: 1001, clock: 2, state: { user: "Solo", pad: "b".repeat(120) } },
      ])
    )
    peer1.ws.send(
      encodeAwarenessFrame([{ clientID: 1001, clock: 3, state: null }])
    )
    await new Promise((r) => setTimeout(r, 80))

    expect(peer1.receivedAwarenessFrames.length).toBe(initialFramesPeer1)
    expect(encodeSpy).not.toHaveBeenCalled()

    // (b) Multi-client room: 0% echo to sender, 100% delivery to peer.
    const peer2 = await connectPeer()
    await new Promise((r) => setTimeout(r, 50))
    const p1Before = peer1.receivedAwarenessFrames.length
    const p2Before = peer2.receivedAwarenessFrames.length

    peer1.ws.send(
      encodeAwarenessFrame([
        { clientID: 1001, clock: 4, state: { user: "Peer1", pad: "c".repeat(120) } },
      ])
    )
    await new Promise((r) => setTimeout(r, 80))
    expect(peer1.receivedAwarenessFrames.length).toBe(p1Before)
    expect(peer2.receivedAwarenessFrames.length).toBeGreaterThan(p2Before)
    expect(peer2.awareness.getStates().get(1001)).toEqual({
      user: "Peer1",
      pad: "c".repeat(120),
    })

    const p1BeforeP2 = peer1.receivedAwarenessFrames.length
    const p2BeforeP2 = peer2.receivedAwarenessFrames.length
    peer2.ws.send(
      encodeAwarenessFrame([
        { clientID: 2001, clock: 1, state: { user: "Peer2", pad: "d".repeat(80) } },
      ])
    )
    await new Promise((r) => setTimeout(r, 80))
    expect(peer2.receivedAwarenessFrames.length).toBe(p2BeforeP2)
    expect(peer1.receivedAwarenessFrames.length).toBeGreaterThan(p1BeforeP2)
    expect(peer1.awareness.getStates().get(2001)).toEqual({
      user: "Peer2",
      pad: "d".repeat(80),
    })

    // (c) Stale clock from peer1 does not corrupt byte quota; peer3 exceeding 300B cap closes with 1009.
    peer1.ws.send(
      encodeAwarenessFrame([
        { clientID: 1001, clock: 1, state: { u: "stale" } },
      ])
    )
    await new Promise((r) => setTimeout(r, 50))

    const peer3 = await connectPeer()
    const peer3Closed = new Promise<number>((resolve) =>
      peer3.ws.on("close", (code) => resolve(code))
    )
    peer3.ws.send(
      encodeAwarenessFrame([
        { clientID: 3001, clock: 1, state: { user: "Peer3", pad: "e".repeat(120) } },
      ])
    )
    expect(await withTimeout(peer3Closed, 4000)).toBe(1009)

    // Spoofing peer1's clientID 1001 is ignored without closing the socket and preserves peer1's state.
    const peerSpoof = await connectPeer()
    let spoofClosed = false
    peerSpoof.ws.on("close", () => {
      spoofClosed = true
    })
    peerSpoof.ws.send(
      encodeAwarenessFrame([
        { clientID: 1001, clock: 99, state: { user: "Mallory" } },
      ])
    )
    await new Promise((r) => setTimeout(r, 120))
    expect(spoofClosed).toBe(false)
    expect(peerSpoof.ws.readyState).toBe(WebSocket.OPEN)

    // Removing clientID 1001 frees both ownership and byte quota.
    peer1.ws.send(
      encodeAwarenessFrame([{ clientID: 1001, clock: 5, state: null }])
    )
    await new Promise((r) => setTimeout(r, 60))

    const peer4 = await connectPeer()
    peer4.ws.send(
      encodeAwarenessFrame([
        { clientID: 1001, clock: 6, state: { user: "Reclaimed", pad: "f".repeat(120) } },
      ])
    )
    await new Promise((r) => setTimeout(r, 80))
    expect(peer4.ws.readyState).toBe(WebSocket.OPEN)
    expect(peer1.awareness.getStates().get(1001)).toEqual({
      user: "Reclaimed",
      pad: "f".repeat(120),
    })

    // Disconnecting peer2 and peer4 releases their ownership & room byte quota cleanly.
    const peer2Gone = new Promise<void>((resolve) => peer2.ws.on("close", () => resolve()))
    const peer4Gone = new Promise<void>((resolve) => peer4.ws.on("close", () => resolve()))
    peer2.ws.close()
    peer4.ws.close()
    await Promise.all([withTimeout(peer2Gone, 4000), withTimeout(peer4Gone, 4000)])
    await new Promise((r) => setTimeout(r, 60))

    const peer5 = await connectPeer()
    peer5.ws.send(
      encodeAwarenessFrame([
        { clientID: 1001, clock: 7, state: { user: "AfterDisconnect", pad: "g".repeat(200) } },
      ])
    )
    await new Promise((r) => setTimeout(r, 80))
    expect(peer5.ws.readyState).toBe(WebSocket.OPEN)
    expect(peer1.awareness.getStates().get(1001)).toEqual({
      user: "AfterDisconnect",
      pad: "g".repeat(200),
    })
  })

  test("[ed113f67] enforces maxYjsDocBytes on HTTP writes, external pushes, room bootstrap, and snapshots", async () => {
    const maxYjsDocBytes = 2048
    const { baseUrl, port, tmpVault, instance } = await boot({
      maxYjsDocBytes,
      maxJsonBodyBytes: 64 * 1024,
      maxVaultTotalBytes: 32 * 1024 * 1024,
    })

    // 1. POST /api/documents exceeding maxYjsDocBytes returns 413 without writing disk or snapshot.
    const postOverPath = "notes/oversized-post.md"
    const postOver = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: postOverPath,
        content: "P".repeat(maxYjsDocBytes + 256),
      }),
    })
    expect(postOver.status).toBe(413)
    expect(await postOver.json()).toMatchObject({ code: "DOCUMENT_TOO_LARGE" })
    expect(existsSync(path.join(tmpVault, postOverPath))).toBe(false)
    expect(instance.db.getYjsSnapshot(postOverPath)).toBeNull()

    // 2. PUT /api/documents exceeding maxYjsDocBytes returns 413 and preserves existing file.
    const putPath = "notes/bounded-put.md"
    const createOk = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: putPath, content: "initial-ok\n" }),
    })
    expect(createOk.status).toBe(201)

    const putOver = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(putPath)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "U".repeat(maxYjsDocBytes + 100) }),
      }
    )
    expect(putOver.status).toBe(413)
    expect(await putOver.json()).toMatchObject({ code: "DOCUMENT_TOO_LARGE" })
    expect(readFileSync(path.join(tmpVault, putPath), "utf8")).toBe(
      "initial-ok\n"
    )

    // 3. Revision restore exceeding maxYjsDocBytes returns 413 without mutating disk.
    const oversizedRev = instance.db.createRevision({
      docPath: putPath,
      message: "legacy oversized rev",
      author: "tester",
      content: "R".repeat(maxYjsDocBytes + 200),
      force: true,
    })
    expect(oversizedRev).not.toBeNull()
    const restoreOver = await fetch(
      `${baseUrl}/api/documents/revisions/${oversizedRev!.id}/restore?path=${encodeURIComponent(putPath)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ author: "tester" }),
      }
    )
    expect(restoreOver.status).toBe(413)
    expect(await restoreOver.json()).toMatchObject({ code: "DOCUMENT_TOO_LARGE" })
    expect(readFileSync(path.join(tmpVault, putPath), "utf8")).toBe(
      "initial-ok\n"
    )

    // 4. Repeated PUT /api/documents updates on an active room compact CRDT history to stay <= maxYjsDocBytes.
    const compactPath = "notes/compact-put.md"
    const seedCompact = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: compactPath,
        content: "a".repeat(1800),
      }),
    })
    expect(seedCompact.status).toBe(201)

    const clientDoc = new Y.Doc()
    cleanups.push(async () => clientDoc.destroy())
    const ws = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab/${encodeURIComponent(compactPath)}`,
      clientDoc
    )
    cleanups.push(async () => {
      if (ws.readyState === WebSocket.OPEN) ws.close()
    })
    await vi.waitFor(() =>
      expect(clientDoc.getText("markdown").length).toBe(1800)
    )

    // Direct pushExternalContent with oversized content refuses cleanly without mutating room.doc.
    const activeRoom = instance.collab["rooms"].get(compactPath)!
    await instance.collab.pushExternalContent(
      compactPath,
      "Z".repeat(maxYjsDocBytes + 500)
    )
    expect(activeRoom.doc.getText("markdown").toString()).toBe("a".repeat(1800))

    // Repeated full-content replacements fragment CRDT history past 2048B unless compacted.
    let lastContent = ""
    for (let i = 0; i < 30; i++) {
      const ch = String.fromCharCode(65 + (i % 26))
      lastContent = `${String(i).padStart(2, "0")}-${ch.repeat(1800)}`
      const res = await fetch(
        `${baseUrl}/api/documents?path=${encodeURIComponent(compactPath)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: lastContent }),
        }
      )
      expect(res.status).toBe(200)
      const liveRoom = instance.collab["rooms"].get(compactPath)
      if (liveRoom && !liveRoom.destroyed) {
        expect(Y.encodeStateAsUpdate(liveRoom.doc).byteLength).toBeLessThanOrEqual(
          maxYjsDocBytes
        )
      }
    }

    // Reconnecting after compaction delivers exact latest content with bounded encoded state and snapshot.
    const verifyDoc = new Y.Doc()
    cleanups.push(async () => verifyDoc.destroy())
    const verifyWs = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab/${encodeURIComponent(compactPath)}`,
      verifyDoc
    )
    cleanups.push(async () => {
      if (verifyWs.readyState === WebSocket.OPEN) verifyWs.close()
    })
    await vi.waitFor(() =>
      expect(verifyDoc.getText("markdown").toString()).toBe(lastContent)
    )
    const reopenedRoom = instance.collab["rooms"].get(compactPath)!
    expect(
      Y.encodeStateAsUpdate(reopenedRoom.doc).byteLength
    ).toBeLessThanOrEqual(maxYjsDocBytes)
    const savedSnap = instance.db.getYjsSnapshot(compactPath)
    if (savedSnap) {
      expect(savedSnap.byteLength).toBeLessThanOrEqual(maxYjsDocBytes)
    }

    // 5. Pre-seeded oversized markdown file on disk is rejected cleanly by loadRoomAsync without persisting snapshot.
    const preseededPath = "notes/preseeded-oversized.md"
    writeFileSync(
      path.join(tmpVault, preseededPath),
      "X".repeat(maxYjsDocBytes + 512),
      "utf8"
    )
    const saveSnapSpy = vi.spyOn(instance.db, "saveYjsSnapshot")
    try {
      const upgradeRes = await callHandleUpgrade(
        instance.collab,
        `/collab/${encodeURIComponent(preseededPath)}`
      )
      expect(upgradeRes.handled).toBe(true)
      expect(upgradeRes.response).toContain("413 Payload Too Large")
      expect(instance.collab["rooms"].has(preseededPath)).toBe(false)
      expect(instance.db.getYjsSnapshot(preseededPath)).toBeNull()
      expect(saveSnapSpy).not.toHaveBeenCalled()

      // Defense in depth: saveRoomSnapshot also refuses snapshots > maxYjsDocBytes.
      const savedOversized = instance.collab["saveRoomSnapshot"](
        preseededPath,
        new Uint8Array(maxYjsDocBytes + 1)
      )
      expect(savedOversized).toBe(false)
      expect(saveSnapSpy).not.toHaveBeenCalled()
    } finally {
      saveSnapSpy.mockRestore()
    }
  })

  test("[65362994] enforces global WS upgrade rate limit and never retains nonexistent paths in roomUpgradeTimes", async () => {
    const maxGlobal = 6
    const { instance } = await boot({
      maxGlobalUpgradesPerWindow: maxGlobal,
      maxRoomUpgradesPerWindow: 32,
      maxCollabRooms: 4,
    })

    // First `maxGlobal` upgrades to distinct nonexistent paths return 404 and leave roomUpgradeTimes empty.
    for (let i = 0; i < maxGlobal; i++) {
      const res = await callHandleUpgrade(
        instance.collab,
        `/collab/${encodeURIComponent(`nonexistent-${i}.md`)}`
      )
      expect(res.handled).toBe(true)
      expect(res.response).toContain("404 Not Found")
    }
    expect(instance.collab["roomUpgradeTimes"].size).toBe(0)

    // Subsequent upgrade requests exceed the global upgrade limit and return 429 with Retry-After.
    for (let i = maxGlobal; i < maxGlobal + 4; i++) {
      const res = await callHandleUpgrade(
        instance.collab,
        `/collab/${encodeURIComponent(`nonexistent-${i}.md`)}`
      )
      expect(res.handled).toBe(true)
      expect(res.response).toContain("429 Too Many Requests")
      expect(res.response).toContain("Retry-After: 10")
    }
    expect(instance.collab["roomUpgradeTimes"].size).toBe(0)

    // Existing-path roomUpgradeTimes map is also strictly capped at maxRoomUpgradeEntries.
    const capHub = await boot({
      maxGlobalUpgradesPerWindow: 200,
      maxRoomUpgradesPerWindow: 32,
      maxCollabRooms: 2, // maxRoomUpgradeEntries = Math.max(2 * 4, 64) = 64
    })
    const maxEntries = capHub.instance.collab["maxRoomUpgradeEntries"]
    expect(maxEntries).toBe(64)
    for (let i = 0; i < maxEntries + 6; i++) {
      const p = `notes/cap-room-${i}.md`
      writeFileSync(path.join(capHub.tmpVault, p), "ok\n", "utf8")
      const ok = capHub.instance.collab["consumeRoomUpgradeBudget"](p)
      if (i < maxEntries) {
        expect(ok).toBe(true)
      } else {
        expect(ok).toBe(false)
      }
    }
    expect(capHub.instance.collab["roomUpgradeTimes"].size).toBe(maxEntries)
  })

  test("[7629b276] rate-limits WS updates and awareness frames and coalesces snapshot flushes via cooldown", async () => {
    // 1. Snapshot flush cooldown coalesces rapid 64 KiB+ update bursts into bounded SQLite writes.
    const { instance, port, tmpVault } = await boot({
      yjsSnapshotMaxBytes: 64 * 1024,
      yjsSnapshotMinIntervalMs: 400,
      yjsSnapshotQuietMs: 6_000,
      yjsSnapshotMaxAgeMs: 30_000,
      maxUpdatesPerConnPerWindow: 200,
      maxUpdateBytesPerConnPerWindow: 4 * 1024 * 1024,
    })

    const burstPath = "notes/snapshot-cooldown-burst.md"
    writeFileSync(path.join(tmpVault, burstPath), "seed\n", "utf8")

    const clientDoc = new Y.Doc()
    cleanups.push(async () => clientDoc.destroy())
    const ws = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab/${encodeURIComponent(burstPath)}`,
      clientDoc
    )
    cleanups.push(async () => {
      if (ws.readyState === WebSocket.OPEN) ws.close()
    })
    await vi.waitFor(() =>
      expect(clientDoc.getText("markdown").toString()).toBe("seed\n")
    )

    const saveSnapSpy = vi.spyOn(instance.db, "saveYjsSnapshot")
    const compactionsBefore = instance.collab.collabWorkerCompactionCount
    try {
      // Send 10 rapid 66 KiB frames spaced ~25ms apart (~250ms total < 400ms cooldown).
      const chunk = "S".repeat(66 * 1024)
      for (let i = 0; i < 10; i++) {
        clientDoc.transact(() => {
          const yText = clientDoc.getText("markdown")
          yText.insert(yText.length, `${i}:${chunk}\n`)
        })
        await new Promise((r) => setTimeout(r, 25))
      }

      const room = instance.collab["rooms"].get(burstPath)!
      await vi.waitFor(() =>
        expect(room.doc.getText("markdown").toString()).toContain("9:")
      )
      // Cooldown prevented synchronous snapshot flush on every 66 KiB frame, and WAL compaction runs off-thread.
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)
      expect(
        instance.collab.collabWorkerCompactionCount - compactionsBefore
      ).toBeLessThanOrEqual(2)

      // Waiting past cooldown persists the coalesced snapshot, and closing preserves exact state.
      await vi.waitFor(
        () =>
          expect(
            instance.collab.collabWorkerCompactionCount - compactionsBefore
          ).toBeGreaterThanOrEqual(1),
        { timeout: 1500, interval: 25 }
      )
      const callsAfterCooldown =
        instance.collab.collabWorkerCompactionCount - compactionsBefore
      expect(callsAfterCooldown).toBeLessThanOrEqual(2)
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)

      ws.close()
      await vi.waitFor(() =>
        expect(instance.collab["rooms"].has(burstPath)).toBe(false)
      )

      const reopenDoc = new Y.Doc()
      cleanups.push(async () => reopenDoc.destroy())
      const reopenWs = await connectYjsClient(
        `ws://127.0.0.1:${port}/collab/${encodeURIComponent(burstPath)}`,
        reopenDoc
      )
      cleanups.push(async () => {
        if (reopenWs.readyState === WebSocket.OPEN) reopenWs.close()
      })
      await vi.waitFor(() =>
        expect(reopenDoc.getText("markdown").toString()).toContain("9:")
      )
      expect(reopenDoc.getText("markdown").length).toBe(
        clientDoc.getText("markdown").length
      )
    } finally {
      saveSnapSpy.mockRestore()
    }

    // 2. Exceeding maxUpdatesPerConnPerWindow closes offending WebSocket with 1008 Rate limit exceeded.
    const countCap = await boot({
      maxUpdatesPerConnPerWindow: 5,
      maxUpdatesPerRoomPerWindow: 20,
      collabUpdateWindowMs: 10_000,
    })
    const countDoc = new Y.Doc()
    cleanups.push(async () => countDoc.destroy())
    const countWs = await openCollabSocket(countCap.port, "chapters/ch01.md")
    const countClosed = collabCloseInfo(countWs)
    for (let i = 0; i < 8; i++) {
      const tmp = new Y.Doc()
      tmp.getText("markdown").insert(0, `u${i}`)
      sendCollabUpdate(countWs, Y.encodeStateAsUpdate(tmp))
      tmp.destroy()
    }
    expect(await withTimeout(countClosed, 3000)).toEqual({
      code: 1008,
      reason: "Rate limit exceeded",
    })

    // 3. Exceeding maxUpdateBytesPerConnPerWindow closes offending WebSocket with 1008 Rate limit exceeded.
    const bytesCap = await boot({
      maxUpdatesPerConnPerWindow: 50,
      maxUpdateBytesPerConnPerWindow: 1024,
      maxUpdateBytesPerRoomPerWindow: 10 * 1024,
      collabUpdateWindowMs: 10_000,
    })
    const bytesWs = await openCollabSocket(bytesCap.port, "chapters/ch01.md")
    const bytesClosed = collabCloseInfo(bytesWs)
    for (let i = 0; i < 4; i++) {
      const tmp = new Y.Doc()
      tmp.getText("markdown").insert(0, "B".repeat(400))
      sendCollabUpdate(bytesWs, Y.encodeStateAsUpdate(tmp))
      tmp.destroy()
    }
    expect(await withTimeout(bytesClosed, 3000)).toEqual({
      code: 1008,
      reason: "Rate limit exceeded",
    })

    // 4. Exceeding maxAwarenessPerConnPerWindow closes offending WebSocket with 1008 Rate limit exceeded.
    const awareCap = await boot({
      maxAwarenessPerConnPerWindow: 4,
      maxAwarenessPerRoomPerWindow: 20,
      collabUpdateWindowMs: 10_000,
    })
    const awareWs = await openCollabSocket(awareCap.port, "chapters/ch01.md")
    const awareClosed = collabCloseInfo(awareWs)
    for (let i = 1; i <= 7; i++) {
      const inner = encoding.createEncoder()
      encoding.writeVarUint(inner, 1)
      encoding.writeVarUint(inner, 4242)
      encoding.writeVarUint(inner, i)
      encoding.writeVarString(inner, JSON.stringify({ cursor: i }))
      const frame = encoding.createEncoder()
      encoding.writeVarUint(frame, 1)
      encoding.writeVarUint8Array(frame, encoding.toUint8Array(inner))
      awareWs.send(encoding.toUint8Array(frame))
    }
    expect(await withTimeout(awareClosed, 3000)).toEqual({
      code: 1008,
      reason: "Rate limit exceeded",
    })
  })

  test("case-sensitive FTS5 search enforces scan byte budget across indexed and pending paths and yields/aborts asynchronously (ef214b57)", async () => {
    const { baseUrl, tmpVault, instance } = await boot()
    const db = instance.db

    // Build 12 docs of ~512 KiB each (= ~6 MiB > 4 MiB default maxScanBytes) with lowercase "aaa"
    // plus a trailing sentinel doc containing exact-case "AAA".
    const filler = "b".repeat(512 * 1024 - 16)
    const entries: Array<{ path: string; mtimeMs: number; content: string }> = []
    for (let i = 0; i < 12; i++) {
      const rel = `notes/bulk-${String(i).padStart(2, "0")}.md`
      const content = `aaa ${filler}\n`
      const abs = path.join(tmpVault, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, content, "utf8")
      entries.push({ path: rel, mtimeMs: 10_000 + i, content })
    }
    const sentinelRel = "notes/zz-sentinel.md"
    const sentinelContent = "AAA sentinel match\n"
    writeFileSync(path.join(tmpVault, sentinelRel), sentinelContent, "utf8")
    entries.push({ path: sentinelRel, mtimeMs: 20_000, content: sentinelContent })

    db.upsertSearchContentsBatch(entries)
    db.flushSearchIndex()

    // 1. Sync & async case-sensitive FTS5 ("AAA") stop at 4 MiB default budget and omit zz-sentinel.md,
    // matching the non-FTS5 2-char baseline ("AA").
    const ftsSyncHits: string[] = []
    const ftsSyncRes = db.forEachSearchCandidate(
      "AAA",
      { caseSensitive: true },
      (row) => {
        ftsSyncHits.push(row.path)
      }
    )
    expect(ftsSyncRes.budgetExhausted).toBe(true)
    expect(ftsSyncRes.scannedBytes).toBeLessThanOrEqual(4 * 1024 * 1024)
    expect(ftsSyncRes.scannedBytes).toBeGreaterThan(3 * 1024 * 1024)
    expect(ftsSyncHits).toEqual([])

    const ftsAsyncHits: string[] = []
    const ftsAsyncRes = await db.forEachSearchCandidateAsync(
      "AAA",
      { caseSensitive: true },
      (row) => {
        ftsAsyncHits.push(row.path)
      }
    )
    expect(ftsAsyncRes.budgetExhausted).toBe(true)
    expect(ftsAsyncRes.aborted).toBe(false)
    expect(ftsAsyncRes.scannedBytes).toBe(ftsSyncRes.scannedBytes)
    expect(ftsAsyncHits).toEqual([])

    const nonFtsBaselineHits: string[] = []
    const nonFtsBaselineRes = await db.forEachSearchCandidateAsync(
      "AA",
      { caseSensitive: true },
      (row) => {
        nonFtsBaselineHits.push(row.path)
      }
    )
    expect(nonFtsBaselineRes.budgetExhausted).toBe(true)
    expect(nonFtsBaselineHits).toEqual([])

    // End-to-end HTTP search parity: both q=AAA&caseSensitive=1 and q=AA&caseSensitive=1 omit zz-sentinel.md.
    const httpFtsResp = await fetch(
      `${baseUrl}/api/vault/search?q=AAA&caseSensitive=1`
    )
    expect(httpFtsResp.status).toBe(200)
    const httpFtsBody = (await httpFtsResp.json()) as {
      results: Array<{ path: string }>
    }
    expect(httpFtsBody.results).toEqual([])

    const httpNonFtsResp = await fetch(
      `${baseUrl}/api/vault/search?q=AA&caseSensitive=1`
    )
    expect(httpNonFtsResp.status).toBe(200)
    const httpNonFtsBody = (await httpNonFtsResp.json()) as {
      results: Array<{ path: string }>
    }
    expect(httpNonFtsBody.results).toEqual([])

    // Raising maxScanBytes above total corpus (~6.1 MiB) finds zz-sentinel.md cleanly.
    const withinBudgetHits: string[] = []
    const withinBudgetRes = await db.forEachSearchCandidateAsync(
      "AAA",
      { caseSensitive: true, maxScanBytes: 8 * 1024 * 1024 },
      (row) => {
        withinBudgetHits.push(row.path)
      }
    )
    expect(withinBudgetRes.budgetExhausted).toBe(false)
    expect(withinBudgetHits).toEqual([sentinelRel])

    // Case-insensitive FTS5 still returns ordered early matches within the 4 MiB budget.
    const ciHits: string[] = []
    const ciRes = await db.forEachSearchCandidateAsync(
      "AAA",
      { caseSensitive: false, limit: 3 },
      (row) => {
        ciHits.push(row.path)
      }
    )
    expect(ciRes.budgetExhausted).toBe(false)
    expect(ciHits).toEqual([
      "notes/bulk-00.md",
      "notes/bulk-01.md",
      "notes/bulk-02.md",
    ])

    // 2. pendingFtsPaths > 0 merge path enforces the exact same case-sensitive scan byte budget
    // across both dirty and FTS5 candidates and preserves path ASC ordering.
    db.upsertSearchContent(
      "notes/00-dirty-hit.md",
      30_000,
      "AAA early dirty hit\n",
      { ftsQuietDebounceMs: 60_000 }
    )
    db.upsertSearchContent(
      "notes/bulk-03b-dirty-miss.md",
      30_001,
      `aaa ${filler}\n`,
      { ftsQuietDebounceMs: 60_000 }
    )

    const pendingSyncHits: string[] = []
    const pendingSyncRes = db.forEachSearchCandidate(
      "AAA",
      { caseSensitive: true },
      (row) => {
        pendingSyncHits.push(row.path)
      }
    )
    expect(pendingSyncRes.budgetExhausted).toBe(true)
    expect(pendingSyncRes.scannedBytes).toBeLessThanOrEqual(4 * 1024 * 1024)
    expect(pendingSyncHits).toEqual(["notes/00-dirty-hit.md"])

    const pendingAsyncHits: string[] = []
    const pendingAsyncRes = await db.forEachSearchCandidateAsync(
      "AAA",
      { caseSensitive: true },
      (row) => {
        pendingAsyncHits.push(row.path)
      }
    )
    expect(pendingAsyncRes.budgetExhausted).toBe(true)
    expect(pendingAsyncRes.aborted).toBe(false)
    expect(pendingAsyncRes.scannedBytes).toBe(pendingSyncRes.scannedBytes)
    expect(pendingAsyncHits).toEqual(["notes/00-dirty-hit.md"])

    // With higher budget, dirty + FTS5 merge produces deterministic path ASC order.
    const pendingAllHits: string[] = []
    const pendingAllRes = await db.forEachSearchCandidateAsync(
      "AAA",
      { caseSensitive: true, maxScanBytes: 8 * 1024 * 1024, scanChunkSize: 4 },
      (row) => {
        pendingAllHits.push(row.path)
      }
    )
    expect(pendingAllRes.budgetExhausted).toBe(false)
    expect(pendingAllHits).toEqual(["notes/00-dirty-hit.md", sentinelRel])

    // Remove early hit before abort-during-misses checks so visitor is never invoked before abort.
    db.deleteSearchContent("notes/00-dirty-hit.md")
    db.flushSearchIndex()

    // 3. AbortSignal terminates forEachSearchCandidateAsync promptly during case-sensitive FTS5 misses
    // without invoking visitor and without scanning the rest of the corpus (both worker and in-process fallback).
    const workerAbortCtrl = new AbortController()
    const workerAbortVisitor = vi.fn()
    const workerAbortPromise = db.forEachSearchCandidateAsync(
      "AAA",
      {
        caseSensitive: true,
        maxScanBytes: 8 * 1024 * 1024,
        scanChunkSize: 2,
        signal: workerAbortCtrl.signal,
      },
      workerAbortVisitor
    )
    workerAbortCtrl.abort()
    const workerAbortRes = await workerAbortPromise
    expect(workerAbortRes.aborted).toBe(true)
    expect(workerAbortVisitor).not.toHaveBeenCalled()

    const dbInternal = db as unknown as {
      searchWorkerUnavailable: boolean
      stmt: (sql: string) => {
        get: (...args: unknown[]) => unknown
        all: (...args: unknown[]) => unknown[]
        iterate: (...args: unknown[]) => IterableIterator<unknown>
      }
    }
    const origStmt = dbInternal.stmt.bind(db)
    const prevWorkerUnavailable = dbInternal.searchWorkerUnavailable
    dbInternal.searchWorkerUnavailable = true

    // 3a. In-process fallback: event-loop yield allows a queued setImmediate(() => controller.abort()) to stop mid-scan.
    let batchFetchesOnYieldAbort = 0
    const yieldAbortSpy = vi
      .spyOn(dbInternal, "stmt")
      .mockImplementation((sql: string) => {
        const prepared = origStmt(sql)
        if (sql === getFtsCleanBodiesBatchSql(true)) {
          return {
            ...prepared,
            get: (...args: unknown[]) => prepared.get(...args),
            all: (...args: unknown[]) => {
              batchFetchesOnYieldAbort++
              return prepared.all(...args)
            },
            iterate: (...args: unknown[]) => prepared.iterate(...args),
          }
        }
        return prepared
      })
    try {
      const yieldController = new AbortController()
      const yieldVisitor = vi.fn()
      const scanPromise = db.forEachSearchCandidateAsync(
        "AAA",
        {
          caseSensitive: true,
          maxScanBytes: 8 * 1024 * 1024,
          scanChunkSize: 2,
          signal: yieldController.signal,
        },
        yieldVisitor
      )
      setImmediate(() => yieldController.abort())
      const yieldAbortRes = await scanPromise
      expect(yieldAbortRes.aborted).toBe(true)
      expect(yieldVisitor).not.toHaveBeenCalled()
      expect(batchFetchesOnYieldAbort).toBeGreaterThan(0)
      expect(batchFetchesOnYieldAbort).toBeLessThan(6)
    } finally {
      yieldAbortSpy.mockRestore()
    }

    // 3b. Synchronous abort triggered during a batched case-sensitive miss stops on the very next batch
    // (before fetching remaining batches and without invoking visitor).
    const midMissController = new AbortController()
    let batchFetchesOnMidMissAbort = 0
    const midMissSpy = vi
      .spyOn(dbInternal, "stmt")
      .mockImplementation((sql: string) => {
        const prepared = origStmt(sql)
        if (sql === getFtsCleanBodiesBatchSql(true)) {
          return {
            ...prepared,
            get: (...args: unknown[]) => prepared.get(...args),
            all: (...args: unknown[]) => {
              batchFetchesOnMidMissAbort++
              const rows = prepared.all(...args)
              if (batchFetchesOnMidMissAbort === 2) {
                midMissController.abort()
              }
              return rows
            },
            iterate: (...args: unknown[]) => prepared.iterate(...args),
          }
        }
        return prepared
      })
    try {
      const midMissVisitor = vi.fn()
      const midMissRes = await db.forEachSearchCandidateAsync(
        "AAA",
        {
          caseSensitive: true,
          maxScanBytes: 8 * 1024 * 1024,
          scanChunkSize: 2,
          signal: midMissController.signal,
        },
        midMissVisitor
      )
      expect(midMissRes.aborted).toBe(true)
      expect(midMissVisitor).not.toHaveBeenCalled()
      expect(batchFetchesOnMidMissAbort).toBe(2)
    } finally {
      midMissSpy.mockRestore()
      dbInternal.searchWorkerUnavailable = prevWorkerUnavailable
    }
  }, 30_000)

  test("fallback search uses single-pass page queries, offloads async scans to read-only worker, and enforces maxScanBytes/limit/abort (a0209089 / ceca8d65)", async () => {
    const { baseUrl, tmpVault, instance } = await boot()
    const db = instance.db

    // Seed 12 large docs (512 KiB exact each = 6 MiB total > 4 MiB default maxScanBytes)
    // sorting first under 00-bulk/, plus a trailing sentinel doc matching all fallback modes.
    const bulkSize = 512 * 1024
    const bulkContent = "x".repeat(bulkSize)
    const bulkEntries: Array<{ path: string; mtimeMs: number; content: string }> = []
    for (let i = 0; i < 12; i++) {
      const rel = `00-bulk/doc-${String(i).padStart(2, "0")}.md`
      const abs = path.join(tmpVault, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, bulkContent, "utf8")
      bulkEntries.push({ path: rel, mtimeMs: 10_000 + i, content: bulkContent })
    }
    const sentinelRel = "00-bulk/zz-sentinel.md"
    const sentinelContent = "a A É PendingFallbackToken sentinel\n"
    writeFileSync(path.join(tmpVault, sentinelRel), sentinelContent, "utf8")
    bulkEntries.push({ path: sentinelRel, mtimeMs: 20_000, content: sentinelContent })

    db.upsertSearchContentsBatch(bulkEntries)
    db.flushSearchIndex()

    const dbInternal = db as unknown as {
      stmt: (sql: string) => {
        get: (...args: unknown[]) => unknown
        all: (...args: unknown[]) => unknown[]
        iterate: (...args: unknown[]) => IterableIterator<unknown>
      }
    }
    const origStmt = dbInternal.stmt.bind(db)

    let scanPageQueries: string[] = []
    let nPlusOneBodyFetchCount = 0
    let ftsQueryCount = 0
    const spy = vi.spyOn(dbInternal, "stmt").mockImplementation((sql: string) => {
      const prepared = origStmt(sql)
      if (/FROM document_search_fts\b/i.test(sql)) {
        ftsQueryCount++
      }
      if (/FROM document_search_content\s+(?:WHERE path > \?\s+)?ORDER BY path ASC/i.test(sql)) {
        scanPageQueries.push(sql)
      }
      if (/FROM document_search_content\s+WHERE rowid = \?/i.test(sql)) {
        return {
          ...prepared,
          get: (...args: unknown[]) => {
            nPlusOneBodyFetchCount++
            return prepared.get(...args)
          },
          all: (...args: unknown[]) => prepared.all(...args),
          iterate: (...args: unknown[]) => prepared.iterate(...args),
        }
      }
      return prepared
    })

    const resetCounters = () => {
      scanPageQueries = []
      nPlusOneBodyFetchCount = 0
      ftsQueryCount = 0
    }

    try {
      // Budget fits exactly 2 bulk docs (1,048,576 bytes); the 3rd doc (total 1,572,864 > 1,500,000)
      // must stop on budget exhaustion with exact scannedBytes accounting.
      const twoDocBudget = 1_500_000
      const modes: Array<{
        label: string
        needle: string
        caseSensitive: boolean
      }> = [
        { label: "short ASCII CI (ascii-lower)", needle: "a", caseSensitive: false },
        { label: "short Unicode CI (js-unicode-lower)", needle: "é", caseSensitive: false },
        { label: "short CS (exact)", needle: "A", caseSensitive: true },
      ]

      for (const mode of modes) {
        resetCounters()
        const syncHits: string[] = []
        const syncRes = db.forEachSearchCandidate(
          mode.needle,
          { caseSensitive: mode.caseSensitive, maxScanBytes: twoDocBudget, scanChunkSize: 32 },
          (row) => {
            syncHits.push(row.path)
          }
        )
        expect(syncRes.budgetExhausted, mode.label).toBe(true)
        expect(syncRes.scannedBytes, mode.label).toBe(2 * bulkSize)
        expect(syncHits, mode.label).toEqual([])
        // Single-pass page query: zero N+1 WHERE rowid = ? lookups and uses stored content_bytes.
        expect(nPlusOneBodyFetchCount, mode.label).toBe(0)
        expect(scanPageQueries.length, mode.label).toBe(1)
        expect(scanPageQueries[0], mode.label).toMatch(/\bcontent_bytes\b/i)
        expect(scanPageQueries[0], mode.label).not.toMatch(/\bOCTET_LENGTH\(/i)
        expect(scanPageQueries[0], mode.label).toMatch(/matched_content/i)

        // Async fallback offloads to the read-only SQLite worker (zero main-thread fallback queries).
        resetCounters()
        const workerScansBefore = db.searchWorkerScanCount
        const asyncHits: string[] = []
        const asyncRes = await db.forEachSearchCandidateAsync(
          mode.needle,
          { caseSensitive: mode.caseSensitive, maxScanBytes: twoDocBudget, scanChunkSize: 32 },
          (row) => {
            asyncHits.push(row.path)
          }
        )
        expect(asyncRes.budgetExhausted, mode.label).toBe(true)
        expect(asyncRes.aborted, mode.label).toBe(false)
        expect(asyncRes.scannedBytes, mode.label).toBe(2 * bulkSize)
        expect(asyncHits, mode.label).toEqual([])
        expect(db.searchWorkerScanCount, mode.label).toBeGreaterThan(workerScansBefore)
        expect(scanPageQueries.length, mode.label).toBe(0)
        expect(nPlusOneBodyFetchCount, mode.label).toBe(0)

        // Tight budget smaller than the first row stops immediately with 0 scanned bytes.
        resetCounters()
        const zeroRes = await db.forEachSearchCandidateAsync(
          mode.needle,
          { caseSensitive: mode.caseSensitive, maxScanBytes: 100, scanChunkSize: 32 },
          () => undefined
        )
        expect(zeroRes.budgetExhausted, mode.label).toBe(true)
        expect(zeroRes.scannedBytes, mode.label).toBe(0)
        expect(scanPageQueries.length, mode.label).toBe(0)

        // Raising maxScanBytes above the full corpus finds zz-sentinel.md (including Unicode case folding).
        resetCounters()
        const fullHits: string[] = []
        const fullRes = await db.forEachSearchCandidateAsync(
          mode.needle,
          { caseSensitive: mode.caseSensitive, maxScanBytes: 8 * 1024 * 1024 },
          (row) => {
            fullHits.push(row.path)
          }
        )
        expect(fullRes.budgetExhausted, mode.label).toBe(false)
        expect(fullHits, mode.label).toContain(sentinelRel)
      }

      // Pending-FTS fallback (> MAX_PENDING_FTS_PATHS = 32 pending paths forces 3+ char query onto fallback).
      for (let i = 0; i < 34; i++) {
        db.upsertSearchContent(
          `01-pending/p-${String(i).padStart(2, "0")}.md`,
          30_000 + i,
          `pending doc ${i}\n`,
          { ftsQuietDebounceMs: 60_000 }
        )
      }
      expect(db.pendingFtsCount).toBeGreaterThan(32)

      resetCounters()
      const pendingSyncHits: string[] = []
      const pendingSyncRes = db.forEachSearchCandidate(
        "PendingFallbackToken",
        { caseSensitive: false, maxScanBytes: twoDocBudget, scanChunkSize: 32 },
        (row) => {
          pendingSyncHits.push(row.path)
        }
      )
      expect(ftsQueryCount).toBe(0)
      expect(pendingSyncRes.budgetExhausted).toBe(true)
      expect(pendingSyncRes.scannedBytes).toBe(2 * bulkSize)
      expect(pendingSyncHits).toEqual([])
      expect(nPlusOneBodyFetchCount).toBe(0)
      expect(scanPageQueries.length).toBe(1)

      resetCounters()
      const workerBeforePending = db.searchWorkerScanCount
      const pendingAsyncHits: string[] = []
      const pendingAsyncRes = await db.forEachSearchCandidateAsync(
        "PendingFallbackToken",
        { caseSensitive: false, maxScanBytes: twoDocBudget, scanChunkSize: 32 },
        (row) => {
          pendingAsyncHits.push(row.path)
        }
      )
      expect(ftsQueryCount).toBe(0)
      expect(pendingAsyncRes.budgetExhausted).toBe(true)
      expect(pendingAsyncRes.aborted).toBe(false)
      expect(pendingAsyncRes.scannedBytes).toBe(2 * bulkSize)
      expect(pendingAsyncHits).toEqual([])
      expect(db.searchWorkerScanCount).toBeGreaterThan(workerBeforePending)
      expect(scanPageQueries.length).toBe(0)

      // Clean up pending docs before HTTP & early-stop checks.
      db.deleteSearchContentsBatch(
        Array.from({ length: 34 }, (_, i) => `01-pending/p-${String(i).padStart(2, "0")}.md`)
      )
      db.flushSearchIndex()

      // End-to-end HTTP search enforces default 4 MiB budget before zz-sentinel.md across all 3 short modes.
      for (const qs of ["q=a&caseSensitive=0", "q=%C3%A9&caseSensitive=0", "q=A&caseSensitive=1"]) {
        resetCounters()
        const workerBeforeHttp = db.searchWorkerScanCount
        const resp = await fetch(`${baseUrl}/api/vault/search?${qs}`)
        expect(resp.status).toBe(200)
        const json = (await resp.json()) as { results: Array<{ path: string }> }
        expect(json.results.map((r) => r.path)).not.toContain(sentinelRel)
        expect(db.searchWorkerScanCount).toBeGreaterThan(workerBeforeHttp)
        expect(scanPageQueries.length).toBe(0)
      }

      // Seed 6 small matching docs sorting before 00-bulk/ to test limit, visitor===false, and ORDER BY path ASC.
      const earlyPaths = Array.from(
        { length: 6 },
        (_, i) => `00-a-early/e-${String(i).padStart(2, "0")}.md`
      )
      db.upsertSearchContentsBatch(
        earlyPaths.map((rel, i) => ({
          path: rel,
          mtimeMs: 40_000 + i,
          content: `early ${i} a A É\n`,
        }))
      )
      db.flushSearchIndex()

      // emitted >= safeLimit stops cleanly in path ASC order without hitting the large bulk docs.
      resetCounters()
      const limitSyncHits: string[] = []
      const limitSyncRes = db.forEachSearchCandidate(
        "é",
        { caseSensitive: false, limit: 2, scanChunkSize: 32 },
        (row) => {
          limitSyncHits.push(row.path)
        }
      )
      expect(limitSyncRes.budgetExhausted).toBe(false)
      expect(limitSyncHits).toEqual(earlyPaths.slice(0, 2))
      expect(nPlusOneBodyFetchCount).toBe(0)

      resetCounters()
      const limitAsyncHits: string[] = []
      const limitAsyncRes = await db.forEachSearchCandidateAsync(
        "a",
        { caseSensitive: false, limit: 2, scanChunkSize: 32 },
        (row) => {
          limitAsyncHits.push(row.path)
        }
      )
      expect(limitAsyncRes.budgetExhausted).toBe(false)
      expect(limitAsyncRes.aborted).toBe(false)
      expect(limitAsyncHits).toEqual(earlyPaths.slice(0, 2))
      expect(limitAsyncRes.scannedBytes).toBe(limitSyncRes.scannedBytes)

      // visitor returning false stops immediately after the first match.
      resetCounters()
      const stopSyncHits: string[] = []
      db.forEachSearchCandidate(
        "A",
        { caseSensitive: true, limit: 10, scanChunkSize: 32 },
        (row) => {
          stopSyncHits.push(row.path)
          return false
        }
      )
      expect(stopSyncHits).toEqual([earlyPaths[0]])
      expect(nPlusOneBodyFetchCount).toBe(0)

      resetCounters()
      const stopAsyncHits: string[] = []
      await db.forEachSearchCandidateAsync(
        "A",
        { caseSensitive: true, limit: 10, scanChunkSize: 32 },
        (row) => {
          stopAsyncHits.push(row.path)
          return false
        }
      )
      expect(stopAsyncHits).toEqual([earlyPaths[0]])
    } finally {
      spy.mockRestore()
    }

    // AbortSignal cancellation stops an in-flight worker scan promptly without invoking visitor.
    const abortController = new AbortController()
    const abortVisitor = vi.fn()
    const abortPromise = db.forEachSearchCandidateAsync(
      "z",
      {
        caseSensitive: false,
        maxScanBytes: 8 * 1024 * 1024,
        scanChunkSize: 2,
        signal: abortController.signal,
      },
      abortVisitor
    )
    abortController.abort()
    const abortRes = await abortPromise
    expect(abortRes.aborted).toBe(true)
    expect(abortVisitor).not.toHaveBeenCalled()

    // Deleting and mutating rows is immediately reflected on subsequent worker scans (WAL visibility).
    db.deleteSearchContent("00-a-early/e-01.md")
    db.upsertSearchContent(
      "00-a-early/e-02.md",
      50_000,
      `grown a ${"g".repeat(200)}\n`
    )
    const afterMutateHits: string[] = []
    const afterMutateRes = await db.forEachSearchCandidateAsync(
      "a",
      { caseSensitive: false, maxScanBytes: 60, scanChunkSize: 32 },
      (row) => {
        afterMutateHits.push(row.path)
      }
    )
    expect(afterMutateHits).toEqual(["00-a-early/e-00.md"])
    expect(afterMutateRes.budgetExhausted).toBe(true)
    expect(afterMutateRes.scannedBytes).toBeLessThanOrEqual(60)
  })

  test("configures SQLite WAL synchronous=NORMAL by default, supports opt-in FULL, and parses HAVOC_SQLITE_SYNCHRONOUS", async () => {
    const defaultVault = tempDir("havoc-wal-default-")
    const defaultDb = new HavocDatabase(defaultVault)
    cleanups.push(async () => {
      defaultDb.close()
    })

    const journalRow = defaultDb.db
      .prepare("PRAGMA journal_mode")
      .get() as { journal_mode: string }
    const syncRow = defaultDb.db
      .prepare("PRAGMA synchronous")
      .get() as { synchronous: number }
    expect(journalRow.journal_mode.toLowerCase()).toBe("wal")
    expect(Number(syncRow.synchronous)).toBe(1)

    const fullVault = tempDir("havoc-wal-full-")
    const fullDb = new HavocDatabase(fullVault, { sqliteSynchronous: "FULL" })
    cleanups.push(async () => {
      fullDb.close()
    })
    const fullSyncRow = fullDb.db
      .prepare("PRAGMA synchronous")
      .get() as { synchronous: number }
    expect(Number(fullSyncRow.synchronous)).toBe(2)

    const prevEnv = process.env.HAVOC_SQLITE_SYNCHRONOUS
    try {
      delete process.env.HAVOC_SQLITE_SYNCHRONOUS
      expect(loadConfig().sqliteSynchronous).toBe("NORMAL")

      process.env.HAVOC_SQLITE_SYNCHRONOUS = "full"
      expect(loadConfig().sqliteSynchronous).toBe("FULL")

      process.env.HAVOC_SQLITE_SYNCHRONOUS = "FULL"
      expect(loadConfig().sqliteSynchronous).toBe("FULL")

      process.env.HAVOC_SQLITE_SYNCHRONOUS = "  Full  "
      expect(loadConfig().sqliteSynchronous).toBe("FULL")

      process.env.HAVOC_SQLITE_SYNCHRONOUS = "normal"
      expect(loadConfig().sqliteSynchronous).toBe("NORMAL")

      process.env.HAVOC_SQLITE_SYNCHRONOUS = "OFF"
      expect(loadConfig().sqliteSynchronous).toBe("NORMAL")

      process.env.HAVOC_SQLITE_SYNCHRONOUS = "invalid-mode"
      expect(loadConfig().sqliteSynchronous).toBe("NORMAL")

      process.env.HAVOC_SQLITE_SYNCHRONOUS = "full"
      const { instance } = await boot()
      const bootedSyncRow = instance.db.db
        .prepare("PRAGMA synchronous")
        .get() as { synchronous: number }
      expect(instance.config.sqliteSynchronous).toBe("FULL")
      expect(Number(bootedSyncRow.synchronous)).toBe(2)
    } finally {
      if (prevEnv === undefined) {
        delete process.env.HAVOC_SQLITE_SYNCHRONOUS
      } else {
        process.env.HAVOC_SQLITE_SYNCHRONOUS = prevEnv
      }
    }
  })

  test("persistDocumentSave commits atomically in one transaction, rolls back all writes on SQL error, and isolates RevisionQuotaError via savepoint", async () => {
    const vaultDir = tempDir("havoc-persist-save-")
    const db = new HavocDatabase(vaultDir, { maxRevisionTotalBytes: 200 })
    cleanups.push(async () => {
      db.close()
    })

    // 1. Happy path: commits documents, document_search_content, and revisions in a single outer transaction,
    // and schedules FTS drain only after COMMIT succeeds.
    const events: string[] = []
    const origExec = db.db.exec.bind(db.db)
    const execSpy = vi.spyOn(db.db, "exec").mockImplementation((sql: string) => {
      events.push(`sql:${sql.trim()}`)
      return origExec(sql)
    })
    const dbInternals = db as unknown as {
      scheduleFtsDrain: (now?: number) => void
    }
    const origSchedule = dbInternals.scheduleFtsDrain.bind(db)
    const scheduleSpy = vi
      .spyOn(dbInternals, "scheduleFtsDrain")
      .mockImplementation((now?: number) => {
        events.push("scheduleFtsDrain")
        return origSchedule(now)
      })
    const saved = db.persistDocumentSave({
      document: {
        path: "notes/atomic.md",
        title: "atomic",
        kind: "note",
        frontmatterJson: null,
        author: "alice",
      },
      mtimeMs: 123456,
      content: "AlphaUniqueBody\n",
      ftsQuietDebounceMs: 25,
      revision: {
        message: "initial save",
        author: "alice",
      },
    })
    execSpy.mockRestore()
    scheduleSpy.mockRestore()

    expect(events.filter((e) => e === "sql:BEGIN IMMEDIATE")).toHaveLength(1)
    expect(events.filter((e) => e === "sql:COMMIT")).toHaveLength(1)
    expect(events).toContain("sql:SAVEPOINT persist_doc_save_revision")
    expect(events).toContain("sql:RELEASE SAVEPOINT persist_doc_save_revision")
    expect(events.indexOf("scheduleFtsDrain")).toBeGreaterThan(
      events.indexOf("sql:COMMIT")
    )
    expect(saved.revisionQuotaExceeded).toBe(false)
    expect(saved.revision).not.toBeNull()
    expect(saved.revision!.message).toBe("initial save")
    expect(db.getDocument("notes/atomic.md")?.title).toBe("atomic")
    expect(db.listSearchIndexMeta().get("notes/atomic.md")).toBe(123456)
    expect(db.listRevisions("notes/atomic.md")).toHaveLength(1)
    expect(db.pendingFtsCount).toBe(1)

    db.flushSearchIndex()
    expect(db.pendingFtsCount).toBe(0)
    expect(db.querySearchIndex("AlphaUniqueBody").map((r) => r.path)).toEqual([
      "notes/atomic.md",
    ])

    // 2. Unexpected SQL error during revision insert rolls back ALL THREE writes and skips FTS dirty scheduling.
    db.db.exec(`
      CREATE TRIGGER fail_revision_insert
      BEFORE INSERT ON revisions
      WHEN NEW.doc_path = 'notes/rollback.md'
      BEGIN
        SELECT RAISE(ABORT, 'simulated revision sql error');
      END;
    `)
    expect(() =>
      db.persistDocumentSave({
        document: {
          path: "notes/rollback.md",
          title: "rollback",
          kind: "note",
          frontmatterJson: null,
          author: "bob",
        },
        mtimeMs: 222222,
        content: "RollbackBodyToken\n",
        revision: {
          message: "should fail",
          author: "bob",
        },
      })
    ).toThrow(/simulated revision sql error/)

    expect(db.getDocument("notes/rollback.md")).toBeUndefined()
    expect(db.listSearchIndexMeta().has("notes/rollback.md")).toBe(false)
    expect(db.listRevisions("notes/rollback.md")).toHaveLength(0)
    expect(db.pendingFtsCount).toBe(0)
    db.db.exec(`DROP TRIGGER fail_revision_insert;`)

    // 3. RevisionQuotaError rolls back ONLY the revision savepoint while committing documents & search content.
    const oversizedBody = `QuotaPreservedToken ${"x".repeat(300)}\n`
    const quotaExecSpy = vi.spyOn(db.db, "exec")
    const quotaResult = db.persistDocumentSave({
      document: {
        path: "notes/quota-doc.md",
        title: "quota-doc",
        kind: "note",
        frontmatterJson: null,
        author: "carol",
      },
      mtimeMs: 333333,
      content: oversizedBody,
      revision: {
        message: "too large for quota",
        author: "carol",
      },
    })
    const quotaOps = quotaExecSpy.mock.calls.map(([sql]) => String(sql).trim())
    quotaExecSpy.mockRestore()
    expect(quotaOps).toContain("SAVEPOINT persist_doc_save_revision")
    expect(quotaOps).toContain("ROLLBACK TO SAVEPOINT persist_doc_save_revision")
    expect(quotaOps).toContain("RELEASE SAVEPOINT persist_doc_save_revision")
    expect(quotaOps).toContain("COMMIT")
    expect(quotaOps).not.toContain("ROLLBACK")
    expect(quotaResult.revision).toBeNull()
    expect(quotaResult.revisionQuotaExceeded).toBe(true)
    expect(db.getDocument("notes/quota-doc.md")?.last_author).toBe("carol")
    expect(db.listSearchIndexMeta().get("notes/quota-doc.md")).toBe(333333)
    expect(db.listRevisions("notes/quota-doc.md")).toHaveLength(0)
    // Existing revision from step 1 was not evicted or corrupted.
    expect(db.listRevisions("notes/atomic.md")).toHaveLength(1)
    db.flushSearchIndex()
    expect(db.querySearchIndex("QuotaPreservedToken").map((r) => r.path)).toEqual([
      "notes/quota-doc.md",
    ])

    // 4. Graceful shutdown runs WAL truncate checkpoint cleanly and data survives reopen.
    const closeExecSpy = vi.spyOn(db.db, "exec")
    db.close()
    expect(
      closeExecSpy.mock.calls.some(([sql]) =>
        String(sql).includes("PRAGMA wal_checkpoint(TRUNCATE)")
      )
    ).toBe(true)
    closeExecSpy.mockRestore()

    const reopened = new HavocDatabase(vaultDir)
    cleanups.push(async () => {
      reopened.close()
    })
    expect(reopened.getDocument("notes/quota-doc.md")?.title).toBe("quota-doc")
    expect(reopened.listRevisions("notes/atomic.md")).toHaveLength(1)
  })

  test("drainFtsSlice batches > MAX_PENDING_FTS_PATHS documents in one transaction per slice and guarantees forward progress", async () => {
    const db = new HavocDatabase(":memory:")
    cleanups.push(async () => db.close())
    expect(db.hasFts5Trigram).toBe(true)

    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    try {
      const docCount = MAX_PENDING_FTS_PATHS * 2 // 64 > 32
      const entries = Array.from({ length: docCount }, (_, i) => ({
        path: `notes/batch-${String(i).padStart(3, "0")}.md`,
        mtimeMs: 1000 + i,
        content: `BatchDrainDoc${String(i).padStart(3, "0")} unique body text\n`,
      }))
      db.upsertSearchContentsBatch(entries)
      expect(db.pendingFtsCount).toBe(docCount)

      const sqlOps: string[] = []
      const origExec = db.db.exec.bind(db.db)
      const execSpy = vi
        .spyOn(db.db, "exec")
        .mockImplementation((sql: string) => {
          sqlOps.push(sql.trim())
          return origExec(sql)
        })

      try {
        // First 20ms tick should index multiple documents inside ONE transaction.
        vi.advanceTimersByTime(20)
        const indexedFirstTick = docCount - db.pendingFtsCount
        expect(indexedFirstTick).toBeGreaterThan(1)
        expect(sqlOps.filter((op) => op.startsWith("BEGIN"))).toHaveLength(1)
        expect(sqlOps.filter((op) => op === "COMMIT")).toHaveLength(1)
        expect(db.ftsChunkWriteCount).toBe(indexedFirstTick)

        let ticks = 1
        while (db.pendingFtsCount > 0 && ticks < docCount) {
          vi.advanceTimersByTime(20)
          ticks++
        }
        expect(db.pendingFtsCount).toBe(0)
        // Must drain far faster than 1 chunk per 20ms tick (64 ticks).
        expect(ticks).toBeLessThan(Math.floor(docCount / 2))
        // Exactly one transaction per slice tick, not one per document.
        expect(sqlOps.filter((op) => op.startsWith("BEGIN"))).toHaveLength(ticks)
        expect(sqlOps.filter((op) => op === "COMMIT")).toHaveLength(ticks)
        expect(db.ftsChunkWriteCount).toBe(docCount)
        expect(db.ftsIndexRebuildCount).toBe(docCount)
        expect(db.countFtsChunks()).toBe(docCount)
      } finally {
        execSpy.mockRestore()
      }

      // FTS5 readiness is restored and indexed documents resolve cleanly.
      expect(
        db.querySearchIndex("BatchDrainDoc000").map((r) => r.path)
      ).toEqual(["notes/batch-000.md"])
      expect(
        db.querySearchIndex("BatchDrainDoc063").map((r) => r.path)
      ).toEqual(["notes/batch-063.md"])

      // Forward-progress guarantee: even if a single chunk exceeds the 4ms budget,
      // the slice still processes at least one chunk so large chunks never stall.
      db.upsertSearchContent("notes/slow-a.md", 5000, "SlowProgressTokenA", {
        ftsQuietDebounceMs: 0,
      })
      db.upsertSearchContent("notes/slow-b.md", 5001, "SlowProgressTokenB", {
        ftsQuietDebounceMs: 0,
      })
      expect(db.pendingFtsCount).toBe(2)

      let perfCalls = 0
      const perfSpy = vi
        .spyOn(performance, "now")
        .mockImplementation(() => {
          perfCalls++
          // First call is startMs (1000); subsequent calls immediately exceed 4ms budget.
          return perfCalls === 1 ? 1000 : 1010
        })
      try {
        vi.advanceTimersByTime(20)
        expect(db.pendingFtsCount).toBe(1)
        expect(db.ftsChunkWriteCount).toBe(docCount + 1)
      } finally {
        perfSpy.mockRestore()
      }

      vi.advanceTimersByTime(20)
      expect(db.pendingFtsCount).toBe(0)
      expect(db.ftsChunkWriteCount).toBe(docCount + 2)
      expect(
        db.querySearchIndex("SlowProgressTokenA").map((r) => r.path)
      ).toEqual(["notes/slow-a.md"])
      expect(
        db.querySearchIndex("SlowProgressTokenB").map((r) => r.path)
      ).toEqual(["notes/slow-b.md"])
    } finally {
      db.flushSearchIndex()
      vi.useRealTimers()
    }
  })

  test("incremental drainFtsSlice matches flushSearchIndex on multi-chunk and shrinking documents", async () => {
    const dbDrain = new HavocDatabase(":memory:")
    const dbFlush = new HavocDatabase(":memory:")
    cleanups.push(async () => {
      dbDrain.close()
      dbFlush.close()
    })

    const docPath = "chapters/multi-chunk.md"
    const step = FTS_CHUNK_CHARS - FTS_CHUNK_OVERLAP_CHARS
    const patchString = (base: string, at: number, insert: string): string =>
      base.slice(0, at) + insert + base.slice(at + insert.length)

    let largeDoc = "b".repeat(FTS_CHUNK_CHARS * 4 + 512)
    largeDoc = patchString(largeDoc, 32, "HEAD_CHUNK_TOKEN_111")
    largeDoc = patchString(largeDoc, FTS_CHUNK_CHARS - 8, "BOUNDARY_TOKEN_222")
    largeDoc = patchString(largeDoc, step * 2 + 64, "MIDDLE_CHUNK_TOKEN_333")
    largeDoc = patchString(largeDoc, FTS_CHUNK_CHARS * 4 + 64, "TAIL_CHUNK_TOKEN_444")

    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    try {
      dbDrain.upsertSearchContent(docPath, 1000, largeDoc, {
        ftsQuietDebounceMs: 0,
      })
      dbFlush.upsertSearchContent(docPath, 1000, largeDoc, {
        ftsQuietDebounceMs: 0,
      })
      dbFlush.flushSearchIndex()

      // Force tick 1 to stop after 2 chunks so multi-tick resumption is exercised
      // alongside multi-chunk batching inside each slice transaction.
      let nowValue = 0
      const perfSpy = vi
        .spyOn(performance, "now")
        .mockImplementation(() => {
          const current = nowValue
          nowValue += 2 // 0 (start), 2 (chunk 0 ok), 4 (chunk 1 ok), 6 (>=4 stop)
          return current
        })
      try {
        vi.advanceTimersByTime(20)
        expect(dbDrain.pendingFtsCount).toBe(1)
        expect(dbDrain.ftsChunkWriteCount).toBeGreaterThanOrEqual(2)
        expect(dbDrain.ftsChunkWriteCount).toBeLessThan(
          dbFlush.ftsChunkWriteCount
        )
      } finally {
        perfSpy.mockRestore()
      }

      // Finish remaining chunks incrementally.
      for (let i = 0; i < 20 && dbDrain.pendingFtsCount > 0; i++) {
        vi.advanceTimersByTime(20)
      }
      expect(dbDrain.pendingFtsCount).toBe(0)
      expect(dbDrain.ftsChunkWriteCount).toBe(dbFlush.ftsChunkWriteCount)
      expect(dbDrain.ftsChunkDeleteCount).toBe(dbFlush.ftsChunkDeleteCount)
      expect(dbDrain.countFtsChunks(docPath)).toBe(
        dbFlush.countFtsChunks(docPath)
      )
      for (const token of [
        "HEAD_CHUNK_TOKEN_111",
        "BOUNDARY_TOKEN_222",
        "MIDDLE_CHUNK_TOKEN_333",
        "TAIL_CHUNK_TOKEN_444",
      ]) {
        expect(dbDrain.querySearchIndex(token).map((r) => r.path)).toEqual(
          dbFlush.querySearchIndex(token).map((r) => r.path)
        )
      }

      // Shrink the document to a single short chunk and verify trailing stale deletions
      // match flushSearchIndex across incremental ticks.
      const shrunkContent = "SHRUNK_SINGLE_CHUNK_TOKEN_999"
      dbDrain.upsertSearchContent(docPath, 2000, shrunkContent, {
        ftsQuietDebounceMs: 0,
      })
      dbFlush.upsertSearchContent(docPath, 2000, shrunkContent, {
        ftsQuietDebounceMs: 0,
      })
      dbFlush.flushSearchIndex()

      for (let i = 0; i < 20 && dbDrain.pendingFtsCount > 0; i++) {
        vi.advanceTimersByTime(20)
      }
      expect(dbDrain.pendingFtsCount).toBe(0)
      expect(dbDrain.ftsChunkWriteCount).toBe(dbFlush.ftsChunkWriteCount)
      expect(dbDrain.ftsChunkDeleteCount).toBe(dbFlush.ftsChunkDeleteCount)
      expect(dbDrain.ftsChunkDeleteCount).toBeGreaterThanOrEqual(4)
      expect(dbDrain.countFtsChunks(docPath)).toBe(1)
      expect(
        dbDrain.querySearchIndex(shrunkContent).map((r) => r.path)
      ).toEqual([docPath])
      expect(dbDrain.querySearchIndex("TAIL_CHUNK_TOKEN_444")).toEqual([])
      expect(dbDrain.querySearchIndex("MIDDLE_CHUNK_TOKEN_333")).toEqual([])
    } finally {
      dbDrain.flushSearchIndex()
      dbFlush.flushSearchIndex()
      vi.useRealTimers()
    }
  })

  test("drainFtsSlice rolls back cleanly on mid-slice write and COMMIT errors without losing paths or inflating counters", async () => {
    const db = new HavocDatabase(":memory:")
    cleanups.push(async () => db.close())
    const dbInternals = db as unknown as {
      drainFtsSlice: () => void
      ftsChunkProgress: Map<string, unknown>
    }

    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      // Part 1: Mid-slice write error after doc-a succeeds inside the same transaction.
      db.upsertSearchContentsBatch([
        { path: "notes/doc-a.md", mtimeMs: 1000, content: "RollbackAlphaToken" },
        { path: "notes/doc-b.md", mtimeMs: 1001, content: "RollbackBetaToken" },
        { path: "notes/doc-c.md", mtimeMs: 1002, content: "RollbackGammaToken" },
      ])
      expect(db.pendingFtsCount).toBe(3)

      const docBRow = db.db
        .prepare(`SELECT rowid FROM document_search_content WHERE path = ?`)
        .get("notes/doc-b.md") as { rowid: number }
      db.db.exec(`
        CREATE TRIGGER fail_fts_chunk_insert
        BEFORE INSERT ON document_search_fts_chunks
        WHEN NEW.doc_rowid = ${Number(docBRow.rowid)}
        BEGIN
          SELECT RAISE(ABORT, 'simulated mid-slice fts error');
        END;
      `)

      const writesBefore = db.ftsChunkWriteCount
      const deletesBefore = db.ftsChunkDeleteCount
      const rebuildsBefore = db.ftsIndexRebuildCount
      const sqlOps: string[] = []
      const origExec = db.db.exec.bind(db.db)
      const execSpy = vi
        .spyOn(db.db, "exec")
        .mockImplementation((sql: string) => {
          sqlOps.push(sql.trim())
          return origExec(sql)
        })

      try {
        vi.advanceTimersByTime(20)
      } finally {
        execSpy.mockRestore()
      }

      expect(sqlOps.some((op) => op.startsWith("BEGIN"))).toBe(true)
      expect(sqlOps).toContain("ROLLBACK")
      expect(sqlOps).not.toContain("COMMIT")
      expect(errSpy).toHaveBeenCalled()
      // All 3 paths (including doc-a which finished before doc-b failed) remain pending.
      expect(db.pendingFtsCount).toBe(3)
      expect(dbInternals.ftsChunkProgress.size).toBe(0)
      // Counters are NOT inflated by rolled-back writes, and SQLite has 0 chunks.
      expect(db.ftsChunkWriteCount).toBe(writesBefore)
      expect(db.ftsChunkDeleteCount).toBe(deletesBefore)
      expect(db.ftsIndexRebuildCount).toBe(rebuildsBefore)
      expect(db.countFtsChunks()).toBe(0)

      // Dropping the failing trigger and retrying drains all 3 cleanly.
      db.db.exec(`DROP TRIGGER fail_fts_chunk_insert;`)
      dbInternals.drainFtsSlice()
      expect(db.pendingFtsCount).toBe(0)
      expect(db.ftsChunkWriteCount).toBe(writesBefore + 3)
      expect(db.ftsIndexRebuildCount).toBe(rebuildsBefore + 3)
      expect(db.countFtsChunks()).toBe(3)
      expect(
        db.querySearchIndex("RollbackAlphaToken").map((r) => r.path)
      ).toEqual(["notes/doc-a.md"])
      expect(
        db.querySearchIndex("RollbackBetaToken").map((r) => r.path)
      ).toEqual(["notes/doc-b.md"])

      // Part 2: COMMIT failure rolls back both chunk writes and stale chunk deletions.
      const multiContent = `${"x".repeat(FTS_CHUNK_CHARS * 2 + 256)} MultiBeforeShrink`
      db.upsertSearchContent("notes/shrink.md", 2000, multiContent, {
        ftsQuietDebounceMs: 0,
      })
      db.flushSearchIndex()
      const chunksBeforeShrink = db.countFtsChunks("notes/shrink.md")
      expect(chunksBeforeShrink).toBeGreaterThanOrEqual(3)

      // Queue a shrinking update (1 write + >=2 trailing deletes) and another update.
      db.upsertSearchContentsBatch([
        { path: "notes/shrink.md", mtimeMs: 3000, content: "ShrunkAfterCommit" },
        { path: "notes/doc-a.md", mtimeMs: 3001, content: "UpdatedAfterCommit" },
      ])
      expect(db.pendingFtsCount).toBe(2)

      const writesBeforeCommitFail = db.ftsChunkWriteCount
      const deletesBeforeCommitFail = db.ftsChunkDeleteCount
      const rebuildsBeforeCommitFail = db.ftsIndexRebuildCount
      const commitOps: string[] = []
      const origExec2 = db.db.exec.bind(db.db)
      const commitFailSpy = vi
        .spyOn(db.db, "exec")
        .mockImplementation((sql: string) => {
          const trimmed = sql.trim()
          commitOps.push(trimmed)
          if (trimmed === "COMMIT") {
            throw new Error("simulated commit failure")
          }
          return origExec2(sql)
        })

      try {
        vi.advanceTimersByTime(20)
      } finally {
        commitFailSpy.mockRestore()
      }

      expect(commitOps).toContain("COMMIT")
      expect(commitOps).toContain("ROLLBACK")
      expect(db.pendingFtsCount).toBe(2)
      expect(dbInternals.ftsChunkProgress.size).toBe(0)
      expect(db.ftsChunkWriteCount).toBe(writesBeforeCommitFail)
      expect(db.ftsChunkDeleteCount).toBe(deletesBeforeCommitFail)
      expect(db.ftsIndexRebuildCount).toBe(rebuildsBeforeCommitFail)
      expect(db.countFtsChunks("notes/shrink.md")).toBe(chunksBeforeShrink)

      // Retry without commit fault succeeds with exact write and delete counts.
      dbInternals.drainFtsSlice()
      expect(db.pendingFtsCount).toBe(0)
      expect(db.ftsChunkWriteCount).toBe(writesBeforeCommitFail + 2)
      expect(db.ftsChunkDeleteCount).toBe(
        deletesBeforeCommitFail + (chunksBeforeShrink - 1)
      )
      expect(db.countFtsChunks("notes/shrink.md")).toBe(1)
      expect(
        db.querySearchIndex("ShrunkAfterCommit").map((r) => r.path)
      ).toEqual(["notes/shrink.md"])
      expect(
        db.querySearchIndex("UpdatedAfterCommit").map((r) => r.path)
      ).toEqual(["notes/doc-a.md"])
    } finally {
      errSpy.mockRestore()
      db.flushSearchIndex()
      vi.useRealTimers()
    }
  })

  test("drainFtsSlice does not open SQLite write transactions on idle or unchanged ticks", async () => {
    const db = new HavocDatabase(":memory:")
    cleanups.push(async () => db.close())
    const dbInternals = db as unknown as { drainFtsSlice: () => void }

    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    try {
      // 1. Idle tick: all pending paths have readyAt > now.
      db.upsertSearchContent("notes/idle.md", 1000, "IdleTokenContent", {
        ftsQuietDebounceMs: 5000,
      })
      expect(db.pendingFtsCount).toBe(1)

      const idleOps: string[] = []
      const origExec = db.db.exec.bind(db.db)
      const idleSpy = vi
        .spyOn(db.db, "exec")
        .mockImplementation((sql: string) => {
          idleOps.push(sql.trim())
          return origExec(sql)
        })
      try {
        dbInternals.drainFtsSlice()
      } finally {
        idleSpy.mockRestore()
      }

      expect(idleOps).toEqual([])
      expect(db.pendingFtsCount).toBe(1)

      // Flush so IdleTokenContent is indexed in FTS5.
      db.flushSearchIndex()
      expect(db.pendingFtsCount).toBe(0)
      const writesAfterInitial = db.ftsChunkWriteCount
      const deletesAfterInitial = db.ftsChunkDeleteCount

      // 2. Unchanged-content tick: ready path has identical chunk hashes -> no transaction opened.
      db.upsertSearchContent("notes/idle.md", 2000, "IdleTokenContent", {
        ftsQuietDebounceMs: 0,
      })
      expect(db.pendingFtsCount).toBe(1)

      const unchangedOps: string[] = []
      const unchangedSpy = vi
        .spyOn(db.db, "exec")
        .mockImplementation((sql: string) => {
          unchangedOps.push(sql.trim())
          return origExec(sql)
        })
      try {
        vi.advanceTimersByTime(20)
      } finally {
        unchangedSpy.mockRestore()
      }

      expect(unchangedOps).toEqual([])
      expect(db.pendingFtsCount).toBe(0)
      expect(db.ftsChunkWriteCount).toBe(writesAfterInitial)
      expect(db.ftsChunkDeleteCount).toBe(deletesAfterInitial)
    } finally {
      db.flushSearchIndex()
      vi.useRealTimers()
    }
  })

  test("FTS5 candidate queries join document_search_fts_chunks via INTEGER PRIMARY KEY and prefetch once per async search (afe4dcd4)", async () => {
    const db = new HavocDatabase(tempDir("havoc-fts-chunk-join-"))
    cleanups.push(async () => db.close())

    // Seed 150 matching documents (>100 and >64), including a multi-chunk doc
    // so DISTINCT fc.doc_rowid deduplication is exercised alongside path ASC order.
    const entries: Array<{ path: string; mtimeMs: number; content: string }> = []
    for (let i = 0; i < 150; i++) {
      const rel = `notes/doc-${String(i).padStart(3, "0")}.md`
      const isExactCase = i % 5 === 0
      const token = isExactCase ? "JoinPrefetchEquiv" : "joinprefetchequiv"
      const content =
        i === 70
          ? `${token} chunk0 ${"z".repeat(FTS_CHUNK_CHARS + 512)} ${token} chunk1\n`
          : `Line for ${rel}: ${token} marker-${i}\n`
      entries.push({ path: rel, mtimeMs: 10_000 + i, content })
    }
    db.upsertSearchContentsBatch(entries)
    db.flushSearchIndex()
    expect(db.pendingFtsCount).toBe(0)
    expect(db.countFtsChunks("notes/doc-070.md")).toBeGreaterThanOrEqual(2)

    const dbInternal = db as unknown as {
      db: {
        prepare: (sql: string) => {
          all: (...args: unknown[]) => unknown[]
        }
      }
      stmt: (sql: string) => {
        get: (...args: unknown[]) => unknown
        all: (...args: unknown[]) => unknown[]
        iterate: (...args: unknown[]) => IterableIterator<unknown>
      }
    }
    const origStmt = dbInternal.stmt.bind(db)

    let ftsMatchExecutions = 0
    const capturedFtsSql: Array<{ sql: string; args: unknown[] }> = []

    const stmtSpy = vi
      .spyOn(dbInternal, "stmt")
      .mockImplementation((sql: string) => {
        const prepared = origStmt(sql)
        if (/FROM document_search_fts\b/i.test(sql) && /\bMATCH\b/i.test(sql)) {
          return {
            ...prepared,
            get: (...args: unknown[]) => {
              ftsMatchExecutions++
              capturedFtsSql.push({ sql, args })
              return prepared.get(...args)
            },
            all: (...args: unknown[]) => {
              ftsMatchExecutions++
              capturedFtsSql.push({ sql, args })
              return prepared.all(...args)
            },
            iterate: (...args: unknown[]) => {
              ftsMatchExecutions++
              capturedFtsSql.push({ sql, args })
              return prepared.iterate(...args)
            },
          }
        }
        return prepared
      })

    const assertJoinedPlan = (sql: string, args: unknown[]) => {
      expect(sql).not.toMatch(/CAST\s*\(\s*doc_rowid/i)
      expect(sql).toMatch(/SELECT\s+DISTINCT\s+fc\.doc_rowid\s+AS\s+doc_rowid/i)
      expect(sql).toMatch(
        /JOIN\s+document_search_fts_chunks\s+fc\s+ON\s+fc\.fts_rowid\s*=\s*document_search_fts\.rowid/i
      )
      const planRows = dbInternal.db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...args) as Array<{ detail: string }>
      const planText = planRows.map((r) => r.detail).join(" | ")
      expect(planText).toMatch(/document_search_fts/i)
      expect(planText).toContain(
        "SEARCH fc USING INTEGER PRIMARY KEY (rowid=?)"
      )
      expect(planText).toContain(
        "SEARCH c USING INTEGER PRIMARY KEY (rowid=?)"
      )
    }

    try {
      // 1. Case-insensitive across 150 docs (safeLimit > 64): exact sync/async equivalence, worker offload & bounded LIMIT.
      const syncCiAll: Array<{ path: string; content: string }> = []
      capturedFtsSql.length = 0
      const syncCiRes = db.forEachSearchCandidate(
        "JoinPrefetchEquiv",
        { caseSensitive: false, limit: 150 },
        (row) => {
          syncCiAll.push(row)
        }
      )
      expect(capturedFtsSql.length).toBe(1)
      expect(capturedFtsSql[0]!.sql).toMatch(/\bLIMIT\s+\?/i)
      assertJoinedPlan(capturedFtsSql[0]!.sql, capturedFtsSql[0]!.args)

      const asyncCiAll: Array<{ path: string; content: string }> = []
      ftsMatchExecutions = 0
      capturedFtsSql.length = 0
      const workerFtsBefore1 = db.searchWorkerFtsSearchCount
      const asyncCiRes = await db.forEachSearchCandidateAsync(
        "JoinPrefetchEquiv",
        { caseSensitive: false, limit: 150 },
        (row) => {
          asyncCiAll.push(row)
        }
      )
      expect(ftsMatchExecutions).toBe(0)
      expect(db.searchWorkerFtsSearchCount).toBe(workerFtsBefore1 + 1)
      expect(db.lastSearchWorkerFtsCandidateCount).toBe(150)
      expect(asyncCiAll.length).toBe(150)
      expect(asyncCiAll).toEqual(syncCiAll)
      expect(asyncCiRes.scannedBytes).toBe(syncCiRes.scannedBytes)
      expect(asyncCiRes.budgetExhausted).toBe(syncCiRes.budgetExhausted)
      expect(asyncCiRes.aborted).toBe(false)

      // 2. Case-insensitive with limit=90 (>64, <150): exact equivalence & bounded LIMIT in worker.
      const syncCi90: string[] = []
      capturedFtsSql.length = 0
      const syncCi90Res = db.forEachSearchCandidate(
        "JoinPrefetchEquiv",
        { caseSensitive: false, limit: 90 },
        (row) => {
          syncCi90.push(row.path)
        }
      )
      expect(capturedFtsSql.length).toBe(1)
      expect(capturedFtsSql[0]!.sql).toMatch(/\bLIMIT\s+\?/i)
      const asyncCi90: string[] = []
      ftsMatchExecutions = 0
      capturedFtsSql.length = 0
      const workerFtsBefore2 = db.searchWorkerFtsSearchCount
      const asyncCi90Res = await db.forEachSearchCandidateAsync(
        "JoinPrefetchEquiv",
        { caseSensitive: false, limit: 90 },
        (row) => {
          asyncCi90.push(row.path)
        }
      )
      expect(ftsMatchExecutions).toBe(0)
      expect(db.searchWorkerFtsSearchCount).toBe(workerFtsBefore2 + 1)
      expect(db.lastSearchWorkerFtsCandidateCount).toBe(90)
      expect(asyncCi90.length).toBe(90)
      expect(asyncCi90).toEqual(syncCi90)
      expect(asyncCi90Res.scannedBytes).toBe(syncCi90Res.scannedBytes)
      expect(asyncCi90Res.budgetExhausted).toBe(syncCi90Res.budgetExhausted)

      // 3. Case-sensitive across 150 trigram-matching docs (120 misses, 30 exact hits):
      // exact sync/async equivalence with bounded keyset pagination (LIMIT ?).
      const syncCs: Array<{ path: string; content: string }> = []
      capturedFtsSql.length = 0
      const syncCsRes = db.forEachSearchCandidate(
        "JoinPrefetchEquiv",
        { caseSensitive: true, limit: 150 },
        (row) => {
          syncCs.push(row)
        }
      )
      expect(capturedFtsSql.length).toBe(3)
      for (const captured of capturedFtsSql) {
        expect(captured.sql).toMatch(/\bLIMIT\s+\?/i)
        assertJoinedPlan(captured.sql, captured.args)
      }

      const asyncCs: Array<{ path: string; content: string }> = []
      ftsMatchExecutions = 0
      capturedFtsSql.length = 0
      const workerFtsBefore3 = db.searchWorkerFtsSearchCount
      const asyncCsRes = await db.forEachSearchCandidateAsync(
        "JoinPrefetchEquiv",
        { caseSensitive: true, limit: 150 },
        (row) => {
          asyncCs.push(row)
        }
      )
      expect(ftsMatchExecutions).toBe(0)
      expect(db.searchWorkerFtsSearchCount).toBe(workerFtsBefore3 + 1)
      expect(asyncCs.length).toBe(30)
      expect(asyncCs).toEqual(syncCs)
      expect(asyncCsRes.scannedBytes).toBe(syncCsRes.scannedBytes)
      expect(asyncCsRes.budgetExhausted).toBe(syncCsRes.budgetExhausted)
      expect(asyncCsRes.aborted).toBe(false)

      // 4. With pending dirty paths (pendingFtsPaths > 0):
      // add early exact hit, mutate mid doc to remove token, mutate late doc to exact case, add trailing CI hit.
      db.upsertSearchContent(
        "notes/doc-000-dirty.md",
        20_000,
        "Dirty early JoinPrefetchEquiv hit\n",
        { ftsQuietDebounceMs: 60_000 }
      )
      db.upsertSearchContent(
        "notes/doc-075.md",
        20_001,
        "Dirty removed token from doc 075\n",
        { ftsQuietDebounceMs: 60_000 }
      )
      db.upsertSearchContent(
        "notes/doc-121.md",
        20_002,
        "Dirty upgraded JoinPrefetchEquiv in doc 121\n",
        { ftsQuietDebounceMs: 60_000 }
      )
      db.upsertSearchContent(
        "notes/doc-999-dirty.md",
        20_003,
        "Dirty trailing joinprefetchequiv hit\n",
        { ftsQuietDebounceMs: 60_000 }
      )
      expect(db.pendingFtsCount).toBe(4)

      // 4a. Pending + case-insensitive (limit=150 and limit=80): exact equivalence, bounded LIMIT even with pending paths!
      for (const limit of [150, 80]) {
        const syncPendingCi: Array<{ path: string; content: string }> = []
        capturedFtsSql.length = 0
        const syncPendingCiRes = db.forEachSearchCandidate(
          "JoinPrefetchEquiv",
          { caseSensitive: false, limit },
          (row) => {
            syncPendingCi.push(row)
          }
        )
        expect(capturedFtsSql.length).toBe(1)
        expect(capturedFtsSql[0]!.sql).toMatch(/\bLIMIT\s+\?/i)
        assertJoinedPlan(capturedFtsSql[0]!.sql, capturedFtsSql[0]!.args)

        const asyncPendingCi: Array<{ path: string; content: string }> = []
        ftsMatchExecutions = 0
        capturedFtsSql.length = 0
        const workerFtsBefore4a = db.searchWorkerFtsSearchCount
        const asyncPendingCiRes = await db.forEachSearchCandidateAsync(
          "JoinPrefetchEquiv",
          { caseSensitive: false, limit },
          (row) => {
            asyncPendingCi.push(row)
          }
        )
        expect(ftsMatchExecutions).toBe(0)
        expect(db.searchWorkerFtsSearchCount).toBe(workerFtsBefore4a + 1)
        expect(db.lastSearchWorkerFtsCandidateCount).toBeLessThanOrEqual(limit)
        expect(asyncPendingCi).toEqual(syncPendingCi)
        expect(asyncPendingCiRes.scannedBytes).toBe(
          syncPendingCiRes.scannedBytes
        )
        expect(asyncPendingCiRes.budgetExhausted).toBe(
          syncPendingCiRes.budgetExhausted
        )
        expect(asyncPendingCi.some((r) => r.path === "notes/doc-075.md")).toBe(
          false
        )
        expect(asyncPendingCi[0]?.path).toBe("notes/doc-000-dirty.md")
      }

      // 4b. Pending + case-sensitive (limit=150): exact equivalence with bounded keyset pagination.
      const syncPendingCs: Array<{ path: string; content: string }> = []
      capturedFtsSql.length = 0
      const syncPendingCsRes = db.forEachSearchCandidate(
        "JoinPrefetchEquiv",
        { caseSensitive: true, limit: 150 },
        (row) => {
          syncPendingCs.push(row)
        }
      )
      expect(capturedFtsSql.length).toBe(3)
      for (const captured of capturedFtsSql) {
        expect(captured.sql).toMatch(/\bLIMIT\s+\?/i)
        assertJoinedPlan(captured.sql, captured.args)
      }

      const asyncPendingCs: Array<{ path: string; content: string }> = []
      ftsMatchExecutions = 0
      capturedFtsSql.length = 0
      const workerFtsBefore4b = db.searchWorkerFtsSearchCount
      const asyncPendingCsRes = await db.forEachSearchCandidateAsync(
        "JoinPrefetchEquiv",
        { caseSensitive: true, limit: 150 },
        (row) => {
          asyncPendingCs.push(row)
        }
      )
      expect(ftsMatchExecutions).toBe(0)
      expect(db.searchWorkerFtsSearchCount).toBe(workerFtsBefore4b + 1)
      expect(asyncPendingCs).toEqual(syncPendingCs)
      expect(asyncPendingCsRes.scannedBytes).toBe(syncPendingCsRes.scannedBytes)
      expect(asyncPendingCsRes.budgetExhausted).toBe(
        syncPendingCsRes.budgetExhausted
      )
      // 30 initial exact-case hits - doc-075 + doc-000-dirty + doc-121 = 31 exact-case hits.
      expect(asyncPendingCs.length).toBe(31)
      expect(asyncPendingCs[0]?.path).toBe("notes/doc-000-dirty.md")
      expect(asyncPendingCs.some((r) => r.path === "notes/doc-075.md")).toBe(
        false
      )
      expect(asyncPendingCs.some((r) => r.path === "notes/doc-121.md")).toBe(
        true
      )
      expect(
        asyncPendingCs.some((r) => r.path === "notes/doc-999-dirty.md")
      ).toBe(false)

      // 5. Initial FTS5 candidate error falls back cleanly to non-FTS5 scan (in-process fallback path).
      stmtSpy.mockRestore()
      const dbWithWorkerFlag = db as unknown as {
        searchWorkerUnavailable: boolean
      }
      const prevWorkerFlag = dbWithWorkerFlag.searchWorkerUnavailable
      dbWithWorkerFlag.searchWorkerUnavailable = true
      const errSpy = vi
        .spyOn(dbInternal, "stmt")
        .mockImplementation((sql: string) => {
          const prepared = origStmt(sql)
          if (
            /FROM document_search_fts\b/i.test(sql) &&
            /\bMATCH\b/i.test(sql)
          ) {
            return {
              ...prepared,
              all: () => {
                throw new Error("simulated FTS5 syntax error")
              },
            }
          }
          return prepared
        })
      try {
        const fallbackHits: string[] = []
        const fallbackRes = await db.forEachSearchCandidateAsync(
          "JoinPrefetchEquiv",
          { caseSensitive: true, limit: 150 },
          (row) => {
            fallbackHits.push(row.path)
          }
        )
        expect(fallbackRes.aborted).toBe(false)
        expect(fallbackRes.budgetExhausted).toBe(false)
        expect(fallbackHits).toEqual(syncPendingCs.map((r) => r.path))
      } finally {
        errSpy.mockRestore()
        dbWithWorkerFlag.searchWorkerUnavailable = prevWorkerFlag
      }
    } finally {
      stmtSpy.mockRestore()
    }
  })

  test("migrates legacy document_search_content without content_bytes and backfills multi-byte UTF-8 lengths (ceca8d65)", () => {
    const tmpVault = tempDir("havoc-content-bytes-migrate-")
    mkdirSync(path.join(tmpVault, ".havoc"), { recursive: true })
    const dbPath = path.join(tmpVault, ".havoc", "havoc.db")

    const asciiContent = "hello world\n"
    const cjkContent = "魔法少女ケイちゃん変身！\n"
    const emptyContent = ""

    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      CREATE TABLE document_search_content (
        path TEXT PRIMARY KEY,
        mtime_ms INTEGER NOT NULL,
        content TEXT NOT NULL
      );
    `)
    const ins = legacy.prepare(
      `INSERT INTO document_search_content (path, mtime_ms, content) VALUES (?, ?, ?)`
    )
    ins.run("notes/ascii.md", 1000, asciiContent)
    ins.run("notes/cjk.md", 1001, cjkContent)
    ins.run("notes/empty.md", 1002, emptyContent)
    legacy.close()

    const db = new HavocDatabase(tmpVault)
    cleanups.push(async () => db.close())

    const cols = (
      db.db
        .prepare(`PRAGMA table_info(document_search_content)`)
        .all() as Array<{ name: string }>
    ).map((c) => c.name)
    expect(cols).toContain("content_bytes")

    const rows = db.db
      .prepare(
        `SELECT path, content_bytes FROM document_search_content ORDER BY path ASC`
      )
      .all() as Array<{ path: string; content_bytes: number }>
    expect(rows).toEqual([
      { path: "notes/ascii.md", content_bytes: Buffer.byteLength(asciiContent, "utf8") },
      { path: "notes/cjk.md", content_bytes: Buffer.byteLength(cjkContent, "utf8") },
      { path: "notes/empty.md", content_bytes: 0 },
    ])
    // Multi-byte UTF-8 CJK must store byte count (37), not UTF-16 code unit count (13).
    expect(rows[1]!.content_bytes).toBeGreaterThan(cjkContent.length)

    // Subsequent upserts populate content_bytes accurately.
    const updatedCjk = "日本語テスト漢字\n"
    db.upsertSearchContent("notes/cjk.md", 2000, updatedCjk)
    const afterUpsert = db.db
      .prepare(`SELECT content_bytes FROM document_search_content WHERE path = ?`)
      .get("notes/cjk.md") as { content_bytes: number }
    expect(afterUpsert.content_bytes).toBe(Buffer.byteLength(updatedCjk, "utf8"))
  })

  test("offloads short ASCII, CJK, and Unicode scans to read-only SQLite worker with WAL read-after-write visibility and sync parity (ceca8d65)", async () => {
    const tmpVault = tempDir("havoc-short-worker-wal-")
    const db = new HavocDatabase(tmpVault)
    cleanups.push(async () => db.close())

    db.upsertSearchContentsBatch([
      { path: "docs/01-ascii.md", mtimeMs: 1000, content: "Alpha Beta ab AB\n" },
      { path: "docs/02-cjk.md", mtimeMs: 1001, content: "会話シーン：桜が咲く\n" },
      { path: "docs/03-unicode.md", mtimeMs: 1002, content: "Über Café Ωmega Дом\n" },
      { path: "docs/04-other.md", mtimeMs: 1003, content: "zzzzz 00000 filler\n" },
    ])
    db.flushSearchIndex()

    // Worker is lazily initialized: untouched before any async search, then handles both FTS5 and short scans.
    expect(db.hasActiveSearchWorker).toBe(false)
    expect(db.searchWorkerScanCount).toBe(0)

    const ftsHits: string[] = []
    await db.forEachSearchCandidateAsync("Alpha", { caseSensitive: false }, (row) => {
      ftsHits.push(row.path)
    })
    expect(ftsHits).toEqual(["docs/01-ascii.md"])
    expect(db.hasActiveSearchWorker).toBe(true)
    expect(db.searchWorkerScanCount).toBe(1)
    expect(db.searchWorkerFtsSearchCount).toBe(1)

    // Compare sync and worker-backed async across 1-2 char ASCII, 1-2 char CJK, Unicode case-folding, and case-sensitive modes.
    const cases: Array<{ label: string; needle: string; caseSensitive: boolean; expectedPaths: string[] }> = [
      { label: "1-char ASCII CI", needle: "a", caseSensitive: false, expectedPaths: ["docs/01-ascii.md", "docs/03-unicode.md"] },
      { label: "2-char ASCII CS", needle: "AB", caseSensitive: true, expectedPaths: ["docs/01-ascii.md"] },
      { label: "1-char CJK CI", needle: "桜", caseSensitive: false, expectedPaths: ["docs/02-cjk.md"] },
      { label: "2-char CJK CI", needle: "会話", caseSensitive: false, expectedPaths: ["docs/02-cjk.md"] },
      { label: "Unicode Ü/ü CI", needle: "ü", caseSensitive: false, expectedPaths: ["docs/03-unicode.md"] },
      { label: "Unicode É/é CI", needle: "É", caseSensitive: false, expectedPaths: ["docs/03-unicode.md"] },
      { label: "Greek Ω/ω CI", needle: "ω", caseSensitive: false, expectedPaths: ["docs/03-unicode.md"] },
      { label: "Cyrillic Д/д CI", needle: "д", caseSensitive: false, expectedPaths: ["docs/03-unicode.md"] },
      { label: "Unicode Ü CS miss on lowercase", needle: "ü", caseSensitive: true, expectedPaths: [] },
      { label: "Unicode Ü CS hit on uppercase", needle: "Ü", caseSensitive: true, expectedPaths: ["docs/03-unicode.md"] },
    ]

    for (const tc of cases) {
      const syncRows: Array<{ path: string; content: string }> = []
      const syncRes = db.forEachSearchCandidate(
        tc.needle,
        { caseSensitive: tc.caseSensitive },
        (row) => {
          syncRows.push(row)
        }
      )

      const scansBefore = db.searchWorkerScanCount
      const asyncRows: Array<{ path: string; content: string }> = []
      const asyncRes = await db.forEachSearchCandidateAsync(
        tc.needle,
        { caseSensitive: tc.caseSensitive },
        (row) => {
          asyncRows.push(row)
        }
      )

      expect(db.hasActiveSearchWorker, tc.label).toBe(true)
      expect(db.searchWorkerScanCount, tc.label).toBe(scansBefore + 1)
      expect(asyncRes.aborted, tc.label).toBe(false)
      expect(asyncRes.budgetExhausted, tc.label).toBe(syncRes.budgetExhausted)
      expect(asyncRes.scannedBytes, tc.label).toBe(syncRes.scannedBytes)
      expect(asyncRows, tc.label).toEqual(syncRows)
      expect(asyncRows.map((r) => r.path), tc.label).toEqual(tc.expectedPaths)
    }

    // WAL read-after-write visibility on the already-open read-only worker connection:
    // freshly committed single and batch upserts are immediately visible.
    db.upsertSearchContent("docs/05-fresh-single.md", 2000, "新着データ XY\n")
    const freshSingleHits: string[] = []
    await db.forEachSearchCandidateAsync("新着", { caseSensitive: false }, (row) => {
      freshSingleHits.push(row.path)
    })
    expect(freshSingleHits).toEqual(["docs/05-fresh-single.md"])

    db.upsertSearchContentsBatch([
      { path: "docs/06-fresh-batch.md", mtimeMs: 2001, content: "バッチ更新 QZ\n" },
    ])
    const freshBatchHits: string[] = []
    await db.forEachSearchCandidateAsync("QZ", { caseSensitive: true }, (row) => {
      freshBatchHits.push(row.path)
    })
    expect(freshBatchHits).toEqual(["docs/06-fresh-batch.md"])

    // In-memory database safely falls back to single-pass in-process scan without spawning a worker.
    const memDb = new HavocDatabase(":memory:")
    try {
      memDb.upsertSearchContent("mem/doc.md", 1000, "Übung 漢字 ab\n")
      const memHits: string[] = []
      const memRes = await memDb.forEachSearchCandidateAsync(
        "ü",
        { caseSensitive: false },
        (row) => {
          memHits.push(row.path)
        }
      )
      expect(memRes.aborted).toBe(false)
      expect(memHits).toEqual(["mem/doc.md"])
      expect(memDb.hasActiveSearchWorker).toBe(false)
      expect(memDb.searchWorkerScanCount).toBe(0)
    } finally {
      memDb.close()
    }
  })

  test("handles concurrent short worker scans with independent AbortSignal cancellation and terminates cleanly on db.close() (ceca8d65)", async () => {
    const tmpVault = tempDir("havoc-short-worker-abort-close-")
    const db = new HavocDatabase(tmpVault)
    cleanups.push(async () => db.close())

    const pad = "m".repeat(32 * 1024)
    const entries: Array<{ path: string; mtimeMs: number; content: string }> = []
    for (let i = 0; i < 64; i++) {
      const tag = i === 60 ? "Q1" : i === 61 ? "Q2" : i === 62 ? "桜" : ""
      entries.push({
        path: `batch/doc-${String(i).padStart(3, "0")}.md`,
        mtimeMs: 10_000 + i,
        content: `${tag} ${pad}\n`,
      })
    }
    db.upsertSearchContentsBatch(entries)
    db.flushSearchIndex()

    // 4 concurrent short queries: abort one independently while the other 3 complete accurately.
    const abortCtrl = new AbortController()
    const abortedVisitor = vi.fn()
    const hits1: string[] = []
    const hits2: string[] = []
    const hits3: string[] = []

    const pAbort = db.forEachSearchCandidateAsync(
      "ZZ",
      {
        caseSensitive: true,
        maxScanBytes: 8 * 1024 * 1024,
        scanChunkSize: 4,
        signal: abortCtrl.signal,
      },
      abortedVisitor
    )
    const p1 = db.forEachSearchCandidateAsync(
      "Q1",
      { caseSensitive: true, maxScanBytes: 8 * 1024 * 1024, scanChunkSize: 8 },
      (row) => {
        hits1.push(row.path)
      }
    )
    const p2 = db.forEachSearchCandidateAsync(
      "Q2",
      { caseSensitive: true, maxScanBytes: 8 * 1024 * 1024, scanChunkSize: 8 },
      (row) => {
        hits2.push(row.path)
      }
    )
    const p3 = db.forEachSearchCandidateAsync(
      "桜",
      { caseSensitive: false, maxScanBytes: 8 * 1024 * 1024, scanChunkSize: 8 },
      (row) => {
        hits3.push(row.path)
      }
    )

    abortCtrl.abort()

    const [resAbort, res1, res2, res3] = await Promise.all([pAbort, p1, p2, p3])
    expect(resAbort.aborted).toBe(true)
    expect(abortedVisitor).not.toHaveBeenCalled()
    expect(res1.aborted).toBe(false)
    expect(res2.aborted).toBe(false)
    expect(res3.aborted).toBe(false)
    expect(hits1).toEqual(["batch/doc-060.md"])
    expect(hits2).toEqual(["batch/doc-061.md"])
    expect(hits3).toEqual(["batch/doc-062.md"])
    expect(db.hasActiveSearchWorker).toBe(true)
    expect(db.searchWorkerScanCount).toBeGreaterThanOrEqual(3)

    // Calling db.close() while a worker scan is in-flight terminates the worker cleanly and aborts the scan.
    const closeVisitor = vi.fn()
    const inFlightPromise = db.forEachSearchCandidateAsync(
      "ZZ",
      { caseSensitive: true, maxScanBytes: 8 * 1024 * 1024, scanChunkSize: 2 },
      closeVisitor
    )
    db.close()

    expect(db.isClosed()).toBe(true)
    expect(db.hasActiveSearchWorker).toBe(false)
    const closedRes = await inFlightPromise
    expect(closedRes.aborted).toBe(true)
    expect(closeVisitor).not.toHaveBeenCalled()
  })

  test("PUT /api/documents supports opt-in fields=metadata while preserving default full payload and rejecting invalid fields (83c6b2d9)", async () => {
    const { tmpVault, port, baseUrl } = await boot()
    const docPath = "chapters/autosave-meta.md"

    const seedRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: docPath,
        content: "---\nchapter: ch99\n---\n\n## Page 01\n\n### p01_001 `bubble`\n> initial\n\nInitial line\n",
        author: "Tester",
        snapshotMessage: "Initial seed",
      }),
    })
    expect(seedRes.status).toBe(201)

    // Attach a live Yjs collab client to confirm pushExternalContent still fires on fields=metadata saves.
    const clientDoc = new Y.Doc()
    cleanups.push(async () => clientDoc.destroy())
    const ws = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`,
      clientDoc
    )
    cleanups.push(async () => {
      if (ws.readyState === WebSocket.OPEN) ws.close()
    })
    await vi.waitFor(() =>
      expect(clientDoc.getText("markdown").toString()).toContain("Initial line")
    )

    // Build a >100 KiB payload with CRLF line endings to verify both normalization and metadata-only response.
    const lineChunk = "### p01_002 `bubble`\r\n> テスト台詞\r\n\r\n[n]Translated dialogue line for autosave payload.\r\n\r\n"
    const repeatCount = Math.ceil((110 * 1024) / Buffer.byteLength(lineChunk, "utf8"))
    const largeCrlfPayload =
      "---\r\nchapter: ch99\r\n---\r\n\r\n## Page 01\r\n\r\n" +
      lineChunk.repeat(repeatCount)
    const expectedNormalized = largeCrlfPayload.replace(/\r\n/g, "\n")
    expect(Buffer.byteLength(expectedNormalized, "utf8")).toBeGreaterThan(100 * 1024)

    // 1. PUT with ?fields=metadata + Accept-Encoding: gzip returns tiny uncompressed metadata JSON.
    const metaRes = await rawHttpRequest(
      port,
      "PUT",
      `/api/documents?path=${encodeURIComponent(docPath)}&fields=metadata`,
      {
        "Content-Type": "application/json",
        "Accept-Encoding": "gzip",
      },
      JSON.stringify({
        content: largeCrlfPayload,
        author: "Tester",
        snapshotMessage: "Metadata autosave checkpoint",
      })
    )
    expect(metaRes.status).toBe(200)
    expect(metaRes.headers["content-encoding"]).toBeUndefined()
    expect(metaRes.body.byteLength).toBeLessThan(384)

    const metaBody = JSON.parse(metaRes.body.toString("utf8")) as Record<string, unknown>
    expect("content" in metaBody).toBe(false)
    expect(metaBody).toEqual({
      path: docPath,
      kind: "script",
      revisionCount: 2,
      revision: expect.objectContaining({
        doc_path: docPath,
        message: "Metadata autosave checkpoint",
        author: "Tester",
      }),
    })
    expect("content" in (metaBody.revision as Record<string, unknown>)).toBe(false)

    // Normalized content was persisted to disk and pushed to the active collab room.
    const diskContent = readFileSync(path.join(tmpVault, docPath), "utf8")
    expect(diskContent).toBe(expectedNormalized)
    await vi.waitFor(() =>
      expect(clientDoc.getText("markdown").toString()).toBe(expectedNormalized)
    )

    // 2. PUT without fields preserves backward-compatible full DocumentPayload + revisionCount.
    const fullContent = "---\nchapter: ch99\n---\n\n## Page 01\n\n### p01_001 `bubble`\n> full\n\nFull payload response\n"
    const defaultRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: fullContent,
          author: "Tester",
          snapshotMessage: "Default full response",
        }),
      }
    )
    expect(defaultRes.status).toBe(200)
    const defaultBody = (await defaultRes.json()) as Record<string, unknown>
    expect(defaultBody).toEqual({
      path: docPath,
      content: fullContent,
      kind: "script",
      revisionCount: 3,
      revision: expect.objectContaining({
        doc_path: docPath,
        message: "Default full response",
        author: "Tester",
      }),
    })

    // 3. Invalid or empty fields values return HTTP 400 without overwriting disk or creating a revision.
    for (const invalidQuery of ["fields=invalid", "fields=", "fields=metadata&fields=invalid"]) {
      const badRes = await fetch(
        `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}&${invalidQuery}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            content: "# MUST NOT OVERWRITE\n",
            author: "Tester",
            snapshotMessage: "Should not be recorded",
          }),
        }
      )
      expect(badRes.status, invalidQuery).toBe(400)
      const badBody = (await badRes.json()) as { error?: string }
      expect(typeof badBody.error, invalidQuery).toBe("string")
      expect(badBody.error!.length, invalidQuery).toBeGreaterThan(0)
    }

    // Confirm document on disk and revision count are completely unchanged after rejected requests.
    expect(readFileSync(path.join(tmpVault, docPath), "utf8")).toBe(fullContent)
    const afterGetRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`
    )
    expect(afterGetRes.status).toBe(200)
    const afterDoc = (await afterGetRes.json()) as { content: string; revisionCount?: number }
    expect(afterDoc.content).toBe(fullContent)
    expect(afterDoc.revisionCount).toBe(3)
  })

  test("offloads bounded and batched FTS5 search to searchWorker with full worker/fallback/sync parity (ec85ca42)", async () => {
    const { baseUrl, tmpVault, instance } = await boot()
    const db = instance.db

    // Seed 24 clean docs (mixed case + Unicode + multi-chunk) and flush FTS5.
    const entries: Array<{ path: string; mtimeMs: number; content: string }> = []
    for (let i = 1; i <= 24; i++) {
      const num = String(i).padStart(2, "0")
      const rel = `fts-parity/doc-${num}.md`
      const isExact = i % 4 === 0
      const token = isExact ? "ParityToken" : "paritytoken"
      const extraUnicode = i % 6 === 0 ? " ÜberCafé Ωmega Дом" : ""
      const content =
        i === 12
          ? `Doc ${num} ${token}${extraUnicode} ${"p".repeat(FTS_CHUNK_CHARS + 256)} ${token}\n`
          : `Doc ${num} ${token}${extraUnicode} body-${num}\n`
      const abs = path.join(tmpVault, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, content, "utf8")
      entries.push({ path: rel, mtimeMs: 10_000 + i, content })
    }
    db.upsertSearchContentsBatch(entries)
    db.flushSearchIndex()
    expect(db.pendingFtsCount).toBe(0)

    // Activate worker with a clean FTS5 query first so WAL visibility is tested on an already-open read-only connection.
    const initialHits: string[] = []
    await db.forEachSearchCandidateAsync("ParityToken", { limit: 5 }, (row) => {
      initialHits.push(row.path)
    })
    expect(db.hasActiveSearchWorker).toBe(true)
    expect(db.searchWorkerFtsSearchCount).toBe(1)
    expect(initialHits).toEqual([
      "fts-parity/doc-01.md",
      "fts-parity/doc-02.md",
      "fts-parity/doc-03.md",
      "fts-parity/doc-04.md",
      "fts-parity/doc-05.md",
    ])

    // Commit dirty writes (pending FTS with 60s debounce) exercising:
    // 1. early dirty doc sorting before all clean docs
    // 2. stale FTS doc mutated to REMOVE token (dirty must win over stale FTS)
    // 3. stale FTS doc mutated to UPGRADE lowercase -> exact-case + Unicode (dirty must win over stale FTS)
    // 4. mid dirty Unicode doc via persistDocumentSave (transactional commit WAL visibility)
    // 5. trailing dirty doc sorting after all clean docs
    db.upsertSearchContent(
      "fts-parity/doc-00-dirty.md",
      20_000,
      "Early dirty ParityToken ÜberCafé\n",
      { ftsQuietDebounceMs: 60_000 }
    )
    db.upsertSearchContent(
      "fts-parity/doc-04.md",
      20_001,
      "Stale FTS token removed in dirty edit\n",
      { ftsQuietDebounceMs: 60_000 }
    )
    db.upsertSearchContent(
      "fts-parity/doc-05.md",
      20_002,
      "Dirty upgraded ParityToken and ÜBERCAFÉ\n",
      { ftsQuietDebounceMs: 60_000 }
    )
    db.persistDocumentSave({
      document: {
        path: "fts-parity/doc-13b-dirty.md",
        title: "Dirty Mid",
        kind: "note",
        frontmatterJson: null,
        author: "Tester",
      },
      mtimeMs: 20_003,
      content: "Persisted dirty ParityToken Ωmega Дом\n",
      ftsQuietDebounceMs: 60_000,
    })
    db.upsertSearchContent(
      "fts-parity/doc-99-dirty.md",
      20_004,
      "Trailing dirty paritytoken\n",
      { ftsQuietDebounceMs: 60_000 }
    )
    expect(db.pendingFtsCount).toBe(5)

    const dbInternal = db as unknown as { searchWorkerUnavailable: boolean }

    const runParityCase = async (
      label: string,
      needle: string,
      options: {
        caseSensitive?: boolean
        limit?: number
        maxScanBytes?: number
        scanChunkSize?: number
      }
    ) => {
      const syncRows: Array<{ path: string; content: string }> = []
      const syncRes = db.forEachSearchCandidate(needle, options, (row) => {
        syncRows.push(row)
      })

      const workerFtsBefore = db.searchWorkerFtsSearchCount
      const workerRows: Array<{ path: string; content: string }> = []
      const workerRes = await db.forEachSearchCandidateAsync(
        needle,
        options,
        (row) => {
          workerRows.push(row)
        }
      )
      expect(db.searchWorkerFtsSearchCount, `${label} worker count`).toBe(
        workerFtsBefore + 1
      )

      const prevFlag = dbInternal.searchWorkerUnavailable
      dbInternal.searchWorkerUnavailable = true
      const fallbackRows: Array<{ path: string; content: string }> = []
      let fallbackRes: {
        scannedBytes: number
        budgetExhausted: boolean
        aborted: boolean
      }
      try {
        fallbackRes = await db.forEachSearchCandidateAsync(
          needle,
          options,
          (row) => {
            fallbackRows.push(row)
          }
        )
      } finally {
        dbInternal.searchWorkerUnavailable = prevFlag
      }

      expect(workerRes.aborted, label).toBe(false)
      expect(fallbackRes.aborted, label).toBe(false)
      expect(workerRows, `${label} worker vs sync`).toEqual(syncRows)
      expect(fallbackRows, `${label} fallback vs sync`).toEqual(syncRows)
      expect(workerRes.scannedBytes, `${label} worker scannedBytes`).toBe(
        syncRes.scannedBytes
      )
      expect(fallbackRes.scannedBytes, `${label} fallback scannedBytes`).toBe(
        syncRes.scannedBytes
      )
      expect(workerRes.budgetExhausted, `${label} worker budgetExhausted`).toBe(
        syncRes.budgetExhausted
      )
      expect(
        fallbackRes.budgetExhausted,
        `${label} fallback budgetExhausted`
      ).toBe(syncRes.budgetExhausted)
      return { rows: workerRows, res: workerRes }
    }

    // Case-insensitive mixed clean+dirty merge & dirty precedence
    const ciAll = await runParityCase("mixed CI all", "ParityToken", {
      caseSensitive: false,
      limit: 50,
    })
    expect(ciAll.rows[0]?.path).toBe("fts-parity/doc-00-dirty.md")
    expect(ciAll.rows.some((r) => r.path === "fts-parity/doc-04.md")).toBe(false)
    expect(ciAll.rows.some((r) => r.path === "fts-parity/doc-05.md")).toBe(true)
    expect(ciAll.rows.some((r) => r.path === "fts-parity/doc-13b-dirty.md")).toBe(
      true
    )
    expect(ciAll.rows[ciAll.rows.length - 1]?.path).toBe(
      "fts-parity/doc-99-dirty.md"
    )

    // Case-sensitive with keyset pagination across multiple batches (scanChunkSize: 4)
    const csPaged = await runParityCase("mixed CS keyset paged", "ParityToken", {
      caseSensitive: true,
      limit: 20,
      scanChunkSize: 4,
    })
    expect(csPaged.rows.map((r) => r.path)).toEqual([
      "fts-parity/doc-00-dirty.md",
      "fts-parity/doc-05.md",
      "fts-parity/doc-08.md",
      "fts-parity/doc-12.md",
      "fts-parity/doc-13b-dirty.md",
      "fts-parity/doc-16.md",
      "fts-parity/doc-20.md",
      "fts-parity/doc-24.md",
    ])

    // Unicode js-unicode-lower parity across clean + dirty docs
    const unicodeRes = await runParityCase("Unicode CI js-unicode-lower", "übercafé", {
      caseSensitive: false,
      limit: 50,
    })
    expect(unicodeRes.rows.map((r) => r.path)).toContain(
      "fts-parity/doc-00-dirty.md"
    )
    expect(unicodeRes.rows.map((r) => r.path)).toContain("fts-parity/doc-05.md")

    // Tight maxScanBytes / budgetExhausted parity
    const tightBudget = await runParityCase("tight maxScanBytes", "ParityToken", {
      caseSensitive: false,
      limit: 50,
      maxScanBytes: 180,
      scanChunkSize: 4,
    })
    expect(tightBudget.res.budgetExhausted).toBe(true)
    expect(tightBudget.rows.length).toBeGreaterThan(0)
    expect(tightBudget.rows.length).toBeLessThan(10)

    // Visitor early-stop semantics when replaying worker results
    const stoppedPaths: string[] = []
    await db.forEachSearchCandidateAsync(
      "ParityToken",
      { caseSensitive: false, limit: 20 },
      (row) => {
        stoppedPaths.push(row.path)
        if (stoppedPaths.length >= 2) return false
      }
    )
    expect(stoppedPaths).toEqual([
      "fts-parity/doc-00-dirty.md",
      "fts-parity/doc-01.md",
    ])

    // HTTP GET /api/vault/search contract stays identical and sees WAL dirty writes
    const postResp = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        path: "fts-parity/doc-00-http.md",
        content: "HTTP dirty ParityToken\n",
      }),
    })
    expect(postResp.status).toBe(201)
    const putResp = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("fts-parity/doc-04.md")}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "HTTP edit removing exact token\n",
        }),
      }
    )
    expect(putResp.status).toBe(200)
    const workerFtsBeforeHttp = db.searchWorkerFtsSearchCount
    const httpResp = await fetch(
      `${baseUrl}/api/vault/search?q=ParityToken&caseSensitive=1`
    )
    expect(httpResp.status).toBe(200)
    expect(db.searchWorkerFtsSearchCount).toBe(workerFtsBeforeHttp + 1)
    const httpJson = (await httpResp.json()) as {
      results: Array<{ path: string; matches: Array<{ line: number; text: string }> }>
    }
    expect(httpJson.results.map((r) => r.path)).toContain(
      "fts-parity/doc-00-http.md"
    )
    expect(httpJson.results.map((r) => r.path)).not.toContain(
      "fts-parity/doc-04.md"
    )

    // :memory: DB cleanly uses in-process bounded/batched fallback without spawning a worker
    const memDb = new HavocDatabase(":memory:")
    try {
      memDb.upsertSearchContentsBatch([
        { path: "mem/01.md", mtimeMs: 1, content: "MemToken alpha\n" },
        { path: "mem/02.md", mtimeMs: 2, content: "memtoken beta\n" },
      ])
      memDb.flushSearchIndex()
      memDb.upsertSearchContent("mem/00-dirty.md", 3, "MemToken dirty\n", {
        ftsQuietDebounceMs: 60_000,
      })
      const memHits: string[] = []
      const memRes = await memDb.forEachSearchCandidateAsync(
        "MemToken",
        { caseSensitive: false, limit: 10 },
        (row) => {
          memHits.push(row.path)
        }
      )
      expect(memRes.aborted).toBe(false)
      expect(memDb.hasActiveSearchWorker).toBe(false)
      expect(memHits).toEqual(["mem/00-dirty.md", "mem/01.md", "mem/02.md"])
    } finally {
      memDb.close()
    }
  })

  test("dirty case-insensitive FTS5 search bounds candidates to safeLimit and runs O(1) batched queries in both worker and fallback modes (ec85ca42)", async () => {
    const root = tempDir("havoc-fts-bounded-batched-regression-")
    const db = new HavocDatabase(root)
    cleanups.push(async () => db.closeAsync())

    // Seed 120 clean docs matching BatchedFtsToken (> safeLimit=50).
    const entries = Array.from({ length: 120 }, (_, i) => ({
      path: `corpus/doc-${String(i + 1).padStart(3, "0")}.md`,
      mtimeMs: 10_000 + i,
      content: `Document ${i + 1} BatchedFtsToken payload\n`,
    }))
    db.upsertSearchContentsBatch(entries)
    db.flushSearchIndex()
    expect(db.pendingFtsCount).toBe(0)

    // Add 10 dirty pending paths (new hits, overwritten stale doc, non-matching dirty doc).
    db.upsertSearchContent(
      "corpus/doc-000-dirty.md",
      20_000,
      "Dirty early BatchedFtsToken\n",
      { ftsQuietDebounceMs: 60_000 }
    )
    db.upsertSearchContent(
      "corpus/doc-010.md",
      20_001,
      "Dirty removed token from doc 010\n",
      { ftsQuietDebounceMs: 60_000 }
    )
    for (let j = 1; j <= 8; j++) {
      db.upsertSearchContent(
        `corpus/doc-0${String(j * 5)}b-dirty.md`,
        20_001 + j,
        j % 2 === 0
          ? `Dirty mid hit batchedftstoken ${j}\n`
          : `Dirty mid miss ${j}\n`,
        { ftsQuietDebounceMs: 60_000 }
      )
    }
    expect(db.pendingFtsCount).toBe(10)

    const dbInternal = db as unknown as {
      searchWorkerUnavailable: boolean
      stmt: (sql: string) => {
        get: (...args: unknown[]) => unknown
        all: (...args: unknown[]) => unknown[]
        iterate: (...args: unknown[]) => IterableIterator<unknown>
      }
    }
    const origStmt = dbInternal.stmt.bind(db)

    let mainThreadTotalQueries = 0
    let mainThreadNPlusOneQueries = 0
    let mainThreadFtsSql = ""
    let mainThreadFtsCandidateRows = 0
    const spy = vi.spyOn(dbInternal, "stmt").mockImplementation((sql: string) => {
      const prepared = origStmt(sql)
      return {
        ...prepared,
        get: (...args: unknown[]) => {
          mainThreadTotalQueries++
          if (
            /FROM document_search_content\s+WHERE (?:rowid|path) = \?/i.test(
              sql
            )
          ) {
            mainThreadNPlusOneQueries++
          }
          return prepared.get(...args)
        },
        all: (...args: unknown[]) => {
          mainThreadTotalQueries++
          if (
            /FROM document_search_content\s+WHERE (?:rowid|path) = \?/i.test(
              sql
            )
          ) {
            mainThreadNPlusOneQueries++
          }
          const rows = prepared.all(...args)
          if (/FROM document_search_fts\b/i.test(sql)) {
            mainThreadFtsSql = sql
            mainThreadFtsCandidateRows += rows.length
          }
          return rows
        },
        iterate: (...args: unknown[]) => {
          mainThreadTotalQueries++
          return prepared.iterate(...args)
        },
      }
    })

    try {
      // 1. Worker mode: 0 main-thread queries, <= 4 worker SQLite queries, <= safeLimit (50) FTS5 candidates!
      const workerHits: Array<{ path: string; content: string }> = []
      const workerFtsBefore = db.searchWorkerFtsSearchCount
      const workerRes = await db.forEachSearchCandidateAsync(
        "BatchedFtsToken",
        { caseSensitive: false, limit: 50 },
        (row) => {
          workerHits.push(row)
        }
      )
      expect(workerRes.aborted).toBe(false)
      expect(workerRes.budgetExhausted).toBe(false)
      expect(db.searchWorkerFtsSearchCount).toBe(workerFtsBefore + 1)
      expect(mainThreadTotalQueries).toBe(0)
      expect(db.lastSearchWorkerFtsCandidateCount).toBeLessThanOrEqual(50)
      expect(db.lastSearchWorkerQueryCount).toBeLessThanOrEqual(4)
      expect(workerHits.length).toBe(50)
      expect(workerHits[0]?.path).toBe("corpus/doc-000-dirty.md")
      expect(workerHits.some((r) => r.path === "corpus/doc-010.md")).toBe(false)

      // 2. In-process fallback mode: <= 4 SQLite queries total, 0 N+1 point queries, LIMIT ? present, <= 50 FTS candidates!
      mainThreadTotalQueries = 0
      mainThreadNPlusOneQueries = 0
      mainThreadFtsSql = ""
      mainThreadFtsCandidateRows = 0
      dbInternal.searchWorkerUnavailable = true
      const fallbackHits: Array<{ path: string; content: string }> = []
      const fallbackRes = await db.forEachSearchCandidateAsync(
        "BatchedFtsToken",
        { caseSensitive: false, limit: 50 },
        (row) => {
          fallbackHits.push(row)
        }
      )
      expect(fallbackRes.aborted).toBe(false)
      expect(fallbackRes.budgetExhausted).toBe(false)
      expect(mainThreadNPlusOneQueries).toBe(0)
      expect(mainThreadTotalQueries).toBeLessThanOrEqual(4)
      expect(mainThreadFtsSql).toMatch(/\bLIMIT\s+\?/i)
      expect(mainThreadFtsSql).toMatch(
        /NOT IN \(SELECT value FROM json_each\(\?\)\)/i
      )
      expect(mainThreadFtsCandidateRows).toBeLessThanOrEqual(50)
      expect(fallbackHits).toEqual(workerHits)
      expect(fallbackRes.scannedBytes).toBe(workerRes.scannedBytes)
    } finally {
      dbInternal.searchWorkerUnavailable = false
      spy.mockRestore()
    }
  })

  test("handles worker FTS5 error fallback, concurrent AbortSignal cancellation, and Dekker db.close() safety during in-flight fts-search (ec85ca42)", async () => {
    const root = tempDir("havoc-fts-worker-abort-close-")
    const db = new HavocDatabase(root)
    cleanups.push(async () => db.closeAsync())

    const pad = "k".repeat(24 * 1024)
    const entries = Array.from({ length: 48 }, (_, i) => {
      const tag = i === 44 ? "AlphaHit" : i === 45 ? "BetaHit" : "alphahit"
      return {
        path: `fts-conc/doc-${String(i).padStart(3, "0")}.md`,
        mtimeMs: 10_000 + i,
        content: `${tag} ${pad}\n`,
      }
    })
    db.upsertSearchContentsBatch(entries)
    db.flushSearchIndex()

    // 1. Concurrent worker FTS5 searches with independent AbortSignal cancellation.
    const abortCtrl = new AbortController()
    const abortedVisitor = vi.fn()
    const hitsAlpha: string[] = []
    const hitsBeta: string[] = []

    const pAbort = db.forEachSearchCandidateAsync(
      "AlphaHit",
      {
        caseSensitive: true,
        maxScanBytes: 8 * 1024 * 1024,
        scanChunkSize: 2,
        signal: abortCtrl.signal,
      },
      abortedVisitor
    )
    const pAlpha = db.forEachSearchCandidateAsync(
      "AlphaHit",
      { caseSensitive: true, maxScanBytes: 8 * 1024 * 1024, scanChunkSize: 8 },
      (row) => {
        hitsAlpha.push(row.path)
      }
    )
    const pBeta = db.forEachSearchCandidateAsync(
      "BetaHit",
      { caseSensitive: true, maxScanBytes: 8 * 1024 * 1024, scanChunkSize: 8 },
      (row) => {
        hitsBeta.push(row.path)
      }
    )

    abortCtrl.abort()
    const [resAbort, resAlpha, resBeta] = await Promise.all([
      pAbort,
      pAlpha,
      pBeta,
    ])
    expect(resAbort.aborted).toBe(true)
    expect(abortedVisitor).not.toHaveBeenCalled()
    expect(resAlpha.aborted).toBe(false)
    expect(resBeta.aborted).toBe(false)
    expect(hitsAlpha).toEqual(["fts-conc/doc-044.md"])
    expect(hitsBeta).toEqual(["fts-conc/doc-045.md"])
    expect(db.hasActiveSearchWorker).toBe(true)
    expect(db.searchWorkerFtsSearchCount).toBeGreaterThanOrEqual(2)

    // 2. Worker FTS5 error (e.g. dropped/unavailable FTS virtual table on worker read)
    // returns structured FTS_ERROR and falls back cleanly to non-FTS5 worker scan.
    const ftsErrRoot = tempDir("havoc-fts-worker-syntax-fallback-")
    const ftsErrDb = new HavocDatabase(ftsErrRoot)
    try {
      ftsErrDb.upsertSearchContentsBatch([
        { path: "err/a.md", mtimeMs: 1, content: "FallbackNeedle one\n" },
        { path: "err/b.md", mtimeMs: 2, content: "other text\n" },
      ])
      ftsErrDb.flushSearchIndex()
      // Drop document_search_fts while keeping fts5TrigramEnabled=true to trigger worker FTS_ERROR.
      ftsErrDb.db.exec("DROP TABLE document_search_fts;")
      const fallbackHits: string[] = []
      const fallbackRes = await ftsErrDb.forEachSearchCandidateAsync(
        "FallbackNeedle",
        { caseSensitive: true },
        (row) => {
          fallbackHits.push(row.path)
        }
      )
      expect(fallbackRes.aborted).toBe(false)
      expect(fallbackHits).toEqual(["err/a.md"])
      expect(ftsErrDb.hasActiveSearchWorker).toBe(true)
    } finally {
      await ftsErrDb.closeAsync()
    }

    // 3. Dekker handshake safety: calling db.close() while an fts-search is in-flight terminates cleanly.
    const closeVisitor = vi.fn()
    const inFlightFts = db.forEachSearchCandidateAsync(
      "AlphaHit",
      { caseSensitive: true, maxScanBytes: 8 * 1024 * 1024, scanChunkSize: 2 },
      closeVisitor
    )
    db.close()

    expect(db.isClosed()).toBe(true)
    expect(db.hasActiveSearchWorker).toBe(false)
    const closedRes = await inFlightFts
    expect(closedRes.aborted).toBe(true)
    expect(closeVisitor).not.toHaveBeenCalled()
  })

  test("[d44c9427] persists incremental Yjs update deltas on active flushes without full Y.encodeStateAsUpdate", async () => {
    expect(DEFAULT_YJS_COMPACT_DELTA_BYTES).toBe(256 * 1024)
    expect(DEFAULT_YJS_COMPACT_DELTA_COUNT).toBe(64)

    const { instance, port, tmpVault } = await boot({
      yjsSnapshotMaxBytes: 64 * 1024,
      yjsSnapshotMinIntervalMs: 0,
      yjsSnapshotQuietMs: 6_000,
      yjsSnapshotMaxAgeMs: 30_000,
      maxUpdateBytesPerConnPerWindow: 4 * 1024 * 1024,
      maxUpdateBytesPerRoomPerWindow: 12 * 1024 * 1024,
    })

    const docPath = "notes/delta-hot-path.md"
    const absPath = path.join(tmpVault, docPath)
    mkdirSync(path.dirname(absPath), { recursive: true })
    const initialBody = `BASE:${"A".repeat(128 * 1024)}\n`
    writeFileSync(absPath, initialBody, "utf8")

    // Seed a compacted base snapshot via initial open + close.
    const seedDoc = new Y.Doc()
    cleanups.push(async () => seedDoc.destroy())
    const seedWs = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`,
      seedDoc
    )
    await vi.waitFor(() =>
      expect(seedDoc.getText("markdown").length).toBe(initialBody.length)
    )
    seedWs.close()
    await vi.waitFor(() =>
      expect(instance.collab["rooms"].has(docPath)).toBe(false)
    )
    expect(instance.db.getYjsSnapshot(docPath)).not.toBeNull()
    expect(instance.db.getYjsSnapshotStats(docPath).deltaCount).toBe(0)

    // Reopen and stream 3 active 66 KiB collaborative updates (< 256 KiB compaction threshold).
    const clientDoc = new Y.Doc()
    cleanups.push(async () => clientDoc.destroy())
    const ws = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`,
      clientDoc
    )
    cleanups.push(async () => {
      if (ws.readyState === WebSocket.OPEN) ws.close()
    })
    await vi.waitFor(() =>
      expect(clientDoc.getText("markdown").length).toBe(initialBody.length)
    )

    const room = instance.collab["rooms"].get(docPath)!
    const saveSnapSpy = vi.spyOn(instance.db, "saveYjsSnapshot")
    const appendDeltaSpy = vi.spyOn(instance.db, "appendYjsSnapshotUpdates")
    const encodeCountBefore = instance.collab.yjsFullSnapshotEncodeCount
    try {
      const chunk = "D".repeat(66 * 1024)
      for (let i = 0; i < 3; i++) {
        clientDoc.transact(() => {
          const yText = clientDoc.getText("markdown")
          yText.insert(yText.length, `CHUNK-${i}:${chunk}\n`)
        })
        await vi.waitFor(
          () =>
            expect(room.doc.getText("markdown").toString()).toContain(
              `CHUNK-${i}:`
            ),
          { timeout: 2000, interval: 20 }
        )
        await vi.waitFor(
          () => expect(appendDeltaSpy).toHaveBeenCalledTimes(i + 1),
          { timeout: 2000, interval: 20 }
        )
      }

      // Active flushes appended deltas into yjs_snapshot_updates with 0 full re-encodes.
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)
      expect(instance.collab.yjsFullSnapshotEncodeCount).toBe(encodeCountBefore)

      const stats = instance.db.getYjsSnapshotStats(docPath)
      expect(stats.snapshotCount).toBe(1)
      expect(stats.deltaCount).toBe(3)
      expect(stats.deltaBytes).toBeGreaterThanOrEqual(3 * 66 * 1024)
      expect(stats.totalBytes).toBe(stats.snapshotBytes + stats.deltaBytes)

      // 4th 66 KiB update pushes cumulative deltas >= 256 KiB and triggers off-thread worker compaction atomically.
      const workerCompactsBefore = instance.collab.collabWorkerCompactionCount
      clientDoc.transact(() => {
        const yText = clientDoc.getText("markdown")
        yText.insert(yText.length, `CHUNK-3:${chunk}\n`)
      })
      await vi.waitFor(
        () =>
          expect(instance.collab.collabWorkerCompactionCount).toBe(
            workerCompactsBefore + 1
          ),
        {
          timeout: 2000,
          interval: 20,
        }
      )
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)
      expect(instance.collab.yjsFullSnapshotEncodeCount).toBe(
        encodeCountBefore + 1
      )
      const afterCompact = instance.db.getYjsSnapshotStats(docPath)
      expect(afterCompact.snapshotCount).toBe(1)
      expect(afterCompact.deltaCount).toBe(0)
      expect(afterCompact.deltaBytes).toBe(0)
    } finally {
      saveSnapSpy.mockRestore()
      appendDeltaSpy.mockRestore()
    }
  })

  test("[d44c9427] recovers exact Y.Doc CRDT state after crash from base + deltas, delta-only, and legacy base-only DBs", async () => {
    const tmpVault = tempDir("havoc-yjs-crash-recovery-")
    mkdirSync(path.join(tmpVault, "notes"), { recursive: true })
    const db = new HavocDatabase(tmpVault)
    cleanups.push(async () => db.closeAsync())

    // 1. Base snapshot + multiple uncompacted delta rows (simulating crash before teardown compaction).
    const crashPath = "notes/crash-recover.md"
    const crashAbs = path.join(tmpVault, crashPath)
    writeFileSync(crashAbs, "stale disk content\n", "utf8")
    const fileMtime = statSync(crashAbs).mtimeMs

    const producer = new Y.Doc()
    cleanups.push(async () => producer.destroy())
    const deltas: Uint8Array[] = []
    producer.getText("markdown").insert(0, "base line\n")
    const baseState = Y.encodeStateAsUpdate(producer)
    producer.on("update", (u: Uint8Array) => {
      deltas.push(u.slice())
    })
    producer.getText("markdown").insert(producer.getText("markdown").length, "delta-1\n")
    producer.getText("markdown").insert(producer.getText("markdown").length, "delta-2\n")
    producer.getText("markdown").insert(0, "PREFIX:")
    expect(deltas.length).toBe(3)
    const expectedText = producer.getText("markdown").toString()
    const expectedStateVector = Y.encodeStateVector(producer)

    // Base timestamp is older than disk mtime, while latest delta created_at is newer than disk mtime.
    db.saveYjsSnapshot(crashPath, baseState, { updatedAt: Math.floor(fileMtime - 5_000) })
    db.appendYjsSnapshotUpdates(crashPath, [deltas[0]!], {
      updatedAt: Math.floor(fileMtime - 2_000),
    })
    const latestDeltaTs = Math.ceil(fileMtime + 5_000)
    db.appendYjsSnapshotUpdates(crashPath, [deltas[1]!, deltas[2]!], {
      updatedAt: latestDeltaTs,
    })

    const persisted = db.getYjsSnapshotWithUpdates(crashPath)
    expect(persisted).not.toBeNull()
    expect(persisted!.baseSnapshot).toEqual(baseState)
    expect(persisted!.updates.length).toBe(3)
    expect(persisted!.latestUpdatedAt).toBe(latestDeltaTs)

    // Fresh CollabHub (simulated restart after crash) reopens room without teardown compaction.
    const hub = new CollabHub(tmpVault, db)
    cleanups.push(async () => hub.close())
    const recoveredRoom = await hub["loadRoomAsync"](crashPath)
    expect(recoveredRoom.doc.getText("markdown").toString()).toBe(expectedText)
    expect(Y.encodeStateVector(recoveredRoom.doc)).toEqual(expectedStateVector)
    expect(recoveredRoom.uncompactedDeltaCount).toBe(3)
    expect(recoveredRoom.uncompactedDeltaBytes).toBe(persisted!.deltaBytes)
    expect(recoveredRoom.pendingSnapshotUpdates.length).toBe(0)

    // Closing the recovered room compacts all 3 crash-recovered deltas into yjs_snapshots.
    await hub.closeRoom(crashPath)
    expect(db.getYjsSnapshotStats(crashPath).deltaCount).toBe(0)
    expect(db.getYjsSnapshotStats(crashPath).snapshotCount).toBe(1)

    // 2. Delta-only recovery (no base snapshot row, only yjs_snapshot_updates rows).
    const deltaOnlyPath = "notes/delta-only.md"
    const deltaOnlyAbs = path.join(tmpVault, deltaOnlyPath)
    writeFileSync(deltaOnlyAbs, "older disk\n", "utf8")
    const deltaOnlyMtime = statSync(deltaOnlyAbs).mtimeMs
    const deltaOnlyDoc = new Y.Doc()
    cleanups.push(async () => deltaOnlyDoc.destroy())
    const rawDeltas: Uint8Array[] = []
    deltaOnlyDoc.on("update", (u: Uint8Array) => rawDeltas.push(u.slice()))
    deltaOnlyDoc.getText("markdown").insert(0, "first-")
    deltaOnlyDoc.getText("markdown").insert(6, "second")
    db.appendYjsSnapshotUpdates(deltaOnlyPath, rawDeltas, {
      updatedAt: Math.ceil(deltaOnlyMtime + 5_000),
    })
    expect(db.getYjsSnapshot(deltaOnlyPath)).toBeNull()
    const deltaOnlyRoom = await hub["loadRoomAsync"](deltaOnlyPath)
    expect(deltaOnlyRoom.doc.getText("markdown").toString()).toBe("first-second")
    expect(Y.encodeStateVector(deltaOnlyRoom.doc)).toEqual(
      Y.encodeStateVector(deltaOnlyDoc)
    )
    await hub.closeRoom(deltaOnlyPath)
    expect(db.getYjsSnapshotStats(deltaOnlyPath).deltaCount).toBe(0)
    expect(db.getYjsSnapshot(deltaOnlyPath)).not.toBeNull()

    // 3. Backward compatibility: legacy vault DB with only yjs_snapshots table rows loads identically.
    const legacyVault = tempDir("havoc-yjs-legacy-only-")
    mkdirSync(path.join(legacyVault, ".havoc"), { recursive: true })
    mkdirSync(path.join(legacyVault, "notes"), { recursive: true })
    const legacyDocPath = "notes/legacy.md"
    const legacyAbs = path.join(legacyVault, legacyDocPath)
    writeFileSync(legacyAbs, "legacy content\n", "utf8")
    const legacyMtime = statSync(legacyAbs).mtimeMs
    const legacyDoc = new Y.Doc()
    cleanups.push(async () => legacyDoc.destroy())
    legacyDoc.getText("markdown").insert(0, "legacy content\n")
    const legacyState = Y.encodeStateAsUpdate(legacyDoc)
    const rawLegacyDb = new DatabaseSync(path.join(legacyVault, ".havoc", "havoc.db"))
    try {
      rawLegacyDb.exec(`
        CREATE TABLE yjs_snapshots (doc_path TEXT PRIMARY KEY, state BLOB NOT NULL, updated_at INTEGER NOT NULL);
      `)
      rawLegacyDb
        .prepare(`INSERT INTO yjs_snapshots (doc_path, state, updated_at) VALUES (?, ?, ?)`)
        .run(legacyDocPath, legacyState, Math.ceil(legacyMtime + 5_000))
    } finally {
      rawLegacyDb.close()
    }
    const upgradedDb = new HavocDatabase(legacyVault)
    cleanups.push(async () => upgradedDb.closeAsync())
    const legacyHub = new CollabHub(legacyVault, upgradedDb)
    cleanups.push(async () => legacyHub.close())
    const loadedLegacy = await legacyHub["loadRoomAsync"](legacyDocPath)
    expect(loadedLegacy.doc.getText("markdown").toString()).toBe("legacy content\n")
    expect(loadedLegacy.uncompactedDeltaCount).toBe(0)
    expect(loadedLegacy.hasPersistedBase).toBe(true)
    expect(upgradedDb.getYjsSnapshotStats(legacyDocPath).deltaCount).toBe(0)
  })

  test("[d44c9427] compacts on delta entry-count threshold, teardown, and concurrent FIFO base eviction", async () => {
    const tmpVault = tempDir("havoc-yjs-compaction-")
    mkdirSync(path.join(tmpVault, "notes"), { recursive: true })
    const db = new HavocDatabase(tmpVault, { maxYjsSnapshotTotalBytes: 64 * 1024 })
    cleanups.push(async () => db.closeAsync())

    const hub = new CollabHub(tmpVault, db, {
      yjsSnapshotMaxBytes: 1,
      yjsSnapshotMinIntervalMs: 0,
      yjsCompactDeltaBytes: 256 * 1024,
      yjsCompactDeltaCount: 64,
    })
    cleanups.push(async () => hub.close())

    // 1. Entry-count threshold: 63 flushes append deltas; 64th triggers atomic compaction.
    const countPath = "notes/count-threshold.md"
    writeFileSync(path.join(tmpVault, countPath), "init\n", "utf8")
    const countRoom = await hub["loadRoomAsync"](countPath)

    const saveSnapSpy = vi.spyOn(db, "saveYjsSnapshot")
    const appendSpy = vi.spyOn(db, "appendYjsSnapshotUpdates")
    const encodesBefore = hub.yjsFullSnapshotEncodeCount
    const workerCompactsBefore = hub.collabWorkerCompactionCount
    try {
      for (let i = 0; i < 63; i++) {
        countRoom.doc.transact(() => {
          const t = countRoom.doc.getText("markdown")
          t.insert(t.length, `${i}`)
        }, "test-client")
      }
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)
      expect(appendSpy).toHaveBeenCalledTimes(63)
      expect(hub.yjsFullSnapshotEncodeCount).toBe(encodesBefore)
      expect(db.getYjsSnapshotStats(countPath).deltaCount).toBe(63)

      // 64th update crosses DEFAULT_YJS_COMPACT_DELTA_COUNT -> compacts off-thread into yjs_snapshots with 0 deltas left.
      countRoom.doc.transact(() => {
        const t = countRoom.doc.getText("markdown")
        t.insert(t.length, "63")
      }, "test-client")
      await vi.waitFor(
        () =>
          expect(hub.collabWorkerCompactionCount).toBe(workerCompactsBefore + 1),
        { timeout: 2000, interval: 20 }
      )
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)
      expect(hub.yjsFullSnapshotEncodeCount).toBe(encodesBefore + 1)
      expect(db.getYjsSnapshotStats(countPath).deltaCount).toBe(0)
      expect(db.getYjsSnapshotStats(countPath).snapshotCount).toBe(1)

      // 2. Teardown compaction via persistRoomAsync folds pending & persisted deltas with 0 leftover rows.
      saveSnapSpy.mockClear()
      countRoom.doc.transact(() => {
        const t = countRoom.doc.getText("markdown")
        t.insert(t.length, "-pre-teardown")
      }, "test-client")
      expect(db.getYjsSnapshotStats(countPath).deltaCount).toBe(1)
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)

      await hub["persistRoomAsync"](countRoom, { isTeardown: true })
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)
      expect(hub.collabWorkerCompactionCount).toBe(workerCompactsBefore + 2)
      expect(db.getYjsSnapshotStats(countPath).deltaCount).toBe(0)

      // 3. Concurrent FIFO eviction of an open room's base snapshot causes next active flush to compact
      //    so the DB never ends up with orphaned deltas missing their base.
      saveSnapSpy.mockClear()
      const evictTarget = "notes/evicted-while-open.md"
      writeFileSync(path.join(tmpVault, evictTarget), "important base text\n", "utf8")
      const openRoom = await hub["loadRoomAsync"](evictTarget)
      expect(openRoom.hasPersistedBase).toBe(true)
      // Evict openRoom's base snapshot by writing another document that fills the 64 KiB quota.
      db.saveYjsSnapshot("notes/other-huge.md", new Uint8Array(64 * 1024))
      expect(db.getYjsSnapshotWithUpdates(evictTarget)).toBeNull()

      // Next edit in openRoom detects baseEvicted and restores a self-contained base snapshot off-thread.
      saveSnapSpy.mockClear()
      openRoom.doc.transact(() => {
        const t = openRoom.doc.getText("markdown")
        t.insert(t.length, "after-eviction\n")
      }, "test-client")
      await vi.waitFor(
        () =>
          expect(hub.collabWorkerCompactionCount).toBe(workerCompactsBefore + 3),
        { timeout: 2000, interval: 20 }
      )
      expect(saveSnapSpy).toHaveBeenCalledTimes(0)
      const restored = db.getYjsSnapshotWithUpdates(evictTarget)
      expect(restored).not.toBeNull()
      expect(restored!.baseSnapshot).not.toBeNull()
      expect(restored!.updates.length).toBe(0)
      const checkDoc = new Y.Doc()
      cleanups.push(async () => checkDoc.destroy())
      Y.applyUpdate(checkDoc, restored!.baseSnapshot!)
      expect(checkDoc.getText("markdown").toString()).toBe(
        "important base text\nafter-eviction\n"
      )
    } finally {
      saveSnapSpy.mockRestore()
      appendSpy.mockRestore()
    }
  })

  test("[d44c9427] enforces dual-table FIFO quota, deleteDocument cleanup, and YjsSnapshotQuotaError rollback semantics", () => {
    const tmpVault = tempDir("havoc-yjs-dual-quota-")
    const db = new HavocDatabase(tmpVault, { maxYjsSnapshotTotalBytes: 100 })
    cleanups.push(async () => db.closeAsync())

    // Seed three docs totaling exactly 100 bytes across yjs_snapshots + yjs_snapshot_updates:
    // - doc-old.md: base 30B (t=20) + deltas 10B+10B (t=25) => 50B, latest_activity = 25
    // - doc-mid.md: base 20B (t=10, older base!) + delta 10B (t=40) => 30B, latest_activity = 40
    // - doc-delta-only.md: no base + delta 20B (t=30) => 20B, latest_activity = 30
    db.saveYjsSnapshot("doc-old.md", new Uint8Array(30), { updatedAt: 20 })
    db.appendYjsSnapshotUpdates("doc-old.md", [new Uint8Array(10), new Uint8Array(10)], {
      updatedAt: 25,
    })
    db.saveYjsSnapshot("doc-mid.md", new Uint8Array(20), { updatedAt: 10 })
    db.appendYjsSnapshotUpdates("doc-mid.md", [new Uint8Array(10)], {
      updatedAt: 40,
    })
    db.appendYjsSnapshotUpdates("doc-delta-only.md", [new Uint8Array(20)], {
      updatedAt: 30,
    })

    expect(db.getYjsSnapshotStats()).toEqual({
      snapshotBytes: 50,
      deltaBytes: 50,
      totalBytes: 100,
      snapshotCount: 2,
      deltaCount: 4,
    })

    // Appending 40B to doc-new.md requires freeing 40B:
    // FIFO orders by MAX(updated_at, MAX(created_at)), so doc-old.md (latest=25) is evicted BEFORE
    // doc-mid.md (base=10, delta=40) and doc-delta-only.md (latest=30), removing both its base & deltas atomically.
    const appendRes = db.appendYjsSnapshotUpdates("doc-new.md", [new Uint8Array(40)], {
      updatedAt: 50,
    })
    expect(appendRes.totalBytes).toBe(90)
    expect(db.getYjsSnapshotWithUpdates("doc-old.md")).toBeNull()
    expect(db.getYjsSnapshotWithUpdates("doc-mid.md")).not.toBeNull()
    expect(db.getYjsSnapshotWithUpdates("doc-delta-only.md")).not.toBeNull()
    expect(db.getYjsSnapshotStats().totalBytes).toBe(90)

    // Saving a 25B snapshot for doc-save.md requires freeing 15B -> evicts doc-delta-only.md (latest=30, 20B).
    db.saveYjsSnapshot("doc-save.md", new Uint8Array(25), { updatedAt: 60 })
    expect(db.getYjsSnapshotWithUpdates("doc-delta-only.md")).toBeNull()
    expect(db.getYjsSnapshotWithUpdates("doc-mid.md")).not.toBeNull()
    expect(db.getYjsSnapshotWithUpdates("doc-new.md")).not.toBeNull()
    expect(db.getYjsSnapshotStats().totalBytes).toBe(95)

    // Quota refusal: exceeding maxDocBytes or maxYjsSnapshotTotalBytes throws YjsSnapshotQuotaError
    // and rolls back atomically without mutating or evicting any rows.
    expect(() =>
      db.appendYjsSnapshotUpdates("doc-mid.md", [new Uint8Array(15)], {
        maxDocBytes: 40, // existing 30B + 15B = 45B > 40B
      })
    ).toThrow(YjsSnapshotQuotaError)
    expect(() =>
      db.appendYjsSnapshotUpdates("doc-mid.md", [new Uint8Array(71)]) // existing 30B + 71B = 101B > 100B
    ).toThrow(YjsSnapshotQuotaError)
    expect(db.getYjsSnapshotStats().totalBytes).toBe(95)
    expect(db.getYjsSnapshotStats("doc-mid.md")).toEqual({
      snapshotBytes: 20,
      deltaBytes: 10,
      totalBytes: 30,
      snapshotCount: 1,
      deltaCount: 1,
    })

    // deleteDocument removes matching rows from BOTH yjs_snapshots and yjs_snapshot_updates.
    db.deleteDocument("doc-mid.md")
    expect(db.getYjsSnapshot("doc-mid.md")).toBeNull()
    expect(db.getYjsSnapshotWithUpdates("doc-mid.md")).toBeNull()
    expect(db.getYjsSnapshotStats("doc-mid.md")).toEqual({
      snapshotBytes: 0,
      deltaBytes: 0,
      totalBytes: 0,
      snapshotCount: 0,
      deltaCount: 0,
    })
    expect(db.getYjsSnapshotStats().totalBytes).toBe(65)
  })

  test("Issue #73 (5597f2c7): zero-alloc countLines, covering latest-meta index, in-memory createRevision, and POST /api/documents/revisions?fields=metadata", async () => {
    // 1. Zero-allocation countLines matches content.split("\n").length across edge cases.
    for (const sample of [
      "",
      "a",
      "\n",
      "a\n",
      "\na",
      "a\nb\nc",
      "\n\n",
      "a\r\nb\r\n",
      "日本語\nテスト🙂\n\nlast",
    ]) {
      expect(countLines(sample), JSON.stringify(sample)).toBe(
        sample.split("\n").length
      )
    }

    // 2. Covering index idx_revisions_doc_latest_meta & zero getRevision() calls on insert/dedup/persistDocumentSave.
    const dbVault = tempDir("havoc-rev-meta-proj-")
    const db = new HavocDatabase(dbVault, {
      maxRevisionsPerDoc: 3,
      maxTotalRevisions: 5,
      maxRevisionTotalBytes: 2048,
    })
    cleanups.push(async () => {
      db.close()
    })

    const indexes = (
      db.db
        .prepare(`PRAGMA index_list(revisions)`)
        .all() as Array<{ name: string }>
    ).map((idx) => idx.name)
    expect(indexes).toContain("idx_revisions_doc_latest_meta")

    const latestPlan = db.db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT id, doc_path, content_hash, message, author, created_at, bytes, lines
         FROM revisions
         WHERE doc_path = ?
         ORDER BY id DESC
         LIMIT 1`
      )
      .all("notes/a.md") as Array<{ detail: string }>
    expect(latestPlan.map((r) => r.detail).join(" ")).toContain(
      "COVERING INDEX idx_revisions_doc_latest_meta"
    )

    const getRevisionSpy = vi.spyOn(db, "getRevision")

    // Default includeContent (true): full RevisionRow constructed in memory without calling getRevision.
    const contentA = "line1\nline2\n"
    const fullRev = db.createRevision({
      docPath: "notes/a.md",
      message: "snap-1",
      author: "alice",
      content: contentA,
    })
    expect(getRevisionSpy).not.toHaveBeenCalled()
    expect(fullRev).not.toBeNull()
    expect(fullRev!.content).toBe(contentA)
    expect(fullRev!.content_hash).toHaveLength(64)
    expect(fullRev!.lines).toBe(3)
    expect(fullRev!.bytes).toBe(
      computeRevisionEntryBytes({
        docPath: "notes/a.md",
        message: "snap-1",
        author: "alice",
        content: contentA,
      })
    )

    // Dedup hit with same message & default includeContent returns full RevisionRow without getRevision.
    const dedupFull = db.createRevision({
      docPath: "notes/a.md",
      message: "snap-1",
      author: "alice",
      content: contentA,
    })
    expect(getRevisionSpy).not.toHaveBeenCalled()
    expect(dedupFull).toEqual(fullRev)

    // Dedup hit with same message & includeContent: false returns RevisionSummaryRow without content or content_hash.
    const dedupMeta = db.createRevision({
      docPath: "notes/a.md",
      message: "snap-1",
      author: "alice",
      content: contentA,
      includeContent: false,
    })
    expect(getRevisionSpy).not.toHaveBeenCalled()
    expect(dedupMeta).toEqual({
      id: fullRev!.id,
      doc_path: "notes/a.md",
      message: "snap-1",
      author: "alice",
      created_at: fullRev!.created_at,
      bytes: fullRev!.bytes,
      lines: 3,
    })
    expect("content" in dedupMeta!).toBe(false)
    expect("content_hash" in dedupMeta!).toBe(false)

    // Dedup with different message & force: false returns null; force: true inserts new revision.
    const skipped = db.createRevision({
      docPath: "notes/a.md",
      message: "different-msg",
      author: "alice",
      content: contentA,
      force: false,
      includeContent: false,
    })
    expect(skipped).toBeNull()

    const forcedMeta = db.createRevision({
      docPath: "notes/a.md",
      message: "different-msg",
      author: "alice",
      content: contentA,
      force: true,
      includeContent: false,
    })
    expect(getRevisionSpy).not.toHaveBeenCalled()
    expect(forcedMeta).not.toBeNull()
    expect(forcedMeta!.id).toBeGreaterThan(fullRev!.id)
    expect("content" in forcedMeta!).toBe(false)
    expect("content_hash" in forcedMeta!).toBe(false)

    // persistDocumentSave uses metadata-only path without getRevision.
    const persisted = db.persistDocumentSave({
      document: {
        path: "notes/a.md",
        title: "a",
        kind: "note",
        frontmatterJson: null,
        author: "alice",
      },
      mtimeMs: Date.now(),
      content: "updated-line-1\nupdated-line-2",
      revision: {
        message: "save-checkpoint",
        author: "alice",
      },
    })
    expect(getRevisionSpy).not.toHaveBeenCalled()
    expect(persisted.revisionQuotaExceeded).toBe(false)
    expect(persisted.revision).not.toBeNull()
    expect("content" in persisted.revision!).toBe(false)
    expect("content_hash" in persisted.revision!).toBe(false)
    expect(persisted.revision!.lines).toBe(2)

    // Per-doc cap (3), total cap (5), and byte quota eviction remain intact with includeContent: false.
    for (let i = 1; i <= 4; i++) {
      db.createRevision({
        docPath: "notes/a.md",
        message: `cap-${i}`,
        author: "alice",
        content: `body-a-${i}\n`,
        includeContent: false,
      })
    }
    expect(db.listRevisions("notes/a.md", 10)).toHaveLength(3)
    for (let i = 1; i <= 4; i++) {
      db.createRevision({
        docPath: "notes/b.md",
        message: `b-${i}`,
        author: "bob",
        content: `body-b-${i}\n`,
        includeContent: false,
      })
    }
    const totalCount = (
      db.db.prepare(`SELECT COUNT(*) AS cnt FROM revisions`).get() as {
        cnt: number
      }
    ).cnt
    expect(totalCount).toBeLessThanOrEqual(5)

    // Byte quota eviction (maxRevisionTotalBytes = 2048): repeated 800B revisions evict oldest FIFO.
    for (let i = 1; i <= 4; i++) {
      db.createRevision({
        docPath: "notes/quota.md",
        message: `q-${i}`,
        author: "bob",
        content: `${i}-${"Z".repeat(798)}`,
        includeContent: false,
      })
      expect(db.getTotalRevisionBytes()).toBeLessThanOrEqual(2048)
    }
    expect(getRevisionSpy).not.toHaveBeenCalled()
    getRevisionSpy.mockRestore()

    // Verify stored content in SQLite is intact when read back explicitly.
    const latestQuotaId = db.listRevisions("notes/quota.md", 1)[0].id
    expect(db.getRevision(latestQuotaId)?.content).toBe(`4-${"Z".repeat(798)}`)

    // 3. HTTP endpoint POST /api/documents/revisions?fields=metadata vs default vs invalid fields.
    const { port, baseUrl, instance } = await boot()
    const docPath = "chapters/rev-meta-http.md"
    const seedRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: docPath,
        content: "# Seed\n",
        author: "Tester",
      }),
    })
    expect(seedRes.status).toBe(201)

    const largeChunk = "### p01_001 `bubble`\n> 台詞\n\nTranslated line.\n\n"
    const largeContent =
      "---\nchapter: ch73\n---\n\n## Page 01\n\n" +
      largeChunk.repeat(Math.ceil((110 * 1024) / Buffer.byteLength(largeChunk, "utf8")))
    expect(Buffer.byteLength(largeContent, "utf8")).toBeGreaterThan(100 * 1024)

    const httpGetRevSpy = vi.spyOn(instance.db, "getRevision")

    // 3a. POST with ?fields=metadata + Accept-Encoding: gzip returns tiny uncompressed RevisionSummaryRow JSON.
    const metaRes = await rawHttpRequest(
      port,
      "POST",
      `/api/documents/revisions?path=${encodeURIComponent(docPath)}&fields=metadata`,
      {
        "Content-Type": "application/json",
        "Accept-Encoding": "gzip",
      },
      JSON.stringify({
        message: "Large metadata snapshot",
        author: "Tester",
        content: largeContent,
      })
    )
    expect(metaRes.status).toBe(201)
    expect(metaRes.headers["content-encoding"]).toBeUndefined()
    expect(metaRes.headers["content-length"]).toBe(
      String(metaRes.body.byteLength)
    )
    expect(metaRes.body.byteLength).toBeLessThan(512)
    expect(httpGetRevSpy).not.toHaveBeenCalled()

    const metaJson = JSON.parse(metaRes.body.toString("utf8")) as {
      revision: Record<string, unknown>
    }
    expect("content" in metaJson.revision).toBe(false)
    expect("content_hash" in metaJson.revision).toBe(false)
    expect(Object.keys(metaJson.revision).sort()).toEqual([
      "author",
      "bytes",
      "created_at",
      "doc_path",
      "id",
      "lines",
      "message",
    ])
    expect(metaJson.revision.doc_path).toBe(docPath)
    expect(metaJson.revision.message).toBe("Large metadata snapshot")
    expect(metaJson.revision.author).toBe("Tester")
    expect(metaJson.revision.lines).toBe(countLines(largeContent))
    expect(metaJson.revision.bytes).toBe(
      computeRevisionEntryBytes({
        docPath,
        message: "Large metadata snapshot",
        author: "Tester",
        content: largeContent,
      })
    )

    // 3b. Dedup hit on ?fields=metadata returns the same revision summary without content or content_hash.
    const metaDedupRes = await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(docPath)}&fields=metadata`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Large metadata snapshot",
          author: "Tester",
          content: largeContent,
        }),
      }
    )
    expect(metaDedupRes.status).toBe(201)
    const metaDedupJson = (await metaDedupRes.json()) as {
      revision: Record<string, unknown>
    }
    expect(metaDedupJson.revision).toEqual(metaJson.revision)
    expect("content" in metaDedupJson.revision).toBe(false)
    expect("content_hash" in metaDedupJson.revision).toBe(false)

    // 3c. Unparameterized POST still returns full RevisionRow with content and content_hash.
    const fullContent = "# Full response check\nSecond line\n"
    const fullRes = await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(docPath)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Full snapshot",
          author: "Tester",
          content: fullContent,
        }),
      }
    )
    expect(fullRes.status).toBe(201)
    const fullJson = (await fullRes.json()) as {
      revision: Record<string, unknown>
    }
    expect(fullJson.revision.content).toBe(fullContent)
    expect(typeof fullJson.revision.content_hash).toBe("string")
    expect((fullJson.revision.content_hash as string).length).toBe(64)
    expect(fullJson.revision.lines).toBe(3)
    expect(httpGetRevSpy).not.toHaveBeenCalled()
    httpGetRevSpy.mockRestore()

    // 3d. Invalid and duplicate fields query values return HTTP 400 with INVALID_FIELDS and create no revision.
    const revCountBeforeInvalid = instance.db.countRevisions(docPath)
    for (const invalidQuery of [
      "fields=foo",
      "fields=",
      "fields=metadata&fields=metadata",
      "fields=metadata&fields=invalid",
    ]) {
      const badRes = await fetch(
        `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(docPath)}&${invalidQuery}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: "Should be rejected",
            author: "Tester",
            content: "# Rejected\n",
          }),
        }
      )
      expect(badRes.status, invalidQuery).toBe(400)
      const badBody = (await badRes.json()) as {
        error?: string
        code?: string
      }
      expect(badBody.code, invalidQuery).toBe("INVALID_FIELDS")
      expect(typeof badBody.error, invalidQuery).toBe("string")
      expect(badBody.error!.length, invalidQuery).toBeGreaterThan(0)
    }
    expect(instance.db.countRevisions(docPath)).toBe(revCountBeforeInvalid)
  })

  test("[ca3d1585] cancels streamed FTS5 and fallback worker searches after first small batch on early visitor termination and yields between batches", async () => {
    const root = tempDir("havoc-stream-early-stop-")
    const db = new HavocDatabase(root)
    cleanups.push(async () => db.closeAsync())

    const pad80k = "x".repeat(80 * 1024)
    const entries = Array.from({ length: 40 }, (_, i) => {
      const num = String(i + 1).padStart(3, "0")
      return {
        path: `stream-early/doc-${num}.md`,
        mtimeMs: 10_000 + i,
        content: `Doc ${num} StreamBatchToken SB ${pad80k}\n`,
      }
    })
    db.upsertSearchContentsBatch(entries)
    db.flushSearchIndex()

    // 1. Early visitor termination on FTS5 worker stream cancels after first small batch
    // (capped at DEFAULT_STREAM_BATCH_ROWS=4 and DEFAULT_STREAM_BATCH_BYTES=256 KiB -> 3 x 80 KiB docs).
    const ftsCountBefore = db.searchWorkerFtsSearchCount
    const scanCountBefore = db.searchWorkerScanCount
    const ftsStoppedPaths: string[] = []
    const ftsEarlyRes = await db.forEachSearchCandidateAsync(
      "StreamBatchToken",
      { caseSensitive: false, limit: 40, maxScanBytes: 8 * 1024 * 1024 },
      (row) => {
        ftsStoppedPaths.push(row.path)
        if (ftsStoppedPaths.length >= 2) return false
      }
    )
    expect(ftsEarlyRes.aborted).toBe(false)
    expect(ftsEarlyRes.budgetExhausted).toBe(false)
    expect(ftsStoppedPaths).toEqual([
      "stream-early/doc-001.md",
      "stream-early/doc-002.md",
    ])
    expect(db.searchWorkerFtsSearchCount).toBe(ftsCountBefore + 1)
    expect(db.searchWorkerScanCount).toBe(scanCountBefore + 1)
    expect(db.lastSearchWorkerBatchCount).toBe(1)
    expect(db.lastSearchWorkerTransferredRows).toBeLessThanOrEqual(
      DEFAULT_STREAM_BATCH_ROWS
    )
    expect(db.lastSearchWorkerTransferredRows).toBeLessThanOrEqual(3)
    expect(db.lastSearchWorkerQueryCount).toBeLessThanOrEqual(2)
    expect(db.pendingWorkerScanCount).toBe(0)

    // 2. Early visitor termination on fallback scan (< 3 chars) also stops after first small batch.
    const fallbackScansBefore = db.searchWorkerScanCount
    const fallbackStoppedPaths: string[] = []
    const fallbackEarlyRes = await db.forEachSearchCandidateAsync(
      "SB",
      { caseSensitive: true, limit: 40, maxScanBytes: 8 * 1024 * 1024 },
      (row) => {
        fallbackStoppedPaths.push(row.path)
        if (fallbackStoppedPaths.length >= 2) return false
      }
    )
    expect(fallbackEarlyRes.aborted).toBe(false)
    expect(fallbackEarlyRes.budgetExhausted).toBe(false)
    expect(fallbackStoppedPaths).toEqual([
      "stream-early/doc-001.md",
      "stream-early/doc-002.md",
    ])
    expect(db.searchWorkerScanCount).toBe(fallbackScansBefore + 1)
    expect(db.lastSearchWorkerBatchCount).toBe(1)
    expect(db.lastSearchWorkerTransferredRows).toBeLessThanOrEqual(
      DEFAULT_STREAM_BATCH_ROWS
    )
    expect(db.lastSearchWorkerTransferredRows).toBeLessThanOrEqual(3)
    expect(db.pendingWorkerScanCount).toBe(0)

    // 3. Single oversized doc (> 256 KiB) still makes forward progress, multi-batch streaming
    // matches sync parity, and yields to the event loop between batches.
    const oversizedBytes = DEFAULT_STREAM_BATCH_BYTES + 48 * 1024
    db.upsertSearchContent(
      "stream-early/doc-000-oversized.md",
      20_000,
      `Oversized StreamBatchToken SB ${"z".repeat(oversizedBytes)}\n`
    )
    db.flushSearchIndex()

    const syncPaths: string[] = []
    const syncRes = db.forEachSearchCandidate(
      "StreamBatchToken",
      { caseSensitive: false, limit: 10, maxScanBytes: 8 * 1024 * 1024 },
      (row) => {
        syncPaths.push(row.path)
      }
    )

    let interleavedTurns = 0
    let searchActive = true
    const pumpImmediate = () => {
      if (!searchActive) return
      interleavedTurns++
      setImmediate(pumpImmediate)
    }
    setImmediate(pumpImmediate)

    const asyncPaths: string[] = []
    const asyncRes = await db.forEachSearchCandidateAsync(
      "StreamBatchToken",
      { caseSensitive: false, limit: 10, maxScanBytes: 8 * 1024 * 1024 },
      (row) => {
        asyncPaths.push(row.path)
      }
    )
    searchActive = false

    expect(asyncRes.aborted).toBe(false)
    expect(asyncRes.budgetExhausted).toBe(syncRes.budgetExhausted)
    expect(asyncRes.scannedBytes).toBe(syncRes.scannedBytes)
    expect(asyncPaths[0]).toBe("stream-early/doc-000-oversized.md")
    expect(asyncPaths).toEqual(syncPaths)
    expect(db.lastSearchWorkerBatchCount).toBeGreaterThan(1)
    expect(db.lastSearchWorkerTransferredRows).toBe(10)
    expect(interleavedTurns).toBeGreaterThanOrEqual(1)
    expect(db.pendingWorkerScanCount).toBe(0)
  })

  test("[ca3d1585] multiplexes 4 simultaneous streamed searches with interleaved AbortSignal cancellations and exact ordering", async () => {
    const root = tempDir("havoc-stream-concurrent-4-")
    const db = new HavocDatabase(root)
    cleanups.push(async () => db.closeAsync())

    const pad16k = "m".repeat(16 * 1024)
    const entries = Array.from({ length: 36 }, (_, i) => {
      const num = String(i + 1).padStart(3, "0")
      const ftsTag = i % 2 === 0 ? "ConcStreamA" : "ConcStreamB"
      const shortTag = i % 2 === 0 ? "CA" : "CB"
      return {
        path: `stream-conc/doc-${num}.md`,
        mtimeMs: 10_000 + i,
        content: `Doc ${num} ${ftsTag} ${shortTag} ${pad16k}\n`,
      }
    })
    db.upsertSearchContentsBatch(entries)
    db.flushSearchIndex()

    const expectedFtsA: string[] = []
    const syncFtsARes = db.forEachSearchCandidate(
      "ConcStreamA",
      { caseSensitive: true, limit: 36, maxScanBytes: 8 * 1024 * 1024 },
      (row) => {
        expectedFtsA.push(row.path)
      }
    )
    const expectedScanA: string[] = []
    const syncScanARes = db.forEachSearchCandidate(
      "CA",
      { caseSensitive: true, limit: 36, maxScanBytes: 8 * 1024 * 1024 },
      (row) => {
        expectedScanA.push(row.path)
      }
    )

    const abortFtsB = new AbortController()
    const abortScanB = new AbortController()
    const hitsFtsA: string[] = []
    const hitsFtsB: string[] = []
    const hitsScanA: string[] = []
    const hitsScanB: string[] = []

    const pFtsA = db.forEachSearchCandidateAsync(
      "ConcStreamA",
      { caseSensitive: true, limit: 36, maxScanBytes: 8 * 1024 * 1024 },
      (row) => {
        hitsFtsA.push(row.path)
      }
    )
    const pFtsB = db.forEachSearchCandidateAsync(
      "ConcStreamB",
      {
        caseSensitive: true,
        limit: 36,
        maxScanBytes: 8 * 1024 * 1024,
        signal: abortFtsB.signal,
      },
      (row) => {
        hitsFtsB.push(row.path)
        if (hitsFtsB.length >= 2) {
          abortFtsB.abort()
        }
      }
    )
    const pScanA = db.forEachSearchCandidateAsync(
      "CA",
      { caseSensitive: true, limit: 36, maxScanBytes: 8 * 1024 * 1024 },
      (row) => {
        hitsScanA.push(row.path)
      }
    )
    const pScanB = db.forEachSearchCandidateAsync(
      "CB",
      {
        caseSensitive: true,
        limit: 36,
        maxScanBytes: 8 * 1024 * 1024,
        signal: abortScanB.signal,
      },
      (row) => {
        hitsScanB.push(row.path)
        if (hitsScanB.length >= 3) {
          abortScanB.abort()
        }
      }
    )

    const [resFtsA, resFtsB, resScanA, resScanB] = await Promise.all([
      pFtsA,
      pFtsB,
      pScanA,
      pScanB,
    ])

    expect(resFtsA.aborted).toBe(false)
    expect(resFtsA.scannedBytes).toBe(syncFtsARes.scannedBytes)
    expect(resFtsA.budgetExhausted).toBe(syncFtsARes.budgetExhausted)
    expect(hitsFtsA).toEqual(expectedFtsA)

    expect(resScanA.aborted).toBe(false)
    expect(resScanA.scannedBytes).toBe(syncScanARes.scannedBytes)
    expect(resScanA.budgetExhausted).toBe(syncScanARes.budgetExhausted)
    expect(hitsScanA).toEqual(expectedScanA)

    expect(resFtsB.aborted).toBe(true)
    expect(hitsFtsB.length).toBeLessThanOrEqual(2)
    expect(resScanB.aborted).toBe(true)
    expect(hitsScanB.length).toBeLessThanOrEqual(3)

    expect(db.pendingWorkerScanCount).toBe(0)
    expect(db.hasActiveSearchWorker).toBe(true)

    // Follow-up query confirms worker stream table remained completely healthy after cancellations.
    const followUpHits: string[] = []
    const followUpRes = await db.forEachSearchCandidateAsync(
      "ConcStreamB",
      { caseSensitive: true, limit: 5, maxScanBytes: 8 * 1024 * 1024 },
      (row) => {
        followUpHits.push(row.path)
      }
    )
    expect(followUpRes.aborted).toBe(false)
    expect(followUpHits.length).toBe(5)
    expect(db.pendingWorkerScanCount).toBe(0)
  })

  test("[ca3d1585] closing HavocDatabase while streamed FTS5 and fallback searches are actively mid-flight terminates cleanly", async () => {
    const root = tempDir("havoc-stream-close-midflight-")
    const db = new HavocDatabase(root)
    cleanups.push(async () => db.closeAsync())

    const pad32k = "q".repeat(32 * 1024)
    const entries = Array.from({ length: 32 }, (_, i) => {
      const num = String(i + 1).padStart(3, "0")
      return {
        path: `stream-close/doc-${num}.md`,
        mtimeMs: 10_000 + i,
        content: `Doc ${num} CloseStreamToken CS ${pad32k}\n`,
      }
    })
    db.upsertSearchContentsBatch(entries)
    db.flushSearchIndex()

    let closedMidFlight = false
    const ftsHits: string[] = []
    const scanHits: string[] = []

    const pFts = db.forEachSearchCandidateAsync(
      "CloseStreamToken",
      { caseSensitive: false, limit: 32, maxScanBytes: 8 * 1024 * 1024 },
      (row) => {
        ftsHits.push(row.path)
        // Close database after receiving rows from the first batch while more batches remain.
        if (!closedMidFlight && ftsHits.length >= DEFAULT_STREAM_BATCH_ROWS) {
          closedMidFlight = true
          db.close()
        }
      }
    )
    const pScan = db.forEachSearchCandidateAsync(
      "CS",
      { caseSensitive: true, limit: 32, maxScanBytes: 8 * 1024 * 1024 },
      (row) => {
        scanHits.push(row.path)
        if (!closedMidFlight && scanHits.length >= DEFAULT_STREAM_BATCH_ROWS) {
          closedMidFlight = true
          db.close()
        }
      }
    )

    const [ftsRes, scanRes] = await Promise.all([pFts, pScan])
    await db.closeAsync()

    expect(closedMidFlight).toBe(true)
    expect(ftsRes.aborted).toBe(true)
    expect(scanRes.aborted).toBe(true)
    expect(ftsHits.length).toBeLessThan(32)
    expect(scanHits.length).toBeLessThan(32)
    expect(db.isClosed()).toBe(true)
    expect(db.hasActiveSearchWorker).toBe(false)
    expect(db.pendingWorkerScanCount).toBe(0)
  })

  test("[#85] hydrates persisted base snapshot with uncompacted deltas and reconciles newer disk content via collab worker", async () => {
    const { instance, port, tmpVault } = await boot()

    // Case A: base snapshot + 3 uncompacted deltas, disk is older than latest delta.
    const deltaPath = "worker-hydrate-deltas.md"
    const now = Date.now()
    const seedDoc = new Y.Doc()
    cleanups.push(async () => seedDoc.destroy())
    seedDoc.getText("markdown").insert(0, "base")
    const baseState = Y.encodeStateAsUpdate(seedDoc)
    instance.db.saveYjsSnapshot(deltaPath, baseState, { updatedAt: now - 5_000 })

    const deltas: Uint8Array[] = []
    const onDeltaUpdate = (update: Uint8Array) => {
      deltas.push(update.slice())
    }
    seedDoc.on("update", onDeltaUpdate)
    seedDoc.getText("markdown").insert(seedDoc.getText("markdown").length, "-delta-1")
    seedDoc.getText("markdown").insert(seedDoc.getText("markdown").length, "-delta-2")
    seedDoc.getText("markdown").insert(seedDoc.getText("markdown").length, "-delta-3")
    seedDoc.off("update", onDeltaUpdate)
    expect(deltas.length).toBe(3)
    instance.db.appendYjsSnapshotUpdates(deltaPath, deltas, {
      updatedAt: now - 2_000,
    })

    const fullDeltaPath = path.join(tmpVault, deltaPath)
    writeFileSync(fullDeltaPath, "base-delta-1-delta-2-delta-3", "utf8")
    const pastTime = new Date(now - 10_000)
    utimesSync(fullDeltaPath, pastTime, pastTime)

    const persistedBefore = instance.db.getYjsSnapshotWithUpdates(deltaPath)!
    expect(persistedBefore.updates.length).toBe(3)

    const beforeHydrations = instance.collab.collabWorkerHydrationCount
    const clientA = new Y.Doc()
    cleanups.push(async () => clientA.destroy())
    const wsA = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab/${encodeURIComponent(deltaPath)}`,
      clientA
    )
    cleanups.push(async () => wsA.terminate())

    await vi.waitFor(() =>
      expect(clientA.getText("markdown").toString()).toBe(
        "base-delta-1-delta-2-delta-3"
      )
    )
    expect(instance.collab.hasActiveCollabWorker).toBe(true)
    expect(instance.collab.collabWorkerHydrationCount).toBe(beforeHydrations + 1)

    const roomA = instance.collab["rooms"].get(deltaPath)!
    expect(roomA.uncompactedDeltaCount).toBe(3)
    expect(roomA.uncompactedDeltaBytes).toBe(persistedBefore.deltaBytes)
    expect(roomA.doc.getText("markdown").toString()).toBe(
      "base-delta-1-delta-2-delta-3"
    )

    // Case B: disk file is newer than persisted snapshot + deltas -> worker reconciles and main thread persists compacted snapshot.
    const reconcilePath = "worker-hydrate-reconcile.md"
    const oldDoc = new Y.Doc()
    cleanups.push(async () => oldDoc.destroy())
    oldDoc.getText("markdown").insert(0, "older-snapshot-text")
    instance.db.saveYjsSnapshot(
      reconcilePath,
      Y.encodeStateAsUpdate(oldDoc),
      { updatedAt: now - 5_000 }
    )
    const extraDeltas: Uint8Array[] = []
    oldDoc.on("update", (u: Uint8Array) => extraDeltas.push(u.slice()))
    oldDoc.getText("markdown").insert(oldDoc.getText("markdown").length, "!")
    instance.db.appendYjsSnapshotUpdates(reconcilePath, extraDeltas, {
      updatedAt: now - 4_000,
    })

    const fullReconcilePath = path.join(tmpVault, reconcilePath)
    writeFileSync(fullReconcilePath, "newer-disk-content-from-editor", "utf8")
    const futureTime = new Date(now + 5_000)
    utimesSync(fullReconcilePath, futureTime, futureTime)

    const clientB = new Y.Doc()
    cleanups.push(async () => clientB.destroy())
    const wsB = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab/${encodeURIComponent(reconcilePath)}`,
      clientB
    )
    cleanups.push(async () => wsB.terminate())

    await vi.waitFor(() =>
      expect(clientB.getText("markdown").toString()).toBe(
        "newer-disk-content-from-editor"
      )
    )
    expect(instance.collab.collabWorkerHydrationCount).toBe(beforeHydrations + 2)

    const roomB = instance.collab["rooms"].get(reconcilePath)!
    expect(roomB.uncompactedDeltaCount).toBe(0)
    const persistedAfter = instance.db.getYjsSnapshotWithUpdates(reconcilePath)!
    expect(persistedAfter.updates.length).toBe(0)
    const verifyDoc = new Y.Doc()
    cleanups.push(async () => verifyDoc.destroy())
    Y.applyUpdate(verifyDoc, persistedAfter.baseSnapshot!)
    expect(verifyDoc.getText("markdown").toString()).toBe(
      "newer-disk-content-from-editor"
    )
  })

  test("[#85] cancels in-flight worker hydration on withRoomDiscarded without resurrecting room", async () => {
    const { instance, port, tmpVault } = await boot()
    const docPath = "worker-cancel-discard.md"
    const now = Date.now()
    const seedDoc = new Y.Doc()
    cleanups.push(async () => seedDoc.destroy())
    seedDoc.getText("markdown").insert(0, "p".repeat(128 * 1024))
    instance.db.saveYjsSnapshot(
      docPath,
      Y.encodeStateAsUpdate(seedDoc),
      { updatedAt: now - 5_000 }
    )
    const deltas: Uint8Array[] = []
    seedDoc.on("update", (u: Uint8Array) => deltas.push(u.slice()))
    for (let i = 0; i < 6; i++) {
      seedDoc.getText("markdown").insert(i, `d${i}`)
    }
    instance.db.appendYjsSnapshotUpdates(docPath, deltas, {
      updatedAt: now - 2_000,
    })
    const diskPath = path.join(tmpVault, docPath)
    writeFileSync(diskPath, seedDoc.getText("markdown").toString(), "utf8")
    const past = new Date(now - 10_000)
    utimesSync(diskPath, past, past)

    // Warm up the worker thread first so hydration immediately enters the worker queue.
    const warmupWs = await openCollabSocket(port, "chapters/ch01.md")
    warmupWs.close()
    await vi.waitFor(() => expect(instance.collab.hasActiveCollabWorker).toBe(true))

    // Hook runWorkerHydrateOnce to signal right when the cancel SharedArrayBuffer is registered.
    let workerStartedResolve!: () => void
    const workerStarted = new Promise<void>((resolve) => {
      workerStartedResolve = resolve
    })
    const origRegister = instance.collab["registerOpeningHydrateCancel"].bind(
      instance.collab
    )
    let observedCancelView: Int32Array | null = null
    const registerSpy = vi
      .spyOn(instance.collab as unknown as Record<string, (...args: unknown[]) => unknown>, "registerOpeningHydrateCancel")
      .mockImplementation((...args: unknown[]) => {
        const [p, view] = args as [string, Int32Array]
        origRegister(p, view)
        if (p === docPath) {
          observedCancelView = view
          workerStartedResolve()
        }
      })

    try {
      const openPromise = instance.collab["getOrCreateRoomAsync"](docPath)
      // Prevent unhandled rejection while awaiting discard.
      openPromise.catch(() => undefined)

      await withTimeout(workerStarted, 3000)

      let insideDiscard = false
      await instance.collab.withRoomDiscarded(docPath, async () => {
        insideDiscard = true
        expect(observedCancelView).not.toBeNull()
        expect(Atomics.load(observedCancelView!, 0)).toBe(1)
        expect(instance.collab["rooms"].has(docPath)).toBe(false)
        writeFileSync(diskPath, "fresh-content-after-discard", "utf8")
        instance.db.deleteDocument(docPath)
      })
      expect(insideDiscard).toBe(true)

      await expect(openPromise).rejects.toThrow("Room discarded")
      expect(instance.collab["rooms"].has(docPath)).toBe(false)
      expect(instance.collab["openingRooms"].has(docPath)).toBe(false)
      expect(instance.collab.pendingCollabWorkerJobCount).toBe(0)

      // Subsequent open recovers cleanly with the post-discard disk content.
      const freshClient = new Y.Doc()
      cleanups.push(async () => freshClient.destroy())
      const freshWs = await connectYjsClient(
        `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`,
        freshClient
      )
      cleanups.push(async () => freshWs.terminate())
      await vi.waitFor(() =>
        expect(freshClient.getText("markdown").toString()).toBe(
          "fresh-content-after-discard"
        )
      )
    } finally {
      registerSpy.mockRestore()
    }
  })

  test("[#85] orders near-cap WebSocket frames via per-room queue, enforces 1008/1009, bounds queue, and fails closed on worker crash", async () => {
    const maxYjsDocBytes = 16 * 1024
    const { instance, port, tmpVault } = await boot({
      maxYjsDocBytes,
      maxUpdatesPerConnPerWindow: 200,
      maxUpdatesPerRoomPerWindow: 200,
    })

    const docPath = "worker-near-cap.md"
    const baseText = "x".repeat(15_900)
    writeFileSync(path.join(tmpVault, docPath), baseText, "utf8")

    const clientDoc = new Y.Doc()
    cleanups.push(async () => clientDoc.destroy())
    const ws = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`,
      clientDoc
    )
    cleanups.push(async () => ws.terminate())
    await vi.waitFor(() =>
      expect(clientDoc.getText("markdown").length).toBe(baseText.length)
    )

    const room = instance.collab["rooms"].get(docPath)!
    // Ensure updates immediately cross the near-cap threshold into the worker probe queue.
    room.encodedStateBytes = maxYjsDocBytes - 8

    const beforeProbes = instance.collab.collabWorkerSyncProbeCount

    // Burst 6 ordered updates in one synchronous turn while near cap.
    const tokens = ["A", "B", "C", "D", "E", "F"]
    for (const token of tokens) {
      const yText = clientDoc.getText("markdown")
      yText.insert(yText.length, token)
    }
    // Interleave a SyncStep1 frame behind the queued updates.
    const step1Encoder = encoding.createEncoder()
    encoding.writeVarUint(step1Encoder, 0)
    syncProtocol.writeSyncStep1(step1Encoder, clientDoc)
    ws.send(encoding.toUint8Array(step1Encoder))

    await vi.waitFor(() =>
      expect(room.doc.getText("markdown").toString()).toBe(`${baseText}ABCDEF`)
    )
    expect(instance.collab.collabWorkerSyncProbeCount).toBeGreaterThan(beforeProbes)
    expect(room.workerAckedSeq).not.toBeNull()

    // Unsupported shared root on near-cap room -> 1008 without mutating room.doc.
    room.encodedStateBytes = maxYjsDocBytes - 4
    const badRootWs = await openCollabSocket(port, docPath)
    const badRootClosed = collabCloseInfo(badRootWs)
    const badRootDoc = new Y.Doc()
    cleanups.push(async () => badRootDoc.destroy())
    badRootDoc.getMap("rogue").set("k", "v")
    sendCollabUpdate(badRootWs, Y.encodeStateAsUpdate(badRootDoc))
    expect(await withTimeout(badRootClosed, 3000)).toEqual({
      code: 1008,
      reason: "Unsupported shared type",
    })
    expect([...room.doc.share.keys()]).toEqual(["markdown"])
    expect(room.doc.getText("markdown").toString()).toBe(`${baseText}ABCDEF`)

    // Oversized update on near-cap room -> 1009 without mutating room.doc.
    const oversizeWs = await openCollabSocket(port, docPath)
    const oversizeClosed = collabCloseInfo(oversizeWs)
    const oversizeDoc = new Y.Doc()
    cleanups.push(async () => oversizeDoc.destroy())
    oversizeDoc.getText("markdown").insert(0, "Z".repeat(2048))
    sendCollabUpdate(oversizeWs, Y.encodeStateAsUpdate(oversizeDoc))
    expect(await withTimeout(oversizeClosed, 3000)).toEqual({
      code: 1009,
      reason: "Document size limit exceeded",
    })
    expect(room.doc.getText("markdown").toString()).toBe(`${baseText}ABCDEF`)

    // Worker crash mid-probe fails closed (1011, no unverified mutation) and subsequent probe respawns cleanly.
    const crashWs = await openCollabSocket(port, docPath)
    const crashClosed = collabCloseInfo(crashWs)
    room.encodedStateBytes = maxYjsDocBytes - 4
    const activeWorker = instance.collab["collabWorker"]!
    expect(activeWorker).not.toBeNull()
    const crashDoc = new Y.Doc()
    cleanups.push(async () => crashDoc.destroy())
    crashDoc.getText("markdown").insert(0, "SHOULD_NOT_APPLY_ON_CRASH")
    sendCollabUpdate(crashWs, Y.encodeStateAsUpdate(crashDoc))
    await activeWorker.terminate()
    expect(await withTimeout(crashClosed, 3000)).toEqual({
      code: 1011,
      reason: "Cap verification failed",
    })
    expect(room.doc.getText("markdown").toString()).toBe(`${baseText}ABCDEF`)

    // Next near-cap update respawns worker and succeeds cleanly.
    const probesBeforeRecovery = instance.collab.collabWorkerSyncProbeCount
    room.encodedStateBytes = maxYjsDocBytes - 4
    clientDoc.getText("markdown").insert(clientDoc.getText("markdown").length, "G")
    await vi.waitFor(() =>
      expect(room.doc.getText("markdown").toString()).toBe(`${baseText}ABCDEFG`)
    )
    expect(instance.collab.hasActiveCollabWorker).toBe(true)
    expect(instance.collab.collabWorkerSyncProbeCount).toBeGreaterThan(
      probesBeforeRecovery
    )

    // Bounded per-room queue overflow closes offending socket with 1009.
    const hubMutable = instance.collab as unknown as { maxRoomQueueDepth: number }
    const origMaxDepth = hubMutable.maxRoomQueueDepth
    hubMutable.maxRoomQueueDepth = 2
    try {
      const overflowWs = await openCollabSocket(port, docPath)
      const overflowClosed = collabCloseInfo(overflowWs)
      room.encodedStateBytes = maxYjsDocBytes - 4
      const burstDocs: Y.Doc[] = []
      for (let i = 0; i < 6; i++) {
        const d = new Y.Doc()
        burstDocs.push(d)
        d.getText("markdown").insert(0, `q${i}`)
        sendCollabUpdate(overflowWs, Y.encodeStateAsUpdate(d))
      }
      for (const d of burstDocs) d.destroy()
      expect(await withTimeout(overflowClosed, 3000)).toEqual({
        code: 1009,
        reason: "Update queue limit exceeded",
      })
    } finally {
      hubMutable.maxRoomQueueDepth = origMaxDepth
    }
  })

  test("[#85] pushExternalContent skips cap probe for small edits above 2 MiB, offloads near-cap probes, and loadRoomAsync rejects oversized docs", async () => {
    const maxYjsDocBytes = 4 * 1024 * 1024
    const { instance, port, baseUrl, tmpVault } = await boot({
      maxYjsDocBytes,
      maxJsonBodyBytes: 5 * 1024 * 1024,
      maxVaultTotalBytes: 32 * 1024 * 1024,
    })

    const docPath = "notes/worker-large-ext.md"
    const initialBody = "a".repeat(2_500_000)
    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: docPath, content: initialBody }),
    })
    expect(createRes.status).toBe(201)

    const ws = await openCollabSocket(port, docPath)
    const room = instance.collab["rooms"].get(docPath)!
    expect(room).toBeDefined()
    expect(room.doc.getText("markdown").length).toBe(initialBody.length)
    expect(room.encodedStateBytes).toBeGreaterThan(2 * 1024 * 1024)

    // Small external edit on a >2 MiB doc skips the cap probe via minimal-diff estimator.
    const probesBeforeSmall = instance.collab.collabWorkerExternalProbeCount
    const smallEdited = `${initialBody}\nsmall-tail`
    const smallPut = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: smallEdited }),
      }
    )
    expect(smallPut.status).toBe(200)
    expect(room.doc.getText("markdown").toString().endsWith("\nsmall-tail")).toBe(
      true
    )
    expect(instance.collab.collabWorkerExternalProbeCount).toBe(probesBeforeSmall)

    // Oversized pushExternalContent refuses cleanly without mutating room.doc.
    await instance.collab.pushExternalContent(
      docPath,
      "Z".repeat(maxYjsDocBytes + 1024)
    )
    expect(room.doc.getText("markdown").length).toBe(smallEdited.length)

    // Genuine near-cap external edit triggers worker probe (2.5 MiB + 1.6942 MiB + 256B margin > 4 MiB)
    // while keeping the delta under the 2 MiB outbound WS buffer cap so the client stays connected.
    const nearCapContent = `${smallEdited}${"b".repeat(1_694_200)}`
    const nearCapPut = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: nearCapContent }),
      }
    )
    expect(nearCapPut.status).toBe(200)
    expect(instance.collab.collabWorkerExternalProbeCount).toBeGreaterThan(
      probesBeforeSmall
    )
    expect(room.doc.getText("markdown").length).toBe(nearCapContent.length)
    expect(room.encodedStateBytes).toBeLessThanOrEqual(maxYjsDocBytes)
    expect(ws.readyState).toBe(WebSocket.OPEN)

    // Opening an oversized disk document rejects with CollabDocTooLargeError.
    const oversizedPath = "notes/worker-oversized-open.md"
    writeFileSync(
      path.join(tmpVault, oversizedPath),
      "x".repeat(maxYjsDocBytes + 2048),
      "utf8"
    )
    await expect(
      instance.collab["getOrCreateRoomAsync"](oversizedPath)
    ).rejects.toThrow(CollabDocTooLargeError)
  })

  test("[#85] CollabHub.close() completes cleanly while worker hydrations and cap probes are in flight", async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on("unhandledRejection", onUnhandled)

    try {
      const { instance, port, tmpVault } = await boot({
        maxYjsDocBytes: 64 * 1024,
      })

      const now = Date.now()
      const docPaths: string[] = []
      for (let i = 0; i < 6; i++) {
        const docPath = `close-inflight-${i}.md`
        docPaths.push(docPath)
        const d = new Y.Doc()
        d.getText("markdown").insert(0, `${i}-` + "m".repeat(48 * 1024))
        instance.db.saveYjsSnapshot(
          docPath,
          Y.encodeStateAsUpdate(d),
          { updatedAt: now - 5_000 }
        )
        const updates: Uint8Array[] = []
        d.on("update", (u: Uint8Array) => updates.push(u.slice()))
        d.getText("markdown").insert(0, "delta-a")
        d.getText("markdown").insert(0, "delta-b")
        instance.db.appendYjsSnapshotUpdates(docPath, updates, {
          updatedAt: now - 2_000,
        })
        const fp = path.join(tmpVault, docPath)
        writeFileSync(fp, d.getText("markdown").toString(), "utf8")
        const past = new Date(now - 10_000)
        utimesSync(fp, past, past)
        d.destroy()
      }

      // Open one live near-cap room so we can also have an active probe in flight during close().
      const activePath = "close-inflight-active.md"
      writeFileSync(path.join(tmpVault, activePath), "k".repeat(60 * 1024), "utf8")
      const activeWs = await openCollabSocket(port, activePath)
      const activeRoom = instance.collab["rooms"].get(activePath)!
      activeRoom.encodedStateBytes = 64 * 1024 - 4

      // Fire multiple hydrations + near-cap probe + external push concurrently without awaiting.
      const inflight: Array<Promise<unknown>> = docPaths.map((p) =>
        instance.collab["getOrCreateRoomAsync"](p)
      )
      inflight.push(
        instance.collab.pushExternalContent(activePath, "n".repeat(61 * 1024))
      )
      const probeDoc = new Y.Doc()
      probeDoc.getText("markdown").insert(0, "inflight-probe")
      sendCollabUpdate(activeWs, Y.encodeStateAsUpdate(probeDoc))
      probeDoc.destroy()

      // Immediately close hub & server while worker jobs are in flight.
      await withTimeout(instance.collab.close(), 5000)
      await Promise.allSettled(inflight)
      await withTimeout(instance.close(), 5000)

      // Allow any microtasks/timers to flush so unhandledRejection would fire if present.
      await new Promise((resolve) => setTimeout(resolve, 25))

      expect(instance.collab.hasActiveCollabWorker).toBe(false)
      expect(instance.collab.pendingCollabWorkerJobCount).toBe(0)
      expect(unhandled).toEqual([])
    } finally {
      process.off("unhandledRejection", onUnhandled)
    }
  })

  test("[abfd72ad] streams compact extracted match snippets over searchWorker without cloning raw bodies, and cleans up on completion, early stop, and AbortSignal", async () => {
    const { baseUrl, tmpVault, instance } = await boot()
    const db = instance.db

    const fillerLine = "x".repeat(40 * 1024)
    const entries = Array.from({ length: 16 }, (_, i) => {
      const num = String(i + 1).padStart(3, "0")
      const content = [
        `# Doc ${num}`,
        fillerLine,
        `   SnippetStreamToken SS alpha ${num}   `,
        fillerLine,
        `\tSnippetStreamToken SS beta ${num}\t`,
      ].join("\n")
      const rel = `snippets/doc-${num}.md`
      const abs = path.join(tmpVault, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, content, "utf8")
      return { path: rel, mtimeMs: 10_000 + i, content }
    })
    db.upsertSearchContentsBatch(entries)
    db.flushSearchIndex()

    // Warm up the search worker so we can tap its raw IPC messages directly.
    await db.forEachSearchMatchResultAsync(
      "SnippetStreamToken",
      { caseSensitive: true, limit: 1, maxResults: 1 },
      () => {}
    )
    expect(db.hasActiveSearchWorker).toBe(true)

    const workerRef = (
      db as unknown as {
        searchWorker: {
          on: (event: string, listener: (msg: SearchWorkerResponse) => void) => void
          off: (event: string, listener: (msg: SearchWorkerResponse) => void) => void
        } | null
      }
    ).searchWorker
    expect(workerRef).not.toBeNull()

    const capturedMessages: SearchWorkerResponse[] = []
    const onWorkerMessage = (msg: SearchWorkerResponse) => {
      capturedMessages.push(msg)
    }
    workerRef!.on("message", onWorkerMessage)

    try {
      // 1. Full FTS5 snippet stream: compact IPC payloads, zero raw content rows, multi-batch.
      const ftsResults: SearchMatchRow[] = []
      const ftsCountBefore = db.searchWorkerFtsSearchCount
      const ftsRes = await db.forEachSearchMatchResultAsync(
        "SnippetStreamToken",
        {
          caseSensitive: true,
          limit: 16,
          maxResults: 200,
          maxScanBytes: 8 * 1024 * 1024,
        },
        (row) => {
          expect("content" in (row as unknown as Record<string, unknown>)).toBe(false)
          ftsResults.push(row)
        }
      )

      expect(ftsRes.aborted).toBe(false)
      expect(ftsRes.budgetExhausted).toBe(false)
      expect(ftsRes.scannedBytes).toBeGreaterThan(1_200_000)
      expect(ftsResults.length).toBe(16)
      expect(ftsResults[0]).toEqual({
        path: "snippets/doc-001.md",
        matches: [
          { line: 3, text: "SnippetStreamToken SS alpha 001" },
          { line: 5, text: "SnippetStreamToken SS beta 001" },
        ],
      })
      expect(db.searchWorkerFtsSearchCount).toBe(ftsCountBefore + 1)
      expect(db.lastSearchWorkerBatchCount).toBeGreaterThan(1)
      expect(db.lastSearchWorkerTransferredRows).toBe(16)
      expect(db.pendingWorkerScanCount).toBe(0)

      expect(capturedMessages.length).toBeGreaterThan(1)
      let totalIpcBytes = 0
      for (const msg of capturedMessages) {
        expect(msg.type === "batch" || msg.type === "done").toBe(true)
        if (msg.type === "batch" || msg.type === "done") {
          expect(msg.rows).toEqual([])
          expect(Array.isArray(msg.matches)).toBe(true)
          for (const item of msg.matches ?? []) {
            expect("content" in (item as unknown as Record<string, unknown>)).toBe(false)
          }
        }
        totalIpcBytes += Buffer.byteLength(JSON.stringify(msg), "utf8")
      }
      // Snippets across all 16 docs (~80 KiB each = ~1.28 MiB corpus) transfer in < 8 KiB total IPC!
      expect(totalIpcBytes).toBeLessThan(8 * 1024)

      // 2. Fallback scan (<3 chars) snippet stream also transfers zero raw bodies.
      capturedMessages.length = 0
      const scanResults: SearchMatchRow[] = []
      const scanRes = await db.forEachSearchMatchResultAsync(
        "SS",
        {
          caseSensitive: true,
          limit: 16,
          maxResults: 200,
          maxScanBytes: 8 * 1024 * 1024,
        },
        (row) => {
          expect("content" in (row as unknown as Record<string, unknown>)).toBe(false)
          scanResults.push(row)
        }
      )
      expect(scanRes.aborted).toBe(false)
      expect(scanRes.budgetExhausted).toBe(false)
      expect(scanResults).toEqual(ftsResults)
      expect(db.pendingWorkerScanCount).toBe(0)
      for (const msg of capturedMessages) {
        if (msg.type === "batch" || msg.type === "done") {
          expect(msg.rows).toEqual([])
          expect(Array.isArray(msg.matches)).toBe(true)
        }
      }
    } finally {
      workerRef!.off("message", onWorkerMessage)
    }

    // 3. Early visitor stop cancels after first small batch and drains pendingWorkerScanCount to 0.
    const earlyRows: SearchMatchRow[] = []
    const earlyRes = await db.forEachSearchMatchResultAsync(
      "SnippetStreamToken",
      {
        caseSensitive: true,
        limit: 16,
        maxResults: 200,
        maxScanBytes: 8 * 1024 * 1024,
      },
      (row) => {
        earlyRows.push(row)
        if (earlyRows.length >= 2) return false
      }
    )
    expect(earlyRes.aborted).toBe(false)
    expect(earlyRes.budgetExhausted).toBe(false)
    expect(earlyRows.map((r) => r.path)).toEqual([
      "snippets/doc-001.md",
      "snippets/doc-002.md",
    ])
    expect(db.lastSearchWorkerBatchCount).toBe(1)
    expect(db.lastSearchWorkerTransferredRows).toBeLessThanOrEqual(
      DEFAULT_STREAM_BATCH_ROWS
    )
    expect(db.pendingWorkerScanCount).toBe(0)

    // 4. AbortSignal cancellation stops stream cleanly and leaves worker healthy.
    const abortCtrl = new AbortController()
    const abortedRows: SearchMatchRow[] = []
    const abortRes = await db.forEachSearchMatchResultAsync(
      "SnippetStreamToken",
      {
        caseSensitive: true,
        limit: 16,
        maxResults: 200,
        maxScanBytes: 8 * 1024 * 1024,
        signal: abortCtrl.signal,
      },
      (row) => {
        abortedRows.push(row)
        if (abortedRows.length >= 2) {
          abortCtrl.abort()
        }
      }
    )
    expect(abortRes.aborted).toBe(true)
    expect(abortedRows.length).toBeLessThanOrEqual(2)
    expect(db.pendingWorkerScanCount).toBe(0)

    // 5. End-to-end searchVaultDocumentsAsync and GET /api/vault/search preserve response contract.
    const vaultResults = await searchVaultDocumentsAsync(
      tmpVault,
      db,
      "SnippetStreamToken",
      { caseSensitive: true, maxScanBytes: 8 * 1024 * 1024 }
    )
    expect(vaultResults.length).toBe(16)
    expect(vaultResults[0]).toEqual({
      path: "snippets/doc-001.md",
      matches: [
        { line: 3, text: "SnippetStreamToken SS alpha 001" },
        { line: 5, text: "SnippetStreamToken SS beta 001" },
      ],
    })

    const httpResp = await fetch(
      `${baseUrl}/api/vault/search?q=SnippetStreamToken&caseSensitive=1`
    )
    expect(httpResp.status).toBe(200)
    const httpBody = (await httpResp.json()) as {
      results: Array<{ path: string; matches: Array<{ line: number; text: string }> }>
    }
    expect(httpBody.results.length).toBe(16)
    expect(httpBody.results[0]).toEqual(vaultResults[0])
    expect(db.pendingWorkerScanCount).toBe(0)
  })

  test("[abfd72ad] guarantees exact parity between worker snippet streaming and in-process fallback across FTS5, dirty paths, fallback scan, case sensitivity, Unicode expansion, and FTS_ERROR recovery", async () => {
    const root = tempDir("havoc-snippet-parity-")
    const db = new HavocDatabase(root)
    cleanups.push(async () => db.closeAsync())

    const pad8k = "p".repeat(8 * 1024)
    const cleanEntries = Array.from({ length: 12 }, (_, i) => {
      const num = String(i + 1).padStart(2, "0")
      const token = i % 2 === 0 ? "ParityWord" : "parityword"
      return {
        path: `parity/doc-${num}.md`,
        mtimeMs: 1_000 + i,
        content: [
          `Header ${num}`,
          `  ${token} line two  `,
          pad8k,
          `  AB ab ケイ ${token} line four  `,
        ].join("\n"),
      }
    })
    // Unicode length-expansion (Turkish İ -> i\u0307), German ß/ẞ, and CJK.
    cleanEntries.push(
      {
        path: "parity/doc-13-unicode-turkish.md",
        mtimeMs: 2_001,
        content: [
          "İSTANBUL İZMİR",
          "  after dotted-I ParityWord target  ",
          "  third line with İ and ab  ",
        ].join("\n"),
      },
      {
        path: "parity/doc-14-unicode-sharp-s.md",
        mtimeMs: 2_002,
        content: [
          "  Große Straße  ",
          "  GROẞE STRASSE ß  ",
          "  ケイのセリフ ß  ",
        ].join("\n"),
      }
    )
    db.upsertSearchContentsBatch(cleanEntries)
    db.flushSearchIndex()

    // Add dirty (pending FTS5) documents interleaved alphabetically with clean docs.
    db.upsertSearchContent(
      "parity/doc-02b-dirty.md",
      3_001,
      "Dirty top\n  ParityWord dirty hit  \n  AB dirty hit  \n",
      { ftsQuietDebounceMs: 60_000 }
    )
    db.upsertSearchContent(
      "parity/doc-06b-dirty-unicode.md",
      3_002,
      "İSTANBUL dirty\n  after İ ParityWord dirty  \n  Große Straße dirty  \n",
      { ftsQuietDebounceMs: 60_000 }
    )

    const dbInternal = db as unknown as { searchWorkerUnavailable: boolean }

    const runPair = async (
      needle: string,
      options: Parameters<HavocDatabase["forEachSearchMatchResultAsync"]>[1]
    ) => {
      dbInternal.searchWorkerUnavailable = false
      const workerScansBefore = db.searchWorkerScanCount
      const workerRows: SearchMatchRow[] = []
      const workerRes = await db.forEachSearchMatchResultAsync(
        needle,
        options,
        (row) => {
          workerRows.push(row)
        }
      )
      expect(db.searchWorkerScanCount).toBe(workerScansBefore + 1)
      expect(db.pendingWorkerScanCount).toBe(0)

      dbInternal.searchWorkerUnavailable = true
      const fallbackRows: SearchMatchRow[] = []
      const fallbackRes = await db.forEachSearchMatchResultAsync(
        needle,
        options,
        (row) => {
          fallbackRows.push(row)
        }
      )
      dbInternal.searchWorkerUnavailable = false

      expect(workerRows).toEqual(fallbackRows)
      expect(workerRes).toEqual(fallbackRes)
      return { rows: workerRows, res: workerRes }
    }

    // Multi-batch FTS5 + dirty merge, case-insensitive & case-sensitive.
    const ftsCi = await runPair("ParityWord", {
      caseSensitive: false,
      limit: 50,
      maxResults: 200,
      streamBatchRows: 2,
    })
    expect(ftsCi.rows.some((r) => r.path === "parity/doc-02b-dirty.md")).toBe(true)
    expect(ftsCi.rows.some((r) => r.path === "parity/doc-13-unicode-turkish.md")).toBe(
      true
    )
    const turkishRow = ftsCi.rows.find(
      (r) => r.path === "parity/doc-13-unicode-turkish.md"
    )!
    expect(turkishRow.matches).toEqual([
      { line: 2, text: "after dotted-I ParityWord target" },
    ])

    const ftsCs = await runPair("ParityWord", {
      caseSensitive: true,
      limit: 50,
      maxResults: 200,
      streamBatchRows: 2,
    })
    expect(ftsCs.rows.length).toBeGreaterThan(0)
    expect(ftsCs.rows.every((r) => r.matches.every((m) => m.text.includes("ParityWord")))).toBe(
      true
    )

    // Fallback scan (<3 chars): ASCII case-insensitive, case-sensitive, CJK, Turkish İ, German ß.
    await runPair("ab", { caseSensitive: false, limit: 50, maxResults: 200, streamBatchRows: 3 })
    await runPair("AB", { caseSensitive: true, limit: 50, maxResults: 200, streamBatchRows: 3 })
    const cjk = await runPair("ケイ", {
      caseSensitive: false,
      limit: 50,
      maxResults: 200,
      streamBatchRows: 2,
    })
    expect(cjk.rows.some((r) => r.path === "parity/doc-14-unicode-sharp-s.md")).toBe(true)

    const turkishLower = await runPair("İ", {
      caseSensitive: false,
      limit: 50,
      maxResults: 200,
    })
    expect(turkishLower.rows).toEqual([
      {
        path: "parity/doc-06b-dirty-unicode.md",
        matches: [
          { line: 1, text: "İSTANBUL dirty" },
          { line: 2, text: "after İ ParityWord dirty" },
        ],
      },
      {
        path: "parity/doc-13-unicode-turkish.md",
        matches: [
          { line: 1, text: "İSTANBUL İZMİR" },
          { line: 3, text: "third line with İ and ab" },
        ],
      },
    ])

    const sharpS = await runPair("ß", {
      caseSensitive: false,
      limit: 50,
      maxResults: 200,
    })
    expect(sharpS.rows).toEqual([
      {
        path: "parity/doc-06b-dirty-unicode.md",
        matches: [{ line: 3, text: "Große Straße dirty" }],
      },
      {
        path: "parity/doc-14-unicode-sharp-s.md",
        matches: [
          { line: 1, text: "Große Straße" },
          { line: 2, text: "GROẞE STRASSE ß" },
          { line: 3, text: "ケイのセリフ ß" },
        ],
      },
    ])

    // Budget exhaustion parity.
    const budgeted = await runPair("ParityWord", {
      caseSensitive: false,
      limit: 50,
      maxResults: 200,
      maxScanBytes: 30 * 1024,
      streamBatchRows: 2,
    })
    expect(budgeted.res.budgetExhausted).toBe(true)
    expect(budgeted.res.scannedBytes).toBeLessThanOrEqual(30 * 1024)

    // FTS_ERROR recovery before first snippet batch falls back cleanly to non-FTS5 scan without duplicates.
    const ftsErrRoot = tempDir("havoc-snippet-fts-err-")
    const ftsErrDb = new HavocDatabase(ftsErrRoot)
    try {
      ftsErrDb.upsertSearchContentsBatch([
        {
          path: "err/a.md",
          mtimeMs: 1,
          content: "line one\n  FallbackSnippetNeedle alpha  \n",
        },
        {
          path: "err/b.md",
          mtimeMs: 2,
          content: "no match here\n",
        },
        {
          path: "err/c.md",
          mtimeMs: 3,
          content: "  FallbackSnippetNeedle gamma  \n",
        },
      ])
      ftsErrDb.flushSearchIndex()
      ftsErrDb.db.exec("DROP TABLE document_search_fts;")

      const recovered: SearchMatchRow[] = []
      const recoverRes = await ftsErrDb.forEachSearchMatchResultAsync(
        "FallbackSnippetNeedle",
        { caseSensitive: true, limit: 10, maxResults: 50 },
        (row) => {
          recovered.push(row)
        }
      )
      expect(recoverRes.aborted).toBe(false)
      expect(recoverRes.budgetExhausted).toBe(false)
      expect(recovered).toEqual([
        {
          path: "err/a.md",
          matches: [{ line: 2, text: "FallbackSnippetNeedle alpha" }],
        },
        {
          path: "err/c.md",
          matches: [{ line: 1, text: "FallbackSnippetNeedle gamma" }],
        },
      ])
      expect(ftsErrDb.pendingWorkerScanCount).toBe(0)
    } finally {
      await ftsErrDb.closeAsync()
    }

    // WORKER_ERROR before first snippet batch falls back cleanly to in-process without duplicates.
    const workerErrRoot = tempDir("havoc-snippet-worker-err-")
    const workerErrDb = new HavocDatabase(workerErrRoot)
    try {
      workerErrDb.upsertSearchContentsBatch([
        {
          path: "werr/a.md",
          mtimeMs: 1,
          content: "  WorkerFallbackNeedle one  \n",
        },
        {
          path: "werr/b.md",
          mtimeMs: 2,
          content: "  WorkerFallbackNeedle two  \n",
        },
      ])
      workerErrDb.flushSearchIndex()
      // Warm up worker, then force a pre-batch WORKER_ERROR on the next stream request.
      await workerErrDb.forEachSearchMatchResultAsync(
        "WorkerFallbackNeedle",
        { caseSensitive: true, limit: 1, maxResults: 1 },
        () => {}
      )
      const workerHandle = (
        workerErrDb as unknown as {
          searchWorker: {
            postMessage: (msg: unknown) => void
            emit: (event: string, payload: unknown) => boolean
          } | null
        }
      ).searchWorker
      expect(workerHandle).not.toBeNull()
      const origPostMessage = workerHandle!.postMessage.bind(workerHandle)
      let injectedError = false
      workerHandle!.postMessage = (msg: unknown) => {
        const req = msg as { type?: string; id?: number }
        if (!injectedError && req.type === "fts-search" && typeof req.id === "number") {
          injectedError = true
          queueMicrotask(() => {
            workerHandle!.emit("message", {
              type: "error",
              id: req.id,
              message: "Simulated pre-batch worker failure",
              code: "WORKER_ERROR",
            })
          })
          return
        }
        origPostMessage(msg)
      }

      const recovered: SearchMatchRow[] = []
      const res = await workerErrDb.forEachSearchMatchResultAsync(
        "WorkerFallbackNeedle",
        { caseSensitive: true, limit: 10, maxResults: 50 },
        (row) => {
          recovered.push(row)
        }
      )
      expect(injectedError).toBe(true)
      expect(res.aborted).toBe(false)
      expect(res.budgetExhausted).toBe(false)
      expect(recovered).toEqual([
        {
          path: "werr/a.md",
          matches: [{ line: 1, text: "WorkerFallbackNeedle one" }],
        },
        {
          path: "werr/b.md",
          matches: [{ line: 1, text: "WorkerFallbackNeedle two" }],
        },
      ])
      expect(workerErrDb.pendingWorkerScanCount).toBe(0)
    } finally {
      await workerErrDb.closeAsync()
    }
  })

  test("[abfd72ad] enforces maxResults across single-doc and multi-batch caps and guarantees single-row forward progress when snippets exceed streamBatchBytes", async () => {
    const root = tempDir("havoc-snippet-caps-")
    const db = new HavocDatabase(root)
    cleanups.push(async () => db.closeAsync())

    const makeLines = (tag: string, count: number): string =>
      Array.from({ length: count }, (_, i) => `${tag} MC line ${i + 1}`).join("\n")

    db.upsertSearchContentsBatch([
      {
        path: "caps/doc-01.md",
        mtimeMs: 1,
        content: makeLines("CapToken", 7),
      },
      {
        path: "caps/doc-02.md",
        mtimeMs: 2,
        content: makeLines("CapToken", 6),
      },
      {
        path: "caps/doc-03.md",
        mtimeMs: 3,
        content: makeLines("CapToken", 5),
      },
    ])
    db.flushSearchIndex()

    const dbInternal = db as unknown as { searchWorkerUnavailable: boolean }

    // 1. Single document crosses maxResults cap (both FTS5 and fallback scan).
    for (const needle of ["CapToken", "MC"]) {
      dbInternal.searchWorkerUnavailable = false
      const workerRows: SearchMatchRow[] = []
      const workerRes = await db.forEachSearchMatchResultAsync(
        needle,
        { caseSensitive: true, limit: 10, maxResults: 4, streamBatchRows: 2 },
        (row) => {
          workerRows.push(row)
        }
      )

      dbInternal.searchWorkerUnavailable = true
      const fallbackRows: SearchMatchRow[] = []
      const fallbackRes = await db.forEachSearchMatchResultAsync(
        needle,
        { caseSensitive: true, limit: 10, maxResults: 4, streamBatchRows: 2 },
        (row) => {
          fallbackRows.push(row)
        }
      )
      dbInternal.searchWorkerUnavailable = false

      expect(workerRows.length).toBe(1)
      expect(workerRows[0]!.path).toBe("caps/doc-01.md")
      expect(workerRows[0]!.matches.length).toBe(4)
      expect(workerRows).toEqual(fallbackRows)
      expect(workerRes).toEqual(fallbackRes)
      expect(db.pendingWorkerScanCount).toBe(0)
    }

    // 2. Multi-batch search crosses maxResults cap mid-document (7 + 3 = 10 matches, doc-03 never scanned).
    for (const needle of ["CapToken", "MC"]) {
      dbInternal.searchWorkerUnavailable = false
      const workerRows: SearchMatchRow[] = []
      const workerRes = await db.forEachSearchMatchResultAsync(
        needle,
        { caseSensitive: true, limit: 10, maxResults: 10, streamBatchRows: 1 },
        (row) => {
          workerRows.push(row)
        }
      )
      expect(db.lastSearchWorkerBatchCount).toBe(2)

      dbInternal.searchWorkerUnavailable = true
      const fallbackRows: SearchMatchRow[] = []
      const fallbackRes = await db.forEachSearchMatchResultAsync(
        needle,
        { caseSensitive: true, limit: 10, maxResults: 10, streamBatchRows: 1 },
        (row) => {
          fallbackRows.push(row)
        }
      )
      dbInternal.searchWorkerUnavailable = false

      expect(workerRows.map((r) => [r.path, r.matches.length])).toEqual([
        ["caps/doc-01.md", 7],
        ["caps/doc-02.md", 3],
      ])
      expect(workerRows).toEqual(fallbackRows)
      expect(workerRes).toEqual(fallbackRes)
      expect(db.pendingWorkerScanCount).toBe(0)
    }

    // 3. Single-row forward progress when extracted snippets exceed streamBatchBytes
    // (both when oversized snippet doc is second/deferred and when it is first in a batch).
    const bigLine = `OversizedSnippetToken OS ${"z".repeat(DEFAULT_STREAM_BATCH_BYTES + 32 * 1024)}`
    db.upsertSearchContentsBatch([
      {
        path: "oversized/doc-01-small.md",
        mtimeMs: 10,
        content: "OversizedSnippetToken OS small first\n",
      },
      {
        path: "oversized/doc-02-huge-snippet.md",
        mtimeMs: 11,
        content: `${bigLine}\n`,
      },
      {
        path: "oversized/doc-03-trailing.md",
        mtimeMs: 12,
        content: "OversizedSnippetToken OS small third\n",
      },
    ])
    db.flushSearchIndex()

    for (const needle of ["OversizedSnippetToken", "OS"]) {
      dbInternal.searchWorkerUnavailable = false
      const workerRows: SearchMatchRow[] = []
      const workerRes = await db.forEachSearchMatchResultAsync(
        needle,
        {
          caseSensitive: true,
          limit: 10,
          maxResults: 50,
          maxScanBytes: 8 * 1024 * 1024,
        },
        (row) => {
          workerRows.push(row)
        }
      )
      expect(db.lastSearchWorkerBatchCount).toBeGreaterThanOrEqual(3)

      dbInternal.searchWorkerUnavailable = true
      const fallbackRows: SearchMatchRow[] = []
      const fallbackRes = await db.forEachSearchMatchResultAsync(
        needle,
        {
          caseSensitive: true,
          limit: 10,
          maxResults: 50,
          maxScanBytes: 8 * 1024 * 1024,
        },
        (row) => {
          fallbackRows.push(row)
        }
      )
      dbInternal.searchWorkerUnavailable = false

      expect(workerRows.map((r) => r.path)).toEqual([
        "oversized/doc-01-small.md",
        "oversized/doc-02-huge-snippet.md",
        "oversized/doc-03-trailing.md",
      ])
      expect(workerRows[1]!.matches[0]!.text.length).toBeGreaterThan(
        DEFAULT_STREAM_BATCH_BYTES
      )
      expect(workerRows).toEqual(fallbackRows)
      expect(workerRes).toEqual(fallbackRes)
      expect(db.pendingWorkerScanCount).toBe(0)
    }
  })

  test("caches serialized vault tree UTF-8 jsonBuffer across warm hits and content-only edits, serves zero-re-serialization 200/304 responses, and updates on structural changes", async () => {
    const { baseUrl, instance, tmpVault } = await boot({
      vaultTreeStatTtlMs: 60_000,
    })

    // 1. Cold build produces a Buffer matching JSON.stringify({ tree }) byte-for-byte.
    const cold = await buildVaultTreeWithMetaAsync(tmpVault, instance.db, {
      statTtlMs: 60_000,
    })
    expect(Buffer.isBuffer(cold.jsonBuffer)).toBe(true)
    expect(cold.jsonBuffer.toString("utf8")).toBe(
      JSON.stringify({ tree: cold.tree })
    )
    expect(cold.etag).toMatch(/^W\/"[0-9a-f]+-[0-9a-f]{16}"$/)

    // Prime Node's fetch dispatcher before spying on JSON.stringify so one-time
    // Undici bootstrap serialization is excluded from route assertions.
    const primeRes = await fetch(`${baseUrl}/api/vault/tree`)
    expect(primeRes.status).toBe(200)
    expect(await primeRes.text()).toBe(cold.jsonBuffer.toString("utf8"))

    // 2. Warm hit returns the exact same immutable Buffer reference without re-serializing.
    const stringifySpy = vi.spyOn(JSON, "stringify")
    try {
      const warm = await buildVaultTreeWithMetaAsync(tmpVault, instance.db, {
        statTtlMs: 60_000,
      })
      expect(warm.jsonBuffer).toBe(cold.jsonBuffer)
      expect(warm.etag).toBe(cold.etag)
      expect(stringifySpy).not.toHaveBeenCalled()

      // 3. GET /api/vault/tree warm 200 & concurrent 200s + 304 never call JSON.stringify.
      const [warmResA, warmResB] = await Promise.all([
        fetch(`${baseUrl}/api/vault/tree`),
        fetch(`${baseUrl}/api/vault/tree`),
      ])
      expect(warmResA.status).toBe(200)
      expect(warmResB.status).toBe(200)
      expect(warmResA.headers.get("content-type")).toMatch(
        /^application\/json\b/i
      )
      expect(warmResA.headers.get("etag")).toBe(cold.etag)
      expect(warmResA.headers.get("cache-control")).toBe("no-cache")
      const rawTextA = await warmResA.text()
      const rawTextB = await warmResB.text()
      expect(rawTextA).toBe(cold.jsonBuffer.toString("utf8"))
      expect(rawTextB).toBe(rawTextA)
      expect(JSON.parse(rawTextA)).toEqual({ tree: cold.tree })

      const notModified = await fetch(`${baseUrl}/api/vault/tree`, {
        headers: { "If-None-Match": cold.etag },
      })
      expect(notModified.status).toBe(304)
      expect(notModified.headers.get("etag")).toBe(cold.etag)
      expect(notModified.headers.get("cache-control")).toBe("no-cache")
      expect(await notModified.text()).toBe("")
      expect(stringifySpy).not.toHaveBeenCalled()
    } finally {
      stringifySpy.mockRestore()
    }

    // 4. Content-only edit (affectsTree === false) preserves the exact same Buffer reference.
    const putBody = JSON.stringify({
      content: "# Havoc Workspace Guide\n\nContent-only edit preserving buffer.\n",
      author: "Tester",
    })
    const contentEditRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/welcome.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: putBody,
      }
    )
    expect(contentEditRes.status).toBe(200)

    const afterContentSpy = vi.spyOn(JSON, "stringify")
    try {
      const afterContentMeta = await buildVaultTreeWithMetaAsync(
        tmpVault,
        instance.db,
        { statTtlMs: 60_000 }
      )
      expect(afterContentMeta.jsonBuffer).toBe(cold.jsonBuffer)
      expect(afterContentMeta.etag).toBe(cold.etag)
      expect(afterContentSpy).not.toHaveBeenCalled()

      const afterContentHttp = await fetch(`${baseUrl}/api/vault/tree`)
      expect(afterContentHttp.status).toBe(200)
      expect(afterContentHttp.headers.get("etag")).toBe(cold.etag)
      expect(await afterContentHttp.text()).toBe(cold.jsonBuffer.toString("utf8"))
      expect(afterContentSpy).not.toHaveBeenCalled()
    } finally {
      afterContentSpy.mockRestore()
    }

    // 5. Unchanged forced rescan keeps the exact same Buffer reference.
    const unchangedForced = await buildVaultTreeWithMetaAsync(
      tmpVault,
      instance.db,
      { statTtlMs: 60_000, forceStat: true }
    )
    expect(unchangedForced.jsonBuffer).toBe(cold.jsonBuffer)
    expect(unchangedForced.etag).toBe(cold.etag)

    // 6. Structural changes (create, kind change, rename, delete) each produce a fresh Buffer
    //    and single-pass serialization on dirty HTTP rebuild.
    const createPayload = JSON.stringify({
      path: "notes/buffer-cache-test.md",
      content: "# Buffer Cache Test\n",
      author: "Tester",
    })
    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: createPayload,
    })
    expect(createRes.status).toBe(201)

    const rebuildSpy = vi.spyOn(JSON, "stringify")
    let afterCreateEtag: string
    try {
      const afterCreateHttp = await fetch(`${baseUrl}/api/vault/tree`)
      expect(afterCreateHttp.status).toBe(200)
      expect(afterCreateHttp.headers.get("content-type")).toMatch(
        /^application\/json\b/i
      )
      afterCreateEtag = afterCreateHttp.headers.get("etag")!
      expect(afterCreateEtag).not.toBe(cold.etag)
      const createdBody = (await afterCreateHttp.json()) as {
        tree: Array<{ path: string; children?: Array<{ path: string; docKind?: string }> }>
      }
      expect(
        createdBody.tree
          .find((n) => n.path === "notes")
          ?.children?.some((c) => c.path === "notes/buffer-cache-test.md")
      ).toBe(true)
      // Single-pass serialization: exactly one JSON.stringify call during rebuild + 200 response.
      expect(rebuildSpy).toHaveBeenCalledTimes(1)
    } finally {
      rebuildSpy.mockRestore()
    }

    const afterCreateMeta = await buildVaultTreeWithMetaAsync(
      tmpVault,
      instance.db,
      { statTtlMs: 60_000 }
    )
    expect(afterCreateMeta.jsonBuffer).not.toBe(cold.jsonBuffer)
    expect(afterCreateMeta.jsonBuffer.toString("utf8")).toBe(
      JSON.stringify({ tree: afterCreateMeta.tree })
    )

    // Kind change (note -> script).
    const kindRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/buffer-cache-test.md")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: [
            "---",
            "chapter: ch01",
            "src: ja",
            "tgt: en",
            "---",
            "",
            "## Page 01",
            "",
            "**A**: Hello",
            "",
          ].join("\n"),
          author: "Tester",
        }),
      }
    )
    expect(kindRes.status).toBe(200)
    const afterKindMeta = await buildVaultTreeWithMetaAsync(
      tmpVault,
      instance.db,
      { statTtlMs: 60_000 }
    )
    expect(afterKindMeta.jsonBuffer).not.toBe(afterCreateMeta.jsonBuffer)
    expect(afterKindMeta.etag).not.toBe(afterCreateEtag)
    expect(afterKindMeta.jsonBuffer.toString("utf8")).toBe(
      JSON.stringify({ tree: afterKindMeta.tree })
    )
    expect(
      afterKindMeta.tree
        .find((n) => n.path === "notes")
        ?.children?.find((c) => c.path === "notes/buffer-cache-test.md")
        ?.docKind
    ).toBe("script")

    // Rename on disk + forceStat updates buffer.
    await new Promise((r) => setTimeout(r, 25))
    renameSync(
      path.join(tmpVault, "notes", "buffer-cache-test.md"),
      path.join(tmpVault, "notes", "buffer-cache-renamed.md")
    )
    const afterRenameMeta = await buildVaultTreeWithMetaAsync(
      tmpVault,
      instance.db,
      { statTtlMs: 60_000, forceStat: true }
    )
    expect(afterRenameMeta.jsonBuffer).not.toBe(afterKindMeta.jsonBuffer)
    expect(afterRenameMeta.etag).not.toBe(afterKindMeta.etag)
    expect(afterRenameMeta.jsonBuffer.toString("utf8")).toBe(
      JSON.stringify({ tree: afterRenameMeta.tree })
    )
    expect(
      afterRenameMeta.tree
        .find((n) => n.path === "notes")
        ?.children?.some((c) => c.path === "notes/buffer-cache-renamed.md")
    ).toBe(true)

    // Delete via API updates buffer.
    const deleteRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent("notes/buffer-cache-renamed.md")}`,
      { method: "DELETE" }
    )
    expect(deleteRes.status).toBe(200)
    const afterDeleteMeta = await buildVaultTreeWithMetaAsync(
      tmpVault,
      instance.db,
      { statTtlMs: 60_000 }
    )
    expect(afterDeleteMeta.jsonBuffer).not.toBe(afterRenameMeta.jsonBuffer)
    expect(afterDeleteMeta.etag).not.toBe(afterRenameMeta.etag)
    expect(afterDeleteMeta.jsonBuffer.toString("utf8")).toBe(
      JSON.stringify({ tree: afterDeleteMeta.tree })
    )
    expect(
      afterDeleteMeta.tree
        .find((n) => n.path === "notes")
        ?.children?.some((c) => c.path === "notes/buffer-cache-renamed.md")
    ).toBe(false)
  })

  test("uses covering SQLite indexes for listDocumentKinds and listSearchIndexMeta query plans", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "havoc-covering-idx-"))
    let db: HavocDatabase | null = null
    try {
      db = new HavocDatabase(tmpDir)
      const largeFrontmatter = JSON.stringify({ payload: "x".repeat(4096) })
      const largeContent = "search body ".repeat(2048)
      db.upsertDocumentsBatch([
        {
          path: "notes/a.md",
          title: "Doc A",
          kind: "note",
          frontmatterJson: largeFrontmatter,
        },
        {
          path: "chapters/ch01.md",
          title: "Chapter 1",
          kind: "script",
          frontmatterJson: largeFrontmatter,
        },
      ])
      db.upsertSearchContentsBatch([
        { path: "notes/a.md", mtimeMs: 111_000, content: largeContent },
        { path: "chapters/ch01.md", mtimeMs: 222_000, content: largeContent },
      ])

      const docIndexes = (
        db.db
          .prepare(`PRAGMA index_list(documents)`)
          .all() as Array<{ name: string }>
      ).map((row) => row.name)
      expect(docIndexes).toContain("idx_documents_path_kind")

      const searchIndexes = (
        db.db
          .prepare(`PRAGMA index_list(document_search_content)`)
          .all() as Array<{ name: string }>
      ).map((row) => row.name)
      expect(searchIndexes).toContain("idx_search_content_path_mtime")

      const docKindsPlan = (
        db.db
          .prepare(`EXPLAIN QUERY PLAN SELECT path, kind FROM documents`)
          .all() as Array<{ detail?: string }>
      )
        .map((row) => String(row.detail ?? ""))
        .join(" ")
      expect(docKindsPlan).toContain(
        "USING COVERING INDEX idx_documents_path_kind"
      )

      const searchMetaPlan = (
        db.db
          .prepare(
            `EXPLAIN QUERY PLAN SELECT path, mtime_ms FROM document_search_content`
          )
          .all() as Array<{ detail?: string }>
      )
        .map((row) => String(row.detail ?? ""))
        .join(" ")
      expect(searchMetaPlan).toContain(
        "USING COVERING INDEX idx_search_content_path_mtime"
      )

      expect(db.listDocumentKinds()).toEqual(
        new Map([
          ["notes/a.md", "note"],
          ["chapters/ch01.md", "script"],
        ])
      )
      expect(db.listSearchIndexMeta()).toEqual(
        new Map([
          ["notes/a.md", 111_000],
          ["chapters/ch01.md", 222_000],
        ])
      )
    } finally {
      db?.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

function directoryExists(target: string): boolean {
  try {
    return statSync(target).isDirectory()
  } catch {
    return false
  }
}
