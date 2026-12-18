import { parseComicScript } from "@havoc/shared"
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import * as React from "react"
import { beforeEach, describe, expect, test, vi } from "vitest"

const renderCounts = vi.hoisted(() => ({
  resizable: 0,
  resizablePanel: 0,
  titleBar: 0,
  editorArea: 0,
  editorToolbar: 0,
  splitScriptEditor: 0,
  outlinePanel: 0,
  cardSwitches: new Map<string, number>(),
}))

function resetCounts() {
  renderCounts.resizable = 0
  renderCounts.resizablePanel = 0
  renderCounts.titleBar = 0
  renderCounts.editorArea = 0
  renderCounts.editorToolbar = 0
  renderCounts.splitScriptEditor = 0
  renderCounts.outlinePanel = 0
  renderCounts.cardSwitches.clear()
}

vi.mock("@ui-sdk/react/resizable", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ui-sdk/react/resizable")>()
  const RealResizable = actual.Resizable
  const RealResizablePanel = actual.ResizablePanel
  const TrackedResizable = ((
    props: React.ComponentProps<typeof RealResizable>
  ) => {
    renderCounts.resizable += 1
    return React.createElement(RealResizable, props)
  }) as typeof RealResizable
  const TrackedResizablePanel = ((
    props: React.ComponentProps<typeof RealResizablePanel>
  ) => {
    renderCounts.resizablePanel += 1
    return React.createElement(RealResizablePanel, props)
  }) as typeof RealResizablePanel
  return {
    ...actual,
    Resizable: TrackedResizable,
    ResizablePanel: TrackedResizablePanel,
  }
})

vi.mock("../components/TitleBar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/TitleBar")>()
  const Real = actual.TitleBar
  const TrackedTitleBar = React.memo(function TrackedTitleBar(
    props: React.ComponentProps<typeof Real>
  ) {
    renderCounts.titleBar += 1
    return React.createElement(Real, props)
  })
  return {
    ...actual,
    TitleBar: TrackedTitleBar,
  }
})

vi.mock("../components/EditorArea", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/EditorArea")>()
  const Real = actual.EditorArea
  const TrackedEditorArea = React.memo(function TrackedEditorArea(
    props: React.ComponentProps<typeof Real>
  ) {
    renderCounts.editorArea += 1
    return React.createElement(Real, props)
  })
  return {
    ...actual,
    EditorArea: TrackedEditorArea,
  }
})

vi.mock("../components/EditorToolbar", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../components/EditorToolbar")
  >()
  const Real = actual.EditorToolbar
  const TrackedEditorToolbar = React.memo(function TrackedEditorToolbar(
    props: React.ComponentProps<typeof Real>
  ) {
    renderCounts.editorToolbar += 1
    return React.createElement(Real, props)
  })
  return {
    ...actual,
    EditorToolbar: TrackedEditorToolbar,
  }
})

vi.mock("../components/SplitScriptEditor", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../components/SplitScriptEditor")
  >()
  const Real = actual.SplitScriptEditor
  const TrackedSplitScriptEditor = React.memo(function TrackedSplitScriptEditor(
    props: React.ComponentProps<typeof Real>
  ) {
    renderCounts.splitScriptEditor += 1
    return React.createElement(Real, props)
  })
  return {
    ...actual,
    SplitScriptEditor: TrackedSplitScriptEditor,
  }
})

vi.mock("../components/PrimarySideBar", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../components/PrimarySideBar")
  >()
  const RealOutlinePanel = actual.OutlinePanel
  const TrackedOutlinePanel = React.memo(function TrackedOutlinePanel(
    props: React.ComponentProps<typeof RealOutlinePanel>
  ) {
    renderCounts.outlinePanel += 1
    return React.createElement(RealOutlinePanel, props)
  })
  return {
    ...actual,
    OutlinePanel: TrackedOutlinePanel,
  }
})

vi.mock("@ui-sdk/react/switch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ui-sdk/react/switch")>()
  const RealSwitch = actual.Switch
  const TrackedSwitch = ((
    props: React.ComponentProps<typeof RealSwitch>
  ) => {
    const label = props["aria-label"]
    if (typeof label === "string") {
      renderCounts.cardSwitches.set(
        label,
        (renderCounts.cardSwitches.get(label) ?? 0) + 1
      )
    }
    return React.createElement(RealSwitch, props)
  }) as typeof RealSwitch
  return {
    ...actual,
    Switch: TrackedSwitch,
  }
})

import { App } from "../App"
import {
  createActiveBlockStore,
  useHasActiveBlock,
  useIsBlockActive,
} from "../lib/activeBlockStore"
import { createMemoryApiClient } from "../lib/api"
import {
  buildBlockByIdMap,
  reconcileBlockFormatMap,
} from "../lib/blockIndex"
import { createCursorStore, useCursorPosition } from "../lib/cursorStore"

const TWO_PAGE_CHAPTER = `---
chapter: ch01
src: ja
tgt: vi
status: draft
---

## Page 01
![[p01.png]]

### p01_001 \`bubble\`
> テスト1
[n]Xin chào 1

### p01_002 \`free\` #skip
> テスト2
[n]Xin chào 2

### p01_003 \`bubble\`
> テスト3
[n]Xin chào 3

## Page 02
![[p02.png]]

### p02_001 \`bubble\`
> ページ2のセリフ1
[n]Trang 2 câu 1

### p02_002 \`free\`
> ページ2のセリフ2
[n]Trang 2 câu 2
`

const SECOND_CHAPTER = `---
chapter: ch02
src: ja
tgt: vi
status: draft
---

## Page 01
![[ch02_p01.png]]

### p01_001 \`bubble\`
> 第二話のセリフ
[n]Chương 2 câu 1
`

describe("Issue #31 — cursor and active-block leaf store subscribers", () => {
  beforeEach(() => {
    window.localStorage.clear()
    resetCounts()
  })

  test("cursorStore short-circuits equal writes, boolean selectors isolate renders, and blockIndex maps pages & orphans", () => {
    const cursorStore = createCursorStore()
    const initialSnap = cursorStore.getSnapshot()
    expect(initialSnap).toEqual({ line: 1, col: 1 })

    const cursorListener = vi.fn()
    const unsubCursor = cursorStore.subscribe(cursorListener)
    cursorStore.set(1, 1)
    expect(cursorStore.getSnapshot()).toBe(initialSnap)
    expect(cursorListener).toHaveBeenCalledTimes(0)

    cursorStore.set(4, 12)
    const updatedSnap = cursorStore.getSnapshot()
    expect(updatedSnap).toEqual({ line: 4, col: 12 })
    expect(cursorListener).toHaveBeenCalledTimes(1)

    cursorStore.set(4, 12)
    expect(cursorStore.getSnapshot()).toBe(updatedSnap)
    expect(cursorListener).toHaveBeenCalledTimes(1)
    unsubCursor()

    const activeStore = createActiveBlockStore(null)
    let hasActiveRenders = 0
    let block1Renders = 0
    let block3Renders = 0

    function SelectorProbe() {
      const pos = useCursorPosition(cursorStore)
      return <span data-testid="cursor-probe">{`${pos.line}:${pos.col}`}</span>
    }
    function HasActiveProbe() {
      hasActiveRenders += 1
      return (
        <span data-testid="has-active">
          {String(useHasActiveBlock(activeStore))}
        </span>
      )
    }
    function BlockProbe({ id, onRender }: { id: string; onRender: () => void }) {
      onRender()
      return (
        <span data-testid={`block-${id}`}>
          {String(useIsBlockActive(activeStore, id))}
        </span>
      )
    }

    render(
      <>
        <SelectorProbe />
        <HasActiveProbe />
        <BlockProbe id="p01_001" onRender={() => (block1Renders += 1)} />
        <BlockProbe id="p01_003" onRender={() => (block3Renders += 1)} />
      </>
    )

    expect(screen.getByTestId("cursor-probe").textContent).toBe("4:12")
    expect(screen.getByTestId("has-active").textContent).toBe("false")
    hasActiveRenders = 0
    block1Renders = 0
    block3Renders = 0

    act(() => {
      activeStore.setActiveBlockId("p01_001")
    })
    expect(screen.getByTestId("has-active").textContent).toBe("true")
    expect(screen.getByTestId("block-p01_001").textContent).toBe("true")
    expect(hasActiveRenders).toBe(1)
    expect(block1Renders).toBe(1)
    expect(block3Renders).toBe(0)

    act(() => {
      activeStore.setActiveBlockId("p01_002")
    })
    expect(screen.getByTestId("has-active").textContent).toBe("true")
    expect(screen.getByTestId("block-p01_001").textContent).toBe("false")
    expect(hasActiveRenders).toBe(1)
    expect(block1Renders).toBe(2)
    expect(block3Renders).toBe(0)

    const docWithOrphan = parseComicScript(
      `### orphan_001 \`bubble\`\n> orphan\n[n]orphan\n\n` + TWO_PAGE_CHAPTER
    )
    const map1 = buildBlockByIdMap(docWithOrphan)
    expect(map1.get("p01_002")).toMatchObject({ pageIndex: 0, blockIndex: 1 })
    expect(map1.get("p02_002")).toMatchObject({ pageIndex: 1, blockIndex: 1 })
    expect(map1.get("orphan_001")).toMatchObject({ pageIndex: -1, blockIndex: 0 })

    const format1 = reconcileBlockFormatMap(map1, new Map())
    const textEditedDoc = parseComicScript(
      `### orphan_001 \`bubble\`\n> orphan\n[n]orphan\n\n` +
        TWO_PAGE_CHAPTER.replace("Xin chào 1", "Xin chào edited")
    )
    const map2 = buildBlockByIdMap(textEditedDoc)
    const format2 = reconcileBlockFormatMap(map2, format1)
    expect(format2).toBe(format1)

    const typeEditedDoc = parseComicScript(
      `### orphan_001 \`bubble\`\n> orphan\n[n]orphan\n\n` +
        TWO_PAGE_CHAPTER.replace("### p01_001 `bubble`", "### p01_001 `free`")
    )
    const format3 = reconcileBlockFormatMap(
      buildBlockByIdMap(typeEditedDoc),
      format2
    )
    expect(format3).not.toBe(format2)
    expect(format3.get("p01_001")?.block.type).toBe("free")
  })

  test("Code-mode cursor moves update Cursor Readout with zero workbench shell re-renders", async () => {
    const api = createMemoryApiClient({
      docs: { "chapters/ch01.md": TWO_PAGE_CHAPTER },
    })
    render(<App apiClient={api} collabEnabled={false} />)

    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    await screen.findByLabelText("TL for p01_001")

    fireEvent.click(screen.getByText("Code"))
    const codeBox = await screen.findByLabelText<HTMLTextAreaElement>(
      "Obsidian Markdown Source"
    )
    await waitFor(() => {
      expect(screen.getByLabelText("Cursor Readout").textContent).toBe(
        "Ln 1, Col 1"
      )
    })

    resetCounts()

    const line3Offset = TWO_PAGE_CHAPTER.indexOf("src: ja") + 4
    codeBox.selectionStart = line3Offset
    codeBox.selectionEnd = line3Offset
    fireEvent.select(codeBox)

    await waitFor(() => {
      expect(screen.getByLabelText("Cursor Readout").textContent).toBe(
        "Ln 3, Col 5"
      )
    })

    const page2Offset = TWO_PAGE_CHAPTER.indexOf("## Page 02") + 3
    codeBox.selectionStart = page2Offset
    codeBox.selectionEnd = page2Offset
    fireEvent.keyUp(codeBox)

    await waitFor(() => {
      expect(screen.getByLabelText("Cursor Readout").textContent).toContain(
        ", Col 4"
      )
    })

    expect(renderCounts.resizable).toBe(0)
    expect(renderCounts.resizablePanel).toBe(0)
    expect(renderCounts.titleBar).toBe(0)
    expect(renderCounts.editorArea).toBe(0)
    expect(renderCounts.editorToolbar).toBe(0)
    expect(renderCounts.outlinePanel).toBe(0)
  })

  test("Split-mode same-page block focus updates card, toolbar, title bar, and outline with zero shell or sibling-card re-renders", async () => {
    const api = createMemoryApiClient({
      docs: { "chapters/ch01.md": TWO_PAGE_CHAPTER },
    })
    render(<App apiClient={api} collabEnabled={false} />)

    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    const tl1 = await screen.findByLabelText<HTMLTextAreaElement>(
      "TL for p01_001"
    )
    const tl2 = screen.getByLabelText<HTMLTextAreaElement>("TL for p01_002")

    fireEvent.click(screen.getByLabelText("Panel: Outline"))
    fireEvent.click(screen.getByLabelText("Pin Panel"))
    await waitFor(() => {
      expect(
        screen.getByLabelText("Outline Panel").getAttribute("data-mode")
      ).toBe("docked")
    })
    const outlinePanel = screen.getByLabelText("Outline Panel")
    await waitFor(() => {
      expect(within(outlinePanel).getByText(/p01_001/)).toBeTruthy()
      expect(within(outlinePanel).getByText(/p01_002/)).toBeTruthy()
    })

    fireEvent.focus(tl1)
    await waitFor(() => {
      expect(screen.getByLabelText("Cursor Readout").textContent).toBe(
        "PG 01/02 · p01_001"
      )
    })

    const regionGroup = screen.getByRole("group", {
      name: "Active Block Region Type",
    })
    const bubbleBtn = within(regionGroup).getByRole("button", {
      name: "bubble",
    })
    const freeBtn = within(regionGroup).getByRole("button", { name: "free" })
    const skipBtn = screen.getByRole("button", { name: "Toggle #skip" })
    expect(bubbleBtn.getAttribute("aria-pressed")).toBe("true")
    expect(freeBtn.getAttribute("aria-pressed")).toBe("false")
    expect(skipBtn.getAttribute("aria-pressed")).toBe("false")

    const row1 = within(outlinePanel)
      .getByText(/p01_001/)
      .closest("button") as HTMLButtonElement
    const row2 = within(outlinePanel)
      .getByText(/p01_002/)
      .closest("button") as HTMLButtonElement
    expect(row1.getAttribute("aria-current")).toBe("location")
    expect(row2.getAttribute("aria-current")).toBeNull()

    resetCounts()

    fireEvent.focus(tl2)

    await waitFor(() => {
      expect(screen.getByLabelText("Cursor Readout").textContent).toBe(
        "PG 01/02 · p01_002"
      )
    })

    expect(bubbleBtn.getAttribute("aria-pressed")).toBe("false")
    expect(freeBtn.getAttribute("aria-pressed")).toBe("true")
    expect(skipBtn.getAttribute("aria-pressed")).toBe("true")
    expect(row1.getAttribute("aria-current")).toBeNull()
    expect(row2.getAttribute("aria-current")).toBe("location")
    expect(row2.hasAttribute("data-active")).toBe(true)

    const card1 = tl1.closest('[data-block-id="p01_001"]') as HTMLElement
    const card2 = tl2.closest('[data-block-id="p01_002"]') as HTMLElement
    expect(card1.className).not.toContain("border-[var(--ui-ring-border)]")
    expect(card2.className).toContain("border-[var(--ui-ring-border)]")

    expect(renderCounts.resizable).toBe(0)
    expect(renderCounts.resizablePanel).toBe(0)
    expect(renderCounts.titleBar).toBe(0)
    expect(renderCounts.editorArea).toBe(0)
    expect(renderCounts.editorToolbar).toBe(0)
    expect(renderCounts.splitScriptEditor).toBe(0)
    expect(renderCounts.outlinePanel).toBe(0)
    expect(renderCounts.cardSwitches.get("Skip p01_001")).toBe(1)
    expect(renderCounts.cardSwitches.get("Skip p01_002")).toBe(1)
    expect(renderCounts.cardSwitches.get("Skip p01_003") ?? 0).toBe(0)
  })

  test("opening or switching documents resets cursorStore to (1, 1) and activeBlockStore to null", async () => {
    const api = createMemoryApiClient({
      docs: {
        "chapters/ch01.md": TWO_PAGE_CHAPTER,
        "chapters/ch02.md": SECOND_CHAPTER,
      },
    })
    render(<App apiClient={api} collabEnabled={false} />)

    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(screen.getByLabelText("Pin Panel"))
    fireEvent.click(await screen.findByText("ch01.md"))

    const tl2 = await screen.findByLabelText<HTMLTextAreaElement>(
      "TL for p01_002"
    )
    fireEvent.focus(tl2)
    await waitFor(() => {
      expect(screen.getByLabelText("Cursor Readout").textContent).toBe(
        "PG 01/02 · p01_002"
      )
    })

    fireEvent.click(screen.getByText("Code"))
    const codeBox = await screen.findByLabelText<HTMLTextAreaElement>(
      "Obsidian Markdown Source"
    )
    const offset = TWO_PAGE_CHAPTER.indexOf("## Page 01") + 3
    codeBox.selectionStart = offset
    codeBox.selectionEnd = offset
    fireEvent.select(codeBox)
    await waitFor(() => {
      expect(screen.getByLabelText("Cursor Readout").textContent).not.toBe(
        "Ln 1, Col 1"
      )
    })

    fireEvent.click(await screen.findByText("ch02.md"))
    await waitFor(() => {
      expect(screen.getByLabelText("Cursor Readout").textContent).toBe(
        "PG 01/01"
      )
    })

    const regionGroup = screen.getByRole("group", {
      name: "Active Block Region Type",
    })
    const bubbleBtn = within(regionGroup).getByRole<HTMLButtonElement>(
      "button",
      { name: "bubble" }
    )
    const freeBtn = within(regionGroup).getByRole<HTMLButtonElement>("button", {
      name: "free",
    })
    const skipBtn = screen.getByRole<HTMLButtonElement>("button", {
      name: "Toggle #skip",
    })
    expect(
      bubbleBtn.disabled || bubbleBtn.getAttribute("aria-disabled") === "true"
    ).toBe(true)
    expect(
      freeBtn.disabled || freeBtn.getAttribute("aria-disabled") === "true"
    ).toBe(true)
    expect(
      skipBtn.disabled || skipBtn.getAttribute("aria-disabled") === "true"
    ).toBe(true)
    expect(bubbleBtn.getAttribute("aria-pressed")).toBe("false")
    expect(freeBtn.getAttribute("aria-pressed")).toBe("false")
    expect(skipBtn.getAttribute("aria-pressed")).toBe("false")

    fireEvent.click(screen.getByText("Code"))
    await screen.findByLabelText("Obsidian Markdown Source")
    expect(screen.getByLabelText("Cursor Readout").textContent).toBe(
      "Ln 1, Col 1"
    )
  })

  test("cross-page outline jump navigates via blockById and manual page navigation is not overridden", async () => {
    const api = createMemoryApiClient({
      docs: { "chapters/ch01.md": TWO_PAGE_CHAPTER },
    })
    render(<App apiClient={api} collabEnabled={false} />)

    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    await screen.findByLabelText("TL for p01_001")

    fireEvent.click(screen.getByLabelText("Panel: Outline"))
    fireEvent.click(screen.getByLabelText("Pin Panel"))
    const outlinePanel = screen.getByLabelText("Outline Panel")
    const page2BlockRow = await within(outlinePanel).findByText(/p02_001/)

    fireEvent.click(page2BlockRow)
    await screen.findByLabelText("TL for p02_001")
    expect(screen.getByLabelText("Cursor Readout").textContent).toBe(
      "PG 02/02 · p02_001"
    )
    expect(
      (page2BlockRow.closest("button") as HTMLButtonElement).getAttribute(
        "aria-current"
      )
    ).toBe("location")

    const prevPageButtons = screen.getAllByLabelText("Previous Page")
    fireEvent.click(prevPageButtons[0])
    await screen.findByLabelText("TL for p01_001")
    expect(screen.queryByLabelText("TL for p02_001")).toBeNull()
    expect(screen.getByLabelText("Cursor Readout").textContent).toBe(
      "PG 01/02 · p02_001"
    )
  })
})
