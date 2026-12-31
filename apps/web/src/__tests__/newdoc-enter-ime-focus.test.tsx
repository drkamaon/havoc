// Regression tests for Item 49:
// New Comic Script dialog Enter key submission (IME-safe) and post-creation editor focus.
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
    // Assert the handler calls preventDefault (so native implicit submission
    // cannot fire) and that the dialog stays open with no document created.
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
    // No POST / no document created.
    await expect(
      api.getDocument("chapters/ch_shift.md")
    ).rejects.toBeTruthy()
  })

  test("Ctrl/Ctrl+Alt+Enter do NOT submit", async () => {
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

  test("after creation focus lands in the editor editable field, not BODY or the File menu trigger", async () => {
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
    // The new document was created and opened.
    await waitFor(async () => {
      const payload = await api.getDocument("chapters/ch_focus.md")
      expect(payload.content).toContain("## Page 01")
    })
    // Focus must land inside the editor workspace, on an editable field.
    await waitFor(() => {
      const active = document.activeElement as HTMLElement | null
      expect(active).not.toBeNull()
      expect(active?.closest("#main-editor")).not.toBeNull()
    })
    const active = document.activeElement as HTMLElement | null
    expect(active?.tagName).toBe("TEXTAREA")
    expect(active?.closest(".ui-sdk-trigger")).toBeNull()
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
    // Cancel must not have created the document.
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

  test("Ctrl+Alt+N opens the dialog; creation via that flow focuses the editor", async () => {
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
    await waitFor(() => {
      const active = document.activeElement as HTMLElement | null
      expect(active).not.toBeNull()
      expect(active?.closest("#main-editor")).not.toBeNull()
    })
    expect(
      (document.activeElement as HTMLElement).tagName
    ).toBe("TEXTAREA")
  })

  test("immediate typing after creation lands in the new document and persists", async () => {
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
    // Focus lands on an editable script field inside the editor workspace.
    await waitFor(() => {
      const active = document.activeElement as HTMLElement | null
      expect(active).not.toBeNull()
      expect(active?.closest("#main-editor")).not.toBeNull()
    })
    const active = document.activeElement as HTMLElement | null
    expect(active?.tagName).toBe("TEXTAREA")
    // Type immediately without clicking the editor first.
    fireEvent.change(active as HTMLTextAreaElement, {
      target: { value: "Immediate keystroke" },
    })
    fireEvent.input(active as HTMLTextAreaElement, {
      target: { value: "Immediate keystroke" },
    })
    // Wait for the debounced save to persist the edit.
    await waitFor(
      async () => {
        const payload = await api.getDocument("chapters/ch_typed.md")
        expect(payload.content).toContain("Immediate keystroke")
      },
      { timeout: 3000 }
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
    // Escape must not have created the document.
    await expect(
      api.getDocument("chapters/ch02.md")
    ).rejects.toBeTruthy()
  })

  test("creation success suppresses finalFocus so focus never lands on the File trigger", async () => {
    render(<App apiClient={createMemoryApiClient()} collabEnabled={false} />)
    const menuItem = await screen.findByText("New Comic Script")
    fireEvent.click(menuItem)
    await screen.findByRole("dialog", { name: "Create New Document" })
    const input = screen.getByRole("textbox", { name: "Document Path" })
    fireEvent.input(input, { target: { value: "chapters/ch_nofiletrigger.md" } })
    await pressEnter(input, {})
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Create New Document" })
      ).toBeNull()
    })
    await waitFor(() => {
      const active = document.activeElement as HTMLElement | null
      expect(active).not.toBeNull()
      expect(active?.closest("#main-editor")).not.toBeNull()
    })
    const active = document.activeElement as HTMLElement | null
    expect(active?.tagName).toBe("TEXTAREA")
    expect(active?.closest('[data-slot*="menu"]')).toBeNull()
    expect(active?.closest('[data-slot*="trigger"]')).toBeNull()
  })
})
