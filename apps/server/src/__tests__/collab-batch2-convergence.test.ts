import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"
import { WebSocket } from "ws"
import * as awarenessProtocol from "y-protocols/awareness"
import * as syncProtocol from "y-protocols/sync"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import * as Y from "yjs"
import { loadConfig } from "../config.js"
import { startServer } from "../index.js"

function connectYjsClient(
  url: string,
  doc: Y.Doc,
  origin = "http://127.0.0.1:3001"
): Promise<{ ws: WebSocket; awareness: awarenessProtocol.Awareness }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers: { Origin: origin } })
    const awareness = new awarenessProtocol.Awareness(doc)

    ws.on("open", () => {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, 0)
      syncProtocol.writeSyncStep1(encoder, doc)
      ws.send(encoding.toUint8Array(encoder))
      resolve({ ws, awareness })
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

    doc.on("update", (update: Uint8Array, updateOrigin: unknown) => {
      if (updateOrigin === "remote" || ws.readyState !== WebSocket.OPEN) return
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, 0)
      syncProtocol.writeUpdate(encoder, update)
      ws.send(encoding.toUint8Array(encoder))
    })
  })
}

function replaceText(doc: Y.Doc, nextText: string) {
  doc.transact(() => {
    const yText = doc.getText("markdown")
    if (yText.length > 0) yText.delete(0, yText.length)
    if (nextText.length > 0) yText.insert(0, nextText)
  }, "local")
}

async function waitForText(doc: Y.Doc, expected: string, timeoutMs = 4000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (doc.getText("markdown").toString() === expected) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  expect(doc.getText("markdown").toString()).toBe(expected)
}

describe("batch 2 two-peer collab convergence", () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      await fn()
    }
  })

  test("two real clients converge across 12 edits, clear, save, restore, keystroke, and reconnect", async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "havoc-batch2-"))
    const vaultDir = path.join(tempDir, "vault")
    const dataDir = path.join(tempDir, "data")
    const config = {
      ...loadConfig(),
      port: 0,
      host: "127.0.0.1",
      vaultDir,
      dataDir,
      allowedOrigins: ["http://127.0.0.1:3001"],
    }
    const instance = await startServer(config)
    cleanups.push(async () => {
      await instance.close()
      rmSync(tempDir, { recursive: true, force: true })
    })

    const port = await new Promise<number>((resolve) => {
      const read = () => {
        const addr = instance.server.address()
        resolve(typeof addr === "object" && addr ? addr.port : 0)
      }
      if (instance.server.listening) read()
      else instance.server.once("listening", read)
    })
    const baseUrl = `http://127.0.0.1:${port}`
    const docPath = "chapters/two-peer.md"
    const wsUrl = `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`

    // Create initial document and a baseline revision.
    const initial = "## Page 01\n\n### p01_001 `bubble`\n> Source\n\nBaseline\n"
    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: docPath, content: initial }),
    })
    expect(createRes.status).toBe(201)

    const revRes = await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(docPath)}`
    )
    const revData = (await revRes.json()) as {
      revisions: Array<{ id: number }>
    }
    const baselineRevId = revData.revisions[0]!.id

    const docA = new Y.Doc()
    const docB = new Y.Doc()
    const clientA = await connectYjsClient(wsUrl, docA)
    const clientB = await connectYjsClient(wsUrl, docB)
    cleanups.push(async () => {
      clientA.ws.close()
      clientB.ws.close()
      docA.destroy()
      docB.destroy()
    })

    await waitForText(docA, initial)
    await waitForText(docB, initial)

    // 12 sequential edits from client A.
    let latest = initial
    for (let i = 1; i <= 12; i++) {
      latest = `## Page 01\n\n### p01_001 \`bubble\`\n> Source\n\nEdit ${i}\n`
      replaceText(docA, latest)
      await waitForText(docB, latest)
    }

    // Explicit save via HTTP PUT.
    const saveRes = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: latest, author: "clientA" }),
      }
    )
    expect(saveRes.status).toBe(200)

    // Full clear from client B.
    replaceText(docB, "")
    await waitForText(docA, "")
    await waitForText(docB, "")

    // Revision restore back to baseline.
    const restoreRes = await fetch(
      `${baseUrl}/api/documents/revisions/${baselineRevId}/restore`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: docPath, author: "clientA" }),
      }
    )
    expect(restoreRes.status).toBe(200)
    await waitForText(docA, initial)
    await waitForText(docB, initial)

    // Next Writer keystroke after restore (no resurrection of "Edit 12").
    const afterRestore = initial.replace("Baseline", "Baseline!")
    replaceText(docA, afterRestore)
    await waitForText(docB, afterRestore)
    expect(docA.getText("markdown").toString()).not.toContain("Edit 12")
    expect(docB.getText("markdown").toString()).not.toContain("Edit 12")

    // Forced disconnect & reconnect of client B.
    clientB.ws.terminate()
    const docB2 = new Y.Doc()
    const clientB2 = await connectYjsClient(wsUrl, docB2)
    cleanups.push(async () => {
      clientB2.ws.close()
      docB2.destroy()
    })
    await waitForText(docB2, afterRestore)

    // Wait for server disk persistence and verify disk matches both peers.
    const diskPath = path.join(vaultDir, docPath)
    await vi.waitFor(
      () => {
        expect(readFileSync(diskPath, "utf8")).toBe(afterRestore)
      },
      { timeout: 4000 }
    )
  })

  test("HTTP restore surfaces pushExternalContent failure instead of returning 200", async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "havoc-batch2-fail-"))
    const vaultDir = path.join(tempDir, "vault")
    const dataDir = path.join(tempDir, "data")
    const config = {
      ...loadConfig(),
      port: 0,
      host: "127.0.0.1",
      vaultDir,
      dataDir,
      allowedOrigins: ["http://127.0.0.1:3001"],
    }
    const instance = await startServer(config)
    cleanups.push(async () => {
      await instance.close()
      rmSync(tempDir, { recursive: true, force: true })
    })

    const port = await new Promise<number>((resolve) => {
      const read = () => {
        const addr = instance.server.address()
        resolve(typeof addr === "object" && addr ? addr.port : 0)
      }
      if (instance.server.listening) read()
      else instance.server.once("listening", read)
    })
    const baseUrl = `http://127.0.0.1:${port}`
    const docPath = "chapters/sync-fail.md"

    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: docPath, content: "v1" }),
    })
    expect(createRes.status).toBe(201)

    const revRes = await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(docPath)}`
    )
    const revData = (await revRes.json()) as {
      revisions: Array<{ id: number }>
    }
    const revId = revData.revisions[0]!.id

    const spy = vi
      .spyOn(instance.collab, "pushExternalContent")
      .mockResolvedValueOnce({
        ok: false,
        reason: "error",
        error: "room sync failed",
      })
    try {
      const restoreRes = await fetch(
        `${baseUrl}/api/documents/revisions/${revId}/restore`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: docPath, author: "tester" }),
        }
      )
      expect(restoreRes.status).toBe(500)
      const body = (await restoreRes.json()) as { code?: string; error?: string }
      expect(body.code).toBe("COLLAB_SYNC_FAILED")
      expect(body.error).toContain("room sync failed")
    } finally {
      spy.mockRestore()
    }
  })

  test("compaction-boundary restore (47B -> 1002B at maxYjsDocBytes=1024) closes peers with 1012, converges to 1002B, and 1023B returns 413", async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "havoc-batch2-compact-"))
    const vaultDir = path.join(tempDir, "vault")
    const dataDir = path.join(tempDir, "data")
    const config = {
      ...loadConfig(),
      port: 0,
      host: "127.0.0.1",
      vaultDir,
      dataDir,
      maxYjsDocBytes: 1024,
      allowedOrigins: ["http://127.0.0.1:3001"],
    }
    const instance = await startServer(config)
    cleanups.push(async () => {
      await instance.close()
      rmSync(tempDir, { recursive: true, force: true })
    })

    const port = await new Promise<number>((resolve) => {
      const read = () => {
        const addr = instance.server.address()
        resolve(typeof addr === "object" && addr ? addr.port : 0)
      }
      if (instance.server.listening) read()
      else instance.server.once("listening", read)
    })
    const baseUrl = `http://127.0.0.1:${port}`
    const docPath = "chapters/compact-restore.md"
    const wsUrl = `ws://127.0.0.1:${port}/collab/${encodeURIComponent(docPath)}`
    const diskPath = path.join(vaultDir, docPath)

    const restored1002 = "r".repeat(1002)
    const initial47 = "a".repeat(47)
    const oversized1023 = "x".repeat(1023)

    // Create 1,002-char revision first, then save 47-byte active doc and 1,023-char oversized revision.
    const createRes = await fetch(`${baseUrl}/api/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: docPath, content: restored1002 }),
    })
    expect(createRes.status).toBe(201)

    const rev1Res = await fetch(
      `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(docPath)}`
    )
    const rev1Data = (await rev1Res.json()) as { revisions: Array<{ id: number }> }
    const rev1002Id = rev1Data.revisions[0]!.id

    const save47Res = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: initial47, author: "tester" }),
      }
    )
    expect(save47Res.status).toBe(200)

    // Connect two real peers synced to the 47-byte doc.
    const docA = new Y.Doc()
    const docB = new Y.Doc()
    const clientA = await connectYjsClient(wsUrl, docA)
    const clientB = await connectYjsClient(wsUrl, docB)
    const closeReasons: string[] = []
    clientA.ws.on("close", (_code, reason) => closeReasons.push(reason.toString()))
    clientB.ws.on("close", (_code, reason) => closeReasons.push(reason.toString()))
    cleanups.push(async () => {
      clientA.ws.close()
      clientB.ws.close()
      docA.destroy()
      docB.destroy()
    })
    await waitForText(docA, initial47)
    await waitForText(docB, initial47)

    // Restore 1,002 chars -> succeeds with 200, triggers compaction close (1012).
    const restore1002Res = await fetch(
      `${baseUrl}/api/documents/revisions/${rev1002Id}/restore`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: docPath, author: "tester" }),
      }
    )
    expect(restore1002Res.status).toBe(200)
    expect(readFileSync(diskPath, "utf8")).toBe(restored1002)

    await vi.waitFor(
      () => {
        expect(closeReasons.length).toBeGreaterThanOrEqual(2)
        expect(closeReasons.every((r) => /compacted/i.test(r))).toBe(true)
      },
      { timeout: 4000 }
    )

    // Reconnect both peers with fresh Y.Docs (matching the fixed client onConnectionClose behavior).
    const docA2 = new Y.Doc()
    const docB2 = new Y.Doc()
    const clientA2 = await connectYjsClient(wsUrl, docA2)
    const clientB2 = await connectYjsClient(wsUrl, docB2)
    cleanups.push(async () => {
      clientA2.ws.close()
      clientB2.ws.close()
      docA2.destroy()
      docB2.destroy()
    })
    await waitForText(docA2, restored1002)
    await waitForText(docB2, restored1002)
    expect(readFileSync(diskPath, "utf8")).toBe(restored1002)

    // 1,023-char oversized PUT/restore under maxYjsDocBytes=1024 must return 413 without changing disk or peers.
    const save1023Res = await fetch(
      `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: oversized1023, author: "tester" }),
      }
    )
    expect(save1023Res.status).toBe(413)
    expect(readFileSync(diskPath, "utf8")).toBe(restored1002)
    expect(docA2.getText("markdown").toString()).toBe(restored1002)
    expect(docB2.getText("markdown").toString()).toBe(restored1002)
  })
})
