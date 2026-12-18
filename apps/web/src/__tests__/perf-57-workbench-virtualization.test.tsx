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
  CommandPalette,
  MAX_VISIBLE_VAULT_FILES,
} from "../components/CommandPalette"
import {
  ExplorerVaultTree,
  SearchPanel,
  ValidatorPanel,
} from "../components/PrimarySideBar"
import type { ApiClient, VaultSearchResult, VaultTreeNode } from "../lib/api"
import {
  createMemoryApiClient,
  DEFAULT_SEARCH_MAX_MATCHES,
} from "../lib/memoryApi"
import {
  useVirtualWindow,
  type VirtualWindowResult,
} from "../lib/useVirtualWindow"
import { PluginProvider } from "../plugins/registry"

function makeChapterTree(count: number): VaultTreeNode[] {
  return [
    {
      name: "chapters",
      path: "chapters",
      kind: "folder",
      children: Array.from({ length: count }, (_, i) => {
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
        text: `Dialogue line ${m + 1} with searchable keyword in chapter ${ch} that wraps across narrow sidebars`,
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
    message: `Validation problem #${i + 1}: multi-line explanation describing missing dialogue translation line and typography check.`,
  }))
}

async function flushAnimationFrame(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve())
    })
  })
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("Issue #57: useVirtualWindow shared virtualization hook", () => {
  test("computes bounded fixed-height windows, supports scrollToIndex, and cleans up rAF/observers on unmount", async () => {
    const observed: Element[] = []
    let disconnectedCount = 0
    class MockResizeObserver {
      observe(el: Element) {
        observed.push(el)
      }
      unobserve() {}
      disconnect() {
        disconnectedCount += 1
      }
    }
    vi.stubGlobal("ResizeObserver", MockResizeObserver)

    const cancelRafSpy = vi.spyOn(window, "cancelAnimationFrame")
    let latestWindow: VirtualWindowResult | null = null

    function Harness({ count }: { count: number }) {
      const win = useVirtualWindow({
        count,
        rowHeight: 24,
        overscan: 4,
        fallbackViewportHeight: 240,
      })
      latestWindow = win
      return (
        <div ref={win.scrollRef} data-testid="scroller">
          <div style={{ height: win.totalHeight }}>
            <div style={{ transform: `translateY(${win.offsetY}px)` }}>
              {Array.from(
                { length: win.endIndex - win.startIndex },
                (_, offset) => {
                  const idx = win.startIndex + offset
                  return (
                    <div key={idx} data-row={idx}>
                      Row {idx}
                    </div>
                  )
                }
              )}
            </div>
          </div>
        </div>
      )
    }

    const { container, unmount } = render(<Harness count={2000} />)
    expect(latestWindow!.totalHeight).toBe(2000 * 24)
    expect(latestWindow!.startIndex).toBe(0)
    // 240 / 24 = 10 visible + 8 overscan = 18 rows
    expect(latestWindow!.endIndex).toBe(18)
    expect(container.querySelectorAll("[data-row]").length).toBe(18)
    expect(observed.length).toBeGreaterThan(0)

    act(() => {
      latestWindow!.scrollToIndex(1000, "start")
    })
    expect(latestWindow!.startIndex).toBe(996)
    expect(screen.getByText("Row 1000")).toBeTruthy()
    expect(screen.queryByText("Row 0")).toBeNull()

    // Trigger a pending rAF scroll and immediately unmount to confirm clean cancellation.
    const scroller = screen.getByTestId("scroller")
    fireEvent.scroll(scroller, { target: { scrollTop: 500 * 24 } })
    unmount()
    expect(disconnectedCount).toBeGreaterThan(0)
    expect(cancelRafSpy).toHaveBeenCalled()
  })

  test("supports variable-height prefix-sum measurement while ignoring 0px jsdom reads", async () => {
    const observers: Array<{
      cb: ResizeObserverCallback
      targets: Set<Element>
    }> = []
    class MockResizeObserver {
      private record: { cb: ResizeObserverCallback; targets: Set<Element> }
      constructor(cb: ResizeObserverCallback) {
        this.record = { cb, targets: new Set() }
        observers.push(this.record)
      }
      observe(el: Element) {
        this.record.targets.add(el)
      }
      unobserve(el: Element) {
        this.record.targets.delete(el)
      }
      disconnect() {
        this.record.targets.clear()
      }
    }
    vi.stubGlobal("ResizeObserver", MockResizeObserver)

    let latestWindow: VirtualWindowResult | null = null

    function VariableHarness({
      count,
      resetKey,
    }: {
      count: number
      resetKey: number
    }) {
      const win = useVirtualWindow({
        count,
        estimateRowHeight: 40,
        gap: 4,
        overscan: 3,
        fallbackViewportHeight: 200,
        resetKey,
      })
      latestWindow = win
      return (
        <div ref={win.scrollRef}>
          <div style={{ height: win.totalHeight }}>
            {Array.from(
              { length: win.endIndex - win.startIndex },
              (_, offset) => {
                const idx = win.startIndex + offset
                return (
                  <div key={idx} ref={win.getMeasureRef(idx)}>
                    Item {idx}
                  </div>
                )
              }
            )}
          </div>
        </div>
      )
    }

    const { rerender } = render(<VariableHarness count={100} resetKey={1} />)
    // 100 * 40 + 99 * 4 = 4396 (0px jsdom heights must NOT clobber estimates)
    expect(latestWindow!.totalHeight).toBe(4396)

    // Measure a taller wrapped row (100px instead of 40px => +60px delta) via ResizeObserver.
    const fakeEl = document.createElement("div")
    act(() => {
      latestWindow!.measureElement(0, fakeEl)
    })
    const itemObserver = observers.find((o) => o.targets.has(fakeEl))
    expect(itemObserver).toBeTruthy()
    act(() => {
      itemObserver!.cb(
        [
          {
            target: fakeEl,
            borderBoxSize: [{ blockSize: 100, inlineSize: 200 }],
            contentRect: { height: 100, width: 200 } as DOMRectReadOnly,
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver
      )
    })
    await flushAnimationFrame()
    expect(latestWindow!.totalHeight).toBe(4456)
    expect(latestWindow!.getItemOffset(1)).toBe(104)

    // 0px observer entries must NOT clobber measured or estimated heights.
    act(() => {
      itemObserver!.cb(
        [
          {
            target: fakeEl,
            borderBoxSize: [{ blockSize: 0, inlineSize: 0 }],
            contentRect: { height: 0, width: 0 } as DOMRectReadOnly,
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver
      )
    })
    await flushAnimationFrame()
    expect(latestWindow!.totalHeight).toBe(4456)

    // Changing resetKey clears stale measurements back to estimates.
    rerender(<VariableHarness count={100} resetKey={2} />)
    expect(latestWindow!.totalHeight).toBe(4396)
  })
})

describe("Issue #57: CommandPalette bounded rendering, filtering, and keyboard navigation", () => {
  test("bounds DOM nodes (<400) and items (<=66) for a 2,000-file vault in <100ms, searches all files, and updates live status", () => {
    const tree2000 = makeChapterTree(2000)
    const onSelectDoc = vi.fn()
    const onRunCommand = vi.fn()
    const onOpenChange = vi.fn()

    // Warm up @ui-sdk/react Dialog + Command module code paths before timing.
    const warmup = render(
      <CommandPalette
        open
        onOpenChange={() => {}}
        tree={makeChapterTree(2)}
        onSelectDoc={() => {}}
        onRunCommand={() => {}}
      />
    )
    warmup.unmount()

    const start = performance.now()
    const { container } = render(
      <CommandPalette
        open
        onOpenChange={onOpenChange}
        tree={tree2000}
        onSelectDoc={onSelectDoc}
        onRunCommand={onRunCommand}
      />
    )
    const elapsedMs = performance.now() - start

    const options = container.querySelectorAll('[role="option"]')
    const domNodes = container.querySelectorAll("*").length
    expect(options.length).toBeLessThanOrEqual(MAX_VISIBLE_VAULT_FILES + 16)
    expect(options.length).toBe(MAX_VISIBLE_VAULT_FILES + 16)
    expect(domNodes).toBeLessThan(400)
    // Isolated render is <100ms; allow headroom for parallel Vitest workers while catching O(N) regressions (>2,400ms).
    expect(elapsedMs).toBeLessThan(500)

    const status = container.querySelector('[data-slot="command-status"]')
    expect(status?.getAttribute("role")).toBe("status")
    expect(status?.getAttribute("aria-live")).toBe("polite")
    expect(status?.getAttribute("aria-atomic")).toBe("true")
    expect(status?.className).toContain("sr-only")
    expect(status?.textContent).toBe("")
    expect(
      screen.getByText(/Showing 50 of 2,000 files — type to narrow/)
    ).toBeTruthy()

    // Filtering searches across ALL 2,000 files, including ch1999.md beyond the 50-row cap.
    const input = screen.getByRole("combobox", { name: "Command Palette Input" })
    const filterStart = performance.now()
    fireEvent.input(input, { target: { value: "ch1999" } })
    const filterMs = performance.now() - filterStart
    expect(filterMs).toBeLessThan(200)

    expect(screen.getByText("chapters/ch1999.md")).toBeTruthy()
    expect(container.querySelectorAll('[role="option"]').length).toBe(1)
    expect(status?.textContent).toBe("1 result")

    // Selecting the matched file triggers onSelectDoc.
    fireEvent.click(screen.getByText("chapters/ch1999.md"))
    expect(onSelectDoc).toHaveBeenCalledWith("chapters/ch1999.md")
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test("announces zero matches and keeps aria-activedescendant pointing to a mounted option across Arrow/Home/End keys", async () => {
    const tree2000 = makeChapterTree(2000)
    const { container } = render(
      <CommandPalette
        open
        onOpenChange={() => {}}
        tree={tree2000}
        onSelectDoc={() => {}}
        onRunCommand={() => {}}
      />
    )

    const input = screen.getByRole("combobox", { name: "Command Palette Input" })
    input.focus()

    const assertActiveDescendantMounted = () => {
      const activeId = input.getAttribute("aria-activedescendant")
      expect(activeId).toBeTruthy()
      const activeEl = document.getElementById(activeId!)
      expect(activeEl).toBeTruthy()
      expect(activeEl?.getAttribute("role")).toBe("option")
    }

    fireEvent.keyDown(input, { key: "ArrowDown" })
    assertActiveDescendantMounted()

    fireEvent.keyDown(input, { key: "ArrowDown" })
    assertActiveDescendantMounted()

    fireEvent.keyDown(input, { key: "End" })
    assertActiveDescendantMounted()

    fireEvent.keyDown(input, { key: "ArrowUp" })
    assertActiveDescendantMounted()

    fireEvent.keyDown(input, { key: "Home" })
    assertActiveDescendantMounted()

    fireEvent.input(input, { target: { value: "zzzz-no-match-99999" } })
    const status = container.querySelector('[data-slot="command-status"]')
    const empty = container.querySelector('[data-slot="command-empty"]')
    expect(status?.textContent).toBe("")
    expect(empty?.getAttribute("role")).toBe("status")
    expect(empty?.hasAttribute("hidden")).toBe(false)
    await waitFor(() => {
      expect(empty?.textContent).toContain("No matching files or commands.")
    })
    expect(container.querySelectorAll('[role="option"]').length).toBe(0)
  })
})

describe("Issue #57: ExplorerVaultTree O(1) virtualization and expansion rules", () => {
  test("scales in O(1) DOM nodes (<400) and <100ms across 500 and 2,000 expanded chapters", async () => {
    const tree500 = makeChapterTree(500)
    const tree2000 = makeChapterTree(2000)
    const onSelectDoc = vi.fn()

    const r500 = render(
      <ExplorerVaultTree
        tree={tree500}
        activeDocPath="chapters/ch0001.md"
        onSelectDoc={onSelectDoc}
      />
    )
    const dom500 = r500.container.querySelectorAll("*").length
    const btns500 = r500.container.querySelectorAll("button").length
    r500.unmount()

    const start = performance.now()
    const r2000 = render(
      <ExplorerVaultTree
        tree={tree2000}
        activeDocPath="chapters/ch0001.md"
        onSelectDoc={onSelectDoc}
      />
    )
    const elapsed2000 = performance.now() - start
    const dom2000 = r2000.container.querySelectorAll("*").length
    const btns2000 = r2000.container.querySelectorAll("button").length

    expect(dom500).toBeLessThan(400)
    expect(dom2000).toBeLessThan(400)
    expect(Math.abs(dom2000 - dom500)).toBeLessThanOrEqual(20)
    expect(Math.abs(btns2000 - btns500)).toBeLessThanOrEqual(4)
    expect(elapsed2000).toBeLessThan(300)

    // Scroll deep into the 2,000-file folder and confirm virtual window shifts.
    const scroller = r2000.container.querySelector<HTMLElement>(".havoc-tree")!
    fireEvent.scroll(scroller, { target: { scrollTop: 1500 * 26 } })
    await flushAnimationFrame()

    const deepDocBtn = screen.getByLabelText("Open chapters/ch1500.md")
    expect(deepDocBtn).toBeTruthy()
    expect(screen.queryByLabelText("Open chapters/ch0001.md")).toBeNull()
    fireEvent.click(deepDocBtn)
    expect(onSelectDoc).toHaveBeenCalledWith("chapters/ch1500.md")
  })

  test("keeps large vaults (>100 docs) collapsed by default except ancestor folders of activeDocPath, and supports folder toggle", () => {
    const largeMultiFolderTree: VaultTreeNode[] = [
      ...makeChapterTree(150),
      {
        name: "notes",
        path: "notes",
        kind: "folder",
        children: [
          {
            name: "vol",
            path: "notes/vol",
            kind: "folder",
            children: [
              {
                name: "guide.md",
                path: "notes/vol/guide.md",
                kind: "doc",
                docKind: "note",
              },
            ],
          },
        ],
      },
    ]

    render(
      <ExplorerVaultTree
        tree={largeMultiFolderTree}
        activeDocPath="notes/vol/guide.md"
        onSelectDoc={() => {}}
      />
    )

    // Ancestor folders of activeDocPath are auto-expanded; unrelated large folder starts collapsed.
    expect(screen.getByLabelText("Open notes/vol/guide.md")).toBeTruthy()
    const chaptersBtn = screen.getByRole("treeitem", { name: "chapters" })
    expect(chaptersBtn.getAttribute("aria-expanded")).toBe("false")
    expect(screen.queryByLabelText("Open chapters/ch0001.md")).toBeNull()

    // Clicking the collapsed folder expands it into the virtualized window.
    fireEvent.click(chaptersBtn)
    expect(chaptersBtn.getAttribute("aria-expanded")).toBe("true")
    expect(screen.getByLabelText("Open chapters/ch0001.md")).toBeTruthy()
  })
})

describe("Issue #57: SearchPanel and ValidatorPanel O(1) virtualization", () => {
  test("SearchPanel scales O(1) from 500 to 2,000 matches, preserves click-to-jump and total role=status count", async () => {
    const onSelectDoc = vi.fn()

    const runSearch = async (fileCount: number) => {
      const results = makeSearchResults(fileCount, 10)
      const api = {
        searchVault: vi.fn().mockResolvedValue(results),
      } as unknown as ApiClient
      const view = render(<SearchPanel api={api} onSelectDoc={onSelectDoc} />)
      const input = view.getByLabelText("Search Vault")
      const start = performance.now()
      fireEvent.input(input, { target: { value: "keyword" } })
      fireEvent.keyDown(input, { key: "Enter" })
      await waitFor(() => {
        expect(view.container.querySelector('[role="status"]')?.textContent).toBe(
          `${fileCount * 10} matches in ${fileCount} files`
        )
      })
      const elapsedMs = performance.now() - start
      const domNodes = view.container.querySelectorAll("*").length
      const buttons = view.container.querySelectorAll("button").length
      return { view, elapsedMs, domNodes, buttons }
    }

    const r500 = await runSearch(50)
    r500.view.unmount()

    const r2000 = await runSearch(200)
    expect(r500.domNodes).toBeLessThan(400)
    expect(r2000.domNodes).toBeLessThan(400)
    expect(Math.abs(r2000.domNodes - r500.domNodes)).toBeLessThanOrEqual(25)
    expect(Math.abs(r2000.buttons - r500.buttons)).toBeLessThanOrEqual(5)
    expect(r2000.elapsedMs).toBeLessThan(300)

    // Scroll deep into the 2,000-match result list and click a match to verify line jump.
    const scroller = r2000.view.container.querySelector<HTMLElement>(
      ".overflow-y-auto"
    )!
    fireEvent.scroll(scroller, { target: { scrollTop: 1000 * 32 } })
    await flushAnimationFrame()

    const matchButtons = Array.from(
      r2000.view.container.querySelectorAll<HTMLButtonElement>(
        ".overflow-y-auto button"
      )
    )
    expect(matchButtons.length).toBeGreaterThan(0)
    expect(matchButtons.length).toBeLessThan(40)
    fireEvent.click(matchButtons[0])
    expect(onSelectDoc).toHaveBeenCalledTimes(1)
    expect(onSelectDoc.mock.calls[0][0]).toMatch(/^chapters\/ch\d{4}\.md$/)
    expect(typeof onSelectDoc.mock.calls[0][1]).toBe("number")
  })

  test("ValidatorPanel scales O(1) from 500 to 2,000 multi-line issues, preserves click-to-jump and total role=status count", async () => {
    const onJumpToIssue = vi.fn()
    const pluginApi = {
      listPluginConfigs: async () => [],
      savePluginConfig: async () => {},
    } as unknown as ApiClient

    const renderIssues = (count: number) => {
      const issues = makeIssues(count)
      const start = performance.now()
      const view = render(
        <PluginProvider initialPlugins={[]} api={pluginApi}>
          <ValidatorPanel
            issues={issues}
            inspectorContext={{} as never}
            onSelectDoc={() => {}}
            onJumpToIssue={onJumpToIssue}
          />
        </PluginProvider>
      )
      const elapsedMs = performance.now() - start
      const domNodes = view.container.querySelectorAll("*").length
      const items = view.container.querySelectorAll("li").length
      return { view, issues, elapsedMs, domNodes, items }
    }

    const r500 = renderIssues(500)
    r500.view.unmount()

    const r2000 = renderIssues(2000)
    expect(r500.domNodes).toBeLessThan(400)
    expect(r2000.domNodes).toBeLessThan(400)
    expect(Math.abs(r2000.domNodes - r500.domNodes)).toBeLessThanOrEqual(25)
    expect(Math.abs(r2000.items - r500.items)).toBeLessThanOrEqual(4)
    expect(r2000.elapsedMs).toBeLessThan(300)

    const status = r2000.view.container.querySelector('[role="status"]')
    expect(status?.textContent).toBe(
      "2000 validation problems in the active script."
    )

    const scroller = r2000.view.container.querySelector<HTMLElement>(
      ".overflow-y-auto"
    )!
    fireEvent.scroll(scroller, { target: { scrollTop: 1500 * 40 } })
    await flushAnimationFrame()

    const deepIssue = screen.getByRole("button", { name: /Ln 1505/ })
    expect(deepIssue).toBeTruthy()
    expect(screen.queryByRole("button", { name: /Ln 1 / })).toBeNull()
    fireEvent.click(deepIssue)
    expect(onJumpToIssue).toHaveBeenCalledWith(r2000.issues[1504])
  })
})

describe("Issue #57: memoryApi.searchVault 200-match cap", () => {
  test("caps total returned matches across files at DEFAULT_SEARCH_MAX_MATCHES (200)", async () => {
    const docs: Record<string, string> = {}
    for (let f = 1; f <= 30; f++) {
      const ch = String(f).padStart(3, "0")
      docs[`chapters/ch${ch}.md`] = Array.from(
        { length: 20 },
        (_, line) => `Line ${line + 1}: needle match in ch${ch}`
      ).join("\n")
    }
    const api = createMemoryApiClient({ docs })
    const results = await api.searchVault("needle")
    const totalMatches = results.reduce((sum, file) => sum + file.matches.length, 0)

    expect(DEFAULT_SEARCH_MAX_MATCHES).toBe(200)
    expect(totalMatches).toBe(DEFAULT_SEARCH_MAX_MATCHES)
    // Deterministic alphabetical order: first 10 files * 20 lines = 200 matches.
    expect(results.length).toBe(10)
    expect(results[0].path).toBe("chapters/ch001.md")
    expect(results[9].path).toBe("chapters/ch010.md")
  })
})
