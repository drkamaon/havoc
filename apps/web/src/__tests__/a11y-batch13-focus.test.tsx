import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import * as React from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { App } from "../App"
import { createMemoryApiClient } from "../lib/api"
import {
  clearPendingPanelFocusHandoff,
  clearSuppressedFloatingFocus,
} from "../lib/panelFocus"

const SAMPLE_CHAPTER = `---
chapter: ch01
src: ja
tgt: vi
status: draft
tags:
  - comic-tl
---

## Page 01

### p01_001 \`bubble\`
> テスト

[n]Xin chào
`

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  })
}

describe("Issue #3 (5ac1325d): Preserve keyboard focus on panel pin, rail moves, and Ctrl+B/Ctrl+J shortcuts", () => {
  beforeEach(() => {
    window.localStorage.clear()
    clearPendingPanelFocusHandoff()
    clearSuppressedFloatingFocus()
    setViewportWidth(1280)
  })

  afterEach(() => {
    clearPendingPanelFocusHandoff()
    clearSuppressedFloatingFocus()
    setViewportWidth(1280)
    vi.restoreAllMocks()
  })

  test("1. Pinning a floating panel via keyboard moves focus to Unpin Panel inside docked PanelFrame (never body) and preserves unpin handoff", async () => {
    const api = createMemoryApiClient({
      docs: { "chapters/ch01.md": SAMPLE_CHAPTER },
    })

    render(<App apiClient={api} collabEnabled={false} />)

    const explorerToggle = screen.getByLabelText("Panel: Explorer")
    act(() => {
      explorerToggle.focus()
      fireEvent.click(explorerToggle)
    })

    const floatingFrame = screen.getByLabelText("Explorer Panel")
    expect(floatingFrame.getAttribute("data-mode")).toBe("floating")
    expect(floatingFrame.contains(document.activeElement)).toBe(true)

    const pinButton = screen.getByLabelText("Pin Panel")
    expect(pinButton.getAttribute("data-panel-action")).toBe("pin")

    act(() => {
      pinButton.focus()
      fireEvent.click(pinButton)
    })

    const dockedFrame = screen.getByLabelText("Explorer Panel")
    expect(dockedFrame.getAttribute("data-mode")).toBe("docked")
    const unpinButton = screen.getByLabelText("Unpin Panel")
    expect(unpinButton.getAttribute("data-panel-action")).toBe("pin")
    expect(document.activeElement).toBe(unpinButton)
    expect(document.activeElement).not.toBe(document.body)

    // Unpinning back to floating also keeps focus on the pin toggle (never body).
    act(() => {
      fireEvent.click(unpinButton)
    })

    const refloatedFrame = screen.getByLabelText("Explorer Panel")
    expect(refloatedFrame.getAttribute("data-mode")).toBe("floating")
    const repinButton = screen.getByLabelText("Pin Panel")
    expect(document.activeElement).toBe(repinButton)
    expect(document.activeElement).not.toBe(document.body)

    // Preserved opener is still restored when closing via Escape.
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" })
    })
    expect(screen.queryByLabelText("Explorer Panel")).toBeNull()
    expect(document.activeElement).toBe(explorerToggle)
  })

  test("2. Moving a pinned or floating panel across rails moves focus to the opposite-rail Move button (never body)", () => {
    const api = createMemoryApiClient({
      docs: { "chapters/ch01.md": SAMPLE_CHAPTER },
    })

    render(<App apiClient={api} collabEnabled={false} />)

    // Open Explorer floating on the left rail and move it to the right rail.
    const explorerToggle = screen.getByLabelText("Panel: Explorer")
    act(() => {
      explorerToggle.focus()
      fireEvent.click(explorerToggle)
    })

    const moveRightFloating = screen.getByLabelText(
      "Move Explorer to Right Rail"
    )
    expect(moveRightFloating.getAttribute("data-panel-action")).toBe("move")
    act(() => {
      moveRightFloating.focus()
      fireEvent.click(moveRightFloating)
    })

    const moveLeftFloating = screen.getByLabelText("Move Explorer to Left Rail")
    expect(document.activeElement).toBe(moveLeftFloating)
    expect(document.activeElement).not.toBe(document.body)

    // Pin Explorer on the right rail, then move the pinned panel back to the left rail.
    const pinButton = screen.getByLabelText("Pin Panel")
    act(() => {
      pinButton.focus()
      fireEvent.click(pinButton)
    })
    expect(
      screen.getByLabelText("Explorer Panel").getAttribute("data-mode")
    ).toBe("docked")

    const moveLeftDocked = screen.getByLabelText("Move Explorer to Left Rail")
    act(() => {
      moveLeftDocked.focus()
      fireEvent.click(moveLeftDocked)
    })

    const remountedFrame = screen.getByLabelText("Explorer Panel")
    expect(remountedFrame.getAttribute("data-mode")).toBe("docked")
    const moveRightDocked = screen.getByLabelText("Move Explorer to Right Rail")
    expect(remountedFrame.contains(moveRightDocked)).toBe(true)
    expect(document.activeElement).toBe(moveRightDocked)
    expect(document.activeElement).not.toBe(document.body)
  })

  test("3. Closing a focused panel via Ctrl+B / Ctrl+J restores focus to opener, [data-panel-toggle], or #main-editor (never body)", () => {
    const api = createMemoryApiClient({
      docs: { "chapters/ch01.md": SAMPLE_CHAPTER },
    })

    render(<App apiClient={api} collabEnabled={false} />)

    // A. Floating Explorer opened from its rail toggle -> Ctrl+B closes & restores opener.
    const explorerToggle = screen.getByLabelText("Panel: Explorer")
    act(() => {
      explorerToggle.focus()
      fireEvent.click(explorerToggle)
    })
    const explorerFrame = screen.getByLabelText("Explorer Panel")
    expect(explorerFrame.contains(document.activeElement)).toBe(true)

    act(() => {
      fireEvent.keyDown(document.activeElement ?? document, {
        key: "b",
        ctrlKey: true,
      })
    })
    expect(screen.queryByLabelText("Explorer Panel")).toBeNull()
    expect(document.activeElement).toBe(explorerToggle)
    expect(document.activeElement).not.toBe(document.body)

    // B. Docked Proof Validator -> focus inside panel -> Ctrl+J closes & restores toggle.
    const validatorToggle = screen.getByLabelText("Panel: Proof Validator")
    act(() => {
      validatorToggle.focus()
      fireEvent.click(validatorToggle)
    })
    const pinValidator = screen.getByLabelText("Pin Panel")
    act(() => {
      pinValidator.focus()
      fireEvent.click(pinValidator)
    })
    const unpinValidator = screen.getByLabelText("Unpin Panel")
    expect(document.activeElement).toBe(unpinValidator)

    act(() => {
      fireEvent.keyDown(unpinValidator, {
        key: "j",
        ctrlKey: true,
      })
    })
    expect(screen.queryByLabelText("Proof Validator Panel")).toBeNull()
    expect(document.activeElement).toBe(validatorToggle)
    expect(document.activeElement).not.toBe(document.body)

    // C. When matching [data-panel-toggle] elements are hidden (narrow layout), Ctrl+B falls back to #main-editor.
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
    const emptyRects = Object.assign([], {
      item: () => null,
    }) as unknown as DOMRectList
    const visibleRects = Object.assign([mockRect], {
      item: (i: number) => (i === 0 ? mockRect : null),
    }) as unknown as DOMRectList

    vi.spyOn(document.body, "getClientRects").mockReturnValue(visibleRects)
    for (const toggle of document.querySelectorAll<HTMLElement>(
      '[data-panel-toggle="explorer"]'
    )) {
      vi.spyOn(toggle, "getClientRects").mockReturnValue(emptyRects)
    }

    const mainEditor = document.getElementById("main-editor")
    expect(mainEditor).toBeTruthy()
    act(() => {
      mainEditor!.focus()
      fireEvent.keyDown(mainEditor!, { key: "b", ctrlKey: true })
    })
    const openedExplorer = screen.getByLabelText("Explorer Panel")
    const moveBtn = screen.getByLabelText("Move Explorer to Right Rail")
    vi.spyOn(moveBtn, "getClientRects").mockReturnValue(visibleRects)
    act(() => {
      moveBtn.focus()
    })
    expect(openedExplorer.contains(document.activeElement)).toBe(true)

    act(() => {
      fireEvent.keyDown(moveBtn, { key: "b", ctrlKey: true })
    })
    expect(screen.queryByLabelText("Explorer Panel")).toBeNull()
    expect(document.activeElement).toBe(mainEditor)
    expect(document.activeElement).not.toBe(document.body)
  })

  test("4. Toggling a docked panel via Ctrl+B / Ctrl+J while #main-editor is focused keeps focus in #main-editor", async () => {
    const api = createMemoryApiClient({
      docs: { "chapters/ch01.md": SAMPLE_CHAPTER },
    })

    render(<App apiClient={api} collabEnabled={false} />)

    // Open and pin Explorer, and load ch01.md so an editor textarea exists inside #main-editor.
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    const tlInput = await screen.findByLabelText<HTMLTextAreaElement>(
      "TL for p01_001"
    )

    // Pin Explorer on the left rail and Proof Validator on the right rail.
    const pinExplorer = screen.getByLabelText("Pin Panel")
    act(() => {
      pinExplorer.focus()
      fireEvent.click(pinExplorer)
    })
    expect(
      screen.getByLabelText("Explorer Panel").getAttribute("data-mode")
    ).toBe("docked")

    fireEvent.click(screen.getByLabelText("Panel: Proof Validator"))
    const validatorFrame = screen.getByLabelText("Proof Validator Panel")
    const pinValidator = validatorFrame.querySelector<HTMLElement>(
      '[data-panel-action="pin"]'
    )!
    act(() => {
      pinValidator.focus()
      fireEvent.click(pinValidator)
    })
    expect(
      screen.getByLabelText("Proof Validator Panel").getAttribute("data-mode")
    ).toBe("docked")

    // Focus the editor textarea inside #main-editor.
    const mainEditor = document.getElementById("main-editor")!
    expect(mainEditor.contains(tlInput)).toBe(true)
    act(() => {
      tlInput.focus()
    })
    expect(document.activeElement).toBe(tlInput)

    // Ctrl+B closes docked Explorer without stealing focus from #main-editor.
    act(() => {
      fireEvent.keyDown(tlInput, { key: "b", ctrlKey: true })
    })
    expect(screen.queryByLabelText("Explorer Panel")).toBeNull()
    expect(document.activeElement).toBe(tlInput)

    // Ctrl+B re-opens docked Explorer without stealing focus from #main-editor.
    act(() => {
      fireEvent.keyDown(tlInput, { key: "b", ctrlKey: true })
    })
    expect(
      screen.getByLabelText("Explorer Panel").getAttribute("data-mode")
    ).toBe("docked")
    expect(document.activeElement).toBe(tlInput)

    // Ctrl+J closes & re-opens docked Proof Validator without stealing focus from #main-editor.
    act(() => {
      fireEvent.keyDown(tlInput, { key: "j", ctrlKey: true })
    })
    expect(screen.queryByLabelText("Proof Validator Panel")).toBeNull()
    expect(document.activeElement).toBe(tlInput)

    act(() => {
      fireEvent.keyDown(tlInput, { key: "j", ctrlKey: true })
    })
    expect(
      screen.getByLabelText("Proof Validator Panel").getAttribute("data-mode")
    ).toBe("docked")
    expect(document.activeElement).toBe(tlInput)
  })

  test("5. Full-App viewport resize (wide -> narrow) with #main-editor focused transitions docked panel to floating without stealing focus", async () => {
    const api = createMemoryApiClient({
      docs: { "chapters/ch01.md": SAMPLE_CHAPTER },
    })

    render(<App apiClient={api} collabEnabled={false} />)

    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    const tlInput = await screen.findByLabelText<HTMLTextAreaElement>(
      "TL for p01_001"
    )

    const pinExplorer = screen.getByLabelText("Pin Panel")
    act(() => {
      pinExplorer.focus()
      fireEvent.click(pinExplorer)
    })
    expect(
      screen.getByLabelText("Explorer Panel").getAttribute("data-mode")
    ).toBe("docked")

    act(() => {
      tlInput.focus()
    })
    expect(document.activeElement).toBe(tlInput)

    // Shrink viewport from 1280px (wide) -> 720px (narrow).
    act(() => {
      setViewportWidth(720)
      window.dispatchEvent(new Event("resize"))
    })

    await waitFor(() => {
      expect(
        screen.getByLabelText("Explorer Panel").getAttribute("data-mode")
      ).toBe("floating")
    })
    expect(document.activeElement).toBe(tlInput)
  })
})

void React
