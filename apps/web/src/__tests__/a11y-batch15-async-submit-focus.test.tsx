import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import * as React from "react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { ScmPanel, type ScmPanelProps } from "../components/PrimarySideBar"
import { NewDocDialog, SnapshotDialog } from "../components/WorkbenchDialogs"
import { createMemoryApiClient } from "../lib/api"
import { LegacyImporterPanel } from "../plugins/legacyImporterPlugin"
import type { PluginInspectorContext } from "../plugins/registry"
import { TyperStudioInspector } from "../plugins/typerPlugin"

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeInspectorContext(
  overrides: Partial<PluginInspectorContext> = {}
): PluginInspectorContext {
  return {
    docPath: "chapters/ch01.md",
    markdown: "",
    onChangeMarkdown: vi.fn(),
    activeBlockId: null,
    activeProfile: null,
    profiles: [],
    onSelectProfile: vi.fn(async () => {}),
    onImportProfile: vi.fn(async () => {}),
    onApplyPrefixToActiveBlock: vi.fn(),
    onCreateDocumentFromImport: vi.fn(async () => {}),
    notify: vi.fn(),
    ...overrides,
  }
}

function makeScmProps(overrides: Partial<ScmPanelProps> = {}): ScmPanelProps {
  return {
    api: createMemoryApiClient(),
    activeDocPath: "chapters/ch01.md",
    markdown: "# Draft\n",
    revisions: [],
    onCommitSnapshot: vi.fn(async () => {}),
    onRestoreRevision: vi.fn(async () => {}),
    onDiffOpenChange: vi.fn(),
    ...overrides,
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe("Issue #41 (c1fb56b9): Preserve and restore keyboard focus across async submit/import controls", () => {
  test("1. ScmPanel holds focus on role=status while Commit Snapshot is disabled and restores focus on success and error", async () => {
    const firstCommit = createDeferred<void>()
    const secondCommit = createDeferred<void>()
    const thirdCommit = createDeferred<void>()
    const onCommitSnapshot = vi
      .fn<(message: string) => Promise<void>>()
      .mockImplementationOnce(() => firstCommit.promise)
      .mockImplementationOnce(() => secondCommit.promise)
      .mockImplementationOnce(() => thirdCommit.promise)

    const { rerender } = render(
      <ScmPanel {...makeScmProps({ onCommitSnapshot })} />
    )

    const submitBtn = screen.getByRole<HTMLButtonElement>("button", {
      name: "Commit Snapshot",
    })
    const commitInput = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Commit Message",
    })
    const statusNode = screen.getByRole("status")

    expect(statusNode.getAttribute("tabindex")).toBe("-1")
    expect(statusNode.getAttribute("aria-live")).toBe("polite")
    expect(statusNode.textContent).toBe("")

    // Flow A: successful commit -> status node focused during pending, submit button focused after settle.
    submitBtn.focus()
    expect(document.activeElement).toBe(submitBtn)

    await act(async () => {
      fireEvent.click(submitBtn)
    })

    expect(submitBtn.disabled).toBe(true)
    expect(document.activeElement).toBe(statusNode)
    expect(document.activeElement).not.toBe(document.body)
    expect(statusNode.textContent).toBe("Committing snapshot…")

    await act(async () => {
      firstCommit.resolve()
      await firstCommit.promise
    })

    await waitFor(() => {
      expect(submitBtn.disabled).toBe(false)
      expect(document.activeElement).toBe(submitBtn)
    })
    expect(statusNode.textContent).toBe("")

    // Flow B: failed commit -> status clears (no competing announcement with alert) and focus moves to invalid input.
    await act(async () => {
      fireEvent.click(submitBtn)
    })
    expect(submitBtn.disabled).toBe(true)
    expect(document.activeElement).toBe(statusNode)

    await act(async () => {
      secondCommit.reject(new Error("Disk quota exceeded"))
      await secondCommit.promise.catch(() => {})
    })

    await waitFor(() => {
      expect(submitBtn.disabled).toBe(false)
      expect(commitInput.getAttribute("aria-invalid")).toBe("true")
      expect(document.activeElement).toBe(commitInput)
    })
    expect(statusNode.textContent).toBe("")
    const commitAlert = document.getElementById(
      commitInput.getAttribute("aria-describedby")!
    )
    expect(commitAlert?.getAttribute("role")).toBe("alert")
    expect(commitAlert?.textContent).toContain("Disk quota exceeded")

    // Flow C: if activeDocPath becomes null while committing (button remains disabled), focus stays safely on statusNode.
    submitBtn.focus()
    await act(async () => {
      fireEvent.click(submitBtn)
    })
    expect(document.activeElement).toBe(statusNode)

    rerender(
      <ScmPanel {...makeScmProps({ activeDocPath: null, onCommitSnapshot })} />
    )
    await act(async () => {
      thirdCommit.resolve()
      await thirdCommit.promise
    })

    expect(submitBtn.disabled).toBe(true)
    expect(document.activeElement).toBe(statusNode)
    expect(document.activeElement).not.toBe(document.body)
  })

  test("2. SnapshotDialog holds focus on role=status while pending, focuses invalid input on error, and does not interfere with dialog close on success", async () => {
    const failedCommit = createDeferred<void>()
    const okCommit = createDeferred<void>()
    const onCommitSnapshot = vi
      .fn<(message: string) => Promise<void>>()
      .mockImplementationOnce(() => failedCommit.promise)
      .mockImplementationOnce(() => okCommit.promise)

    function Harness() {
      const [open, setOpen] = React.useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open Snapshot Dialog
          </button>
          <SnapshotDialog
            open={open}
            activeDocPath="chapters/ch01.md"
            onOpenChange={setOpen}
            onCommitSnapshot={onCommitSnapshot}
          />
        </>
      )
    }

    render(<Harness />)
    const opener = screen.getByRole<HTMLButtonElement>("button", {
      name: "Open Snapshot Dialog",
    })
    opener.focus()
    fireEvent.click(opener)

    const dialogEl = await screen.findByRole("dialog", {
      name: "Save Revision Snapshot",
    })
    const dialog = within(dialogEl)
    const messageInput = dialog.getByRole<HTMLInputElement>("textbox", {
      name: "Snapshot Message",
    })
    const cancelBtn = dialog.getByRole<HTMLButtonElement>("button", {
      name: "Cancel",
    })
    const submitBtn = dialog.getByRole<HTMLButtonElement>("button", {
      name: "Commit Snapshot",
    })
    const statusNode = dialog.getByRole("status")

    expect(statusNode.getAttribute("tabindex")).toBe("-1")
    expect(statusNode.getAttribute("aria-live")).toBe("polite")

    // Error flow: pending disables controls and holds focus on statusNode (never BODY or dialog container).
    submitBtn.focus()
    await act(async () => {
      fireEvent.click(submitBtn)
    })

    expect(submitBtn.disabled).toBe(true)
    expect(cancelBtn.disabled).toBe(true)
    expect(document.activeElement).toBe(statusNode)
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement).not.toBe(dialogEl)
    expect(statusNode.textContent).toBe("Committing snapshot…")

    await act(async () => {
      failedCommit.reject(new Error("Snapshot storage unavailable"))
      await failedCommit.promise.catch(() => {})
    })

    await waitFor(() => {
      expect(submitBtn.disabled).toBe(false)
      expect(messageInput.getAttribute("aria-invalid")).toBe("true")
      expect(document.activeElement).toBe(messageInput)
    })
    expect(statusNode.textContent).toBe("")
    expect(dialog.getByRole("alert").textContent).toContain(
      "Snapshot storage unavailable"
    )

    // Success flow: dialog closes and focus is NOT stolen back into closed dialog controls.
    const submitFocusSpy = vi.spyOn(submitBtn, "focus")
    const inputFocusSpy = vi.spyOn(messageInput, "focus")
    submitBtn.focus()
    submitFocusSpy.mockClear()
    inputFocusSpy.mockClear()

    await act(async () => {
      fireEvent.click(submitBtn)
    })
    expect(document.activeElement).toBe(statusNode)

    await act(async () => {
      okCommit.resolve()
      await okCommit.promise
    })

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Save Revision Snapshot" })
      ).toBeNull()
    })
    expect(submitFocusSpy).not.toHaveBeenCalled()
    expect(inputFocusSpy).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(opener)
  })

  test("3. NewDocDialog holds focus on role=status while pending, focuses path input on 409 error, and lets dialog close cleanly on success", async () => {
    const conflictCreate = createDeferred<void>()
    const okCreate = createDeferred<void>()
    const onCreateDoc = vi
      .fn<(path: string, template: "script" | "note") => Promise<void>>()
      .mockImplementationOnce(() => conflictCreate.promise)
      .mockImplementationOnce(() => okCreate.promise)

    function Harness() {
      const [open, setOpen] = React.useState(false)
      const [path, setPath] = React.useState("chapters/ch02.md")
      const [template, setTemplate] = React.useState<"script" | "note">(
        "script"
      )
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open New Doc Dialog
          </button>
          <NewDocDialog
            open={open}
            path={path}
            template={template}
            onPathChange={setPath}
            onTemplateChange={setTemplate}
            onOpenChange={setOpen}
            onCreateDoc={onCreateDoc}
          />
        </>
      )
    }

    render(<Harness />)
    const opener = screen.getByRole<HTMLButtonElement>("button", {
      name: "Open New Doc Dialog",
    })
    opener.focus()
    fireEvent.click(opener)

    const dialogEl = await screen.findByRole("dialog", {
      name: "Create New Document",
    })
    const dialog = within(dialogEl)
    const pathInput = dialog.getByRole<HTMLInputElement>("textbox", {
      name: "Document Path",
    })
    const cancelBtn = dialog.getByRole<HTMLButtonElement>("button", {
      name: "Cancel",
    })
    const submitBtn = dialog.getByRole<HTMLButtonElement>("button", {
      name: "Create File",
    })
    const statusNode = dialog.getByRole("status")

    expect(statusNode.getAttribute("tabindex")).toBe("-1")
    expect(statusNode.getAttribute("aria-live")).toBe("polite")

    // Async 409 conflict: status holds focus during pending, then path input receives focus with cleared status.
    submitBtn.focus()
    await act(async () => {
      fireEvent.click(submitBtn)
    })

    expect(submitBtn.disabled).toBe(true)
    expect(cancelBtn.disabled).toBe(true)
    expect(document.activeElement).toBe(statusNode)
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement).not.toBe(dialogEl)
    expect(statusNode.textContent).toBe("Creating document…")

    await act(async () => {
      conflictCreate.reject(new Error("HTTP 409: File already exists."))
      await conflictCreate.promise.catch(() => {})
    })

    await waitFor(() => {
      expect(submitBtn.disabled).toBe(false)
      expect(pathInput.getAttribute("aria-invalid")).toBe("true")
      expect(document.activeElement).toBe(pathInput)
    })
    expect(statusNode.textContent).toBe("")
    expect(dialog.getByRole("alert").textContent).toContain("HTTP 409")

    // Edit path to a fresh name and succeed -> dialog closes and returns focus to opener without interference.
    fireEvent.input(pathInput, { target: { value: "chapters/ch03.md" } })
    const submitFocusSpy = vi.spyOn(submitBtn, "focus")
    const pathFocusSpy = vi.spyOn(pathInput, "focus")
    submitBtn.focus()
    submitFocusSpy.mockClear()
    pathFocusSpy.mockClear()

    await act(async () => {
      fireEvent.click(submitBtn)
    })
    expect(document.activeElement).toBe(statusNode)

    await act(async () => {
      okCreate.resolve()
      await okCreate.promise
    })

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Create New Document" })
      ).toBeNull()
    })
    expect(submitFocusSpy).not.toHaveBeenCalled()
    expect(pathFocusSpy).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(opener)
  })

  test("Legacy Importer explains unmatched sections and blocks an empty save", async () => {
    const onCreateDocumentFromImport = vi.fn().mockResolvedValue(undefined)
    render(<LegacyImporterPanel ctx={makeInspectorContext({ onCreateDocumentFromImport })} />)
    fireEvent.click(screen.getByRole("button", { name: "Open Legacy Importer" }))
    const dialog = within(await screen.findByRole("dialog", { name: "Import Legacy Script" }))
    const source = dialog.getByRole("textbox", { name: "Legacy Source Text" })
    const submit = dialog.getByRole<HTMLButtonElement>("button", { name: "Create Chapter File" })

    fireEvent.input(source, { target: { value: "{en}\nHello\n{fr}\nBonjour" } })
    expect(await dialog.findByText(/No lines match.*\{en\}, \{fr\}/)).toBeTruthy()
    expect(submit.disabled).toBe(true)
    fireEvent.click(submit)
    expect(onCreateDocumentFromImport).not.toHaveBeenCalled()

    fireEvent.input(source, { target: { value: "{ja-JP}\n一\n{vi-VN}\nMột\n{en}\nOne" } })
    expect(await dialog.findByText(/Unmatched sections \{en\} will be omitted/)).toBeTruthy()
    expect(submit.disabled).toBe(false)
    fireEvent.click(submit)
    await waitFor(() => expect(onCreateDocumentFromImport).toHaveBeenCalledWith(
      "chapters/ch01.md", expect.stringContaining("> 一\n\nMột")
    ))
  })

  test("4. LegacyImporterPanel holds focus on role=status while pending, focuses target field on error, and returns focus to DialogTrigger on success", async () => {
    const failedImport = createDeferred<void>()
    const okImport = createDeferred<void>()
    const onCreateDocumentFromImport = vi
      .fn<(path: string, markdown: string) => Promise<void>>()
      .mockImplementationOnce(() => failedImport.promise)
      .mockImplementationOnce(() => okImport.promise)

    const ctx = makeInspectorContext({
      onCreateDocumentFromImport,
      suggestedChapterPath: "chapters/ch04.md",
      refreshChapterSuggestions: vi.fn(),
    })
    render(<LegacyImporterPanel ctx={ctx} />)

    const trigger = screen.getByRole<HTMLButtonElement>("button", {
      name: "Open Legacy Importer",
    })
    trigger.focus()
    fireEvent.click(trigger)

    const dialogEl = await screen.findByRole("dialog", {
      name: "Import Legacy Script",
    })
    const dialog = within(dialogEl)
    const chapterInput = dialog.getByRole<HTMLInputElement>("textbox", {
      name: "Import Chapter ID",
    })
    const srcText = dialog.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Legacy Source Text",
    })
    const cancelBtn = dialog.getByRole<HTMLButtonElement>("button", {
      name: "Cancel",
    })
    const submitBtn = dialog.getByRole<HTMLButtonElement>("button", {
      name: "Create Chapter File",
    })
    const statusNode = dialog.getByRole("status")

    expect(statusNode.getAttribute("tabindex")).toBe("-1")
    expect(statusNode.getAttribute("aria-live")).toBe("polite")

    expect(chapterInput.value).toBe("ch04")
    expect(ctx.refreshChapterSuggestions).toHaveBeenCalledTimes(1)
    const source = "==01\n一\n二\n==02\n三"
    const translation = "==01\nMột"
    fireEvent.input(srcText, { target: { value: source } })
    const tlText = dialog.getByLabelText<HTMLTextAreaElement>("Legacy Translation Text (optional)")
    const pairing = within(await dialog.findByRole("table", {
      name: "Source and translation pairing preview",
    }))
    expect(dialog.queryByText(/translations can shift/i)).toBeNull()
    fireEvent.input(tlText, { target: { value: translation } })
    expect(dialog.getByText(/line counts differ on 2 pages/)).toBeTruthy()
    expect(pairing.getByRole("row", { name: /p01_001 一 Một/ })).toBeTruthy()
    expect(pairing.getByRole("row", { name: /p01_002 二 Missing translation/ })).toBeTruthy()

    // Server error path: status holds focus during pending, then chapter input gets focus and status clears.
    submitBtn.focus()
    await act(async () => {
      fireEvent.click(submitBtn)
    })

    expect(submitBtn.disabled).toBe(true)
    expect(cancelBtn.disabled).toBe(true)
    expect(document.activeElement).toBe(statusNode)
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement).not.toBe(dialogEl)
    expect(statusNode.textContent).toBe("Creating chapter file…")

    await act(async () => {
      failedImport.reject(new Error("Chapter already exists."))
      await failedImport.promise.catch(() => {})
    })

    await waitFor(() => {
      expect(submitBtn.disabled).toBe(false)
      expect(document.activeElement).toBe(chapterInput)
    })
    expect(statusNode.textContent).toBe("")
    const activeAlerts = dialog
      .getAllByRole("alert")
      .filter((el) => (el.textContent ?? "").trim().length > 0)
    expect(activeAlerts).toHaveLength(1)
    expect(activeAlerts[0].textContent).toContain("Chapter already exists.")
    expect(chapterInput.value).toBe("ch04")
    expect(srcText.value).toBe(source)
    expect(tlText.value).toBe(translation)

    // Success path: dialog closes and focus returns to DialogTrigger without interference.
    fireEvent.input(chapterInput, { target: { value: "ch03" } })
    const submitFocusSpy = vi.spyOn(submitBtn, "focus")
    const chapterFocusSpy = vi.spyOn(chapterInput, "focus")
    submitBtn.focus()
    submitFocusSpy.mockClear()
    chapterFocusSpy.mockClear()

    await act(async () => {
      fireEvent.click(submitBtn)
    })
    expect(document.activeElement).toBe(statusNode)

    await act(async () => {
      okImport.resolve()
      await okImport.promise
    })

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Import Legacy Script" })
      ).toBeNull()
    })
    expect(submitFocusSpy).not.toHaveBeenCalled()
    expect(chapterFocusSpy).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(trigger)
  })

  test("5. TyperStudioInspector holds focus on role=status while FileInput is disabled and restores focus to Import TypeR JSON trigger on success and error", async () => {
    const okImport = createDeferred<void>()
    const failedImport = createDeferred<void>()
    const onImportProfile = vi
      .fn<(name: string, payload: unknown) => Promise<void>>()
      .mockImplementationOnce(() => okImport.promise)
      .mockImplementationOnce(() => failedImport.promise)

    const ctx = makeInspectorContext({ onImportProfile })
    const { container } = render(<TyperStudioInspector ctx={ctx} />)

    const trigger = screen.getByRole<HTMLButtonElement>("button", {
      name: "Import TypeR JSON",
    })
    const fileInputEl =
      container.querySelector<HTMLInputElement>('input[type="file"]')!
    const statusNode = container.querySelector<HTMLElement>(
      'p[role="status"][tabindex="-1"]'
    )!

    expect(statusNode).toBeTruthy()
    expect(statusNode.getAttribute("aria-live")).toBe("polite")
    expect(statusNode.textContent).toBe("")

    const chooseFile = (name: string, text: string) => {
      const file = new File([text], name, { type: "application/json" })
      Object.defineProperty(file, "text", { value: async () => text })
      fireEvent.change(fileInputEl, { target: { files: [file] } })
    }

    // Success flow: pending disables FileInputTrigger and focuses statusNode; settle restores focus to trigger.
    trigger.focus()
    expect(document.activeElement).toBe(trigger)

    await act(async () => {
      chooseFile("TypeR_Export_v1.json", '{"styles":[]}')
    })

    await waitFor(() => {
      expect(onImportProfile).toHaveBeenCalledTimes(1)
    })
    expect(trigger.disabled).toBe(true)
    expect(document.activeElement).toBe(statusNode)
    expect(document.activeElement).not.toBe(document.body)
    expect(statusNode.textContent).toBe("Importing TypeR profile…")

    await act(async () => {
      okImport.resolve()
      await okImport.promise
    })

    await waitFor(() => {
      expect(trigger.disabled).toBe(false)
      expect(document.activeElement).toBe(trigger)
    })
    expect(statusNode.textContent).toBe("")

    // Error flow: pending focuses statusNode; rejection clears statusNode (no double alert) and restores focus to trigger.
    await act(async () => {
      chooseFile("TypeR_Export_bad.json", '{"styles":[]}')
    })

    await waitFor(() => {
      expect(onImportProfile).toHaveBeenCalledTimes(2)
    })
    expect(trigger.disabled).toBe(true)
    expect(document.activeElement).toBe(statusNode)
    expect(statusNode.textContent).toBe("Importing TypeR profile…")

    await act(async () => {
      failedImport.reject(new Error("Invalid TypeR schema"))
      await failedImport.promise.catch(() => {})
    })

    await waitFor(() => {
      expect(trigger.disabled).toBe(false)
      expect(document.activeElement).toBe(trigger)
    })
    expect(statusNode.textContent).toBe("")
    const alertEl = document.getElementById(
      trigger.getAttribute("aria-describedby")!
    )
    expect(alertEl?.getAttribute("role")).toBe("alert")
    expect(alertEl?.textContent).toContain("Invalid TypeR schema")

    // Invalid JSON error (fails before API call) still clears status and restores focus to trigger.
    await act(async () => {
      chooseFile("broken.json", "{not-json")
    })

    await waitFor(() => {
      expect(trigger.disabled).toBe(false)
      expect(document.activeElement).toBe(trigger)
    })
    expect(statusNode.textContent).toBe("")
    expect(
      document.getElementById(trigger.getAttribute("aria-describedby")!)
        ?.textContent
    ).toContain("not valid JSON")
  })

  test("6. Fast-resolving commits and client-side validation errors restore focus cleanly without leaving focus on statusNode", async () => {
    // Fast-resolving ScmPanel commit (setCommitting(true) and setCommitting(false) settle in same act).
    const fastCommit = vi.fn(async () => {})
    const { unmount } = render(
      <ScmPanel {...makeScmProps({ onCommitSnapshot: fastCommit })} />
    )
    const submitBtn = screen.getByRole<HTMLButtonElement>("button", {
      name: "Commit Snapshot",
    })
    submitBtn.focus()
    await act(async () => {
      fireEvent.click(submitBtn)
    })
    expect(fastCommit).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(submitBtn)
    unmount()

    // LegacyImporterPanel client validation focuses the first invalid field (Import Source Lang).
    render(<LegacyImporterPanel ctx={makeInspectorContext()} />)
    fireEvent.click(
      screen.getByRole("button", { name: "Open Legacy Importer" })
    )
    const dialog = within(
      await screen.findByRole("dialog", { name: "Import Legacy Script" })
    )
    const srcLangInput = dialog.getByRole<HTMLInputElement>("textbox", {
      name: "Import Source Lang",
    })
    const createBtn = dialog.getByRole<HTMLButtonElement>("button", {
      name: "Create Chapter File",
    })
    fireEvent.input(srcLangInput, { target: { value: "invalid_tag" } })
    createBtn.focus()
    fireEvent.click(createBtn)
    expect(srcLangInput.getAttribute("aria-invalid")).toBe("true")
    expect(document.activeElement).toBe(srcLangInput)
  })
})
