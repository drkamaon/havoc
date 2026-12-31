import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import * as Y from "yjs"
import { App } from "../App"
import { createMemoryApiClient } from "../lib/api"
import { PANEL_STORAGE_KEY } from "../lib/panelLayout"

const first = "chapters/first.md"
const second = "chapters/second.md"
const script = (text: string) => "## Page 01\n\n### p01_001 `bubble`\n> Source\n\n" + text + "\n"

let room: Y.Doc
vi.mock("y-websocket", () => ({
  WebsocketProvider: class {
    awareness = { setLocalStateField() {}, getStates: () => new Map(), on() {}, off() {} }
    synced = true
    constructor(_url: string, _path: string, doc: Y.Doc) {
      room = doc
    }
    on(event: string, callback: (synced: boolean) => void) {
      if (event === "sync") queueMicrotask(() => callback(true))
    }
    off() {}
    destroy() {}
  },
}))

async function openDocuments(api: ReturnType<typeof createMemoryApiClient>, showRevisions = false, collab = false) {
  window.localStorage.clear()
  if (showRevisions) {
    window.localStorage.setItem(PANEL_STORAGE_KEY, JSON.stringify({
      version: 1,
      left: { activeId: "explorer", pinned: true },
      right: { activeId: "scm", pinned: true },
      order: {
        left: ["explorer", "search", "extensions"],
        right: ["scm", "validator", "typer", "outline", "collab", "dataset"],
      },
    }))
  }
  const view = render(<App apiClient={api} collabEnabled={collab} />)
  if (!showRevisions) fireEvent.click(screen.getByLabelText("Panel: Explorer"))
  fireEvent.click(await screen.findByText("second.md", {}, { timeout: 5000 }))
  await screen.findByDisplayValue("Second translation")
  fireEvent.click(await screen.findByText("first.md"))
  await screen.findByDisplayValue("First translation")
  return view
}

function switchTab(path: string) {
  fireEvent.click(document.querySelector(`[data-doc-tab="${path}"]`)!)
}

test("a revision restore finishing after a tab switch only updates its original file", async () => {
  const api = createMemoryApiClient()
  await api.createDocument({ path: first, content: script("Earlier translation") })
  await api.saveDocument(first, { content: script("First translation") })
  await api.createDocument({ path: second, content: script("Second translation") })
  let finish!: () => void
  const gate = new Promise<void>((resolve) => { finish = resolve })
  const restore = api.restoreRevision.bind(api)
  const request = vi.spyOn(api, "restoreRevision").mockImplementation(async (...args) => {
    await gate
    return restore(...args)
  })
  await openDocuments(api, true)
  fireEvent.click(await screen.findByRole("button", { name: /^Diff/i }))
  fireEvent.click(await screen.findByRole("button", { name: /Restore Revision/i }))
  fireEvent.click(await screen.findByRole("button", { name: /Confirm Restore/i }))
  expect(request).toHaveBeenCalled()
  switchTab(second)
  await screen.findByDisplayValue("Second translation")
  await act(async () => { finish() })
  expect(screen.getByDisplayValue("Second translation")).toBeTruthy()
  switchTab(first)
  expect(await screen.findByDisplayValue("Earlier translation")).toBeTruthy()
})

test("a page image upload finishing after a tab switch leaves the other script alone", async () => {
  const api = createMemoryApiClient()
  await api.createDocument({ path: first, content: script("First translation") })
  await api.createDocument({ path: second, content: script("Second translation") })
  let finish!: () => void
  const gate = new Promise<void>((resolve) => { finish = resolve })
  const upload = api.uploadAsset.bind(api)
  const request = vi.spyOn(api, "uploadAsset").mockImplementation(async (file) => {
    await gate
    return upload(file)
  })
  const view = await openDocuments(api)
  fireEvent.change(view.container.querySelector('input[type="file"][accept*="image"]')!, {
    target: { files: [new File(["image"], "new-page.png", { type: "image/png" })] },
  })
  await waitFor(() => expect(request).toHaveBeenCalled())
  switchTab(second)
  await screen.findByDisplayValue("Second translation")
  await act(async () => { finish() })
  fireEvent.click(screen.getByText("Code"))
  const source = await screen.findByLabelText<HTMLTextAreaElement>("Obsidian Markdown Source")
  expect(source.value).toBe(script("Second translation"))
})

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

async function prepareRestore(collab = false) {
  const api = createMemoryApiClient()
  await api.createDocument({ path: first, content: script("Earlier translation") })
  await api.saveDocument(first, { content: script("First translation") })
  await api.createDocument({ path: second, content: script("Second translation") })
  await api.createDocument({ path: "chapters/third.md", content: script("Third translation") })
  const gate = deferred()
  const restore = api.restoreRevision.bind(api)
  const request = vi.spyOn(api, "restoreRevision").mockImplementation(async (...args) => {
    await gate.promise
    return restore(...args)
  })
  await openDocuments(api, true, collab)
  fireEvent.click(await screen.findByRole("button", { name: /^Diff/i }))
  fireEvent.click(await screen.findByRole("button", { name: /Restore Revision/i }))
  fireEvent.click(await screen.findByRole("button", { name: /Confirm Restore/i }))
  expect(request).toHaveBeenCalled()
  return { api, gate }
}

async function editDuringLiveRestore() {
  const { api, gate } = await prepareRestore(true)
  const peer = new Y.Doc()
  peer.getText("markdown").insert(0, script("Earlier translation"))
  act(() => Y.applyUpdate(room, Y.encodeStateAsUpdate(peer)))
  const input = await screen.findByDisplayValue("Earlier translation")
  fireEvent.input(input, { target: { value: "Changed translation" } })
  fireEvent.blur(input)
  await waitFor(() => expect(screen.getByLabelText("Undo").hasAttribute("disabled")).toBe(false))
  return { api, gate, peer }
}

test("a synced restore keeps a peer edit without a delayed draft PUT", async () => {
  const { api, gate, peer } = await editDuringLiveRestore()
  const save = vi.spyOn(api, "saveDocument")
  peer.getText("markdown").insert(script("").indexOf("Source"), "Peer ")
  act(() => Y.applyUpdate(room, Y.encodeStateAsUpdate(peer)))
  await act(async () => { gate.resolve() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)) })
  expect(save).not.toHaveBeenCalled()
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(room))
  expect(peer.getText("markdown").toString()).toBe(script("Changed translation").replace("Source", "Peer Source"))
  peer.destroy()
})

test("the next synced patch uses the same-length edit made during restore", async () => {
  const { gate, peer } = await editDuringLiveRestore()
  await act(async () => { gate.resolve() })
  const input = screen.getByDisplayValue("Changed translation")
  fireEvent.input(input, { target: { value: "Changed translation!" } })
  fireEvent.blur(input)
  await waitFor(() => expect(room.getText("markdown").toString()).toBe(script("Changed translation!")))
  peer.destroy()
})

test("a pending restore preserves text typed after switching away and back", async () => {
  const { api, gate } = await prepareRestore()
  switchTab(second)
  switchTab(first)
  fireEvent.click(screen.getByText("Code"))
  const source = await screen.findByLabelText("Obsidian Markdown Source")
  const edited = script("New translation")
  fireEvent.input(source, { target: { value: edited } })
  fireEvent.blur(source)
  await act(async () => { gate.resolve() })
  expect((source as HTMLTextAreaElement).value).toBe(edited)
  await waitFor(async () => expect((await api.getDocument(first)).content).toBe(edited))
})

test("reopening a closed file during restore shows the pending draft", async () => {
  const { gate } = await prepareRestore()
  fireEvent.click(screen.getByText("Code"))
  const source = await screen.findByLabelText("Obsidian Markdown Source")
  fireEvent.input(source, { target: { value: script("Reopened draft") } })
  fireEvent.blur(source)
  fireEvent.click(document.querySelector(`[data-doc-close="${first}"]`)!)
  await screen.findByDisplayValue("Second translation")
  fireEvent.click(screen.getByText("first.md"))
  await screen.findByDisplayValue("Reopened draft")
  await act(async () => { gate.resolve() })
  expect(screen.getByDisplayValue("Reopened draft")).toBeTruthy()
})

test("a reload started before restore cannot replace restored text", async () => {
  const { api, gate } = await prepareRestore()
  const readGate = deferred()
  const read = api.getDocument.bind(api)
  const request = vi.spyOn(api, "getDocument").mockImplementation(async (path) => {
    const snapshot = await read(path)
    if (path === first) await readGate.promise
    return snapshot
  })
  switchTab(second)
  switchTab(first)
  expect(request).toHaveBeenCalledWith(first)
  await act(async () => { gate.resolve() })
  expect(screen.getByDisplayValue("Earlier translation")).toBeTruthy()
  await act(async () => { readGate.resolve() })
  expect(screen.getByDisplayValue("Earlier translation")).toBeTruthy()
})

test("a restore completing in the same batch as a newly opened file stays in its original file", async () => {
  const { api, gate } = await prepareRestore()
  const readGate = deferred()
  const read = api.getDocument.bind(api)
  vi.spyOn(api, "getDocument").mockImplementation(async (path) => {
    if (path === "chapters/third.md") await readGate.promise
    return read(path)
  })
  fireEvent.click(screen.getByText("third.md"))
  await act(async () => {
    readGate.resolve()
    await Promise.resolve()
    gate.resolve()
  })
  expect(await screen.findByDisplayValue("Third translation")).toBeTruthy()
  switchTab(first)
  expect(await screen.findByDisplayValue("Earlier translation")).toBeTruthy()
})

test("read-only 403 EPERM save failure shows banner and version-guarded Retry clears it", async () => {
  const api = createMemoryApiClient()
  await api.createDocument({ path: first, content: script("First translation") })
  await api.createDocument({ path: second, content: script("Second translation") })
  const originalSave = api.saveDocument.bind(api)
  let failOnce = true
  vi.spyOn(api, "saveDocument").mockImplementation(async (path, payload) => {
    if (failOnce) {
      failOnce = false
      const err = new Error("EPERM: operation not permitted") as Error & { status?: number; code?: string }
      err.status = 403
      err.code = "EPERM"
      throw err
    }
    return originalSave(path, payload)
  })
  await openDocuments(api)
  const input = await screen.findByDisplayValue("First translation")
  fireEvent.input(input, { target: { value: "Readonly attempt" } })
  fireEvent.blur(input)
  const banner = await screen.findByTestId("save-error-banner", {}, { timeout: 3000 })
  expect(banner.textContent).toMatch(/read-only/i)
  fireEvent.click(screen.getByRole("button", { name: "Retry" }))
  await waitFor(() => expect(screen.queryByTestId("save-error-banner")).toBeNull())
  expect((await api.getDocument(first)).content).toBe(script("Readonly attempt"))
})

test("online event automatically retries failed offline save", async () => {
  const api = createMemoryApiClient()
  await api.createDocument({ path: first, content: script("First translation") })
  await api.createDocument({ path: second, content: script("Second translation") })
  const originalSave = api.saveDocument.bind(api)
  let offline = true
  vi.spyOn(api, "saveDocument").mockImplementation(async (path, payload) => {
    if (offline) throw new Error("Network offline")
    return originalSave(path, payload)
  })
  await openDocuments(api)
  const input = await screen.findByDisplayValue("First translation")
  fireEvent.input(input, { target: { value: "Offline edit" } })
  fireEvent.blur(input)
  await screen.findByTestId("save-error-banner", {}, { timeout: 3000 })
  offline = false
  await act(async () => {
    window.dispatchEvent(new Event("online"))
  })
  await waitFor(() => expect(screen.queryByTestId("save-error-banner")).toBeNull())
  expect((await api.getDocument(first)).content).toBe(script("Offline edit"))
})

test("a late failed PUT after tab switch does not show an error on the new tab", async () => {
  const api = createMemoryApiClient()
  await api.createDocument({ path: first, content: script("First translation") })
  await api.createDocument({ path: second, content: script("Second translation") })
  let rejectSave!: (err: Error) => void
  vi.spyOn(api, "saveDocument").mockImplementation(
    () => new Promise((_, reject) => { rejectSave = reject })
  )
  await openDocuments(api)
  const input = await screen.findByDisplayValue("First translation")
  fireEvent.input(input, { target: { value: "Delayed failure" } })
  fireEvent.blur(input)
  await waitFor(() => expect(rejectSave).toBeDefined(), { timeout: 3000 })
  switchTab(second)
  await screen.findByDisplayValue("Second translation")
  await act(async () => {
    rejectSave(new Error("Network error"))
  })
  expect(screen.queryByTestId("save-error-banner")).toBeNull()
})

test("closing a document cancels its save error banner", async () => {
  const api = createMemoryApiClient()
  await api.createDocument({ path: first, content: script("First translation") })
  await api.createDocument({ path: second, content: script("Second translation") })
  vi.spyOn(api, "saveDocument").mockRejectedValue(new Error("Disk offline"))
  await openDocuments(api)
  const input = await screen.findByDisplayValue("First translation")
  fireEvent.input(input, { target: { value: "Unsaved edit" } })
  fireEvent.blur(input)
  await screen.findByTestId("save-error-banner", {}, { timeout: 3000 })
  fireEvent.click(document.querySelector(`[data-doc-close="${first}"]`)!)
  await screen.findByDisplayValue("Second translation")
  expect(screen.queryByTestId("save-error-banner")).toBeNull()
})

test("a rejected restoreRevision shows an error notification and keeps diff open without unhandled rejection", async () => {
  const api = createMemoryApiClient()
  await api.createDocument({ path: first, content: script("Earlier translation") })
  await api.saveDocument(first, { content: script("First translation") })
  await api.createDocument({ path: second, content: script("Second translation") })
  vi.spyOn(api, "restoreRevision").mockRejectedValue(new Error("413 Document too large"))
  await openDocuments(api, true)
  fireEvent.click(await screen.findByRole("button", { name: /^Diff/i }))
  fireEvent.click(await screen.findByRole("button", { name: /Restore Revision/i }))
  fireEvent.click(await screen.findByRole("button", { name: /Confirm Restore/i }))
  await waitFor(() => {
    expect(screen.getAllByText(/413 Document too large/i).length).toBeGreaterThanOrEqual(1)
  })
  expect(screen.getByRole("button", { name: /Restore Revision/i })).toBeTruthy()
})

test("closing a tab with a failed flush retains its draft across reopen and Retry saves the draft", async () => {
  const api = createMemoryApiClient()
  await api.createDocument({ path: first, content: script("First translation") })
  await api.createDocument({ path: second, content: script("Second translation") })
  const originalSave = api.saveDocument.bind(api)
  let failSave = true
  vi.spyOn(api, "saveDocument").mockImplementation(async (path, payload) => {
    if (failSave) throw new Error("Temporary outage")
    return originalSave(path, payload)
  })
  await openDocuments(api, true)
  const input = await screen.findByDisplayValue("First translation")
  fireEvent.input(input, { target: { value: "Closed draft" } })
  fireEvent.blur(input)

  // Close immediately (before 400ms debounce) — triggers flush which fails.
  fireEvent.click(document.querySelector(`[data-doc-close="${first}"]`)!)
  await screen.findByDisplayValue("Second translation")
  await waitFor(async () => {
    expect((await api.getDocument(first)).content).toBe(script("First translation"))
  })

  // Reopen the closed file — must show the retained unsaved draft, not old disk text.
  fireEvent.click(screen.getByText("first.md"))
  expect(await screen.findByDisplayValue("Closed draft")).toBeTruthy()

  // Retry succeeds and persists the retained draft.
  failSave = false
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }))
  await waitFor(async () => {
    expect((await api.getDocument(first)).content).toBe(script("Closed draft"))
  })
  expect(screen.queryByTestId("save-error-banner")).toBeNull()
})

test("reopening failed closed draft A, editing to B, switching tabs, and going online saves B", async () => {
  const api = createMemoryApiClient()
  await api.createDocument({ path: first, content: script("First translation") })
  await api.createDocument({ path: second, content: script("Second translation") })
  const originalSave = api.saveDocument.bind(api)
  let failSave = true
  vi.spyOn(api, "saveDocument").mockImplementation(async (path, payload) => {
    if (failSave) throw new Error("Offline")
    return originalSave(path, payload)
  })
  await openDocuments(api, true)
  const input = await screen.findByDisplayValue("First translation")
  fireEvent.input(input, { target: { value: "Closed draft A" } })
  fireEvent.blur(input)

  // Close immediately so flush of A fails and retains A.
  fireEvent.click(document.querySelector(`[data-doc-close="${first}"]`)!)
  await screen.findByDisplayValue("Second translation")
  await waitFor(async () => {
    expect((await api.getDocument(first)).content).toBe(script("First translation"))
  })

  // Reopen A, edit to B (fails too), switch to B tab.
  fireEvent.click(screen.getByText("first.md"))
  const reopenedInput = await screen.findByDisplayValue("Closed draft A")
  fireEvent.input(reopenedInput, { target: { value: "Newer draft B" } })
  fireEvent.blur(reopenedInput)
  await waitFor(() => {
    expect(
      vi.mocked(api.saveDocument).mock.calls.some(
        ([p, payload]) => p === first && payload.content === script("Newer draft B")
      )
    ).toBe(true)
  })
  await screen.findByTestId("save-error-banner", {}, { timeout: 3000 })
  switchTab(second)
  await screen.findByDisplayValue("Second translation")

  // Come back online — inactive retry must save B, not stale A.
  failSave = false
  vi.mocked(api.saveDocument).mockClear()
  await act(async () => {
    window.dispatchEvent(new Event("online"))
  })
  await waitFor(() => {
    expect(api.saveDocument).toHaveBeenCalledWith(
      first,
      expect.objectContaining({ content: script("Newer draft B") })
    )
  })
  expect((await api.getDocument(first)).content).toBe(script("Newer draft B"))
})
