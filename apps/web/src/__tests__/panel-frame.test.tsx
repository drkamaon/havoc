import { act, fireEvent, render, screen } from "@testing-library/react"
import * as React from "react"
import { afterEach, expect, test, vi } from "vitest"
import { PanelFrame } from "../components/PanelFrame"

afterEach(() => {
  vi.restoreAllMocks()
})

function Frame({
  onClose,
  floating = true,
}: {
  onClose: () => void
  floating?: boolean
}) {
  return (
    <PanelFrame
      panelId="explorer"
      side="left"
      pinned={false}
      floating={floating}
      onClose={onClose}
      onTogglePin={() => {}}
      onMove={() => {}}
    >
      <div>panel body</div>
    </PanelFrame>
  )
}

function listenerCount(
  spy: { mock: { calls: Array<unknown[]> } },
  type: string
): number {
  return spy.mock.calls.filter((call) => call[0] === type).length
}

test("PanelFrame attaches document listeners once while floating across parent re-renders", () => {
  const add = vi.spyOn(document, "addEventListener")
  const remove = vi.spyOn(document, "removeEventListener")
  const first = vi.fn()
  const second = vi.fn()

  const { rerender, unmount } = render(<Frame onClose={first} />)
  // 20 edits with fresh callback identities — listeners must NOT churn.
  for (let i = 0; i < 20; i++) {
    const fresh = i === 19 ? second : () => first()
    rerender(<Frame onClose={fresh} />)
  }

  expect(listenerCount(add, "pointerdown")).toBe(1)
  expect(listenerCount(add, "focusin")).toBe(1)
  expect(listenerCount(add, "keydown")).toBe(1)
  expect(listenerCount(remove, "pointerdown")).toBe(0)
  expect(listenerCount(remove, "focusin")).toBe(0)
  expect(listenerCount(remove, "keydown")).toBe(0)

  // Latest callback is invoked (via onCloseRef), never a stale one.
  act(() => {
    fireEvent.keyDown(document, { key: "Escape" })
  })
  expect(first).not.toHaveBeenCalled()
  expect(second).toHaveBeenCalledTimes(1)

  unmount()
  expect(listenerCount(remove, "pointerdown")).toBe(1)
  expect(listenerCount(remove, "focusin")).toBe(1)
  expect(listenerCount(remove, "keydown")).toBe(1)
})

test("PanelFrame ignores clicks inside the frame, toggles, and dialogs, and closes on outside pointerdown", () => {
  const onClose = vi.fn()
  const { container } = render(<Frame onClose={onClose} />)

  // Inside the frame itself → ignored.
  fireEvent.pointerDown(screen.getByText("panel body"))
  expect(onClose).not.toHaveBeenCalled()

  // Clicking a panel toggle → ignored.
  const toggle = document.createElement("button")
  toggle.setAttribute("data-panel-toggle", "explorer")
  document.body.appendChild(toggle)
  fireEvent.pointerDown(toggle)
  expect(onClose).not.toHaveBeenCalled()

  // Outside, unrelated element → closes.
  const outside = document.createElement("div")
  document.body.appendChild(outside)
  fireEvent.pointerDown(outside)
  expect(onClose).toHaveBeenCalledTimes(1)

  // Dialog content is excluded even though it is an "outside" target.
  const dialog = document.createElement("div")
  dialog.setAttribute("data-slot", "dialog-content")
  document.body.appendChild(dialog)
  fireEvent.pointerDown(dialog)
  expect(onClose).toHaveBeenCalledTimes(1)

  // Make sure the panel subtree is mounted (sanity).
  expect(container.textContent).toContain("panel body")
  toggle.remove()
  outside.remove()
  dialog.remove()
})

test("PanelFrame Escape restores focus to #main-editor when focus was inside the panel", () => {
  const main = document.createElement("div")
  main.id = "main-editor"
  main.tabIndex = -1
  document.body.appendChild(main)

  const onClose = vi.fn()
  render(<Frame onClose={onClose} />)
  const pin = screen.getByLabelText("Pin Panel")
  act(() => {
    pin.focus()
  })
  expect(main.contains(document.activeElement)).toBe(false)

  act(() => {
    fireEvent.keyDown(document, { key: "Escape" })
  })
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(document.activeElement).toBe(main)
  main.remove()
})

test("PanelFrame does not attach listeners when docked", () => {
  const add = vi.spyOn(document, "addEventListener")
  render(<Frame onClose={() => {}} floating={false} />)
  expect(listenerCount(add, "pointerdown")).toBe(0)
  expect(listenerCount(add, "focusin")).toBe(0)
  expect(listenerCount(add, "keydown")).toBe(0)
})

test("PanelFrame closes on outside focusin without stealing focus, and ignores focusin inside frame, toggle, or dialog", () => {
  const onClose = vi.fn()
  render(<Frame onClose={onClose} />)

  const pin = screen.getByLabelText("Pin Panel")
  act(() => {
    pin.focus()
  })
  expect(onClose).not.toHaveBeenCalled()

  const toggle = document.createElement("button")
  toggle.setAttribute("data-panel-toggle", "explorer")
  document.body.appendChild(toggle)
  act(() => {
    toggle.focus()
  })
  expect(onClose).not.toHaveBeenCalled()

  const dialog = document.createElement("div")
  dialog.setAttribute("data-slot", "dialog-content")
  const dialogBtn = document.createElement("button")
  dialog.appendChild(dialogBtn)
  document.body.appendChild(dialog)
  act(() => {
    dialogBtn.focus()
  })
  expect(onClose).not.toHaveBeenCalled()

  const outside = document.createElement("button")
  document.body.appendChild(outside)
  act(() => {
    outside.focus()
  })
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(document.activeElement).toBe(outside)

  toggle.remove()
  dialog.remove()
  outside.remove()
})

test("PanelFrame Escape ignores closed/hidden select-content overlays and respects open ones", () => {
  const onClose = vi.fn()
  render(<Frame onClose={onClose} />)

  const closedSelect = document.createElement("div")
  closedSelect.setAttribute("data-slot", "select-content")
  closedSelect.setAttribute("data-closed", "")
  document.body.appendChild(closedSelect)

  const hiddenSelect = document.createElement("div")
  hiddenSelect.setAttribute("data-slot", "select-content")
  hiddenSelect.setAttribute("hidden", "")
  document.body.appendChild(hiddenSelect)

  act(() => {
    fireEvent.keyDown(document, { key: "Escape" })
  })
  expect(onClose).toHaveBeenCalledTimes(1)

  const openSelect = document.createElement("div")
  openSelect.setAttribute("data-slot", "select-content")
  openSelect.setAttribute("data-open", "")
  document.body.appendChild(openSelect)

  act(() => {
    fireEvent.keyDown(document, { key: "Escape" })
  })
  expect(onClose).toHaveBeenCalledTimes(1)

  closedSelect.remove()
  hiddenSelect.remove()
  openSelect.remove()
})

// Keep React referenced for JSX transform parity in some runners.
void React
