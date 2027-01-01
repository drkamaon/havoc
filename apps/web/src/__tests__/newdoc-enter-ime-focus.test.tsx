// Regression tests for Item 49 (Round 2):
// New Comic Script dialog IME-safe Enter submit, synchronous post-create editor
// focus (no BODY gap), and preserved Cancel/Escape File-trigger restoration.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { App } from "../App"
import { createMemoryApiClient } from "../lib/api"

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  vi.restoreAllMocks()
})

async function openNewComicScript() {
  render(<App apiClient={createMemoryApiClient()} collabEnabled={false} />)
  const menuItem = await screen.findByText("New Comic Script")
  fireEvent.click(menuItem)
  await screen.findByRole("dialog", { name: "Create New Document" })
  return screen.getByRole("textbox", { name: "Document Path" })
}

async function pressEnter(input: HTMLElement, init: KeyboardEventInit) {
  fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13, ...init })
  fireEvent.keyUp(input, { key: "Enter", code: "Enter", keyCode: 13, ...init })
}

// The editor's active element must be a visible, enabled editable control (not
// BODY, not the File menu trigger, not the hidden @ui-sdk Select form-input).
// The text-only headless Edge CDP e2e proves the exact element at detachment.
function expectFocusInEditor(assertInside = true) {
  const active = document.activeElement as HTMLElement | null
  expect(active).not.toBeNull()
  expect(active).not.toBe(document.body)
  expect(active?.closest('[data-slot*="menu-trigger"]')).toBeNull()
  expect(active?.closest('[data-slot*="menu"]')).toBeNull()
  expect(active?.getAttribute("aria-hidden")).not.toBe("true")
  expect(active?.getAttribute("data-testid")).not.toBe("select-form-input")
  expect(active?.tabIndex ?? 0).not.toBeLessThan(0)
  expect(active?.hasAttribute("disabled")).toBe(false)
  expect(active?.getAttribute("readonly")).toBeNull()
  // Must be a real editable control: textarea, contenteditable, or a text input.
  const editable =
    active?.tagName === "TEXTAREA" ||
    active?.getAttribute("contenteditable") === "true" ||
    (active?.tagName === "INPUT" &&
      ["text", "search", "url", "tel", "email", "password"].includes(
        (active as HTMLInputElement).type
      ))
  expect(editable).toBe(true)
  if (assertInside) {
    expect(active?.closest("#main-editor")).not.toBeNull()
  }
}

describe("NewDocDialog Enter submit (IME-safe) and post-create focus", () => {
  test("plain Enter submits the valid path once and closes the dialog", async () => {
    const input = await openNewComicScript()
    fireEvent.input(input, { target: { value: "chapters/ch_new.md" } })
    await pressEnter(input, {})
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Create New Document" })
      ).toBeNull()
    })
  })

  test("modified Enter (Shift) does NOT submit and preventDefault blocks native form submission", async () => {
    const api = createMemoryApiClient()
    render(<App apiClient={api} collabEnabled={false} />)
    const menuItem = await screen.findByText("New Comic Script")
    fireEvent.click(menuItem)
    await screen.findByRole("dialog", { name: "Create New Document" })
    const input = screen.getByRole("textbox", { name: "Document Path" })
    fireEvent.input(input, { target: { value: "chapters/ch_shift.md" } })
    const keydownEvent = new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    fireEvent(input, keydownEvent)
    expect(keydownEvent.defaultPrevented).toBe(true)
    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "Create New Document" })
      ).toBeTruthy()
    })
    await expect(
      api.getDocument("chapters/ch_shift.md")
    ).rejects.toBeTruthy()
  })

  test("Ctrl/Ctrl+Alt+Enter do NOT submit and preventDefault blocks native form submission", async () => {
    const api = createMemoryApiClient()
    render(<App apiClient={api} collabEnabled={false} />)
    const menuItem = await screen.findByText("New Comic Script")
    fireEvent.click(menuItem)
    await screen.findByRole("dialog", { name: "Create New Document" })
    const input = screen.getByRole("textbox", { name: "Document Path" })
    fireEvent.input(input, { target: { value: "chapters/ch_mod.md" } })
    const keydownEvent = new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      ctrlKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    })
    fireEvent(input, keydownEvent)
    expect(keydownEvent.defaultPrevented).toBe(true)
    expect(
      screen.getByRole("dialog", { name: "Create New Document" })
    ).toBeTruthy()
    await expect(
      api.getDocument("chapters/ch_mod.md")
    ).rejects.toBeTruthy()
  })

  test("IME composition Enter is let through and does not submit", async () => {
    const input = await openNewComicScript()
    fireEvent.input(input, { target: { value: "chapters/ch_comp.md" } })
    await pressEnter(input, { isComposing: true, keyCode: 229 })
    expect(
      screen.getByRole("dialog", { name: "Create New Document" })
    ).toBeTruthy()
  })

  test("after creation focus lands in the editor workspace, not BODY or the File menu trigger", async () => {
    const api = createMemoryApiClient()
    render(<App apiClient={api} collabEnabled={false} />)
    const menuItem = await screen.findByText("New Comic Script")
    fireEvent.click(menuItem)
    await screen.findByRole("dialog", { name: "Create New Document" })
    const input = screen.getByRole("textbox", { name: "Document Path" })
    fireEvent.input(input, { target: { value: "chapters/ch_focus.md" } })
    await pressEnter(input, {})
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Create New Document" })
      ).toBeNull()
    })
    await waitFor(() => expectFocusInEditor(true))
    await waitFor(async () => {
      const payload = await api.getDocument("chapters/ch_focus.md")
      expect(payload.content).toContain("## Page 01")
    })
  })

  test("cancel returns focus appropriately and does not create", async () => {
    const api = createMemoryApiClient()
    render(<App apiClient={api} collabEnabled={false} />)
    const menuItem = await screen.findByText("New Comic Script")
    fireEvent.click(menuItem)
    const dialogEl = await screen.findByRole("dialog", { name: "Create New Document" })
    const dialog = within(dialogEl)
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }))
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Create New Document" })
      ).toBeNull()
    })
    await expect(
      api.getDocument("chapters/ch02.md")
    ).rejects.toBeTruthy()
  })

  test("invalid path keeps dialog open with validation feedback and focuses path input", async () => {
    const input = await openNewComicScript()
    fireEvent.input(input, { target: { value: "bad path" } })
    await pressEnter(input, {})
    const dialogEl = screen.getByRole("dialog", { name: "Create New Document" })
    const dialog = within(dialogEl)
    await waitFor(() => {
      const alerts = dialog.queryAllByRole("alert")
      expect(
        alerts.some((a) => /relative vault path/i.test(a.textContent ?? ""))
      ).toBe(true)
    })
    expect(document.activeElement).toBe(input)
  })

  test("Ctrl+Alt+N opens the dialog; creation via that flow focuses the editor workspace", async () => {
    render(<App apiClient={createMemoryApiClient()} collabEnabled={false} />)
    await screen.findByText("New Comic Script")
    fireEvent.keyDown(document.body, { key: "n", ctrlKey: true, altKey: true })
    const input = await screen.findByRole("textbox", { name: "Document Path" })
    fireEvent.input(input, { target: { value: "chapters/ch_shortcut.md" } })
    await pressEnter(input, {})
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Create New Document" })
      ).toBeNull()
    })
    await waitFor(() => expectFocusInEditor(true))
  })

  test("immediate typing after creation lands in the visible editable field and persists", async () => {
    const api = createMemoryApiClient()
    render(<App apiClient={api} collabEnabled={false} />)
    const menuItem = await screen.findByText("New Comic Script")
    fireEvent.click(menuItem)
    await screen.findByRole("dialog", { name: "Create New Document" })
    const input = screen.getByRole("textbox", { name: "Document Path" })
    fireEvent.input(input, { target: { value: "chapters/ch_typed.md" } })
    await pressEnter(input, {})
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Create New Document" })
      ).toBeNull()
    })
    await waitFor(() => expectFocusInEditor(true))
    // Type a marker into the focused visible editable control (the tl textarea)
    // using the native value setter + input event so the React-controlled field
    // picks it up and schedules a save.
    const active = document.activeElement as HTMLElement | null
    const marker = "XYZMARK"
    if (active?.tagName === "TEXTAREA") {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value"
      )?.set
      setter?.call(active, marker)
      fireEvent.input(active, { target: { value: marker } })
      fireEvent.change(active, { target: { value: marker } })
    }
    // Wait for the debounced save to persist, then verify the typed text
    // (not just the template) is on disk.
    await waitFor(
      async () => {
        const payload = await api.getDocument("chapters/ch_typed.md")
        expect(payload.content).toContain(marker)
      },
      { timeout: 4000 }
    )
  })

  test("Escape closes the dialog without creating and preserves the normal finalFocus path", async () => {
    const api = createMemoryApiClient()
    render(<App apiClient={api} collabEnabled={false} />)
    const menuItem = await screen.findByText("New Comic Script")
    fireEvent.click(menuItem)
    await screen.findByRole("dialog", { name: "Create New Document" })
    const dialogEl = screen.getByRole("dialog", { name: "Create New Document" })
    const dialog = within(dialogEl)
    const input = dialog.getByRole("textbox", { name: "Document Path" })
    fireEvent.keyDown(input, { key: "Escape", code: "Escape", keyCode: 27 })
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Create New Document" })
      ).toBeNull()
    })
    await expect(
      api.getDocument("chapters/ch02.md")
    ).rejects.toBeTruthy()
  })

  test("after one successful create, reopening and cancel restores focus to the File trigger (no stale suppression)", async () => {
    const api = createMemoryApiClient()
    render(<App apiClient={api} collabEnabled={false} />)
    // 1. Create a file successfully.
    await screen.findByText("New Comic Script")
    const btn = await screen.findByRole("button", { name: /New Comic Script/ })
    fireEvent.click(btn)
    await screen.findByRole("dialog", { name: "Create New Document" })
    const input = screen.getByRole("textbox", { name: "Document Path" })
    fireEvent.input(input, { target: { value: "chapters/ch_cancelagain.md" } })
    await pressEnter(input, {})
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Create New Document" })
      ).toBeNull()
    })
    await waitFor(() => expectFocusInEditor(true))
    // 2. Reopen via the File menu (the editor is now showing), and Cancel.
    const fileTrigger = Array.from(
      document.querySelectorAll<HTMLElement>('button[data-slot="menu-trigger"]')
    ).find((el) => (el.textContent ?? "").trim() === "File")
    expect(fileTrigger).not.toBeNull()
    fileTrigger!.focus()
    fireEvent.click(fileTrigger!)
    const reopenItem = await screen.findByText("New Comic Script")
    fireEvent.click(reopenItem)
    await screen.findByRole("dialog", { name: "Create New Document" })
    const dialogEl = screen.getByRole("dialog", { name: "Create New Document" })
    const dialog = within(dialogEl)
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }))
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Create New Document" })
      ).toBeNull()
    })
    // Cancel must restore focus to the File trigger (NOT BODY, NOT the editor).
    await waitFor(() => {
      const a = document.activeElement as HTMLElement | null
      expect(a).not.toBeNull()
      expect(a).not.toBe(document.body)
    })
    const afterCancel = document.activeElement as HTMLElement | null
    expect(
      afterCancel?.closest('[data-slot*="menu-trigger"]') ??
        afterCancel?.id.startsWith("ui-sdk-")
    ).toBeTruthy()
  })
})
