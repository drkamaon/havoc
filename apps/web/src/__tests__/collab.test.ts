import { renderHook } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import * as Y from "yjs"
import { useCollabSession } from "../lib/collab"

vi.mock("y-websocket", () => ({
  WebsocketProvider: class {
    awareness = { setLocalStateField() {}, getStates: () => new Map(), on() {}, off() {} }
    on() {}
    off() {}
    destroy() {}
  },
}))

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
  expect(remote).toHaveBeenCalledWith(merged, "chapter.md")
  setRemoteMarkdown("", "server-sync")
  expect(doc.getText("markdown").length).toBe(0)
  peer.destroy()
  unmount()
})
