import { act, fireEvent, render, screen } from "@testing-library/react"
import * as React from "react"
import { afterEach, expect, test, vi } from "vitest"
import { PanelFrame } from "../components/PanelFrame"
import {
  clearPendingPanelFocusHandoff,
  clearSuppressedFloatingFocus,
  consumePendingPanelFocusHandoff,
  setPendingPanelFocusHandoff,
} from "../lib/panelFocus"

afterEach(() => {
  clearPendingPanelFocusHandoff()
  clearSuppressedFloatingFocus()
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

test("1c4aa048: opening floating PanelFrame moves focus inside with preventScroll and Escape/Close restore opener", () => {
  const opener = document.createElement("button")
  opener.textContent = "Open Vault"
  opener.setAttribute("data-panel-toggle", "explorer")
  document.body.appendChild(opener)
  opener.focus()

  const focusSpy = vi.spyOn(HTMLElement.prototype, "focus")
  const onClose = vi.fn()
  const { rerender } = render(<Frame onClose={onClose} floating={true} />)

  const section = document.querySelector<HTMLElement>('[data-panel-frame="explorer"]')
  expect(section?.getAttribute("tabindex")).toBe("-1")
  expect(section?.getAttribute("aria-label")).toBe("Explorer Panel")
  expect(section?.contains(document.activeElement)).toBe(true)
  expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true })
  expect(onClose).not.toHaveBeenCalled()

  // Moving focus to another control inside the floating panel must not dismiss it.
  const pin = screen.getByLabelText("Pin Panel")
  act(() => {
    pin.focus()
  })
  expect(document.activeElement).toBe(pin)
  expect(onClose).not.toHaveBeenCalled()

  // Escape restores focus to the captured opener.
  act(() => {
    fireEvent.keyDown(document, { key: "Escape" })
  })
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(document.activeElement).toBe(opener)

  // Clicking Close Panel button while focused inside also restores opener.
  const closeBtn = screen.getByLabelText("Close Panel")
  act(() => {
    closeBtn.focus()
    fireEvent.click(closeBtn)
  })
  expect(onClose).toHaveBeenCalledTimes(2)
  expect(document.activeElement).toBe(opener)

  // Unrelated re-render does not steal focus back into the panel.
  rerender(<Frame onClose={vi.fn()} floating={true} />)
  expect(document.activeElement).toBe(opener)

  opener.remove()
})

test("1c4aa048: transitioning a docked PanelFrame to floating on resize does not steal focus", () => {
  const editor = document.createElement("textarea")
  editor.id = "main-editor"
  document.body.appendChild(editor)
  editor.focus()

  const { rerender } = render(<Frame onClose={vi.fn()} floating={false} />)
  expect(document.activeElement).toBe(editor)

  rerender(<Frame onClose={vi.fn()} floating={true} />)
  expect(document.activeElement).toBe(editor)

  editor.remove()
})

test("1c4aa048: switching panelId while floating captures new opener and moves focus inside without stealing internal focus", () => {
  const firstOpener = document.createElement("button")
  firstOpener.setAttribute("data-panel-toggle", "explorer")
  document.body.appendChild(firstOpener)

  const secondOpener = document.createElement("button")
  secondOpener.setAttribute("data-panel-toggle", "search")
  document.body.appendChild(secondOpener)

  firstOpener.focus()
  const onClose = vi.fn()
  const { rerender } = render(
    <PanelFrame
      panelId="explorer"
      side="left"
      pinned={false}
      floating={true}
      onClose={onClose}
      onTogglePin={() => {}}
      onMove={() => {}}
    >
      <div>explorer body</div>
    </PanelFrame>
  )

  const section = document.querySelector<HTMLElement>("[data-panel-frame]")
  expect(section?.contains(document.activeElement)).toBe(true)

  // Clicking/focusing another rail toggle and switching panelId captures the new opener.
  act(() => {
    secondOpener.focus()
  })
  rerender(
    <PanelFrame
      panelId="search"
      side="left"
      pinned={false}
      floating={true}
      onClose={onClose}
      onTogglePin={() => {}}
      onMove={() => {}}
    >
      <div>search body</div>
    </PanelFrame>
  )
  expect(section?.contains(document.activeElement)).toBe(true)

  act(() => {
    fireEvent.keyDown(document, { key: "Escape" })
  })
  expect(document.activeElement).toBe(secondOpener)

  firstOpener.remove()
  secondOpener.remove()
})

test("cf309456: narrow-viewport close restores toolbar opener (never unrelated Flags toggle), falls back to visible matching toggle, then #main-editor", () => {
  const mockRect = {
    x: 0,
    y: 0,
    width: 24,
    height: 24,
    top: 0,
    left: 0,
    right: 24,
    bottom: 24,
    toJSON: () => ({}),
  } as DOMRect
  const emptyRects = Object.assign([], { item: () => null }) as unknown as DOMRectList
  const visibleRects = Object.assign([mockRect], {
    item: (i: number) => (i === 0 ? mockRect : null),
  }) as unknown as DOMRectList

  // Simulate real browser layout engine where body has a layout box.
  vi.spyOn(document.body, "getClientRects").mockReturnValue(visibleRects)

  const main = document.createElement("div")
  main.id = "main-editor"
  main.tabIndex = -1
  document.body.appendChild(main)

  // Unrelated TitleBar Flags button (visible, validator) — must NEVER steal focus when closing explorer.
  const flagsBtn = document.createElement("button")
  flagsBtn.setAttribute("data-panel-toggle", "validator")
  vi.spyOn(flagsBtn, "getClientRects").mockReturnValue(visibleRects)
  document.body.appendChild(flagsBtn)

  // Hidden rail toggle for explorer (display: none on <900px, zero client rects).
  const hiddenRailBtn = document.createElement("button")
  hiddenRailBtn.setAttribute("data-panel-toggle", "explorer")
  vi.spyOn(hiddenRailBtn, "getClientRects").mockReturnValue(emptyRects)
  document.body.appendChild(hiddenRailBtn)

  // Visible narrow EditorToolbar opener for explorer.
  const toolbarExplorerBtn = document.createElement("button")
  toolbarExplorerBtn.setAttribute("data-panel-toggle", "explorer")
  vi.spyOn(toolbarExplorerBtn, "getClientRects").mockReturnValue(visibleRects)
  document.body.appendChild(toolbarExplorerBtn)

  // 1. Opening from toolbarExplorerBtn -> Escape restores toolbarExplorerBtn.
  toolbarExplorerBtn.focus()
  const onClose = vi.fn()
  const { unmount } = render(<Frame onClose={onClose} floating={true} />)
  const section = document.querySelector<HTMLElement>('[data-panel-frame="explorer"]')
  expect(section?.contains(document.activeElement)).toBe(true)

  act(() => {
    fireEvent.keyDown(document, { key: "Escape" })
  })
  expect(document.activeElement).toBe(toolbarExplorerBtn)
  expect(document.activeElement).not.toBe(flagsBtn)
  unmount()

  // 2. If opener hides/unmounts before close, fall back to another visible [data-panel-toggle="explorer"].
  const ephemeralOpener = document.createElement("button")
  vi.spyOn(ephemeralOpener, "getClientRects").mockReturnValue(visibleRects)
  document.body.appendChild(ephemeralOpener)
  ephemeralOpener.focus()

  const second = render(<Frame onClose={vi.fn()} floating={true} />)
  ephemeralOpener.remove()
  act(() => {
    fireEvent.keyDown(document, { key: "Escape" })
  })
  expect(document.activeElement).toBe(toolbarExplorerBtn)
  second.unmount()

  // 3. When no visible [data-panel-toggle="explorer"] exists (even though validator Flags is visible), fall back to #main-editor.
  vi.spyOn(toolbarExplorerBtn, "getClientRects").mockReturnValue(emptyRects)
  const third = render(<Frame onClose={vi.fn()} floating={true} />)
  const closeBtn = screen.getByLabelText("Close Panel")
  act(() => {
    closeBtn.focus()
    fireEvent.click(closeBtn)
  })
  expect(document.activeElement).toBe(main)
  expect(document.activeElement).not.toBe(flagsBtn)
  third.unmount()

  main.remove()
  flagsBtn.remove()
  hiddenRailBtn.remove()
  toolbarExplorerBtn.remove()
})

test("5ac1325d: PanelFrame exposes data-panel-action attributes and hands off focus across pin and rail-move remounts", () => {
  const opener = document.createElement("button")
  opener.setAttribute("data-panel-toggle", "explorer")
  document.body.appendChild(opener)
  opener.focus()

  function Harness() {
    const [pinned, setPinned] = React.useState(false)
    const [side, setSide] = React.useState<"left" | "right">("left")
    const [open, setOpen] = React.useState(true)
    if (!open) return null
    const frame = (
      <PanelFrame
        key={`${side}-${pinned ? "docked" : "floating"}`}
        panelId="explorer"
        side={side}
        pinned={pinned}
        floating={!pinned}
        onClose={() => setOpen(false)}
        onTogglePin={setPinned}
        onMove={() => setSide((s) => (s === "left" ? "right" : "left"))}
      >
        <div>panel body</div>
      </PanelFrame>
    )
    return pinned ? <div data-dock={side}>{frame}</div> : <div data-float={side}>{frame}</div>
  }

  const focusSpy = vi.spyOn(HTMLElement.prototype, "focus")
  render(<Harness />)

  const pinBtn = screen.getByLabelText("Pin Panel")
  expect(pinBtn.getAttribute("data-panel-action")).toBe("pin")
  const moveBtn = screen.getByLabelText("Move Explorer to Right Rail")
  expect(moveBtn.getAttribute("data-panel-action")).toBe("move")

  // Pinning remounts floating -> docked and hands off focus to Unpin Panel with preventScroll.
  act(() => {
    pinBtn.focus()
    fireEvent.click(pinBtn)
  })
  const unpinBtn = screen.getByLabelText("Unpin Panel")
  expect(document.activeElement).toBe(unpinBtn)
  expect(focusSpy).toHaveBeenLastCalledWith({ preventScroll: true })

  // Moving remounts left -> right and hands off focus to opposite-rail Move button.
  const dockedMoveBtn = screen.getByLabelText("Move Explorer to Right Rail")
  act(() => {
    dockedMoveBtn.focus()
    fireEvent.click(dockedMoveBtn)
  })
  const oppositeMoveBtn = screen.getByLabelText("Move Explorer to Left Rail")
  expect(document.activeElement).toBe(oppositeMoveBtn)
  expect(focusSpy).toHaveBeenLastCalledWith({ preventScroll: true })

  // Opener survived both pin and move remounts and is restored on Close.
  const closeBtn = screen.getByLabelText("Close Panel")
  act(() => {
    closeBtn.focus()
    fireEvent.click(closeBtn)
  })
  expect(document.activeElement).toBe(opener)

  opener.remove()
})

test("5ac1325d: pending panel focus handoff consumes once, ignores mismatches, and auto-expires if unused", () => {
  vi.useFakeTimers()
  try {
    setPendingPanelFocusHandoff({
      panelId: "explorer",
      action: "pin",
      opener: null,
    })
    expect(consumePendingPanelFocusHandoff("validator")).toBeNull()
    expect(consumePendingPanelFocusHandoff("explorer")).toEqual({
      panelId: "explorer",
      action: "pin",
      opener: null,
    })
    expect(consumePendingPanelFocusHandoff("explorer")).toBeNull()

    // Unused handoff expires on next macrotask so stale handoffs never linger.
    setPendingPanelFocusHandoff({
      panelId: "explorer",
      action: "move",
      opener: null,
    })
    vi.runAllTimers()
    expect(consumePendingPanelFocusHandoff("explorer")).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

// Keep React referenced for JSX transform parity in some runners.
void React
