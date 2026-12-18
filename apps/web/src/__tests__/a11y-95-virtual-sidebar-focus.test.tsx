import type { ValidationIssue } from "@havoc/shared"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import * as React from "react"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  ExplorerVaultTree,
  OutlinePanel,
  SearchPanel,
  ValidatorPanel,
} from "../components/PrimarySideBar"
import type { OutlineSymbol } from "../components/types"
import type { ApiClient, VaultSearchResult, VaultTreeNode } from "../lib/api"
import {
  getVirtualItemAriaProps,
  useVirtualItemTabIndex,
  useVirtualWindow,
  type VirtualRovingStore,
  type VirtualWindowResult,
} from "../lib/useVirtualWindow"
import { PluginProvider } from "../plugins/registry"

async function flushAnimationFrame(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve())
    })
  })
}

function getVirtualButtons(container: HTMLElement): HTMLButtonElement[] {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>("button[data-virtual-index]")
  )
}

function assertSingleTabStop(container: HTMLElement): HTMLButtonElement {
  const buttons = getVirtualButtons(container)
  expect(buttons.length).toBeGreaterThan(0)
  const tabbable = buttons.filter((btn) => btn.tabIndex === 0)
  expect(tabbable).toHaveLength(1)
  for (const btn of buttons) {
    if (btn !== tabbable[0]) {
      expect(btn.tabIndex).toBe(-1)
    }
  }
  return tabbable[0]
}

function makeChapterTree(docCount: number): VaultTreeNode[] {
  return [
    {
      name: "chapters",
      path: "chapters",
      kind: "folder",
      children: Array.from({ length: docCount }, (_, i) => {
        const num = String(i + 1).padStart(4, "0")
        return {
          name: `ch${num}.md`,
          path: `chapters/ch${num}.md`,
          kind: "doc" as const,
          docKind: "script" as const,
        }
      }),
    },
  ]
}

function makeSearchResults(
  fileCount: number,
  matchesPerFile: number
): VaultSearchResult[] {
  return Array.from({ length: fileCount }, (_, f) => {
    const ch = String(f + 1).padStart(4, "0")
    return {
      path: `chapters/ch${ch}.md`,
      matches: Array.from({ length: matchesPerFile }, (_, m) => ({
        line: m * 5 + 1,
        text: `Match ${f * matchesPerFile + m + 1} in chapter ${ch}`,
      })),
    }
  })
}

function makeIssues(count: number): ValidationIssue[] {
  return Array.from({ length: count }, (_, i) => ({
    severity: "warning",
    line: i + 1,
    blockId: `p01_${String(i + 1).padStart(3, "0")}`,
    filePath: "chapters/ch0001.md",
    message: `Validation issue #${i + 1} for keyboard virtualization check`,
  }))
}

function makeOutline(count: number): OutlineSymbol[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `sym-${i + 1}`,
    label: `Section ${i + 1}`,
    level: 2,
    line: i + 1,
  }))
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("Issue #95: useVirtualWindow focus pinning, roving tabIndex, and hygiene", () => {
  test("pins focused row across deep scroll, keeps DOM bounded, unpins on blur, and avoids parent re-render on mounted focus moves", async () => {
    let latestWindow: VirtualWindowResult | null = null
    let containerRenderCount = 0

    const RowItem = React.memo(function RowItem({
      index,
      store,
    }: {
      index: number
      store: VirtualRovingStore
    }) {
      const tabIndex = useVirtualItemTabIndex(store, index)
      return (
        <button
          type="button"
          data-virtual-index={index}
          tabIndex={tabIndex}
        >
          Row {index + 1}
        </button>
      )
    })

    function Harness({
      count,
      resetKey = "v1",
    }: {
      count: number
      resetKey?: string
    }) {
      containerRenderCount += 1
      const win = useVirtualWindow({
        count,
        rowHeight: 24,
        overscan: 4,
        fallbackViewportHeight: 240,
        resetKey,
        enableFocusNavigation: true,
      })
      latestWindow = win

      return (
        <div>
          <button type="button" data-testid="outside-btn">
            Outside
          </button>
          <div
            ref={win.scrollRef}
            data-testid="scroller"
            style={{ height: 240, overflowY: "auto" }}
            {...win.containerProps}
          >
            <input
              type="text"
              aria-label="Filter input"
              data-testid="inline-input"
            />
            <div style={{ height: win.totalHeight, position: "relative" }}>
              {win.mountedIndices.map((idx) => (
                <div
                  key={idx}
                  data-row-wrapper={idx}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    transform: `translateY(${win.getItemOffset(idx)}px)`,
                  }}
                >
                  <RowItem index={idx} store={win.rovingStore} />
                </div>
              ))}
            </div>
          </div>
        </div>
      )
    }

    const { container } = render(<Harness count={120} />)
    const scroller = screen.getByTestId("scroller")
    const outsideBtn = screen.getByTestId("outside-btn")

    const row0 = assertSingleTabStop(container)
    expect(row0.getAttribute("data-virtual-index")).toBe("0")
    expect(getVirtualButtons(container).length).toBeLessThan(40)

    // Focus row 0 and verify moving between already-mounted rows does NOT re-render the list container
    // and triggers zero synchronous getBoundingClientRect() calls.
    act(() => {
      row0.focus()
    })
    expect(document.activeElement).toBe(row0)

    const rendersBeforeMove = containerRenderCount
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect")

    fireEvent.keyDown(row0, { key: "ArrowDown" })
    const row1 = container.querySelector<HTMLButtonElement>(
      'button[data-virtual-index="1"]'
    )!
    expect(document.activeElement).toBe(row1)
    expect(assertSingleTabStop(container)).toBe(row1)

    fireEvent.keyDown(row1, { key: "ArrowUp" })
    expect(document.activeElement).toBe(row0)
    expect(assertSingleTabStop(container)).toBe(row0)

    expect(containerRenderCount).toBe(rendersBeforeMove)
    expect(rectSpy).not.toHaveBeenCalled()
    rectSpy.mockRestore()

    // Scroll far past overscan while row 0 is focused: row 0 must stay mounted and remain document.activeElement.
    fireEvent.scroll(scroller, { target: { scrollTop: 75 * 24 } })
    await flushAnimationFrame()

    expect(latestWindow!.startIndex).toBeGreaterThan(50)
    expect(latestWindow!.pinnedIndex).toBe(0)
    expect(document.activeElement).toBe(row0)
    expect(document.activeElement).not.toBe(document.body)
    expect(getVirtualButtons(container).length).toBeLessThan(40)
    expect(
      container
        .querySelector<HTMLElement>('[data-row-wrapper="0"]')
        ?.style.transform
    ).toBe("translateY(0px)")

    // Editable targets inside the container must not be hijacked by list key navigation.
    const inlineInput = screen.getByTestId("inline-input")
    act(() => {
      inlineInput.focus()
    })
    const keyEvent = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    })
    inlineInput.dispatchEvent(keyEvent)
    expect(keyEvent.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(inlineInput)

    // Re-focus row 0 via Home, scroll far down again, then blur outside: row 0 must unpin & unmount,
    // and the visible window must immediately expose a single tabIndex={0} stop.
    fireEvent.keyDown(scroller, { key: "Home" })
    const row0Again = container.querySelector<HTMLButtonElement>(
      'button[data-virtual-index="0"]'
    )!
    expect(document.activeElement).toBe(row0Again)

    fireEvent.scroll(scroller, { target: { scrollTop: 75 * 24 } })
    await flushAnimationFrame()
    expect(latestWindow!.pinnedIndex).toBe(0)
    expect(document.activeElement).toBe(row0Again)

    act(() => {
      outsideBtn.focus()
    })
    expect(document.activeElement).toBe(outsideBtn)
    expect(latestWindow!.pinnedIndex).toBeNull()
    expect(
      container.querySelector('button[data-virtual-index="0"]')
    ).toBeNull()
    const visibleStop = assertSingleTabStop(container)
    expect(
      Number(visibleStop.getAttribute("data-virtual-index"))
    ).toBeGreaterThanOrEqual(latestWindow!.startIndex)

    // Programmatic focusIndex(95) scrolls into view and focuses an offscreen item.
    act(() => {
      latestWindow!.focusIndex(95)
    })
    const row95 = container.querySelector<HTMLButtonElement>(
      'button[data-virtual-index="95"]'
    )!
    expect(row95).toBeTruthy()
    expect(document.activeElement).toBe(row95)
    expect(assertSingleTabStop(container)).toBe(row95)
  })

  test("resetKey change, list shrink, and empty-to-repopulated transitions clamp focus state cleanly", async () => {
    let latestWindow: VirtualWindowResult | null = null

    function RowItem({
      index,
      store,
    }: {
      index: number
      store: VirtualRovingStore
    }) {
      const tabIndex = useVirtualItemTabIndex(store, index)
      return (
        <button type="button" data-virtual-index={index} tabIndex={tabIndex}>
          Item {index + 1}
        </button>
      )
    }

    function Harness({
      count,
      resetKey,
    }: {
      count: number
      resetKey: string
    }) {
      const win = useVirtualWindow({
        count,
        rowHeight: 24,
        overscan: 4,
        fallbackViewportHeight: 240,
        resetKey,
        enableFocusNavigation: true,
      })
      latestWindow = win
      return (
        <div
          ref={win.scrollRef}
          data-testid="scroller"
          style={{ height: 240, overflowY: "auto" }}
          {...win.containerProps}
        >
          <div style={{ height: win.totalHeight, position: "relative" }}>
            {win.mountedIndices.map((idx) => (
              <div
                key={idx}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: 0,
                  transform: `translateY(${win.getItemOffset(idx)}px)`,
                }}
              >
                <RowItem index={idx} store={win.rovingStore} />
              </div>
            ))}
          </div>
        </div>
      )
    }

    const { container, rerender } = render(
      <Harness count={120} resetKey="initial" />
    )

    // Jump to row 100 and scroll back to top so row 100 is pinned off-window.
    act(() => {
      latestWindow!.focusIndex(100)
    })
    expect(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    ).toBe("100")

    const scroller = screen.getByTestId("scroller")
    fireEvent.scroll(scroller, { target: { scrollTop: 0 } })
    await flushAnimationFrame()
    expect(latestWindow!.pinnedIndex).toBe(100)

    // Shrink 120 -> 50 while scrolled at top: row 100 disappears, pinnedIndex clears,
    // and the single roving Tab stop lands on a mounted row inside [startIndex, endIndex).
    rerender(<Harness count={50} resetKey="initial" />)
    expect(latestWindow!.pinnedIndex).toBeNull()
    expect(
      container.querySelector('button[data-virtual-index="100"]')
    ).toBeNull()
    const stopAfter50 = assertSingleTabStop(container)
    expect(
      Number(stopAfter50.getAttribute("data-virtual-index"))
    ).toBeLessThan(50)

    // Focus row 45, then shrink 50 -> 10: activeIndex clamps cleanly to a valid index < 10.
    act(() => {
      latestWindow!.focusIndex(45)
    })
    rerender(<Harness count={10} resetKey="initial" />)
    expect(latestWindow!.pinnedIndex).toBeNull()
    for (const btn of getVirtualButtons(container)) {
      expect(Number(btn.getAttribute("data-virtual-index"))).toBeLessThan(10)
    }
    const stopAfter10 = assertSingleTabStop(container)
    expect(Number(stopAfter10.getAttribute("data-virtual-index"))).toBeLessThan(
      10
    )

    // Change resetKey while focused on row 9: activeIndex resets cleanly to 0.
    act(() => {
      latestWindow!.focusIndex(9)
    })
    rerender(<Harness count={120} resetKey="next-doc" />)
    expect(latestWindow!.pinnedIndex).toBeNull()
    expect(latestWindow!.rovingStore.getActiveIndex()).toBe(0)
    const stopAfterReset = assertSingleTabStop(container)
    expect(stopAfterReset.getAttribute("data-virtual-index")).toBe("0")

    // Empty (count=0) -> repopulate (count=15): activeIndex transitions null -> 0 cleanly.
    rerender(<Harness count={0} resetKey="next-doc" />)
    expect(latestWindow!.rovingStore.getActiveIndex()).toBeNull()
    expect(getVirtualButtons(container)).toHaveLength(0)

    rerender(<Harness count={15} resetKey="next-doc" />)
    expect(latestWindow!.rovingStore.getActiveIndex()).toBe(0)
    const stopAfterRepopulate = assertSingleTabStop(container)
    expect(stopAfterRepopulate.getAttribute("data-virtual-index")).toBe("0")
  })

  test("pins document.activeElement across unfocused-window scroll (after window blur or without prior focusin) and unpins cleanly when focus leaves", async () => {
    let latestWindow: VirtualWindowResult | null = null

    const RowItem = React.memo(function RowItem({
      index,
      store,
    }: {
      index: number
      store: VirtualRovingStore
    }) {
      const tabIndex = useVirtualItemTabIndex(store, index)
      return (
        <button
          type="button"
          data-virtual-index={index}
          tabIndex={tabIndex}
        >
          Row {index + 1}
        </button>
      )
    })

    function Harness({ count }: { count: number }) {
      const win = useVirtualWindow({
        count,
        rowHeight: 24,
        overscan: 4,
        fallbackViewportHeight: 240,
        enableFocusNavigation: true,
      })
      latestWindow = win

      return (
        <div>
          <button type="button" data-testid="outside-btn">
            Outside
          </button>
          <div
            ref={win.scrollRef}
            data-testid="scroller"
            style={{ height: 240, overflowY: "auto" }}
            {...win.containerProps}
          >
            <div style={{ height: win.totalHeight, position: "relative" }}>
              {win.mountedIndices.map((idx) => (
                <div
                  key={idx}
                  data-row-wrapper={idx}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    transform: `translateY(${win.getItemOffset(idx)}px)`,
                  }}
                >
                  <RowItem index={idx} store={win.rovingStore} />
                </div>
              ))}
            </div>
          </div>
        </div>
      )
    }

    const { container } = render(<Harness count={120} />)
    const scroller = screen.getByTestId("scroller")
    const outsideBtn = screen.getByTestId("outside-btn")

    // Case 1: Row 0 is focused, then OS/window blur fires blur with relatedTarget: null
    // while document.activeElement remains on row 0. Scrolling far away must keep row 0
    // pinned in the DOM and preserve both document.activeElement and its tabIndex={0} stop.
    const row0 = container.querySelector<HTMLButtonElement>(
      'button[data-virtual-index="0"]'
    )!
    act(() => {
      row0.focus()
    })
    expect(document.activeElement).toBe(row0)

    fireEvent.blur(row0, { relatedTarget: null })
    expect(document.activeElement).toBe(row0)

    fireEvent.scroll(scroller, { target: { scrollTop: 75 * 24 } })
    await flushAnimationFrame()

    expect(latestWindow!.startIndex).toBeGreaterThan(50)
    expect(latestWindow!.pinnedIndex).toBe(0)
    expect(row0.isConnected).toBe(true)
    expect(document.activeElement).toBe(row0)
    expect(assertSingleTabStop(container)).toBe(row0)

    // Once focus actually moves outside to another element, row 0 unpins and unmounts cleanly
    // and the roving tabIndex={0} stop shifts onto a visible mounted row.
    act(() => {
      outsideBtn.focus()
    })
    expect(document.activeElement).toBe(outsideBtn)
    expect(latestWindow!.pinnedIndex).toBeNull()
    expect(
      container.querySelector('button[data-virtual-index="0"]')
    ).toBeNull()
    const visibleAfterOutside = assertSingleTabStop(container)
    expect(
      Number(visibleAfterOutside.getAttribute("data-virtual-index"))
    ).toBeGreaterThanOrEqual(latestWindow!.startIndex)

    // Case 2: Scroll back to top, focus row 0, simulate window blur, scroll away,
    // then drop focus to document.body via native blur(): row 0 must unpin cleanly.
    fireEvent.scroll(scroller, { target: { scrollTop: 0 } })
    await flushAnimationFrame()
    const row0Second = container.querySelector<HTMLButtonElement>(
      'button[data-virtual-index="0"]'
    )!
    act(() => {
      row0Second.focus()
    })
    fireEvent.blur(row0Second, { relatedTarget: null })
    fireEvent.scroll(scroller, { target: { scrollTop: 75 * 24 } })
    await flushAnimationFrame()
    expect(latestWindow!.pinnedIndex).toBe(0)
    expect(document.activeElement).toBe(row0Second)
    expect(assertSingleTabStop(container)).toBe(row0Second)

    act(() => {
      row0Second.blur()
    })
    expect(document.activeElement).toBe(document.body)
    expect(latestWindow!.pinnedIndex).toBeNull()
    expect(
      container.querySelector('button[data-virtual-index="0"]')
    ).toBeNull()
    const visibleAfterBodyBlur = assertSingleTabStop(container)
    expect(
      Number(visibleAfterBodyBlur.getAttribute("data-virtual-index"))
    ).toBeGreaterThanOrEqual(latestWindow!.startIndex)

    // Case 3: document.activeElement sits on row 2 without any prior focusin
    // (simulating programmatic .focus() while the browser window is unfocused).
    // Scrolling far away must still pin row 2 and align the roving tabIndex={0} stop to it,
    // and moving activeElement back to document.body on window focus must unpin cleanly.
    fireEvent.scroll(scroller, { target: { scrollTop: 0 } })
    await flushAnimationFrame()
    const row2 = container.querySelector<HTMLButtonElement>(
      'button[data-virtual-index="2"]'
    )!
    const activeElSpy = vi
      .spyOn(document, "activeElement", "get")
      .mockReturnValue(row2)

    fireEvent.scroll(scroller, { target: { scrollTop: 75 * 24 } })
    await flushAnimationFrame()

    expect(latestWindow!.startIndex).toBeGreaterThan(50)
    expect(latestWindow!.pinnedIndex).toBe(2)
    expect(row2.isConnected).toBe(true)
    expect(document.activeElement).toBe(row2)
    expect(assertSingleTabStop(container)).toBe(row2)

    activeElSpy.mockRestore()
    act(() => {
      window.dispatchEvent(new Event("focus"))
    })
    expect(latestWindow!.pinnedIndex).toBeNull()
    expect(
      container.querySelector('button[data-virtual-index="2"]')
    ).toBeNull()
    const visibleAfterWindowFocus = assertSingleTabStop(container)
    expect(
      Number(visibleAfterWindowFocus.getAttribute("data-virtual-index"))
    ).toBeGreaterThanOrEqual(latestWindow!.startIndex)
  })

  test("getVirtualItemAriaProps returns 1-based aria-posinset and total aria-setsize", () => {
    expect(getVirtualItemAriaProps(0, 120)).toEqual({
      "aria-setsize": 120,
      "aria-posinset": 1,
    })
    expect(getVirtualItemAriaProps(119, 120)).toEqual({
      "aria-setsize": 120,
      "aria-posinset": 120,
    })
  })
})

describe("Issue #95: virtualized sidebar panels keyboard navigation, focus pinning, and ARIA setsize/posinset", () => {
  test("ExplorerVaultTree keeps single Tab stop, pins focused row 0 across scroll, and navigates 1..120 via keyboard", async () => {
    // 1 folder ("chapters") + 119 docs = 120 flattened visible rows.
    const tree = makeChapterTree(119)
    const { container } = render(
      <ExplorerVaultTree
        tree={tree}
        activeDocPath="chapters/ch0001.md"
        onSelectDoc={vi.fn()}
      />
    )

    const scroller = container.querySelector<HTMLElement>(".havoc-tree")!
    const firstBtn = assertSingleTabStop(container)
    expect(firstBtn.getAttribute("data-virtual-index")).toBe("0")
    expect(getVirtualButtons(container).length).toBeLessThan(40)

    // Focus row 0 and scroll deep past overscan: row 0 must stay activeElement and mounted rows bounded.
    act(() => {
      firstBtn.focus()
    })
    expect(document.activeElement).toBe(firstBtn)

    fireEvent.scroll(scroller, { target: { scrollTop: 80 * 24 } })
    await flushAnimationFrame()
    expect(document.activeElement).toBe(firstBtn)
    expect(getVirtualButtons(container).length).toBeLessThan(40)

    // ArrowDown from pinned row 0 moves cleanly to row 1 (ch0001.md).
    fireEvent.keyDown(firstBtn, { key: "ArrowDown" })
    expect(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    ).toBe("1")
    expect(assertSingleTabStop(container)).toBe(document.activeElement)

    // PageDown advances by a page.
    fireEvent.keyDown(document.activeElement as HTMLElement, {
      key: "PageDown",
    })
    const afterPageDown = Number(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    )
    expect(afterPageDown).toBeGreaterThan(5)
    expect(assertSingleTabStop(container)).toBe(document.activeElement)

    // PageUp moves back toward the start.
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "PageUp" })
    const afterPageUp = Number(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    )
    expect(afterPageUp).toBeLessThan(afterPageDown)

    // End jumps to item 120 (index 119 -> ch0119.md).
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "End" })
    const lastBtn = document.activeElement as HTMLElement
    expect(lastBtn.getAttribute("data-virtual-index")).toBe("119")
    expect(lastBtn.getAttribute("aria-label")).toBe("Open chapters/ch0119.md")
    expect(assertSingleTabStop(container)).toBe(lastBtn)

    // ArrowUp moves to item 119 (index 118 -> ch0118.md).
    fireEvent.keyDown(lastBtn, { key: "ArrowUp" })
    expect(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    ).toBe("118")

    // Home returns to item 1 (index 0 -> chapters folder).
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Home" })
    expect(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    ).toBe("0")
    expect(assertSingleTabStop(container)).toBe(document.activeElement)
  })

  test("SearchPanel exposes single Tab stop, skips non-interactive file headers, pins focus across scroll, and navigates 1..120 matches", async () => {
    // 24 files x 5 matches = 120 matches + 24 file header rows = 144 flat rows.
    // Flat indices: 0 is file header 1; 1..5 are matches 1..5; 6 is file header 2; ...; 143 is match 120.
    const results = makeSearchResults(24, 5)
    const api = {
      searchVault: vi.fn().mockResolvedValue(results),
    } as unknown as ApiClient

    const { container } = render(
      <SearchPanel api={api} onSelectDoc={vi.fn()} />
    )

    const input = screen.getByLabelText("Search Vault")
    fireEvent.input(input, { target: { value: "Match" } })
    fireEvent.keyDown(input, { key: "Enter" })

    await waitFor(() => {
      expect(container.querySelector('[role="status"]')?.textContent).toBe(
        "120 matches in 24 files"
      )
    })

    const scroller = container.querySelector<HTMLElement>(".overflow-y-auto")!
    // Index 0 is a non-interactive file header, so the initial single Tab stop must be index 1 (first match).
    const firstMatchBtn = assertSingleTabStop(container)
    expect(firstMatchBtn.getAttribute("data-virtual-index")).toBe("1")
    expect(getVirtualButtons(container).length).toBeLessThan(40)

    // Focus first match and scroll deep: focus stays pinned on match 1.
    act(() => {
      firstMatchBtn.focus()
    })
    fireEvent.scroll(scroller, { target: { scrollTop: 90 * 32 } })
    await flushAnimationFrame()
    expect(document.activeElement).toBe(firstMatchBtn)
    expect(getVirtualButtons(container).length).toBeLessThan(40)

    // Step across the first file boundary (indices 1 -> 2 -> 3 -> 4 -> 5 -> 7, skipping file header at index 6).
    fireEvent.keyDown(firstMatchBtn, { key: "ArrowDown" })
    expect(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    ).toBe("2")
    for (const expectedIdx of ["3", "4", "5", "7"]) {
      fireEvent.keyDown(document.activeElement as HTMLElement, {
        key: "ArrowDown",
      })
      expect(
        (document.activeElement as HTMLElement)?.getAttribute(
          "data-virtual-index"
        )
      ).toBe(expectedIdx)
    }
    expect(assertSingleTabStop(container)).toBe(document.activeElement)

    // ArrowUp from index 7 skips header at index 6 and lands back on index 5.
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowUp" })
    expect(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    ).toBe("5")

    // PageDown and PageUp never land on a file header (multiples of 6).
    fireEvent.keyDown(document.activeElement as HTMLElement, {
      key: "PageDown",
    })
    const pageDownIdx = Number(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    )
    expect(pageDownIdx).toBeGreaterThan(5)
    expect(pageDownIdx % 6).not.toBe(0)

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "PageUp" })
    const pageUpIdx = Number(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    )
    expect(pageUpIdx).toBeLessThan(pageDownIdx)
    expect(pageUpIdx % 6).not.toBe(0)

    // End jumps to the 120th match (index 143).
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "End" })
    expect(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    ).toBe("143")
    expect(document.activeElement?.textContent).toContain("Match 120")
    expect(assertSingleTabStop(container)).toBe(document.activeElement)

    // Home returns to match 1 (index 1, skipping header 0).
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Home" })
    expect(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    ).toBe("1")
    expect(document.activeElement?.textContent).toContain("Match 1 ")
    expect(assertSingleTabStop(container)).toBe(document.activeElement)
  })

  test("ValidatorPanel sets aria-setsize=120 and 1-based aria-posinset on mounted/pinned/scrolled items and navigates 1..120", async () => {
    const issues = makeIssues(120)
    const pluginApi = {
      listPluginConfigs: async () => [],
      savePluginConfig: async () => {},
    } as unknown as ApiClient
    const { container } = render(
      <PluginProvider initialPlugins={[]} api={pluginApi}>
        <ValidatorPanel
          issues={issues}
          inspectorContext={{} as never}
          onSelectDoc={vi.fn()}
        />
      </PluginProvider>
    )

    const scroller = container.querySelector<HTMLElement>(".overflow-y-auto")!
    const firstBtn = assertSingleTabStop(container)
    expect(firstBtn.getAttribute("data-virtual-index")).toBe("0")

    const initialListItems = Array.from(container.querySelectorAll("ul > li"))
    expect(initialListItems.length).toBeGreaterThan(0)
    expect(initialListItems.length).toBeLessThan(40)
    for (const li of initialListItems) {
      const btn = li.querySelector<HTMLButtonElement>(
        "button[data-virtual-index]"
      )!
      const idx = Number(btn.getAttribute("data-virtual-index"))
      expect(li.getAttribute("aria-setsize")).toBe("120")
      expect(li.getAttribute("aria-posinset")).toBe(String(idx + 1))
    }

    // Focus issue #1 and scroll deep past overscan: issue #1 stays focused & pinned with posinset="1",
    // while scrolled-in items report aria-setsize="120" and their true 1-based aria-posinset.
    act(() => {
      firstBtn.focus()
    })
    fireEvent.scroll(scroller, { target: { scrollTop: 80 * 52 } })
    await flushAnimationFrame()

    expect(document.activeElement).toBe(firstBtn)
    const scrolledListItems = Array.from(container.querySelectorAll("ul > li"))
    expect(scrolledListItems.length).toBeLessThan(40)

    const pinnedLi = firstBtn.closest("li")!
    expect(pinnedLi.getAttribute("aria-setsize")).toBe("120")
    expect(pinnedLi.getAttribute("aria-posinset")).toBe("1")

    const posinsets = scrolledListItems.map((li) => {
      expect(li.getAttribute("aria-setsize")).toBe("120")
      const btn = li.querySelector<HTMLButtonElement>(
        "button[data-virtual-index]"
      )!
      const idx = Number(btn.getAttribute("data-virtual-index"))
      expect(li.getAttribute("aria-posinset")).toBe(String(idx + 1))
      return idx + 1
    })
    expect(posinsets[0]).toBe(1)
    expect(Math.max(...posinsets)).toBeGreaterThan(60)

    // Keyboard navigation reaches 1..120.
    fireEvent.keyDown(firstBtn, { key: "ArrowDown" })
    expect(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    ).toBe("1")
    expect(
      (document.activeElement as HTMLElement)
        ?.closest("li")
        ?.getAttribute("aria-posinset")
    ).toBe("2")

    fireEvent.keyDown(document.activeElement as HTMLElement, {
      key: "PageDown",
    })
    const afterPageDown = Number(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    )
    expect(afterPageDown).toBeGreaterThan(2)

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "PageUp" })
    const afterPageUp = Number(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    )
    expect(afterPageUp).toBeLessThan(afterPageDown)

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "End" })
    const lastBtn = document.activeElement as HTMLElement
    expect(lastBtn.getAttribute("data-virtual-index")).toBe("119")
    expect(lastBtn.closest("li")?.getAttribute("aria-setsize")).toBe("120")
    expect(lastBtn.closest("li")?.getAttribute("aria-posinset")).toBe("120")
    expect(assertSingleTabStop(container)).toBe(lastBtn)

    fireEvent.keyDown(lastBtn, { key: "ArrowUp" })
    expect(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    ).toBe("118")

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Home" })
    expect(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    ).toBe("0")
    expect(
      (document.activeElement as HTMLElement)
        ?.closest("li")
        ?.getAttribute("aria-posinset")
    ).toBe("1")
    expect(assertSingleTabStop(container)).toBe(document.activeElement)
  })

  test("OutlinePanel keeps single Tab stop, pins focused row 0 across scroll, and navigates 1..120 via keyboard", async () => {
    const outline = makeOutline(120)
    const { container } = render(
      <OutlinePanel
        outline={outline}
        activeBlockId={null}
        onJumpToOutline={vi.fn()}
      />
    )

    const scroller = container.querySelector<HTMLElement>(".havoc-tree")!
    const firstBtn = assertSingleTabStop(container)
    expect(firstBtn.getAttribute("data-virtual-index")).toBe("0")
    expect(getVirtualButtons(container).length).toBeLessThan(40)

    // Focus row 0 and scroll deep past overscan: row 0 stays activeElement and DOM stays bounded.
    act(() => {
      firstBtn.focus()
    })
    fireEvent.scroll(scroller, { target: { scrollTop: 80 * 24 } })
    await flushAnimationFrame()
    expect(document.activeElement).toBe(firstBtn)
    expect(getVirtualButtons(container).length).toBeLessThan(40)

    // ArrowDown, PageDown, PageUp, End, ArrowUp, Home traverse 1..120 cleanly.
    fireEvent.keyDown(firstBtn, { key: "ArrowDown" })
    expect(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    ).toBe("1")
    expect(document.activeElement?.textContent).toContain("Section 2")

    fireEvent.keyDown(document.activeElement as HTMLElement, {
      key: "PageDown",
    })
    const afterPageDown = Number(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    )
    expect(afterPageDown).toBeGreaterThan(5)

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "PageUp" })
    const afterPageUp = Number(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    )
    expect(afterPageUp).toBeLessThan(afterPageDown)

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "End" })
    const lastBtn = document.activeElement as HTMLElement
    expect(lastBtn.getAttribute("data-virtual-index")).toBe("119")
    expect(lastBtn.textContent).toContain("Section 120")
    expect(assertSingleTabStop(container)).toBe(lastBtn)

    fireEvent.keyDown(lastBtn, { key: "ArrowUp" })
    expect(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    ).toBe("118")
    expect(document.activeElement?.textContent).toContain("Section 119")

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Home" })
    expect(
      (document.activeElement as HTMLElement)?.getAttribute("data-virtual-index")
    ).toBe("0")
    expect(document.activeElement?.textContent).toContain("Section 1")
    expect(assertSingleTabStop(container)).toBe(document.activeElement)
  })
})
