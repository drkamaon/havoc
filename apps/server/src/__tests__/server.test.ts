import { mkdtempSync, rmSync } from "node:fs"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, test } from "vitest"
import { WebSocket } from "ws"
import * as awarenessProtocol from "y-protocols/awareness"
import * as syncProtocol from "y-protocols/sync"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import * as Y from "yjs"
import { startServer } from "../index.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SPEC_DEMO_DIR = path.resolve(__dirname, "../../../../.spec/demo")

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
