import { parseComicScript } from "@havoc/shared"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { beforeEach, expect, test, vi } from "vitest"
import { App } from "../App"
import { SplitScriptEditor } from "../components/SplitScriptEditor"
import { normalizeBcp47Lang } from "../lib/a11y"
import { createMemoryApiClient, HttpError } from "../lib/api"
import { defaultPanelLayout, writePanelLayout } from "../lib/panelLayout"
import { legacyImporterPlugin } from "../plugins/legacyImporterPlugin"
import type { PluginInspectorContext } from "../plugins/registry"
import { typerPlugin } from "../plugins/typerPlugin"

const script = `---
chapter: ch01
src: ZH-hant-tw
tgt: pt-br
status: done
---

## Page 01

### p01_001 \`bubble\`
> 對話

[n]Olá
`

beforeEach(() => window.localStorage.clear())

function renderSplit(markdown = script) {
  return render(
    <SplitScriptEditor
      embeddedInShell
      markdown={markdown}
      activeProfile={null}
      activeBlockId={null}
      onChange={vi.fn()}
      onFocusBlock={vi.fn()}
      resolveAssetUrl={(ref) => ref}
      onUploadAsset={vi.fn()}
    />
  )
}

function inspectorContext(): PluginInspectorContext {
  return {
    docPath: "chapters/ch01.md",
    markdown: script,
    parsedDoc: parseComicScript(script),
    activeBlockId: null,
    activeProfile: null,
    profiles: [],
    onChangeMarkdown: vi.fn(),
    onSelectProfile: vi.fn(),
    onImportProfile: vi.fn(),
    onApplyPrefixToActiveBlock: vi.fn(),
    onCreateDocumentFromImport: vi.fn(),
    notify: vi.fn(),
  }
}

function expectInlineError(control: HTMLElement, alert: HTMLElement, message: string) {
  expect(control.getAttribute("aria-invalid")).toBe("true")
  expect(control.getAttribute("aria-describedby")?.split(/\s+/)).toContain(alert.id)
  expect(alert.textContent).toContain(message)
}

function paneSize(child: HTMLElement): number {
  const pane = child.closest<HTMLElement>('[data-slot="resizable-panel"]')
  expect(pane).not.toBeNull()
  return Number.parseFloat(pane!.style.getPropertyValue("--resizable-panel-size"))
}

test("normalizes safe language tags and rejects malformed ones", () => {
  for (const [raw, expected] of [[" JA ", "ja"], ["ZH-hant-tw", "zh-Hant-TW"], ["pt-br", "pt-BR"], ["es-419", "es-419"]]) {
    expect(normalizeBcp47Lang(raw)).toBe(expected)
  }
  for (const raw of [undefined, "", "  ", "ja_JP", "en-", "en-US-US", 'ja" onclick="']) {
    expect(normalizeBcp47Lang(raw)).toBeUndefined()
  }
})

test("sets lang on the source and translation textareas", () => {
  renderSplit()
  expect(screen.getByRole("textbox", { name: "SRC for p01_001" }).lang).toBe("zh-Hant-TW")
  expect(screen.getByRole("textbox", { name: "TL for p01_001" }).lang).toBe("pt-BR")
})

test("omits lang when frontmatter has non-string or invalid values", () => {
  renderSplit(script.replace("ZH-hant-tw", "42").replace("pt-br", "pt_BR"))
  expect(screen.getByRole("textbox", { name: "SRC for p01_001" }).hasAttribute("lang")).toBe(false)
  expect(screen.getByRole("textbox", { name: "TL for p01_001" }).hasAttribute("lang")).toBe(false)
})

test("New Document rejects bad paths and shows API failures without closing", async () => {
  const api = createMemoryApiClient()
  await api.createDocument({ path: "chapters/ch02.md", content: script })
  await api.createDocument({ path: "chapters/ch04.md", content: script })
  const createExternally = api.createDocument.bind(api)
  const create = vi.spyOn(api, "createDocument").mockRejectedValue(
    new HttpError(409, "File already exists. Choose a different path.")
  )
  const getTree = vi.spyOn(api, "getVaultTree")
  render(<App apiClient={api} collabEnabled={false} />)
  fireEvent.click(screen.getByLabelText("Panel: Explorer"))
  await screen.findByText("ch04.md")
  const open = () => fireEvent.click(screen.getByText("New Comic Script"))
  open()
  const dialog = within(await screen.findByRole("dialog", { name: "Create New Document" }))
  const path = dialog.getByRole<HTMLInputElement>("textbox", { name: "Document Path" })
  expect(path.value).toBe("chapters/ch03.md")
  expect(getTree).toHaveBeenLastCalledWith({ refresh: true })
  const submit = dialog.getByRole("button", { name: "Create File" })

  for (const value of ["", "chapters/../outside.md", "chapters/ch02", "chapters/ch02.txt"]) {
    fireEvent.input(path, { target: { value } })
    expect(dialog.getByRole("alert").textContent).toBe("")
    fireEvent.click(submit)
    expectInlineError(path, dialog.getByRole("alert"), "chapters/ch02.md")
    expect(screen.getByRole("dialog", { name: "Create New Document" })).toBeTruthy()
  }
  expect(create).not.toHaveBeenCalled()

  await createExternally({ path: "chapters/ch03.md", content: script })
  getTree.mockClear()
  fireEvent.input(path, { target: { value: "chapters/ch03.md" } })
  fireEvent.click(submit)
  await waitFor(() =>
    expectInlineError(path, dialog.getByRole("alert"), "File already exists")
  )
  expect(path.value).toBe("chapters/ch03.md")
  expect(getTree).toHaveBeenCalledExactlyOnceWith({ refresh: true })
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }))
  open()
  const reopened = within(await screen.findByRole("dialog", { name: "Create New Document" }))
  expect(reopened.getByRole("alert").textContent).toBe("")
  await waitFor(() => expect(reopened.getByRole<HTMLInputElement>("textbox", {
    name: "Document Path",
  }).value).toBe("chapters/ch05.md"))
})

test("snapshot save failures stay inline in the dialog and Source Control", async () => {
  const api = createMemoryApiClient()
  const save = vi.spyOn(api, "saveDocument").mockRejectedValue(new Error("Unable to write revisions. Try again."))
  render(<App apiClient={api} collabEnabled={false} />)
  fireEvent.click(screen.getByLabelText("Panel: Explorer"))
  fireEvent.click(await screen.findByText("ch01.md"))
  await screen.findByLabelText("Script Status")
  fireEvent.click(screen.getByRole("button", { name: "Save Snapshot" }))
  const dialog = within(await screen.findByRole("dialog", { name: "Save Revision Snapshot" }))
  fireEvent.click(dialog.getByRole("button", { name: "Commit Snapshot" }))
  await waitFor(() =>
    expectInlineError(
      dialog.getByRole("textbox", { name: "Snapshot Message" }),
      dialog.getByRole("alert"),
      "Unable to write revisions"
    )
  )
  expect(save).toHaveBeenCalledWith("chapters/ch01.md", expect.objectContaining({ snapshotMessage: "Manual checkpoint" }))
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }))

  fireEvent.click(screen.getByLabelText(/Panel: Source Control$/))
  const panel = within(await screen.findByRole("region", { name: "Source Control Panel" }))
  fireEvent.click(panel.getByRole("button", { name: "Commit Snapshot" }))
  const commitInput = panel.getByRole("textbox", { name: "Commit Message" })
  await waitFor(() => {
    const describedBy = commitInput.getAttribute("aria-describedby")
    expect(describedBy).toBeTruthy()
    const alert = document.getElementById(describedBy!)
    expect(alert).not.toBeNull()
    expect(alert?.getAttribute("role")).toBe("alert")
    expectInlineError(commitInput, alert!, "Unable to write revisions")
  })
})

test("vault search distinguishes API errors from a search with no results", async () => {
  const api = createMemoryApiClient()
  vi.spyOn(api, "searchVault").mockRejectedValueOnce(new Error("Search is unavailable. Try again.")).mockResolvedValueOnce([])
  render(<App apiClient={api} collabEnabled={false} />)
  fireEvent.click(screen.getByLabelText("Panel: Search"))
  const panel = within(await screen.findByRole("region", { name: "Search Panel" }))
  const query = panel.getByRole("textbox", { name: "Search Vault" })
  fireEvent.input(query, { target: { value: "dialogue" } })
  await waitFor(() =>
    expectInlineError(query, panel.getByRole("alert"), "Search is unavailable")
  )
  expect(panel.getByRole("status").textContent).toBe("")
  fireEvent.input(query, { target: { value: "dialogue again" } })
  expect(panel.getByRole("alert").textContent).toBe("")
  await waitFor(() => expect(api.searchVault).toHaveBeenCalledTimes(2))
  await waitFor(() =>
    expect(panel.getByRole("status").textContent).toContain("0 matches in 0 files")
  )
})

test("Legacy Importer reports both required fields and a rejected save", async () => {
  const ctx = inspectorContext()
  const create = vi.mocked(ctx.onCreateDocumentFromImport).mockRejectedValue(new Error("Chapter already exists."))
  render(legacyImporterPlugin.renderInspector!(ctx))
  fireEvent.click(screen.getByRole("button", { name: "Open Legacy Importer" }))
  const dialog = within(await screen.findByRole("dialog", { name: "Import Legacy Script" }))
  const chapter = dialog.getByRole("textbox", { name: "Import Chapter ID" })
  const source = dialog.getByRole("textbox", { name: "Legacy Source Text" })
  const submit = dialog.getByRole("button", { name: "Create Chapter File" })
  fireEvent.input(chapter, { target: { value: "" } })
  fireEvent.click(submit)
  const [chapterAlert, sourceAlert] = dialog
    .getAllByRole("alert")
    .filter((el) => (el.textContent ?? "").trim().length > 0)
  expectInlineError(chapter, chapterAlert, "Enter a chapter ID")
  expectInlineError(source, sourceAlert, "Paste the legacy source text")
  expect(create).not.toHaveBeenCalled()

  fireEvent.input(chapter, { target: { value: "ch02" } })
  fireEvent.input(source, { target: { value: "==01\n対話" } })
  fireEvent.input(dialog.getByRole("textbox", { name: /Legacy Translation Text/ }), {
    target: { value: "==01\nXin chào" },
  })
  const preview = within(dialog.getByRole("region", { name: "Imported chapter preview" }))
  expect(preview.getByText(/対話/).lang).toBe("ja")
  expect(preview.getByText("Xin chào").lang).toBe("vi")
  fireEvent.click(submit)
  await waitFor(() => {
    const activeAlerts = dialog
      .getAllByRole("alert")
      .filter((el) => (el.textContent ?? "").trim().length > 0)
    expect(activeAlerts).toHaveLength(1)
    expect(activeAlerts[0].textContent).toContain("Chapter already exists")
  })
})

test("TypeR imports report file rejection, invalid JSON, and API errors inline", async () => {
  const ctx = inspectorContext()
  const importProfile = vi.mocked(ctx.onImportProfile).mockRejectedValue(new Error("Profile was rejected."))
  const { container } = render(typerPlugin.renderInspector!(ctx))
  const trigger = screen.getByRole("button", { name: "Import TypeR JSON" })
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!
  const choose = (name: string, text: string) => {
    const file = new File([text], name)
    Object.defineProperty(file, "text", { value: async () => text })
    fireEvent.change(input, { target: { files: [file] } })
  }
  const getTriggerAlert = () => {
    const describedBy = trigger.getAttribute("aria-describedby")
    expect(describedBy).toBeTruthy()
    const alert = document.getElementById(describedBy!)
    expect(alert).not.toBeNull()
    expect(alert?.getAttribute("role")).toBe("alert")
    return alert!
  }
  choose("invalid.txt", "not a profile")
  expectInlineError(trigger, getTriggerAlert(), ".json extension")
  choose("invalid.json", "{")
  await waitFor(() =>
    expectInlineError(trigger, getTriggerAlert(), "not valid JSON")
  )
  expect(importProfile).not.toHaveBeenCalled()
  choose("profile.json", "{}")
  await waitFor(() =>
    expectInlineError(trigger, getTriggerAlert(), "Profile was rejected")
  )
})

test("scan resize buttons step, clamp, and reset the split without dragging", async () => {
  renderSplit()
  const scan = screen.getByRole("region", { name: "Page scan viewport" })
  await waitFor(() => expect(paneSize(scan)).toBeCloseTo(44))
  const narrow = screen.getByRole("button", { name: "Narrow Scan Pane" })
  const widen = screen.getByRole("button", { name: "Widen Scan Pane" })
  expect(paneSize(scan)).toBeCloseTo(44)
  fireEvent.click(narrow)
  expect(paneSize(scan)).toBeCloseTo(34)
  fireEvent.click(narrow)
  expect(paneSize(scan)).toBeCloseTo(25)
  fireEvent.click(widen)
  expect(paneSize(scan)).toBeCloseTo(35)
  for (let click = 0; click < 5; click++) fireEvent.click(widen)
  expect(paneSize(scan)).toBeCloseTo(75)
  fireEvent.click(screen.getByRole("button", { name: "Reset Split Layout" }))
  expect(paneSize(scan)).toBeCloseTo(44)
})

test("docked panel buttons resize either side without changing the opposite dock", async () => {
  writePanelLayout({
    ...defaultPanelLayout(),
    left: { activeId: "explorer", pinned: true },
    right: { activeId: "validator", pinned: true },
  })
  render(<App apiClient={createMemoryApiClient()} collabEnabled={false} />)
  await screen.findByText("ch01.md")
  const left = screen.getByRole("region", { name: "Explorer Panel" })
  const right = screen.getByRole("region", { name: "Proof Validator Panel" })
  const leftStart = paneSize(left)
  const rightStart = paneSize(right)
  fireEvent.click(within(left).getByRole("button", { name: "Widen Explorer Panel" }))
  expect(paneSize(left)).toBeCloseTo(leftStart + 4)
  expect(paneSize(right)).toBeCloseTo(rightStart)
  fireEvent.click(within(right).getByRole("button", { name: "Narrow Proof Validator Panel" }))
  expect(paneSize(right)).toBeCloseTo(rightStart - 4)
  expect(paneSize(left)).toBeCloseTo(leftStart + 4)

  fireEvent.click(within(left).getByRole("button", { name: "Unpin Panel" }))
  await waitFor(() => expect(screen.queryByRole("button", { name: "Widen Explorer Panel" })).toBeNull())
  const remaining = paneSize(right)
  fireEvent.click(within(right).getByRole("button", { name: "Widen Proof Validator Panel" }))
  expect(paneSize(right)).toBeCloseTo(remaining + 4)
})
