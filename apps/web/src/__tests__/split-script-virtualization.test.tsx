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
    let tallFirstBlock = true
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (
          tallFirstBlock &&
          this.getAttribute("data-virtual-block-item") === "p01_001"
        ) {
          return {
            top: 0,
            left: 0,
            bottom: 640,
            right: 400,
            width: 400,
            height: 640,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          } as DOMRect
        }
        return origGetRect.call(this)
      }
    )

    const ch01 = makeLongPageMarkdown(40, { chapter: "ch01" })
    const ch02 = makeLongPageMarkdown(40, { chapter: "ch02" })

    const { rerender } = render(<Harness initialMarkdown={ch01} />)

    // Scroll past the 40-card list so top spacer equals totalHeight (includes measured 640px for p01_001).
    const scrollEl = getScrollContainer()
    scrollEl.scrollTop = 10_000
    fireEvent.scroll(scrollEl)
    await flushAnimationFrame()
    const ch01TotalHeight = getSpacerHeight("top")
    expect(getMountedBlockIds()).toHaveLength(0)

    // Switch to ch02 with default (non-tall) card height.
    tallFirstBlock = false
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
