import type { ValidationIssue } from "@havoc/shared"
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react"
import * as React from "react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { SearchPanel, ValidatorPanel } from "../components/PrimarySideBar"
import { SplitScriptEditor } from "../components/SplitScriptEditor"
import type { ApiClient, VaultSearchResult } from "../lib/api"
import {
  useVirtualWindow,
  type VirtualWindowResult,
} from "../lib/useVirtualWindow"
import { PluginProvider } from "../plugins/registry"

interface ManualRafController {
  pendingCount: () => number
  scheduleCalls: () => number
  cancelCalls: () => number
  flushNextFrame: () => void
  resetCounts: () => void
}

function installManualRaf(): ManualRafController {
  let nextId = 1
  const queue = new Map<number, FrameRequestCallback>()
  let scheduleCount = 0
  let cancelCount = 0

  vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation(
    (cb: FrameRequestCallback) => {
      scheduleCount += 1
      const id = nextId++
      queue.set(id, cb)
      return id
    }
  )

  vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(
    (id: number) => {
      cancelCount += 1
      queue.delete(id)
    }
  )

  return {
    pendingCount: () => queue.size,
    scheduleCalls: () => scheduleCount,
    cancelCalls: () => cancelCount,
    flushNextFrame() {
      const entries = Array.from(queue.entries())
      queue.clear()
      act(() => {
        for (const [, cb] of entries) {
          cb(performance.now())
        }
      })
    },
    resetCounts() {
      scheduleCount = 0
      cancelCount = 0
    },
  }
}

interface TrackedResizeObserverRecord {
  cb: ResizeObserverCallback
  targets: Set<Element>
  observeCalls: Element[]
  unobserveCalls: Element[]
  disconnected: boolean
}

function installMockResizeObserver() {
  const records: TrackedResizeObserverRecord[] = []

  class MockResizeObserver {
    private record: TrackedResizeObserverRecord

    constructor(cb: ResizeObserverCallback) {
      this.record = {
        cb,
        targets: new Set(),
        observeCalls: [],
        unobserveCalls: [],
        disconnected: false,
      }
      records.push(this.record)
    }

    observe(el: Element) {
      this.record.targets.add(el)
      this.record.observeCalls.push(el)
    }

    unobserve(el: Element) {
      this.record.targets.delete(el)
      this.record.unobserveCalls.push(el)
    }

    disconnect() {
      this.record.targets.clear()
      this.record.disconnected = true
    }
  }

  vi.stubGlobal("ResizeObserver", MockResizeObserver)

  return {
    records,
    trigger(entries: Array<{ target: Element; height: number }>) {
      const byObserver = new Map<
        TrackedResizeObserverRecord,
        ResizeObserverEntry[]
      >()
      for (const item of entries) {
        for (const rec of records) {
          if (rec.targets.has(item.target)) {
            let list = byObserver.get(rec)
            if (!list) {
              list = []
              byObserver.set(rec, list)
            }
            list.push({
              target: item.target,
              borderBoxSize: [{ blockSize: item.height, inlineSize: 300 }],
              contentRect: {
                height: item.height,
                width: 300,
              } as DOMRectReadOnly,
            } as unknown as ResizeObserverEntry)
          }
        }
      }
      act(() => {
        for (const [rec, observerEntries] of byObserver) {
          rec.cb(observerEntries, {} as ResizeObserver)
        }
      })
    },
  }
}

function makeLargePageMarkdown(blockCount: number, chapter = "ch01"): string {
  const lines: string[] = [
    "---",
    `chapter: ${chapter}`,
    "src: ja",
    "tgt: vi",
    "status: draft",
    "---",
    "",
    "## Page 01",
    "![[page01.png]]",
    "",
  ]
  for (let i = 1; i <= blockCount; i++) {
    const id = `p01_${String(i).padStart(4, "0")}`
    lines.push(
      `### ${id} \`bubble\``,
      `> 原文 ${id}`,
      "",
      `Dòng ${id}`,
      ""
    )
  }
  return lines.join("\n")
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
        line: m * 3 + 1,
        text: `Match line ${m + 1} in ${ch}`,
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
    message: `Validation problem #${i + 1}`,
  }))
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("Issue #75: Remove sync reflows and ref churn in virtualized item refs", () => {
  test("useVirtualWindow performs 0 sync getBoundingClientRect calls on commit when ResizeObserver is available and batches observer height updates via rAF", () => {
    const ro = installMockResizeObserver()
    const raf = installManualRaf()
    const itemRectCalls: Element[] = []
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (!this.hasAttribute("data-rem-probe")) {
          itemRectCalls.push(this)
        }
        return origGetRect.call(this)
      }
    )
    let latestWindow: VirtualWindowResult | null = null
    let renderCount = 0

    function Harness({ count, resetKey }: { count: number; resetKey: number }) {
      renderCount += 1
      const win = useVirtualWindow({
        count,
        estimateRowHeight: 40,
        gap: 4,
        overscan: 2,
        fallbackViewportHeight: 160,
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
                  <div
                    key={idx}
                    data-virtual-row={idx}
                    ref={win.getMeasureRef(idx)}
                  >
                    Row {idx}
                  </div>
                )
              }
            )}
          </div>
        </div>
      )
    }

    const { container, rerender } = render(
      <Harness count={50} resetKey={1} />
    )

    // Zero synchronous layout reads on virtualized elements during commit when ResizeObserver exists.
    expect(itemRectCalls).toHaveLength(0)
    expect(latestWindow!.totalHeight).toBe(50 * 40 + 49 * 4)

    const row0 = container.querySelector<HTMLElement>('[data-virtual-row="0"]')!
    const row1 = container.querySelector<HTMLElement>('[data-virtual-row="1"]')!
    expect(row0).toBeTruthy()
    expect(row1).toBeTruthy()

    // Multiple ResizeObserver notifications within a single frame coalesce into 1 rAF & 1 commit.
    renderCount = 0
    raf.resetCounts()
    ro.trigger([{ target: row0, height: 48 }])
    ro.trigger([{ target: row1, height: 52 }])

    // Batched: no synchronous re-render before animation frame flushes.
    expect(renderCount).toBe(0)
    expect(raf.scheduleCalls()).toBe(1)
    expect(raf.pendingCount()).toBe(1)
    expect(itemRectCalls).toHaveLength(0)

    raf.flushNextFrame()
    expect(renderCount).toBe(1)
    // row0: +8px, row1: +12px => +20px total (same visible range, strictly 1 commit)
    expect(latestWindow!.totalHeight).toBe(50 * 40 + 49 * 4 + 20)
    expect(latestWindow!.getItemOffset(1)).toBe(52)
    expect(latestWindow!.getItemOffset(2)).toBe(108)

    // Re-rendering with same resetKey preserves getMeasureRef identity and avoids unobserve/observe churn.
    const ref0Before = latestWindow!.getMeasureRef(0)
    const itemObserver = ro.records.find((r) => r.targets.has(row0))!
    const observeCountBefore = itemObserver.observeCalls.length
    const unobserveCountBefore = itemObserver.unobserveCalls.length

    rerender(<Harness count={51} resetKey={1} />)
    expect(latestWindow!.getMeasureRef(0)).toBe(ref0Before)
    expect(itemObserver.unobserveCalls.length).toBe(unobserveCountBefore)
    expect(itemObserver.observeCalls.length).toBe(observeCountBefore)

    // Even direct measureElement(0, row0) calls with the same element return early without churn.
    act(() => {
      latestWindow!.measureElement(0, row0)
    })
    expect(itemObserver.unobserveCalls.length).toBe(unobserveCountBefore)
    expect(itemObserver.observeCalls.length).toBe(observeCountBefore)
    expect(itemRectCalls).toHaveLength(0)

    // Changing resetKey resets cached ref callbacks cleanly and clears measured heights.
    rerender(<Harness count={51} resetKey={2} />)
    expect(latestWindow!.getMeasureRef(0)).not.toBe(ref0Before)
    expect(latestWindow!.totalHeight).toBe(51 * 40 + 50 * 4)
  })

  test("VirtualizedBlockList performs 0 sync getBoundingClientRect calls on block items during commit/scroll, batches ResizeObserver updates via frame scheduler, and cancels pending frames on reset/unmount", () => {
    const ro = installMockResizeObserver()
    const raf = installManualRaf()
    const itemRectTargets: Element[] = []
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this.hasAttribute("data-virtual-block-item")) {
          itemRectTargets.push(this)
        }
        return origGetRect.call(this)
      }
    )

    const ch01 = makeLargePageMarkdown(40, "ch01")
    const ch02 = makeLargePageMarkdown(40, "ch02")
    const view = render(
      <SplitScriptEditor
        markdown={ch01}
        onChange={vi.fn()}
        activeProfile={null}
        resolveAssetUrl={(ref) => `/assets/${ref}`}
        onUploadAsset={async (file) => ({
          path: `assets/${file.name}`,
          name: file.name,
        })}
        onFocusBlock={vi.fn()}
      />
    )

    // Zero synchronous item getBoundingClientRect() during initial mount commit.
    expect(itemRectTargets).toHaveLength(0)

    const items = Array.from(
      document.querySelectorAll<HTMLElement>("[data-virtual-block-item]")
    )
    expect(items.length).toBeGreaterThan(2)

    const bottomSpacer = document.querySelector<HTMLElement>(
      '[data-virtual-spacer="bottom"]'
    )!
    expect(bottomSpacer).toBeTruthy()
    const initialBottomHeight = Number.parseFloat(bottomSpacer.style.height)

    // Multiple ResizeObserver notifications in the same frame coalesce into 1 rAF via createFrameScheduler.
    raf.resetCounts()
    ro.trigger([{ target: items[0], height: 260 }])
    ro.trigger([{ target: items[1], height: 280 }])
    expect(raf.scheduleCalls()).toBe(1)
    expect(raf.pendingCount()).toBe(1)
    expect(itemRectTargets).toHaveLength(0)

    // Flushing the single rAF applies both height updates.
    raf.flushNextFrame()
    expect(raf.pendingCount()).toBe(0)
    expect(itemRectTargets).toHaveLength(0)

    // Scroll to mount new block items: still zero sync item getBoundingClientRect().
    const scrollEl = document.querySelector<HTMLElement>(
      "[data-script-scroll-container]"
    )!
    scrollEl.scrollTop = 1800
    fireEvent.scroll(scrollEl)
    raf.flushNextFrame()
    expect(itemRectTargets).toHaveLength(0)
    // Sanity check that the bottom spacer changed from the initial estimated height when scrolling.
    expect(Number.parseFloat(bottomSpacer.style.height)).not.toBe(
      initialBottomHeight
    )

    // Pending measurement frame is canceled cleanly on resetKey (chapter) change.
    const currentItems = Array.from(
      document.querySelectorAll<HTMLElement>("[data-virtual-block-item]")
    )
    raf.resetCounts()
    ro.trigger([{ target: currentItems[0], height: 310 }])
    expect(raf.pendingCount()).toBe(1)

    view.rerender(
      <SplitScriptEditor
        markdown={ch02}
        onChange={vi.fn()}
        activeProfile={null}
        resolveAssetUrl={(ref) => `/assets/${ref}`}
        onUploadAsset={async (file) => ({
          path: `assets/${file.name}`,
          name: file.name,
        })}
        onFocusBlock={vi.fn()}
      />
    )
    expect(raf.cancelCalls()).toBeGreaterThanOrEqual(1)
    expect(raf.pendingCount()).toBe(0)

    // Pending measurement frame is canceled cleanly on unmount.
    const ch02Items = Array.from(
      document.querySelectorAll<HTMLElement>("[data-virtual-block-item]")
    )
    raf.resetCounts()
    ro.trigger([{ target: ch02Items[0], height: 340 }])
    expect(raf.pendingCount()).toBe(1)

    view.unmount()
    expect(raf.cancelCalls()).toBeGreaterThanOrEqual(1)
    expect(raf.pendingCount()).toBe(0)
  })

  test("SearchPanel and ValidatorPanel avoid unobserve/observe ref churn across re-renders via getMeasureRef", async () => {
    const ro = installMockResizeObserver()
    const raf = installManualRaf()

    // 1. SearchPanel: re-rendering due to parent prop change or height measurement causes 0 unobserve churn.
    const results = makeSearchResults(10, 5)
    const api = {
      searchVault: vi.fn().mockResolvedValue(results),
    } as unknown as ApiClient
    const searchView = render(
      <SearchPanel api={api} onSelectDoc={vi.fn()} />
    )
    const input = searchView.getByLabelText("Search Vault")
    fireEvent.input(input, { target: { value: "Match" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => {
      expect(
        searchView.container.querySelector('[role="status"]')?.textContent
      ).toBe("50 matches in 10 files")
    })

    const searchItemObserver = ro.records.find((r) => r.targets.size > 1)!
    expect(searchItemObserver).toBeTruthy()
    const searchObserveBefore = searchItemObserver.observeCalls.length
    const searchUnobserveBefore = searchItemObserver.unobserveCalls.length

    // Trigger a parent-prop re-render: zero unobserve or observe churn on mounted rows.
    searchView.rerender(<SearchPanel api={api} onSelectDoc={vi.fn()} />)
    expect(searchItemObserver.unobserveCalls.length).toBe(searchUnobserveBefore)
    expect(searchItemObserver.observeCalls.length).toBe(searchObserveBefore)

    // Trigger a height-update re-render: zero redundant re-observe calls on mounted rows.
    const firstSearchRow = Array.from(searchItemObserver.targets)[0]
    ro.trigger([{ target: firstSearchRow, height: 64 }])
    raf.flushNextFrame()
    expect(searchItemObserver.observeCalls.length).toBe(searchObserveBefore)
    expect(searchItemObserver.unobserveCalls).not.toContain(firstSearchRow)
    searchView.unmount()

    // 2. ValidatorPanel: re-rendering with same issues list causes 0 unobserve/observe churn.
    ro.records.length = 0
    const issues = makeIssues(60)
    const pluginApi = {
      listPluginConfigs: async () => [],
      savePluginConfig: async () => {},
    } as unknown as ApiClient

    const renderValidator = (activeBlockId: string | null) => (
      <PluginProvider initialPlugins={[]} api={pluginApi}>
        <ValidatorPanel
          issues={issues}
          inspectorContext={{} as never}
          onSelectDoc={vi.fn()}
          onJumpToIssue={vi.fn()}
          activeBlockId={activeBlockId}
        />
      </PluginProvider>
    )

    const validatorView = render(renderValidator("p01_001"))
    const validatorObserver = ro.records.find((r) => r.targets.size > 1)!
    expect(validatorObserver).toBeTruthy()
    const valObserveBefore = validatorObserver.observeCalls.length
    const valUnobserveBefore = validatorObserver.unobserveCalls.length

    validatorView.rerender(renderValidator("p01_002"))
    expect(validatorObserver.unobserveCalls.length).toBe(valUnobserveBefore)
    expect(validatorObserver.observeCalls.length).toBe(valObserveBefore)

    const firstIssueRow = Array.from(validatorObserver.targets)[0]
    ro.trigger([{ target: firstIssueRow, height: 72 }])
    raf.flushNextFrame()

    expect(validatorObserver.observeCalls.length).toBe(valObserveBefore)
    expect(validatorObserver.unobserveCalls).not.toContain(firstIssueRow)
    validatorView.unmount()
  })

  test("useVirtualWindow falls back to deferred rAF measurement when ResizeObserver is undefined and cleans up on detach, resetKey change, and unmount", () => {
    vi.stubGlobal("ResizeObserver", undefined)
    const raf = installManualRaf()

    const rowHeights = new Map<Element, number>()
    const itemRectCalls: Element[] = []
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (!this.hasAttribute("data-rem-probe")) {
          itemRectCalls.push(this)
        }
        const h = rowHeights.get(this) ?? 0
        return {
          height: h,
          width: 200,
          top: 0,
          left: 0,
          bottom: h,
          right: 200,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }
      }
    )

    let latestWindow: VirtualWindowResult | null = null

    function FallbackHarness({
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
        overscan: 1,
        fallbackViewportHeight: 120,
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
                  <div
                    key={idx}
                    data-fallback-row={idx}
                    ref={win.getMeasureRef(idx)}
                  >
                    Row {idx}
                  </div>
                )
              }
            )}
          </div>
        </div>
      )
    }

    const view = render(<FallbackHarness count={30} resetKey={1} />)

    // Commit phase must NOT call getBoundingClientRect synchronously; work is deferred to 1 rAF.
    expect(itemRectCalls).toHaveLength(0)
    expect(raf.pendingCount()).toBe(1)

    const row0 = view.container.querySelector<HTMLElement>(
      '[data-fallback-row="0"]'
    )!
    rowHeights.set(row0, 90)

    raf.flushNextFrame()
    expect(itemRectCalls.length).toBeGreaterThan(0)
    expect(latestWindow!.totalHeight).toBe(30 * 40 + 29 * 4 + 50)
    expect(latestWindow!.getItemOffset(1)).toBe(94)

    // Detaching the only pending element cancels the scheduled rAF without measuring it.
    itemRectCalls.length = 0
    raf.resetCounts()
    const syntheticEl = document.createElement("div")
    rowHeights.set(syntheticEl, 120)
    act(() => {
      latestWindow!.measureElement(0, syntheticEl)
    })
    expect(raf.pendingCount()).toBe(1)
    act(() => {
      latestWindow!.measureElement(0, null)
    })
    expect(raf.cancelCalls()).toBeGreaterThanOrEqual(1)
    expect(raf.pendingCount()).toBe(0)
    expect(itemRectCalls).toHaveLength(0)

    // Changing resetKey cancels pending fallback rAF cleanly.
    raf.resetCounts()
    act(() => {
      latestWindow!.measureElement(0, syntheticEl)
    })
    expect(raf.pendingCount()).toBe(1)
    view.rerender(<FallbackHarness count={30} resetKey={2} />)
    expect(raf.cancelCalls()).toBeGreaterThanOrEqual(1)
    expect(latestWindow!.totalHeight).toBe(30 * 40 + 29 * 4)

    // Unmounting cancels any pending fallback rAF cleanly with no leaks.
    expect(raf.pendingCount()).toBe(1)
    raf.resetCounts()
    itemRectCalls.length = 0
    view.unmount()
    expect(raf.cancelCalls()).toBeGreaterThanOrEqual(1)
    expect(raf.pendingCount()).toBe(0)
    expect(itemRectCalls).toHaveLength(0)
  })

  test("VirtualizedBlockList falls back to deferred rAF measurement when ResizeObserver is undefined and cancels pending frames on unmount", () => {
    vi.stubGlobal("ResizeObserver", undefined)
    const raf = installManualRaf()

    const itemRectReads: Element[] = []
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this.hasAttribute("data-virtual-block-item")) {
          itemRectReads.push(this)
          const id = this.getAttribute("data-virtual-block-item")
          const h = id === "p01_0001" ? 260 : 160
          return {
            height: h,
            width: 400,
            top: 0,
            left: 0,
            bottom: h,
            right: 400,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          }
        }
        return origGetRect.call(this)
      }
    )

    const view = render(
      <SplitScriptEditor
        markdown={makeLargePageMarkdown(30, "ch01")}
        onChange={vi.fn()}
        activeProfile={null}
        resolveAssetUrl={(ref) => `/assets/${ref}`}
        onUploadAsset={async (file) => ({
          path: `assets/${file.name}`,
          name: file.name,
        })}
        onFocusBlock={vi.fn()}
      />
    )

    // Zero synchronous item layout reads during commit; single deferred rAF scheduled.
    expect(itemRectReads).toHaveLength(0)
    expect(raf.pendingCount()).toBe(1)

    raf.flushNextFrame()
    expect(itemRectReads.length).toBeGreaterThan(0)
    expect(raf.pendingCount()).toBe(0)

    // Scroll to mount new cards -> schedules deferred fallback rAF -> unmount cancels it cleanly.
    const scrollEl = document.querySelector<HTMLElement>(
      "[data-script-scroll-container]"
    )!
    scrollEl.scrollTop = 2000
    fireEvent.scroll(scrollEl)
    // Flush the scroll window rAF, which mounts new cards and schedules the fallback measurement rAF.
    raf.flushNextFrame()
    expect(raf.pendingCount()).toBe(1)

    raf.resetCounts()
    const readsBeforeUnmount = itemRectReads.length
    view.unmount()
    expect(raf.cancelCalls()).toBeGreaterThanOrEqual(1)
    expect(raf.pendingCount()).toBe(0)
    expect(itemRectReads.length).toBe(readsBeforeUnmount)
  })
})
