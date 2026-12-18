import { parseTyperExport, type TyperProfile } from "@havoc/shared"
import * as React from "react"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { SplitScriptEditor } from "../components/SplitScriptEditor"
import type { EditorFocusRequest } from "../components/types"

function makeLongPageMarkdown(
  blockCount: number,
  options?: { chapter?: string; pageHeading?: string; prefix?: string }
): string {
  const chapter = options?.chapter ?? "ch01"
  const pageHeading = options?.pageHeading ?? "Page 01"
  const prefix = options?.prefix ?? "p01"
  const lines = [
    "---",
    `chapter: ${chapter}`,
    "src: ja",
    "tgt: vi",
    "status: draft",
    "---",
    "",
    `## ${pageHeading}`,
    "![[page01.png]]",
    "",
  ]
  for (let i = 1; i <= blockCount; i++) {
    const id = `${prefix}_${String(i).padStart(3, "0")}`
    const stylePrefix = i === 1 ? "S1: " : ""
    lines.push(
      `### ${id} \`bubble\``,
      `> 原文 ${id}`,
      "",
      `${stylePrefix}Dòng ${id}`,
      ""
    )
  }
  return lines.join("\n")
}

function makeLongOrphanMarkdown(orphanCount: number): string {
  const lines = [
    "---",
    "chapter: ch-orphan",
    "src: ja",
    "tgt: vi",
    "status: draft",
    "---",
    "",
  ]
  for (let i = 1; i <= orphanCount; i++) {
    const id = `orphan_${String(i).padStart(3, "0")}`
    lines.push(
      `### ${id} \`bubble\``,
      `> 孤立 ${id}`,
      "",
      `Orphan ${id}`,
      ""
    )
  }
  return lines.join("\n")
}

function makeLargeProfile(styleCount = 50): TyperProfile {
  return parseTyperExport({
    profileName: "Large TypeR Profile",
    version: "3.0.1",
    folders: [{ id: "f1", name: "Dialogue", parentId: null, order: 0 }],
    styles: Array.from({ length: styleCount }, (_, idx) => ({
      id: `style-${idx + 1}`,
      name: `Style ${idx + 1}`,
      folder: "f1",
      prefixes: [`S${idx + 1}:`],
      prefixColor: "#FFF3B0",
      textProps: {
        layerText: {
          textStyleRange: [
            { textStyle: { fontName: "CCVictorySpeech", size: 20 } },
          ],
          paragraphStyleRange: [{ paragraphStyle: { alignment: "center" } }],
        },
      },
    })),
  })
}

function Harness({
  initialMarkdown,
  profile = null,
  focusRequest = null,
  onEmit,
}: {
  initialMarkdown: string
  profile?: TyperProfile | null
  focusRequest?: EditorFocusRequest | null
  onEmit?: (next: string) => void
}) {
  const [markdown, setMarkdown] = React.useState(initialMarkdown)
  const [activeBlockId, setActiveBlockId] = React.useState<string | null>(null)
  React.useEffect(() => {
    setMarkdown(initialMarkdown)
  }, [initialMarkdown])

  return (
    <div id="main-editor" tabIndex={-1}>
      <SplitScriptEditor
        markdown={markdown}
        onChange={(next) => {
          onEmit?.(next)
          setMarkdown(next)
        }}
        activeProfile={profile}
        resolveAssetUrl={(ref) => `/assets/${ref}`}
        onUploadAsset={async (file) => ({
          path: `assets/${file.name}`,
          name: file.name,
        })}
        activeBlockId={activeBlockId}
        focusRequest={focusRequest}
        onFocusBlock={setActiveBlockId}
      />
    </div>
  )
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

function getSpacerHeight(
  kind: "top" | "bottom",
  listIndex = 0
): number {
  const lists = document.querySelectorAll<HTMLElement>(
    "[data-virtual-block-list]"
  )
  const list = lists[listIndex]
  if (!list) throw new Error(`Missing virtual list at index ${listIndex}`)
  const spacer = list.querySelector<HTMLElement>(
    `[data-virtual-spacer="${kind}"]`
  )
  if (!spacer) return 0
  return Number.parseFloat(spacer.style.height || "0")
}

async function flushAnimationFrame(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve())
    })
  })
}

afterEach(() => {
  document.documentElement.style.fontSize = ""
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("Issue #33 — SplitScriptEditor card virtualization & memoized TypeR options", () => {
  test("bounds mounted DOM card count for a 120-block page with 50 TypeR styles and preserves badges/labels", () => {
    const markdown = makeLongPageMarkdown(120)
    const profile = makeLargeProfile(50)

    render(<Harness initialMarkdown={markdown} profile={profile} />)

    const mountedIds = getMountedBlockIds()
    expect(mountedIds.length).toBeGreaterThanOrEqual(5)
    expect(mountedIds.length).toBeLessThan(25)
    expect(mountedIds).toContain("p01_001")
    expect(mountedIds).not.toContain("p01_120")

    // Spacers are aria-hidden and preserve full scroll extent.
    const topSpacer = document.querySelector<HTMLElement>(
      '[data-virtual-spacer="top"]'
    )
    const bottomSpacer = document.querySelector<HTMLElement>(
      '[data-virtual-spacer="bottom"]'
    )
    expect(topSpacer?.getAttribute("aria-hidden")).toBe("true")
    expect(bottomSpacer?.getAttribute("aria-hidden")).toBe("true")
    expect(getSpacerHeight("top")).toBe(0)
    expect(getSpacerHeight("bottom")).toBeGreaterThan(10_000)

    // TypeR prefix match badge and Label-in-Name trigger remain intact.
    expect(screen.getByText("CCVictorySpeech (20px)")).toBeTruthy()
    expect(
      screen.getByRole("combobox", {
        name: /S1: — Style 1, TypeR prefix p01_001/i,
      })
    ).toBeTruthy()
    expect(
      screen.getByRole("combobox", {
        name: /TypeR style…, TypeR prefix p01_002/i,
      })
    ).toBeTruthy()
  })

  test("virtualizes a 120-block orphan list with bounded DOM count and scroll advancement", async () => {
    const markdown = makeLongOrphanMarkdown(120)
    render(<Harness initialMarkdown={markdown} />)

    const initialIds = getMountedBlockIds()
    expect(initialIds.length).toBeGreaterThanOrEqual(5)
    expect(initialIds.length).toBeLessThan(25)
    expect(initialIds).toContain("orphan_001")
    expect(initialIds).not.toContain("orphan_080")

    const scrollEl = getScrollContainer()
    scrollEl.scrollTop = 13_600
    fireEvent.scroll(scrollEl)
    await flushAnimationFrame()

    const scrolledIds = getMountedBlockIds()
    expect(scrolledIds.length).toBeLessThan(25)
    expect(scrolledIds).not.toContain("orphan_001")
    expect(scrolledIds).toContain("orphan_080")
    expect(getSpacerHeight("top")).toBeGreaterThan(5_000)
  })

  test("advances mounted window and updates top/bottom spacers on scroll", async () => {
    const markdown = makeLongPageMarkdown(120)
    render(<Harness initialMarkdown={markdown} />)

    const scrollEl = getScrollContainer()
    const initialBottom = getSpacerHeight("bottom")
    expect(getMountedBlockIds()).toContain("p01_001")
    expect(getMountedBlockIds()).not.toContain("p01_060")

    // Mid-page scroll
    scrollEl.scrollTop = 10_200
    fireEvent.scroll(scrollEl)
    await flushAnimationFrame()

    const midIds = getMountedBlockIds()
    expect(midIds.length).toBeLessThan(25)
    expect(midIds).not.toContain("p01_001")
    expect(midIds).toContain("p01_060")
    expect(getSpacerHeight("top")).toBeGreaterThan(5_000)
    expect(getSpacerHeight("bottom")).toBeLessThan(initialBottom)
    expect(getSpacerHeight("bottom")).toBeGreaterThan(0)

    // Bottom scroll reaches p01_120
    scrollEl.scrollTop = 20_500
    fireEvent.scroll(scrollEl)
    await flushAnimationFrame()

    const tailIds = getMountedBlockIds()
    expect(tailIds.length).toBeLessThan(25)
    expect(tailIds).toContain("p01_120")
    expect(getSpacerHeight("bottom")).toBe(0)
  })

  test("scrolls to, mounts, and focuses an off-screen block via focusRequest (page and orphan)", () => {
    const pageMarkdown = makeLongPageMarkdown(120)
    const { rerender, unmount } = render(
      <Harness initialMarkdown={pageMarkdown} />
    )

    expect(getMountedBlockIds()).not.toContain("p01_100")

    const pageReq: EditorFocusRequest = {
      seq: 1,
      blockId: "p01_100",
      pageIndex: 0,
    }
    rerender(<Harness initialMarkdown={pageMarkdown} focusRequest={pageReq} />)

    expect(getScrollContainer().scrollTop).toBeGreaterThan(0)
    expect(getMountedBlockIds()).toContain("p01_100")
    const targetTl = document.querySelector<HTMLTextAreaElement>(
      '[data-block-id="p01_100"] textarea[data-script-field="tl"]'
    )
    expect(targetTl).toBeTruthy()
    expect(document.activeElement).toBe(targetTl)
    expect(pageReq.consumed).toBe(true)

    unmount()

    const orphanMarkdown = makeLongOrphanMarkdown(120)
    const orphanUtils = render(<Harness initialMarkdown={orphanMarkdown} />)
    expect(getMountedBlockIds()).not.toContain("orphan_095")

    const orphanReq: EditorFocusRequest = {
      seq: 2,
      blockId: "orphan_095",
    }
    orphanUtils.rerender(
      <Harness initialMarkdown={orphanMarkdown} focusRequest={orphanReq} />
    )

    expect(getMountedBlockIds()).toContain("orphan_095")
    const orphanTl = document.querySelector<HTMLTextAreaElement>(
      '[data-block-id="orphan_095"] textarea[data-script-field="tl"]'
    )
    expect(orphanTl).toBeTruthy()
    expect(document.activeElement).toBe(orphanTl)
  })

  test("Add Block scrolls to, mounts, and focuses the newly created tail block, and delete focuses the surviving neighbor", () => {
    const markdown = makeLongPageMarkdown(120)
    render(<Harness initialMarkdown={markdown} />)

    expect(getMountedBlockIds()).not.toContain("p01_120")

    fireEvent.click(screen.getByRole("button", { name: /Add Block/i }))

    expect(getMountedBlockIds()).toContain("p01_121")
    const newBlockTl = document.querySelector<HTMLTextAreaElement>(
      '[data-block-id="p01_121"] textarea[data-script-field="tl"]'
    )
    expect(newBlockTl).toBeTruthy()
    expect(document.activeElement).toBe(newBlockTl)

    const deleteNewBlockBtn = screen.getByRole("button", {
      name: /Delete block p01_121/i,
    })
    fireEvent.click(deleteNewBlockBtn)

    expect(getMountedBlockIds()).not.toContain("p01_121")
    expect(getMountedBlockIds()).toContain("p01_120")
    const neighborCard = document.querySelector<HTMLElement>(
      '[data-block-id="p01_120"]'
    )
    expect(neighborCard?.contains(document.activeElement)).toBe(true)
  })

  test("scales virtualized row height and spacer geometry at 200% root font size", async () => {
    const markdown = makeLongPageMarkdown(120)

    document.documentElement.style.fontSize = "16px"
    const first = render(<Harness initialMarkdown={markdown} />)
    const bottomAt100 = getSpacerHeight("bottom")
    first.unmount()

    document.documentElement.style.fontSize = "32px"
    render(<Harness initialMarkdown={markdown} />)
    const bottomAt200 = getSpacerHeight("bottom")

    // At 200% root font size, estimated card height & gap double, so total extent ~2x.
    expect(bottomAt200).toBeGreaterThan(bottomAt100 * 1.9)

    // Scrolling to the scaled end reaches the last block cleanly.
    const scrollEl = getScrollContainer()
    scrollEl.scrollTop = bottomAt200 + 4_000
    fireEvent.scroll(scrollEl)
    await flushAnimationFrame()
    expect(getMountedBlockIds()).toContain("p01_120")
  })

  test("pins the currently focused card while scrolling away and unmounts it after blur", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const markdown = makeLongPageMarkdown(120)
    render(<Harness initialMarkdown={markdown} />)

    const firstTl = document.querySelector<HTMLTextAreaElement>(
      '[data-block-id="p01_001"] textarea[data-script-field="tl"]'
    )!
    fireEvent.focus(firstTl)
    firstTl.focus()
    fireEvent.input(firstTl, { target: { value: "Unsaved pinned draft" } })

    const scrollEl = getScrollContainer()
    scrollEl.scrollTop = 10_200
    fireEvent.scroll(scrollEl)
    await flushAnimationFrame()

    // p01_001 remains mounted & focused alongside the scrolled window.
    const mountedWhileFocused = getMountedBlockIds()
    expect(mountedWhileFocused).toContain("p01_001")
    expect(mountedWhileFocused).toContain("p01_060")
    expect(document.activeElement).toBe(firstTl)
    expect(firstTl.value).toBe("Unsaved pinned draft")

    // Blurring releases the pin and unmounts off-screen p01_001.
    fireEvent.blur(firstTl)
    act(() => {
      document.getElementById("main-editor")?.focus()
    })

    const mountedAfterBlur = getMountedBlockIds()
    expect(mountedAfterBlur).not.toContain("p01_001")
    expect(mountedAfterBlur).toContain("p01_060")
  })

  test("flushes pending unsaved draft before unmounting an unfocused card scrolled out of range", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const emitted: string[] = []
    const markdown = makeLongPageMarkdown(120)
    render(
      <Harness
        initialMarkdown={markdown}
        onEmit={(next) => emitted.push(next)}
      />
    )

    const firstTl = document.querySelector<HTMLTextAreaElement>(
      '[data-block-id="p01_001"] textarea[data-script-field="tl"]'
    )!
    // Edit without focusing/blurring so the card is not pinned and debounce has not elapsed.
    fireEvent.input(firstTl, { target: { value: "Flushed on unmount" } })
    expect(emitted).toHaveLength(0)

    const scrollEl = getScrollContainer()
    scrollEl.scrollTop = 10_200
    fireEvent.scroll(scrollEl)
    await flushAnimationFrame()

    expect(getMountedBlockIds()).not.toContain("p01_001")
    expect(emitted.length).toBeGreaterThanOrEqual(1)
    expect(emitted[emitted.length - 1]).toContain("Flushed on unmount")

    // Scrolling back remounts p01_001 with the flushed text intact.
    scrollEl.scrollTop = 0
    fireEvent.scroll(scrollEl)
    await flushAnimationFrame()
    const remountedTl = document.querySelector<HTMLTextAreaElement>(
      '[data-block-id="p01_001"] textarea[data-script-field="tl"]'
    )!
    expect(remountedTl.value).toBe("Flushed on unmount")
  })

  test("resets cached height measurements and scroll position on chapter change", async () => {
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

    const ch01 = makeLongPageMarkdown(40, { chapter: "ch01" })
    const ch02 = makeLongPageMarkdown(40, { chapter: "ch02" })

    const { rerender } = render(<Harness initialMarkdown={ch01} />)

    // Deliver a 640px height observation for p01_001 via ResizeObserver (async frame-batched).
    const firstItem = document.querySelector<HTMLElement>(
      '[data-virtual-block-item="p01_001"]'
    )!
    expect(firstItem).toBeTruthy()
    const itemObserver = observers.find((o) => o.targets.has(firstItem))
    expect(itemObserver).toBeTruthy()
    act(() => {
      itemObserver!.cb(
        [
          {
            target: firstItem,
            borderBoxSize: [{ blockSize: 640, inlineSize: 400 }],
            contentRect: { height: 640, width: 400 } as DOMRectReadOnly,
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver
      )
    })
    await flushAnimationFrame()

    // Scroll past the 40-card list so top spacer equals totalHeight (includes measured 640px for p01_001).
    const scrollEl = getScrollContainer()
    scrollEl.scrollTop = 10_000
    fireEvent.scroll(scrollEl)
    await flushAnimationFrame()
    const ch01TotalHeight = getSpacerHeight("top")
    expect(getMountedBlockIds()).toHaveLength(0)

    // Switch to ch02 with default (non-tall) card height.
    rerender(<Harness initialMarkdown={ch02} />)

    expect(getScrollContainer().scrollTop).toBe(0)
    expect(getMountedBlockIds()).toContain("p01_001")

    // Total height drops by exactly 480px (640 - 160) because ch01's measured cache was cleared.
    scrollEl.scrollTop = 10_000
    fireEvent.scroll(scrollEl)
    await flushAnimationFrame()
    const ch02TotalHeight = getSpacerHeight("top")
    expect(ch01TotalHeight - ch02TotalHeight).toBe(480)
  })
})

function makeOrphanAndPageMarkdown(
  orphanCount: number,
  pageBlockCount: number
): string {
  const lines = [
    "---",
    "chapter: ch-feed",
    "src: ja",
    "tgt: vi",
    "status: draft",
    "---",
    "",
  ]
  for (let i = 1; i <= orphanCount; i++) {
    const id = `orphan_${String(i).padStart(3, "0")}`
    lines.push(
      `### ${id} \`bubble\``,
      `> 孤立 ${id}`,
      "",
      `Orphan ${id}`,
      ""
    )
  }
  lines.push("## Page 01", "![[page01.png]]", "")
  for (let i = 1; i <= pageBlockCount; i++) {
    const id = `p01_${String(i).padStart(3, "0")}`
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

function getArticleNode(blockId: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(
    `[role="article"][data-virtual-block-item="${blockId}"]`
  )
  if (!el) throw new Error(`Missing article for block ${blockId}`)
  return el
}

describe("Issue #71 — WAI-ARIA feed semantics, h3 headings, and keyboard navigation", () => {
  test("exposes role=feed with aria-labelledby on orphan and active-page lists and toggles aria-busy during pending scrollToBlock mount", () => {
    const markdown = makeOrphanAndPageMarkdown(6, 120)
    const { rerender } = render(<Harness initialMarkdown={markdown} />)

    const feeds = screen.getAllByRole("feed")
    expect(feeds).toHaveLength(2)

    const [orphanFeed, pageFeed] = feeds
    const orphanHeadingId = orphanFeed.getAttribute("aria-labelledby")
    const pageHeadingId = pageFeed.getAttribute("aria-labelledby")
    expect(orphanHeadingId).toBeTruthy()
    expect(pageHeadingId).toBeTruthy()
    expect(orphanHeadingId).not.toBe(pageHeadingId)

    const orphanHeading = document.getElementById(orphanHeadingId!)
    const pageHeading = document.getElementById(pageHeadingId!)
    expect(orphanHeading?.tagName).toBe("H2")
    expect(orphanHeading?.textContent).toContain("Orphan blocks")
    expect(pageHeading?.tagName).toBe("H2")
    expect(pageHeading?.textContent).toContain("Page 01")

    expect(orphanFeed.getAttribute("aria-busy")).toBe("false")
    expect(pageFeed.getAttribute("aria-busy")).toBe("false")

    // Observe aria-busy transitions while scrollToBlock mounts an off-screen target.
    const observedBusyValues: Array<string | null> = []
    const busyObserver = new MutationObserver((records) => {
      for (const record of records) {
        if (record.attributeName === "aria-busy") {
          observedBusyValues.push(record.oldValue)
        }
      }
    })
    busyObserver.observe(pageFeed, {
      attributes: true,
      attributeFilter: ["aria-busy"],
      attributeOldValue: true,
    })

    expect(getMountedBlockIds()).not.toContain("p01_100")
    const req: EditorFocusRequest = {
      seq: 1,
      blockId: "p01_100",
      pageIndex: 0,
    }
    rerender(<Harness initialMarkdown={markdown} focusRequest={req} />)

    const records = busyObserver.takeRecords()
    for (const record of records) {
      if (record.attributeName === "aria-busy") {
        observedBusyValues.push(record.oldValue)
      }
    }
    busyObserver.disconnect()

    // Old values record "false" (when switched to "true") and "true" (when cleared back to "false").
    expect(observedBusyValues).toContain("false")
    expect(observedBusyValues).toContain("true")
    expect(pageFeed.getAttribute("aria-busy")).toBe("false")
    expect(getMountedBlockIds()).toContain("p01_100")
    expect(
      pageFeed.querySelectorAll('[role="article"]').length
    ).toBeLessThan(25)
  })

  test("renders role=article, aria-setsize, 1-based aria-posinset, h3 heading aria-labelledby, and roving tabIndex", async () => {
    const markdown = makeLongPageMarkdown(120)
    render(<Harness initialMarkdown={markdown} />)

    const feed = screen.getByRole("feed")
    const articles = Array.from(
      feed.querySelectorAll<HTMLElement>('[role="article"]')
    )
    expect(articles.length).toBeGreaterThanOrEqual(5)
    expect(articles.length).toBeLessThan(25)

    // Verify semantics on first two articles.
    const firstArticle = getArticleNode("p01_001")
    const secondArticle = getArticleNode("p01_002")

    expect(firstArticle.getAttribute("aria-setsize")).toBe("120")
    expect(firstArticle.getAttribute("aria-posinset")).toBe("1")
    expect(secondArticle.getAttribute("aria-setsize")).toBe("120")
    expect(secondArticle.getAttribute("aria-posinset")).toBe("2")

    const firstHeadingId = firstArticle.getAttribute("aria-labelledby")
    expect(firstHeadingId).toBeTruthy()
    const firstHeading = document.getElementById(firstHeadingId!)
    expect(firstHeading?.tagName).toBe("H3")
    expect(firstHeading?.textContent).toBe("p01_001")

    const secondHeadingId = secondArticle.getAttribute("aria-labelledby")
    expect(secondHeadingId).toBeTruthy()
    const secondHeading = document.getElementById(secondHeadingId!)
    expect(secondHeading?.tagName).toBe("H3")
    expect(secondHeading?.textContent).toBe("p01_002")

    // Roving tabIndex defaults to 0 on first mounted article, -1 on all others.
    expect(firstArticle.getAttribute("tabindex")).toBe("0")
    for (const article of articles.slice(1)) {
      expect(article.getAttribute("tabindex")).toBe("-1")
    }

    // Focusing a control inside p01_002 moves roving tabIndex=0 to p01_002.
    const secondTl = secondArticle.querySelector<HTMLTextAreaElement>(
      'textarea[data-script-field="tl"]'
    )!
    fireEvent.focus(secondTl)
    secondTl.focus()

    expect(firstArticle.getAttribute("tabindex")).toBe("-1")
    expect(secondArticle.getAttribute("tabindex")).toBe("0")

    // Blurring and scrolling away resets roving tabIndex=0 to the first mounted article.
    fireEvent.blur(secondTl)
    act(() => {
      document.getElementById("main-editor")?.focus()
    })

    const scrollEl = getScrollContainer()
    scrollEl.scrollTop = 10_200
    fireEvent.scroll(scrollEl)
    await flushAnimationFrame()

    const scrolledArticles = Array.from(
      feed.querySelectorAll<HTMLElement>('[role="article"]')
    )
    expect(scrolledArticles.length).toBeLessThan(25)
    expect(scrolledArticles[0].getAttribute("tabindex")).toBe("0")
    for (const article of scrolledArticles.slice(1)) {
      expect(article.getAttribute("tabindex")).toBe("-1")
    }
    const posInSet = Number(scrolledArticles[0].getAttribute("aria-posinset"))
    expect(posInSet).toBeGreaterThan(50)
  })

  test("PageDown and PageUp on focused article wrappers navigate logical blocks across in-window and virtualized boundaries without hijacking textareas", async () => {
    const markdown = makeLongPageMarkdown(120)
    render(<Harness initialMarkdown={markdown} />)

    const firstArticle = getArticleNode("p01_001")
    firstArticle.focus()
    fireEvent.focus(firstArticle)
    expect(document.activeElement).toBe(firstArticle)

    // PageDown moves from p01_001 -> p01_002 article wrapper.
    const downEvent = new KeyboardEvent("keydown", {
      key: "PageDown",
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      firstArticle.dispatchEvent(downEvent)
    })
    expect(downEvent.defaultPrevented).toBe(true)
    const secondArticle = getArticleNode("p01_002")
    expect(document.activeElement).toBe(secondArticle)
    expect(secondArticle.getAttribute("tabindex")).toBe("0")
    expect(firstArticle.getAttribute("tabindex")).toBe("-1")

    // PageUp moves back from p01_002 -> p01_001 article wrapper.
    const upEvent = new KeyboardEvent("keydown", {
      key: "PageUp",
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      secondArticle.dispatchEvent(upEvent)
    })
    expect(upEvent.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(firstArticle)
    expect(firstArticle.getAttribute("tabindex")).toBe("0")

    // Ctrl+PageDown on the article wrapper must NOT be hijacked (preserves browser tab switching).
    const ctrlPageDown = new KeyboardEvent("keydown", {
      key: "PageDown",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      firstArticle.dispatchEvent(ctrlPageDown)
    })
    expect(ctrlPageDown.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(firstArticle)

    // Scroll away while p01_001 article wrapper stays pinned, then PageDown mounts and focuses p01_002.
    const scrollEl = getScrollContainer()
    scrollEl.scrollTop = 10_200
    fireEvent.scroll(scrollEl)
    await flushAnimationFrame()

    expect(getMountedBlockIds()).toContain("p01_001")
    expect(getMountedBlockIds()).not.toContain("p01_002")

    const gapDownEvent = new KeyboardEvent("keydown", {
      key: "PageDown",
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      firstArticle.dispatchEvent(gapDownEvent)
    })
    expect(gapDownEvent.defaultPrevented).toBe(true)
    expect(getMountedBlockIds()).toContain("p01_002")
    expect(document.activeElement).toBe(getArticleNode("p01_002"))
    expect(getMountedBlockIds().length).toBeLessThan(25)

    // PageDown / PageUp inside SRC and TL textareas must NOT be intercepted.
    const srcArea = getArticleNode("p01_002").querySelector<HTMLTextAreaElement>(
      'textarea[data-script-field="src"]'
    )!
    const tlArea = getArticleNode("p01_002").querySelector<HTMLTextAreaElement>(
      'textarea[data-script-field="tl"]'
    )!

    srcArea.focus()
    fireEvent.focus(srcArea)
    const srcPageDown = new KeyboardEvent("keydown", {
      key: "PageDown",
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      srcArea.dispatchEvent(srcPageDown)
    })
    expect(srcPageDown.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(srcArea)

    tlArea.focus()
    fireEvent.focus(tlArea)
    const tlPageUp = new KeyboardEvent("keydown", {
      key: "PageUp",
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      tlArea.dispatchEvent(tlPageUp)
    })
    expect(tlPageUp.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(tlArea)
  })

  test("Ctrl+Home and Ctrl+End exit the feed to adjacent controls without hijacking textareas", () => {
    const markdown = makeOrphanAndPageMarkdown(3, 10)
    render(
      <div>
        <Harness initialMarkdown={markdown} />
        <button type="button" data-testid="after-feed-btn">
          After Feed
        </button>
      </div>
    )

    const addBlockBtn = document.querySelector<HTMLButtonElement>(
      "[data-add-block]"
    )!
    const afterFeedBtn = screen.getByTestId("after-feed-btn")
    const firstPageArticle = getArticleNode("p01_001")

    // Ctrl+Home on focused article wrapper moves focus immediately before the active-page feed (Add Block).
    firstPageArticle.focus()
    fireEvent.focus(firstPageArticle)
    const ctrlHome = new KeyboardEvent("keydown", {
      key: "Home",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      firstPageArticle.dispatchEvent(ctrlHome)
    })
    expect(ctrlHome.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(addBlockBtn)

    // Ctrl+End on focused article wrapper moves focus immediately after the active-page feed.
    firstPageArticle.focus()
    fireEvent.focus(firstPageArticle)
    const ctrlEnd = new KeyboardEvent("keydown", {
      key: "End",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      firstPageArticle.dispatchEvent(ctrlEnd)
    })
    expect(ctrlEnd.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(afterFeedBtn)

    // Ctrl+End on orphan feed exits forward into the active-page Add Block button.
    const firstOrphanArticle = getArticleNode("orphan_001")
    firstOrphanArticle.focus()
    fireEvent.focus(firstOrphanArticle)
    const orphanCtrlEnd = new KeyboardEvent("keydown", {
      key: "End",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      firstOrphanArticle.dispatchEvent(orphanCtrlEnd)
    })
    expect(orphanCtrlEnd.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(addBlockBtn)

    // Ctrl+Home / Ctrl+End inside TL textarea must NOT hijack native caret navigation.
    const tlArea = firstPageArticle.querySelector<HTMLTextAreaElement>(
      'textarea[data-script-field="tl"]'
    )!
    tlArea.focus()
    fireEvent.focus(tlArea)
    const tlCtrlHome = new KeyboardEvent("keydown", {
      key: "Home",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      tlArea.dispatchEvent(tlCtrlHome)
    })
    expect(tlCtrlHome.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(tlArea)
  })

  test("sequential Tab and Shift+Tab across virtualized gaps mount and focus the adjacent logical block while keeping mounted count < 25", async () => {
    const markdown = makeLongPageMarkdown(120)
    const { rerender } = render(<Harness initialMarkdown={markdown} />)

    // Normal adjacent Tab inside mounted window does NOT prevent default.
    const firstTl = getArticleNode("p01_001").querySelector<HTMLTextAreaElement>(
      'textarea[data-script-field="tl"]'
    )!
    firstTl.focus()
    fireEvent.focus(firstTl)
    const adjacentTab = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      firstTl.dispatchEvent(adjacentTab)
    })
    expect(adjacentTab.defaultPrevented).toBe(false)

    // Scroll far away so p01_001 is pinned out of window and p01_002 is unmounted.
    const scrollEl = getScrollContainer()
    scrollEl.scrollTop = 10_200
    fireEvent.scroll(scrollEl)
    await flushAnimationFrame()

    expect(getMountedBlockIds()).toContain("p01_001")
    expect(getMountedBlockIds()).not.toContain("p01_002")
    expect(getMountedBlockIds()).toContain("p01_060")
    expect(getMountedBlockIds().length).toBeLessThan(25)

    // Pressing Tab past the last tabbable control of pinned p01_001 mounts and focuses p01_002 instead of jumping to p01_060.
    const forwardGapTab = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      firstTl.dispatchEvent(forwardGapTab)
    })
    expect(forwardGapTab.defaultPrevented).toBe(true)
    expect(getMountedBlockIds()).toContain("p01_002")
    const block2Article = getArticleNode("p01_002")
    expect(block2Article.contains(document.activeElement)).toBe(true)
    expect(block2Article.getAttribute("tabindex")).toBe("0")
    expect(getMountedBlockIds().length).toBeLessThan(25)

    // Jump to p01_100, then scroll back to top so p01_100 is pinned after the window and p01_099 is unmounted.
    const jumpReq: EditorFocusRequest = {
      seq: 1,
      blockId: "p01_100",
      pageIndex: 0,
    }
    rerender(<Harness initialMarkdown={markdown} focusRequest={jumpReq} />)
    expect(getMountedBlockIds()).toContain("p01_100")

    const block100Article = getArticleNode("p01_100")
    block100Article.focus()
    fireEvent.focus(block100Article)

    scrollEl.scrollTop = 0
    fireEvent.scroll(scrollEl)
    await flushAnimationFrame()

    expect(getMountedBlockIds()).toContain("p01_001")
    expect(getMountedBlockIds()).toContain("p01_100")
    expect(getMountedBlockIds()).not.toContain("p01_099")
    expect(getMountedBlockIds().length).toBeLessThan(25)

    // Pressing Shift+Tab on pinned p01_100 mounts and focuses p01_099 instead of skipping across the unmounted gap.
    const backwardGapTab = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      block100Article.dispatchEvent(backwardGapTab)
    })
    expect(backwardGapTab.defaultPrevented).toBe(true)
    expect(getMountedBlockIds()).toContain("p01_099")
    const block99Article = getArticleNode("p01_099")
    expect(block99Article.contains(document.activeElement)).toBe(true)
    expect(block99Article.getAttribute("tabindex")).toBe("0")
    expect(getMountedBlockIds().length).toBeLessThan(25)

    // Also verify Shift+Tab from the first tabbable control inside a scrolled-away pinned card mounts idx - 1.
    const block99RegionSelect = block99Article.querySelector<HTMLElement>(
      'button[role="combobox"]'
    )!
    expect(block99RegionSelect).toBeTruthy()
    block99RegionSelect.focus()
    fireEvent.focus(block99RegionSelect)

    scrollEl.scrollTop = 0
    fireEvent.scroll(scrollEl)
    await flushAnimationFrame()

    expect(getMountedBlockIds()).toContain("p01_099")
    expect(getMountedBlockIds()).not.toContain("p01_098")

    const firstControlShiftTab = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      block99RegionSelect.dispatchEvent(firstControlShiftTab)
    })
    expect(firstControlShiftTab.defaultPrevented).toBe(true)
    expect(getMountedBlockIds()).toContain("p01_098")
    const block98Article = getArticleNode("p01_098")
    expect(block98Article.contains(document.activeElement)).toBe(true)
    expect(block98Article.getAttribute("tabindex")).toBe("0")
    expect(getMountedBlockIds().length).toBeLessThan(25)
  })
})
