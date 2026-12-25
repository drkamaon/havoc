import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { App } from "../App"
import { createMemoryApiClient } from "../lib/api"
import { PANEL_STORAGE_KEY } from "../lib/panelLayout"

const first = "chapters/first.md"
const second = "chapters/second.md"
const script = (text: string) => "## Page 01\n\n### p01_001 `bubble`\n> Source\n\n" + text + "\n"

async function openDocuments(api: ReturnType<typeof createMemoryApiClient>, showRevisions = false) {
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
  const view = render(<App apiClient={api} collabEnabled={false} />)
  if (!showRevisions) fireEvent.click(screen.getByLabelText("Panel: Explorer"))
  fireEvent.click(await screen.findByText("second.md"))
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
