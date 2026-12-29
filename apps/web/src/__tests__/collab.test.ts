import { act, renderHook } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import * as Y from "yjs"
import { useCollabSession } from "../lib/collab"

vi.mock("y-websocket", () => ({
  WebsocketProvider: class {
    awareness = { setLocalStateField() {}, getStates: () => new Map(), on() {}, off() {} }
    syncListeners = new Set<(synced: boolean) => void>()
    on(event: string, callback: (synced: boolean) => void) {
      if (event === "sync") this.syncListeners.add(callback)
    }
    off(event: string, callback: (synced: boolean) => void) {
      if (event === "sync") this.syncListeners.delete(callback)
    }
    emitSync(synced: boolean) {
      for (const callback of this.syncListeners) callback(synced)
    }
    destroy() {}
  },
}))

function emitSync(provider: unknown, synced: boolean) {
  act(() => (provider as { emitSync(value: boolean): void }).emitSync(synced))
}

test("a peer clear is delivered after sync and stays cleared on the next local edit", () => {
  let visible = "Original"
  const { result } = renderHook(() => useCollabSession({
    enabled: true, docPath: "notes.md", userName: "A",
    onRemoteMarkdown: (text) => { visible = text },
  }))
  const peer = new Y.Doc()
  const text = peer.getText("markdown")
  text.insert(0, visible)
  const { yDoc, provider, applyTextPatch } = result.current
  Y.applyUpdate(yDoc!, Y.encodeStateAsUpdate(peer))
  emitSync(provider, true)
  emitSync(provider, false)
  text.delete(0, text.length)
  Y.applyUpdate(yDoc!, Y.encodeStateAsUpdate(peer))
  emitSync(provider, true)

  applyTextPatch({ index: visible.length, remove: 0, insert: "New" }, "local-ui", visible + "New")
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(yDoc!))
  expect(peer.getText("markdown").toString()).toBe("New")
  peer.destroy()
})

test("an empty initial sync leaves the loaded text alone", () => {
  const onRemoteMarkdown = vi.fn()
  const { result } = renderHook(() => useCollabSession({
    enabled: true, docPath: "notes.md", userName: "A", onRemoteMarkdown,
  }))
  emitSync(result.current.provider, true)
  expect(onRemoteMarkdown).not.toHaveBeenCalled()
})

test("onSync propagates same-length edits and clears from peers", () => {
  const onRemoteMarkdown = vi.fn()
  const { result } = renderHook(() => useCollabSession({
    enabled: true, docPath: "same-len.md", userName: "A", onRemoteMarkdown,
  }))
  const { yDoc, provider } = result.current
  const peer = new Y.Doc()
  peer.getText("markdown").insert(0, "abc")
  Y.applyUpdate(yDoc!, Y.encodeStateAsUpdate(peer))
  emitSync(provider, true)
  expect(onRemoteMarkdown).toHaveBeenLastCalledWith("abc", "same-len.md")

  // Same-length replacement while disconnected must still propagate on sync.
  emitSync(provider, false)
  const peerText = peer.getText("markdown")
  peerText.delete(0, peerText.length)
  peerText.insert(0, "xyz")
  Y.applyUpdate(yDoc!, Y.encodeStateAsUpdate(peer))
  emitSync(provider, true)
  expect(onRemoteMarkdown).toHaveBeenLastCalledWith("xyz", "same-len.md")

  // Clear while disconnected must propagate empty string on sync.
  emitSync(provider, false)
  peerText.delete(0, peerText.length)
  Y.applyUpdate(yDoc!, Y.encodeStateAsUpdate(peer))
  emitSync(provider, true)
  expect(onRemoteMarkdown).toHaveBeenLastCalledWith("", "same-len.md", {
    start: 0,
    oldEnd: 3,
    newEnd: 0,
  })
  peer.destroy()
})

test("typing transmits only changed text and preserves concurrent edits elsewhere", () => {
  const remote = vi.fn()
  const { result, unmount } = renderHook(() => useCollabSession({
    enabled: true, docPath: "chapter.md", userName: "A", onRemoteMarkdown: remote,
  }))
  const { yDoc, setRemoteMarkdown } = result.current
  const doc = yDoc!
  const peer = new Y.Doc()
  const original = "a".repeat(13700) + "😀" + "b".repeat(13700)
  setRemoteMarkdown(original)
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc))
  peer.getText("markdown").insert(5, "peer")
  const updates: Uint8Array[] = []
  doc.on("update", (update: Uint8Array) => updates.push(update))
  const edited = original.replace("😀", "😄")
  setRemoteMarkdown(edited)
  setRemoteMarkdown(edited)
  expect(doc.getText("markdown").toString()).toBe(edited)
  expect(remote).not.toHaveBeenCalled()
  expect(updates).toHaveLength(1)
  expect(updates[0].length).toBeLessThan(128)
  Y.applyUpdate(peer, updates[0])
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer))
  const merged = edited.slice(0, 5) + "peer" + edited.slice(5)
  expect(peer.getText("markdown").toString() === merged).toBe(true)
  expect(remote).toHaveBeenCalledWith(merged, "chapter.md", {
    start: 5,
    oldEnd: 5,
    newEnd: 9,
  })
  setRemoteMarkdown("", "server-sync")
  expect(doc.getText("markdown").length).toBe(0)
  peer.destroy()
  unmount()
})

test("applyTextPatch edits yText directly without yText.toString and emits deltaRange to peers", () => {
  const remoteA = vi.fn()
  const remoteB = vi.fn()
  const hookA = renderHook(() =>
    useCollabSession({
      enabled: true,
      docPath: "chapter.md",
      userName: "A",
      onRemoteMarkdown: remoteA,
    })
  )
  const hookB = renderHook(() =>
    useCollabSession({
      enabled: true,
      docPath: "chapter.md",
      userName: "B",
      onRemoteMarkdown: remoteB,
    })
  )

  const docA = hookA.result.current.yDoc!
  const docB = hookB.result.current.yDoc!
  const initial = "## Page 01\n\n### p01_001 `bubble`\n> hello 😀\n\nworld\n"
  hookA.result.current.setRemoteMarkdown(initial)
  Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA))
  remoteB.mockClear()

  const toStringSpy = vi.spyOn(
    Y.Text.prototype as unknown as { toString: () => string },
    "toString"
  )
  try {
    const target = "world"
    const idx = initial.indexOf(target)
    const updates: Uint8Array[] = []
    docA.on("update", (u: Uint8Array) => updates.push(u))

    hookA.result.current.applyTextPatch({
      index: idx,
      remove: target.length,
      insert: "updated 🚀",
    })

    // Direct patch path must not materialize full string via yText.toString().
    expect(toStringSpy).not.toHaveBeenCalled()
    expect(remoteA).not.toHaveBeenCalled()
    expect(updates).toHaveLength(1)

    // Remote peer receives incremental deltaRange without yText.toString().
    Y.applyUpdate(docB, updates[0])
    expect(toStringSpy).not.toHaveBeenCalled()
    const expected = initial.replace("world", "updated 🚀")
    expect(remoteB).toHaveBeenCalledWith(expected, "chapter.md", {
      start: idx,
      oldEnd: idx + target.length,
      newEnd: idx + "updated 🚀".length,
    })
  } finally {
    toStringSpy.mockRestore()
    hookA.unmount()
    hookB.unmount()
  }
})

test("applyTextPatch falls back cleanly to fallbackMarkdown when yText is not yet seeded", () => {
  const remote = vi.fn()
  const { result, unmount } = renderHook(() =>
    useCollabSession({
      enabled: true,
      docPath: "chapter.md",
      userName: "A",
      onRemoteMarkdown: remote,
    })
  )
  const full = "## Page 01\n\n### p01_001 `bubble`\n> src\n\nseeded\n"
  result.current.applyTextPatch(
    { index: 30, remove: 5, insert: "seeded" },
    "local-ui",
    full
  )
  expect(result.current.yDoc!.getText("markdown").toString()).toBe(full)
  unmount()
})
