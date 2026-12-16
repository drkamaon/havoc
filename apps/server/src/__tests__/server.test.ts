import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import type { IncomingMessage } from "node:http"
import { request as httpRequest } from "node:http"
import { connect } from "node:net"
import type { Duplex } from "node:stream"
import { PassThrough } from "node:stream"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { gunzipSync } from "node:zlib"
import { afterEach, describe, expect, test } from "vitest"
import { WebSocket } from "ws"
import * as awarenessProtocol from "y-protocols/awareness"
import * as syncProtocol from "y-protocols/sync"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import * as Y from "yjs"
import type { CollabHub } from "../collab.js"
import { startServer } from "../index.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SPEC_DEMO_DIR = path.resolve(__dirname, "../../../../.spec/demo")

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

/** Sends a raw HTTP upgrade request and returns whatever the server wrote. */
function rawUpgradeHandshake(
  port: number,
  target: string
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
      socket.write(
        `GET ${target} HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${port}\r\n` +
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
  rawUrl: string
): Promise<{ handled: boolean; response: string }> {
  const socket = new PassThrough()
  const chunks: string[] = []
  socket.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")))
  const ended = new Promise<void>((resolve) => socket.on("end", resolve))
  const handled = collab.handleUpgrade(
    { url: rawUrl } as unknown as IncomingMessage,
    socket as unknown as Duplex,
    Buffer.alloc(0)
  )
  if (handled) {
    await withTimeout(ended, 2000)
  }
  return { handled, response: chunks.join("") }
}

function connectYjsClient(url: string, doc: Y.Doc): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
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
    expect(target!.bytes).toBe(Buffer.byteLength(saved.content, "utf8"))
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
    const { instance, port, baseUrl } = await boot()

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
})

function directoryExists(target: string): boolean {
  try {
    return statSync(target).isDirectory()
  } catch {
    return false
  }
}
