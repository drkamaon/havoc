import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { App } from "../App"
import { createMemoryApiClient, type VaultTreeNode } from "../lib/api"

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  window.getSelection()?.removeAllRanges()
  vi.restoreAllMocks()
})

async function openChapter(api = createMemoryApiClient()) {
  render(<App apiClient={api} collabEnabled={false} />)
  fireEvent.click(screen.getByLabelText("Panel: Explorer"))
  fireEvent.click(await screen.findByText("ch01.md"))
  await screen.findByLabelText("Script Status")
}

async function editMenu(user: ReturnType<typeof userEvent.setup>, action: string) {
  await user.click(screen.getByText("Edit"))
  await user.click(await screen.findByRole("menuitem", { name: new RegExp(action) }))
}

test.each([
  { start: 2, end: 2 },
  { start: 2, end: 5 },
])("Edit > Paste in Code replaces offsets $start–$end and can be undone", async ({ start, end }) => {
  const user = userEvent.setup()
  const api = createMemoryApiClient()
  const save = vi.spyOn(api, "saveDocument")
  await navigator.clipboard.writeText("pasted")
  await openChapter(api)
  fireEvent.click(screen.getByText("Code"))
  const source = await screen.findByLabelText<HTMLTextAreaElement>("Obsidian Markdown Source")
  const original = source.value
  source.focus()
  source.setSelectionRange(start, end)

  await editMenu(user, "Paste")
  expect(source.value).toBe(original.slice(0, start) + "pasted" + original.slice(end))
  expect(source.selectionStart).toBe(start + "pasted".length)
  expect(document.activeElement).toBe(source)
  await waitFor(() => expect(save).toHaveBeenCalled())
  fireEvent.click(screen.getByLabelText("Undo"))
  await waitFor(() => expect(source.value).toBe(original))
})

test("Edit > Copy uses the last Code selection after the menu takes focus", async () => {
  const user = userEvent.setup()
  await openChapter()
  fireEvent.click(screen.getByText("Code"))
  const source = await screen.findByLabelText<HTMLTextAreaElement>("Obsidian Markdown Source")
  source.focus()
  source.setSelectionRange(2, 9)

  await editMenu(user, "Copy")
  expect(await navigator.clipboard.readText()).toBe(source.value.slice(2, 9))
  expect(document.activeElement).toBe(source)
})

test.each(["Code", "Split"])(
  "Edit > Copy then Paste keeps the %s field when Chromium exposes its selection",
  async (mode) => {
    const user = userEvent.setup()
    await openChapter()
    if (mode === "Code") fireEvent.click(screen.getByText("Code"))
    const field = await screen.findByLabelText<HTMLTextAreaElement | HTMLInputElement>(
      mode === "Code" ? "Obsidian Markdown Source" : "Chapter ID"
    )
    const original = field.value
    const selected = original.slice(2, 4)
    field.focus()
    field.setSelectionRange(2, 4)
    await user.click(screen.getByText("Edit"))
    const copy = await screen.findByRole("menuitem", { name: "Copy" })

    const selection = window.getSelection()!
    vi.spyOn(selection, "anchorNode", "get").mockReturnValue(field.parentElement)
    vi.spyOn(selection, "isCollapsed", "get").mockReturnValue(true)
    vi.spyOn(selection, "toString").mockReturnValue(selected)
    fireEvent(document, new Event("selectionchange"))
    await user.click(copy)

    expect(await navigator.clipboard.readText()).toBe(selected)
    expect(document.activeElement).toBe(field)
    field.setSelectionRange(original.length, original.length)
    await editMenu(user, "Paste")
    expect(field.value).toBe(original + selected)
  }
)

test("Edit > Paste replaces the remembered selection in a Split input", async () => {
  const user = userEvent.setup()
  await navigator.clipboard.writeText("07")
  await openChapter()
  const chapter = screen.getByLabelText<HTMLInputElement>("Chapter ID")
  chapter.focus()
  chapter.setSelectionRange(2, 4)

  await editMenu(user, "Paste")
  expect(chapter.value).toBe("ch07")
  fireEvent.click(screen.getByText("Code"))
  const source = await screen.findByLabelText<HTMLTextAreaElement>("Obsidian Markdown Source")
  expect(source.value).toContain("chapter: ch07")
})

test("Edit > Paste shows the no-target toast when Code was never focused", async () => {
  const user = userEvent.setup()
  await navigator.clipboard.writeText("pasted")
  await openChapter()
  fireEvent.click(screen.getByText("Code"))
  await screen.findByLabelText("Obsidian Markdown Source")

  await editMenu(user, "Paste")
  expect(await screen.findByText("No paste target")).toBeTruthy()
})

test("Edit > Paste cancels when Quick Open takes focus during a clipboard read", async () => {
  const user = userEvent.setup()
  let resolveRead!: (text: string) => void
  const read = vi.spyOn(navigator.clipboard, "readText").mockReturnValueOnce(
    new Promise((resolve) => { resolveRead = resolve })
  )
  await openChapter()
  fireEvent.click(screen.getByText("Code"))
  const source = await screen.findByLabelText<HTMLTextAreaElement>("Obsidian Markdown Source")
  const original = source.value
  source.focus()
  source.setSelectionRange(2, 5)
  await editMenu(user, "Paste")
  expect(read).toHaveBeenCalledTimes(1)

  await user.click(screen.getByLabelText("Open Command Palette"))
  const query = await screen.findByRole<HTMLInputElement>("combobox", {
    name: "Command Palette Input",
  })
  await waitFor(() => expect(document.activeElement).toBe(query))
  await act(async () => resolveRead("pasted"))

  expect(query.value).toBe("")
  expect(source.value).toBe(original)
  expect(document.activeElement).toBe(query)
})

test("Edit > Paste uses the selection captured when a delayed read began", async () => {
  const user = userEvent.setup()
  let resolveRead!: (text: string) => void
  vi.spyOn(navigator.clipboard, "readText").mockReturnValueOnce(
    new Promise((resolve) => { resolveRead = resolve })
  )
  await openChapter()
  fireEvent.click(screen.getByText("Code"))
  const source = await screen.findByLabelText<HTMLTextAreaElement>("Obsidian Markdown Source")
  const original = source.value
  source.focus()
  source.setSelectionRange(2, 5)
  await editMenu(user, "Paste")

  source.focus()
  source.setSelectionRange(7, 10)
  await act(async () => resolveRead("pasted"))

  expect(source.value).toBe(original.slice(0, 2) + "pasted" + original.slice(5))
})

test("focusing Vault Search clears the Split input as an Edit > Paste target", async () => {
  const user = userEvent.setup()
  await navigator.clipboard.writeText("07")
  await openChapter()
  const chapter = screen.getByLabelText<HTMLInputElement>("Chapter ID")
  chapter.focus()
  chapter.setSelectionRange(2, 4)
  await user.click(screen.getByLabelText("Panel: Search"))
  const query = await screen.findByLabelText<HTMLInputElement>("Search Vault")
  await user.click(query)

  await editMenu(user, "Paste")
  expect(await screen.findByText("No paste target")).toBeTruthy()
  expect(chapter.value).toBe("ch01")
  expect(query.value).toBe("")
})

test("Edit > Copy preserves a page text selection ahead of a remembered input", async () => {
  const user = userEvent.setup()
  await openChapter()
  const chapter = screen.getByLabelText<HTMLInputElement>("Chapter ID")
  chapter.focus()
  chapter.setSelectionRange(0, 4)
  chapter.blur()
  await user.click(screen.getByText("Edit"))
  const copy = await screen.findByRole("menuitem", { name: "Copy" })
  const page = screen.getByRole("heading", { name: /^Page 01/, level: 2 })
  const range = document.createRange()
  range.setStart(page.firstChild!, 0)
  range.setEnd(page.firstChild!, "Page 01".length)
  const pageSelection = window.getSelection()!
  pageSelection.removeAllRanges()
  pageSelection.addRange(range)
  expect(pageSelection.toString()).toBe("Page 01")
  fireEvent(document, new Event("selectionchange"))

  fireEvent.click(copy)
  expect(await navigator.clipboard.readText()).toBe("Page 01")
  expect(document.activeElement).not.toBe(chapter)

  pageSelection.removeAllRanges()
  await editMenu(user, "Paste")
  expect(await screen.findByText("No paste target")).toBeTruthy()
  expect(chapter.value).toBe("ch01")
})

async function commitSnapshot(message: string) {
  const user = userEvent.setup()
  fireEvent.click(screen.getByLabelText("Save Snapshot"))
  await user.type(await screen.findByLabelText("Snapshot Message"), message)
  await user.click(screen.getByText("Commit Snapshot"))
}

test("snapshot and Quick Open refresh the Explorer tree for files added outside the UI", async () => {
  const api = createMemoryApiClient()
  const getTree = vi.spyOn(api, "getVaultTree")
  await openChapter(api)
  await api.createDocument({ path: "outside-snapshot.md", content: "# Outside" })
  expect(screen.queryByText("outside-snapshot.md")).toBeNull()

  await commitSnapshot("Refresh Explorer")
  expect(await screen.findByText("outside-snapshot.md")).toBeTruthy()
  expect(getTree).toHaveBeenLastCalledWith({ refresh: true })

  await api.createDocument({ path: "outside-quick-open.md", content: "# Outside again" })
  fireEvent.click(screen.getByLabelText("Open Command Palette"))
  const dialog = await screen.findByRole("dialog", { name: "Command Palette" })
  expect(await within(dialog).findByText("outside-quick-open.md")).toBeTruthy()
  expect(dialog.textContent).toContain("outside-snapshot.md")
})

test("a failed tree refresh does not fail a saved snapshot", async () => {
  const api = createMemoryApiClient()
  const getTree = vi.spyOn(api, "getVaultTree")
  await openChapter(api)
  getTree.mockRejectedValueOnce(new Error("Tree unavailable"))

  await commitSnapshot("Saved despite refresh error")

  expect(await screen.findByText("Saved snapshot")).toBeTruthy()
  expect(getTree).toHaveBeenLastCalledWith({ refresh: true })
  expect((await api.listRevisions("chapters/ch01.md")).some(
    (revision) => revision.message === "Saved despite refresh error"
  )).toBe(true)
})

test("a delayed delete refresh cannot overwrite a newer Quick Open tree", async () => {
  const api = createMemoryApiClient()
  const getTree = vi.spyOn(api, "getVaultTree")
  await openChapter(api)
  let resolveOldTree!: (tree: VaultTreeNode[]) => void
  const oldTree = new Promise<VaultTreeNode[]>((resolve) => {
    resolveOldTree = resolve
  })
  getTree.mockReturnValueOnce(oldTree)

  fireEvent.click(screen.getByLabelText("Delete Document"))
  fireEvent.click(await screen.findByText("Confirm Delete"))
  await waitFor(() => expect(getTree).toHaveBeenCalledTimes(2))
  const staleTree = await api.getVaultTree()
  await api.createDocument({ path: "newer-tree.md", content: "# Newer" })
  fireEvent.click(screen.getByLabelText("Open Command Palette"))
  await waitFor(() => expect(screen.getAllByText("newer-tree.md")).toHaveLength(2))

  await act(async () => resolveOldTree(staleTree))
  expect(screen.getAllByText("newer-tree.md")).toHaveLength(2)
})
