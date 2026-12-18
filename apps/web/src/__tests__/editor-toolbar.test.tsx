import { act, fireEvent, render, screen } from "@testing-library/react"
import * as React from "react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { EditorToolbar } from "../components/EditorToolbar"
import { EMPTY_RICH_FORMAT } from "../editor/richTypes"

interface MatchMediaController {
  setMatches: (next: boolean) => void
}

function stubMatchMedia(initialMatches: boolean): MatchMediaController {
  let currentMatches = initialMatches
  const listeners = new Set<() => void>()

  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      get matches() {
        return query === "(max-width: 899.98px)" ? currentMatches : false
      },
      media: query,
      onchange: null,
      addEventListener: (_event: string, listener: () => void) => {
        listeners.add(listener)
      },
      removeEventListener: (_event: string, listener: () => void) => {
        listeners.delete(listener)
      },
      addListener: (listener: () => void) => {
        listeners.add(listener)
      },
      removeListener: (listener: () => void) => {
        listeners.delete(listener)
      },
      dispatchEvent: vi.fn(),
    }))
  )

  return {
    setMatches(next: boolean) {
      currentMatches = next
      for (const listener of listeners) {
        listener()
      }
    },
  }
}

function makeToolbarProps(
  overrides: Partial<React.ComponentProps<typeof EditorToolbar>> = {}
): React.ComponentProps<typeof EditorToolbar> {
  return {
    mode: "split",
    onModeChange: vi.fn(),
    hasDoc: true,
    vaultOpen: false,
    proofOpen: false,
    wordWrap: false,
    onToggleWordWrap: vi.fn(),
    onAction: vi.fn(),
    splitPages: [
      { value: "0", label: "Page 01" },
      { value: "1", label: "Page 02" },
    ],
    splitPageIndex: 0,
    onSplitPageIndexChange: vi.fn(),
    splitZoom: 100,
    onSplitZoomChange: vi.fn(),
    hasActiveBlock: true,
    activeBlockType: "bubble",
    activeBlockSkip: false,
    prefixItems: [],
    onSetBlockType: vi.fn(),
    onToggleBlockSkip: vi.fn(),
    onApplyPrefix: vi.fn(),
    richFormat: EMPTY_RICH_FORMAT,
    onRichFormat: vi.fn(),
    onRichBlockType: vi.fn(),
    onRichInsert: vi.fn(),
    ...overrides,
  }
}

function getToolbarButtons(container: HTMLElement): HTMLButtonElement[] {
  const toolbar = container.querySelector<HTMLElement>('[role="toolbar"]')
  if (!toolbar) return []
  return Array.from(toolbar.querySelectorAll<HTMLButtonElement>("button"))
}

function getTabStopButtons(container: HTMLElement): HTMLButtonElement[] {
  return getToolbarButtons(container).filter(
    (btn) => btn.getAttribute("tabindex") === "0"
  )
}

function buttonLabel(el: Element | null): string | null {
  if (!el) return null
  return el.getAttribute("aria-label") || el.textContent?.trim() || null
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("EditorToolbar responsive mounting and keyboard roving focus", () => {
  test("narrow viewport mounts only mode toggles and overflow group, with Split at tabindex=0 and arrow keys visiting only visible controls", () => {
    stubMatchMedia(true)
    const { container, rerender } = render(
      <EditorToolbar {...makeToolbarProps({ mode: "split" })} />
    )

    for (const mode of ["split", "rich", "markdown"] as const) {
      rerender(<EditorToolbar {...makeToolbarProps({ mode })} />)
      expect(container.querySelector(".havoc-tb-wide")).toBeNull()
      expect(container.querySelector(".havoc-tb-overflow")).toBeTruthy()
      expect(screen.queryByLabelText("Open File")).toBeNull()

      const buttons = getToolbarButtons(container)
      expect(buttons.map(buttonLabel)).toEqual([
        "Split",
        "Rich",
        "Code",
        "Toggle Vault Drawer",
        "Toggle Proof Drawer",
        "Overflow Actions",
      ])
    }

    const tabStops = getTabStopButtons(container)
    expect(tabStops).toHaveLength(1)
    expect(buttonLabel(tabStops[0])).toBe("Split")

    const splitBtn = screen.getByRole("button", { name: "Split" })
    act(() => {
      splitBtn.focus()
    })
    expect(document.activeElement).toBe(splitBtn)

    const visited: Array<string | null> = [buttonLabel(document.activeElement)]
    for (let i = 0; i < 5; i++) {
      act(() => {
        fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" })
      })
      visited.push(buttonLabel(document.activeElement))
    }

    expect(visited).toEqual([
      "Split",
      "Rich",
      "Code",
      "Toggle Vault Drawer",
      "Toggle Proof Drawer",
      "Overflow Actions",
    ])

    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" })
    })
    expect(buttonLabel(document.activeElement)).toBe("Split")

    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" })
    })
    expect(buttonLabel(document.activeElement)).toBe("Overflow Actions")
  })

  test("wide viewport mounts wide groups with Open File at tabindex=0 and omits overflow group", () => {
    stubMatchMedia(false)
    const { container } = render(<EditorToolbar {...makeToolbarProps()} />)

    expect(container.querySelectorAll(".havoc-tb-wide").length).toBeGreaterThan(0)
    expect(container.querySelector(".havoc-tb-overflow")).toBeNull()
    expect(screen.queryByLabelText("Overflow Actions")).toBeNull()

    const openFile = screen.getByLabelText("Open File")
    expect(openFile.getAttribute("tabindex")).toBe("0")

    const tabStops = getTabStopButtons(container)
    expect(tabStops).toHaveLength(1)
    expect(tabStops[0]).toBe(openFile)
  })

  test("dynamic resize crossing 900px recovers roving tabindex=0 and preserves focus when focus was inside the toolbar", () => {
    const mm = stubMatchMedia(false)
    const { container } = render(<EditorToolbar {...makeToolbarProps()} />)

    const openFile = screen.getByLabelText("Open File")
    expect(openFile.getAttribute("tabindex")).toBe("0")
    act(() => {
      openFile.focus()
    })
    expect(document.activeElement).toBe(openFile)

    // Wide -> Narrow while focused on an unmounting wide button:
    // roving stop and keyboard focus recover cleanly onto Split.
    act(() => {
      mm.setMatches(true)
    })
    expect(container.querySelector(".havoc-tb-wide")).toBeNull()
    expect(container.querySelector(".havoc-tb-overflow")).toBeTruthy()
    const narrowStops = getTabStopButtons(container)
    expect(narrowStops).toHaveLength(1)
    expect(buttonLabel(narrowStops[0])).toBe("Split")
    expect(document.activeElement).toBe(narrowStops[0])

    // Move focus to Overflow Actions before widening past 900px.
    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: "End" })
    })
    expect(buttonLabel(document.activeElement)).toBe("Overflow Actions")
    expect(buttonLabel(getTabStopButtons(container)[0])).toBe("Overflow Actions")

    // Narrow -> Wide while focused on an unmounting overflow button:
    // roving stop and keyboard focus recover cleanly onto Open File.
    act(() => {
      mm.setMatches(false)
    })
    expect(container.querySelector(".havoc-tb-overflow")).toBeNull()
    expect(container.querySelectorAll(".havoc-tb-wide").length).toBeGreaterThan(0)
    const wideStops = getTabStopButtons(container)
    expect(wideStops).toHaveLength(1)
    expect(buttonLabel(wideStops[0])).toBe("Open File")
    expect(document.activeElement).toBe(wideStops[0])
  })

  test("dynamic resize crossing 900px updates roving tabindex=0 without stealing focus from outside controls", () => {
    const mm = stubMatchMedia(false)
    const { container } = render(
      <>
        <EditorToolbar {...makeToolbarProps()} />
        <button type="button">Outside Control</button>
      </>
    )

    const outside = screen.getByRole("button", { name: "Outside Control" })
    const openFile = screen.getByLabelText("Open File")

    // Focus toolbar first, then move focus outside.
    act(() => {
      openFile.focus()
      outside.focus()
    })
    expect(document.activeElement).toBe(outside)

    act(() => {
      mm.setMatches(true)
    })
    expect(document.activeElement).toBe(outside)
    expect(getTabStopButtons(container)).toHaveLength(1)
    expect(buttonLabel(getTabStopButtons(container)[0])).toBe("Split")

    act(() => {
      mm.setMatches(false)
    })
    expect(document.activeElement).toBe(outside)
    expect(getTabStopButtons(container)).toHaveLength(1)
    expect(buttonLabel(getTabStopButtons(container)[0])).toBe("Open File")
  })
})
