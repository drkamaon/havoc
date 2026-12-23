import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, expect, test, vi } from "vitest"
import { App } from "../App"
import { createMemoryApiClient, type VaultTreeNode } from "../lib/api"

beforeEach(() => {
  window.localStorage.clear()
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
