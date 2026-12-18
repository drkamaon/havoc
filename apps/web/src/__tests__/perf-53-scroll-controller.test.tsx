import * as React from "react"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { MarkdownCodeView } from "../components/MarkdownCodeView"
import { SplitScriptEditor } from "../components/SplitScriptEditor"
import {
  createScrollContainerController,
  useVirtualizedScrollWindow,
} from "../lib/useVirtualizedScrollWindow"

interface ManualRafController {
  pendingCount: () => number
  scheduleCalls: () => number
  cancelCalls: () => number
  cancelledIds: number[]
  flushNextFrame: () => void
  resetCounts: () => void
  restore: () => void
}

function installManualRaf(): ManualRafController {
  let nextId = 1
  const queue = new Map<number, FrameRequestCallback>()
  let scheduleCount = 0
  let cancelCount = 0
  const cancelledIds: number[] = []

  const rafSpy = vi
    .spyOn(globalThis, "requestAnimationFrame")
    .mockImplementation((cb: FrameRequestCallback) => {
      scheduleCount++
      const id = nextId++
      queue.set(id, cb)
      return id
    })

  const cafSpy = vi
    .spyOn(globalThis, "cancelAnimationFrame")
    .mockImplementation((id: number) => {
      cancelCount++
      cancelledIds.push(id)
      queue.delete(id)
    })

  return {
    pendingCount: () => queue.size,
    scheduleCalls: () => scheduleCount,
    cancelCalls: () => cancelCount,
    cancelledIds,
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
      cancelledIds.length = 0
    },
    restore() {
      rafSpy.mockRestore()
      cafSpy.mockRestore()
    },
  }
}

function makeLargePageMarkdown(
  blockCount: number,
  options?: { chapter?: string; orphanCount?: number }
): string {
  const chapter = options?.chapter ?? "ch01"
  const orphanCount = options?.orphanCount ?? 0
  const lines: string[] = [
    "---",
    `chapter: ${chapter}`,
    "src: ja",
    "tgt: vi",
    "status: draft",
    "---",
    "",
  ]
  for (let i = 1; i <= orphanCount; i++) {
    const id = `orphan_${String(i).padStart(4, "0")}`
    lines.push(
      `### ${id} \`bubble\``,
      `> 孤立 ${id}`,
      "",
      `Orphan ${id}`,
      ""
    )
  }
  lines.push("## Page 01", "![[page01.png]]", "")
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

function makeLargeCodeMarkdown(lineCount: number, prefix = "Line"): string {
  const lines: string[] = new Array(lineCount)
  for (let i = 0; i < lineCount; i++) {
    lines[i] = `${prefix} ${i + 1}`
  }
  return lines.join("\n")
}

function getScrollContainer(): HTMLElement {
  const el = document.querySelector<HTMLElement>(
    "[data-script-scroll-container]"
  )
  if (!el) throw new Error("Missing [data-script-scroll-container]")
  return el
}

function getMountedBlockIds(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-block-id]"))
    .map((el) => el.getAttribute("data-block-id"))
    .filter((id): id is string => Boolean(id))
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("Issue #53 — rAF-coalesced scroll controller with cached geometry", () => {
  test("SplitScriptEditor sub-card burst (1,000 blocks, 120 × 1px): 0 commits, 0 scroll-time getBoundingClientRect, 0 Float64Array allocations", () => {
    const markdown = makeLargePageMarkdown(1_000)
    const phases: string[] = []
    const observedScrollCallbacks: ResizeObserverCallback[] = []
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private cb: ResizeObserverCallback
        constructor(cb: ResizeObserverCallback) {
          this.cb = cb
        }
        observe(target: Element) {
          if (target.hasAttribute("data-script-scroll-container")) {
            observedScrollCallbacks.push(this.cb)
          }
        }
        unobserve() {}
        disconnect() {}
      }
    )

    render(
      <React.Profiler
        id="split-sub-card"
        onRender={(_id, phase) => {
          phases.push(phase)
        }}
      >
        <SplitScriptEditor
          markdown={markdown}
          onChange={vi.fn()}
          activeProfile={null}
          resolveAssetUrl={(ref) => `/assets/${ref}`}
          onUploadAsset={async (file) => ({
            path: `assets/${file.name}`,
            name: file.name,
          })}
          onFocusBlock={vi.fn()}
        />
      </React.Profiler>
    )

    const raf = installManualRaf()
    const scrollEl = getScrollContainer()
    // Configure a viewport height (864px) where card 5 (offset 860px) is already
    // visible at scrollTop=0, so 120 × 1px scroll steps stay strictly inside the
    // same [startIndex, endIndex) window (firstVisible=0 < 160px, lastVisible=5 < 1032px).
    Object.defineProperty(scrollEl, "clientHeight", {
      value: 864,
      configurable: true,
    })
    act(() => {
      for (const cb of observedScrollCallbacks) {
        cb(
          [
            {
              target: scrollEl,
              contentRect: { height: 864 } as DOMRectReadOnly,
            } as unknown as ResizeObserverEntry,
          ],
          {} as ResizeObserver
        )
      }
    })

    const OriginalFloat64Array = globalThis.Float64Array
    let float64Allocations = 0
    vi.stubGlobal(
      "Float64Array",
      new Proxy(OriginalFloat64Array, {
        construct(target, args, newTarget) {
          float64Allocations++
          return Reflect.construct(target, args, newTarget)
        },
      })
    )
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect")

    phases.length = 0
    raf.resetCounts()

    // 120 scroll events × 1px: visible range does not change at all.
    for (let i = 1; i <= 120; i++) {
      scrollEl.scrollTop = i
      fireEvent.scroll(scrollEl)
    }

    expect(raf.scheduleCalls()).toBe(1)
    expect(rectSpy).toHaveBeenCalledTimes(0)
    expect(float64Allocations).toBe(0)
    expect(phases).toEqual([])

    raf.flushNextFrame()

    expect(phases).toEqual([])
    expect(rectSpy).toHaveBeenCalledTimes(0)
    expect(float64Allocations).toBe(0)
  })

  test("SplitScriptEditor multi-card burst (1,000 blocks, 120 × 12px): <= 1 commit per frame, 0 scroll-time getBoundingClientRect, 0 Float64Array allocations", () => {
    const markdown = makeLargePageMarkdown(1_000)
    const phases: string[] = []

    render(
      <React.Profiler
        id="split-multi-card"
        onRender={(_id, phase) => {
          phases.push(phase)
        }}
      >
        <SplitScriptEditor
          markdown={markdown}
          onChange={vi.fn()}
          activeProfile={null}
          resolveAssetUrl={(ref) => `/assets/${ref}`}
          onUploadAsset={async (file) => ({
            path: `assets/${file.name}`,
            name: file.name,
          })}
          onFocusBlock={vi.fn()}
        />
      </React.Profiler>
    )

    const raf = installManualRaf()
    const scrollEl = getScrollContainer()
    const listEl = document.querySelector<HTMLElement>(
      "[data-virtual-block-list]"
    )!
    expect(listEl).toBeTruthy()
    const topSpacer = listEl.querySelector<HTMLElement>(
      '[data-virtual-spacer="top"]'
    )!
    expect(topSpacer).toBeTruthy()

    const OriginalFloat64Array = globalThis.Float64Array
    let float64Allocations = 0
    vi.stubGlobal(
      "Float64Array",
      new Proxy(OriginalFloat64Array, {
        construct(target, args, newTarget) {
          float64Allocations++
          return Reflect.construct(target, args, newTarget)
        },
      })
    )
    const protoRectSpy = vi.spyOn(
      HTMLElement.prototype,
      "getBoundingClientRect"
    )

    const spacerObserver = new MutationObserver(() => {})
    spacerObserver.observe(topSpacer, {
      attributes: true,
      attributeFilter: ["style"],
    })

    phases.length = 0
    raf.resetCounts()
    spacerObserver.takeRecords()

    // 120 scroll events × 12px = 1,440px (~8 cards) within a single display frame.
    for (let i = 1; i <= 120; i++) {
      scrollEl.scrollTop = i * 12
      fireEvent.scroll(scrollEl)
    }

    // All 120 scroll events coalesce into 1 pending rAF with zero layout reads or commits.
    expect(raf.scheduleCalls()).toBe(1)
    expect(phases).toEqual([])
    expect(protoRectSpy).toHaveBeenCalledTimes(0)
    expect(float64Allocations).toBe(0)
    expect(spacerObserver.takeRecords()).toHaveLength(0)

    raf.flushNextFrame()

    // The virtualized range itself commits once for the entire 120-event frame
    // (top spacer updates once; @ui-sdk/react's newly-mounted card primitives may
    // schedule a single batched post-mount afterBind effect inside act()).
    expect(spacerObserver.takeRecords()).toHaveLength(1)
    const scrollOrListRectCalls = protoRectSpy.mock.contexts.filter(
      (ctx) => ctx === scrollEl || ctx === listEl
    )
    expect(scrollOrListRectCalls).toHaveLength(0)
    expect(float64Allocations).toBe(0)

    const mounted = getMountedBlockIds()
    expect(mounted).not.toContain("p01_0001")
    expect(mounted).toContain("p01_0010")

    // Second multi-card burst past the end of the list (no new @ui-sdk card
    // primitives mount) confirms strictly 1 React Profiler commit for the frame
    // and 0 getBoundingClientRect / Float64Array calls even across commit.
    phases.length = 0
    raf.resetCounts()
    protoRectSpy.mockClear()
    const baseTop = 200_000
    for (let i = 1; i <= 120; i++) {
      scrollEl.scrollTop = baseTop + i * 12
      fireEvent.scroll(scrollEl)
    }
    expect(raf.scheduleCalls()).toBe(1)
    expect(phases).toEqual([])
    raf.flushNextFrame()
    expect(phases).toEqual(["update"])
    expect(protoRectSpy).toHaveBeenCalledTimes(0)
    expect(float64Allocations).toBe(0)
    expect(getMountedBlockIds()).toHaveLength(0)

    spacerObserver.disconnect()
  })

  test("dual orphan + active-page VirtualizedBlockList registers only 1 scroll listener on scriptScrollRef", () => {
    const raf = installManualRaf()
    const addListenerSpy = vi.spyOn(HTMLElement.prototype, "addEventListener")
    const markdown = makeLargePageMarkdown(120, { orphanCount: 60 })

    render(
      <SplitScriptEditor
        markdown={markdown}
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

    const lists = document.querySelectorAll("[data-virtual-block-list]")
    expect(lists).toHaveLength(2)

    const scrollEl = getScrollContainer()
    const scrollRegistrations = addListenerSpy.mock.calls.filter(
      (call, idx) =>
        addListenerSpy.mock.contexts[idx] === scrollEl && call[0] === "scroll"
    )
    expect(scrollRegistrations).toHaveLength(1)
    expect(scrollRegistrations[0]?.[2]).toEqual({ passive: true })

    // Scrolling coalesces both lists into 1 shared rAF.
    raf.resetCounts()
    for (let i = 1; i <= 10; i++) {
      scrollEl.scrollTop = i * 200
      fireEvent.scroll(scrollEl)
    }
    expect(raf.scheduleCalls()).toBe(1)
    raf.flushNextFrame()
  })

  test("MarkdownCodeView scroll burst (5,000 lines, 120 × 6px): <= 1 commit when startLine changes, 0 when unchanged, synchronous gutter alignment", () => {
    const markdown = makeLargeCodeMarkdown(5_000)
    const phases: string[] = []

    const { container } = render(
      <React.Profiler
        id="code-view-scroll"
        onRender={(_id, phase) => {
          phases.push(phase)
        }}
      >
        <MarkdownCodeView
          docKey="chapters/ch01.md"
          markdown={markdown}
          wordWrap={false}
          onChange={vi.fn()}
        />
      </React.Profiler>
    )

    const raf = installManualRaf()
    const textarea = screen.getByLabelText<HTMLTextAreaElement>(
      "Obsidian Markdown Source"
    )
    const gutter = container.querySelector<HTMLElement>('[aria-hidden="true"]')!
    expect(gutter).toBeTruthy()

    // Phase 1: Sub-window scroll where startLine stays at 0 (scrollTop <= 10 * 24 = 240px).
    phases.length = 0
    raf.resetCounts()
    for (let i = 1; i <= 120; i++) {
      const nextTop = i * 2 // reaches 240px; floor(240/24) - 10 = 0
      fireEvent.scroll(textarea, { target: { scrollTop: nextTop } })
      expect(gutter.scrollTop).toBe(nextTop)
    }
    expect(raf.scheduleCalls()).toBe(1)
    expect(phases).toEqual([])

    raf.flushNextFrame()
    expect(phases).toEqual([])

    // Phase 2: Multi-line burst (120 events × 6px = 720px -> startLine advances to 20).
    phases.length = 0
    raf.resetCounts()
    for (let i = 1; i <= 120; i++) {
      const nextTop = i * 6
      fireEvent.scroll(textarea, { target: { scrollTop: nextTop } })
      expect(gutter.scrollTop).toBe(nextTop)
    }
    expect(raf.scheduleCalls()).toBe(1)
    expect(phases).toEqual([])

    raf.flushNextFrame()
    expect(phases).toEqual(["update"])
    expect(container.querySelector('[data-gutter-line="21"]')).toBeTruthy()
    expect(container.querySelector('[data-gutter-line="1"]')).toBeNull()

    // Phase 3: Sub-line scroll at scrolled offset (720px -> 743px; floor(743/24) - 10 = 20 unchanged).
    phases.length = 0
    raf.resetCounts()
    for (let offset = 1; offset <= 23; offset++) {
      const nextTop = 720 + offset
      fireEvent.scroll(textarea, { target: { scrollTop: nextTop } })
      expect(gutter.scrollTop).toBe(nextTop)
    }
    expect(raf.scheduleCalls()).toBe(1)
    raf.flushNextFrame()
    expect(phases).toEqual([])
  })

  test("cancels pending requestAnimationFrame on unmount and resetKey/docKey change", () => {
    const raf = installManualRaf()

    // 1. SplitScriptEditor: cancel on resetKey (chapter) change and on unmount.
    const ch01 = makeLargePageMarkdown(120, { chapter: "ch01" })
    const ch02 = makeLargePageMarkdown(120, { chapter: "ch02" })
    const splitRender = render(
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

    const scrollEl = getScrollContainer()
    raf.resetCounts()
    scrollEl.scrollTop = 3_000
    fireEvent.scroll(scrollEl)
    expect(raf.pendingCount()).toBe(1)

    splitRender.rerender(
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
    expect(getMountedBlockIds()).toContain("p01_0001")

    raf.resetCounts()
    scrollEl.scrollTop = 3_000
    fireEvent.scroll(scrollEl)
    expect(raf.pendingCount()).toBe(1)

    splitRender.unmount()
    expect(raf.cancelCalls()).toBeGreaterThanOrEqual(1)
    expect(raf.pendingCount()).toBe(0)

    // 2. MarkdownCodeView: cancel on docKey change and on unmount.
    const docA = makeLargeCodeMarkdown(2_000, "DocA")
    const docB = makeLargeCodeMarkdown(2_000, "DocB")
    const codeRender = render(
      <MarkdownCodeView
        docKey="chapters/docA.md"
        markdown={docA}
        wordWrap={false}
        onChange={vi.fn()}
      />
    )

    const textarea = screen.getByLabelText<HTMLTextAreaElement>(
      "Obsidian Markdown Source"
    )
    raf.resetCounts()
    fireEvent.scroll(textarea, { target: { scrollTop: 24 * 400 } })
    expect(raf.pendingCount()).toBe(1)

    codeRender.rerender(
      <MarkdownCodeView
        docKey="chapters/docB.md"
        markdown={docB}
        wordWrap={false}
        onChange={vi.fn()}
      />
    )
    expect(raf.cancelCalls()).toBeGreaterThanOrEqual(1)
    expect(raf.pendingCount()).toBe(0)
    expect(
      codeRender.container.querySelector('[data-gutter-line="1"]')
    ).toBeTruthy()

    raf.resetCounts()
    fireEvent.scroll(textarea, { target: { scrollTop: 24 * 400 } })
    expect(raf.pendingCount()).toBe(1)

    codeRender.unmount()
    expect(raf.cancelCalls()).toBeGreaterThanOrEqual(1)
    expect(raf.pendingCount()).toBe(0)
  })

  test("useVirtualizedScrollWindow + createScrollContainerController coalesce bursts to <= 1 commit per frame", () => {
    const raf = installManualRaf()
    const phases: string[] = []
    let flushHandle!: () => void

    function DualListHarness({ resetKey }: { resetKey: string }) {
      const scrollRef = React.useRef<HTMLDivElement | null>(null)
      const [controller] = React.useState(createScrollContainerController)
      const setScrollEl = React.useCallback(
        (node: HTMLDivElement | null) => {
          scrollRef.current = node
          controller.setScrollElement(node)
        },
        [controller]
      )
      const computeRange = React.useCallback(() => {
        const top = scrollRef.current?.scrollTop ?? 0
        const start = Math.floor(top / 100)
        return { start, end: start + 5 }
      }, [])
      const winA = useVirtualizedScrollWindow({
        initialWindow: computeRange,
        computeWindow: computeRange,
        isEqual: (a, b) => a.start === b.start && a.end === b.end,
        resetKey,
        scheduler: controller.scheduler,
      })
      const winB = useVirtualizedScrollWindow({
        initialWindow: computeRange,
        computeWindow: computeRange,
        isEqual: (a, b) => a.start === b.start && a.end === b.end,
        resetKey,
        scheduler: controller.scheduler,
      })
      flushHandle = () => {
        winA.flush()
        winB.flush()
      }
      React.useEffect(() => {
        const u1 = controller.subscribe({
          onScroll: winA.schedule,
          onResize: winA.flush,
        })
        const u2 = controller.subscribe({
          onScroll: winB.schedule,
          onResize: winB.flush,
        })
        return () => {
          u1()
          u2()
        }
      }, [controller, winA.schedule, winA.flush, winB.schedule, winB.flush])
      return (
        <div ref={setScrollEl} data-testid="shared-scroll">
          <span data-testid="range-a">{`${winA.window.start}-${winA.window.end}`}</span>
          <span data-testid="range-b">{`${winB.window.start}-${winB.window.end}`}</span>
        </div>
      )
    }

    const view = render(
      <React.Profiler
        id="shared-controller"
        onRender={(_id, phase) => {
          phases.push(phase)
        }}
      >
        <DualListHarness resetKey="k1" />
      </React.Profiler>
    )
    const scrollEl = screen.getByTestId("shared-scroll")

    // Sub-item burst (< 100px): 0 commits.
    phases.length = 0
    raf.resetCounts()
    for (let i = 1; i <= 99; i++) {
      scrollEl.scrollTop = i
      fireEvent.scroll(scrollEl)
    }
    expect(raf.scheduleCalls()).toBe(1)
    raf.flushNextFrame()
    expect(phases).toEqual([])

    // Multi-item burst (120 × 12px = 1,440px): 1 shared rAF, 1 batched commit for both subscribers.
    phases.length = 0
    raf.resetCounts()
    for (let i = 1; i <= 120; i++) {
      scrollEl.scrollTop = i * 12
      fireEvent.scroll(scrollEl)
    }
    expect(raf.scheduleCalls()).toBe(1)
    expect(phases).toEqual([])
    raf.flushNextFrame()
    expect(phases).toEqual(["update"])
    expect(screen.getByTestId("range-a").textContent).toBe("14-19")
    expect(screen.getByTestId("range-b").textContent).toBe("14-19")

    // Synchronous flush commits immediately without waiting for rAF.
    phases.length = 0
    raf.resetCounts()
    scrollEl.scrollTop = 3000
    act(() => {
      flushHandle()
    })
    expect(raf.scheduleCalls()).toBe(0)
    expect(phases).toEqual(["update"])
    expect(screen.getByTestId("range-a").textContent).toBe("30-35")

    view.unmount()
  })
})
