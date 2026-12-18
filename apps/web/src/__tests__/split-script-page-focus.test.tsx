import { parseComicScript } from "@havoc/shared"
import { act, fireEvent, render, screen } from "@testing-library/react"
import * as React from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { SplitScriptEditor } from "../components/SplitScriptEditor"
import {
  createActiveBlockStore,
  type ActiveBlockStore,
} from "../lib/activeBlockStore"

const PAGE_COUNT = 20
const BLOCKS_PER_PAGE = 10

function buildChapter(
  pageCount = PAGE_COUNT,
  blocksPerPage = BLOCKS_PER_PAGE,
  withOrphan = false
): string {
  const parts: string[] = [
    "---",
    "chapter: ch01",
    "src: ja",
    "tgt: vi",
    "status: draft",
    "---",
    "",
  ]

  if (withOrphan) {
    parts.push(
      "### p00_900 `bubble`",
      "> orphan source",
      "",
      "orphan translation",
      ""
    )
  }

  for (let page = 1; page <= pageCount; page++) {
    const pLabel = String(page).padStart(2, "0")
    parts.push(`## Page ${pLabel}`, `![[p${pLabel}.png]]`, "")
    for (let block = 1; block <= blocksPerPage; block++) {
      const bLabel = String(block).padStart(3, "0")
      parts.push(
        `### p${pLabel}_${bLabel} \`bubble\``,
        `> src ${pLabel}-${bLabel}`,
        "",
        `tl ${pLabel}-${bLabel}`,
        ""
      )
    }
  }

  return parts.join("\n")
}

function Harness({
  initialMarkdown,
  emitted,
  activeBlockId = null,
  activeBlockStore,
  onFocusBlock,
  withMainEditor = false,
}: {
  initialMarkdown: string
  emitted: string[]
  activeBlockId?: string | null
  activeBlockStore?: ActiveBlockStore
  onFocusBlock?: (blockId: string | null) => void
  withMainEditor?: boolean
}) {
  const [markdown, setMarkdown] = React.useState(initialMarkdown)
  const handleChange = React.useCallback(
    (next: string) => {
      emitted.push(next)
      setMarkdown(next)
    },
    [emitted]
  )

  const editor = (
    <SplitScriptEditor
      markdown={markdown}
      onChange={handleChange}
      activeProfile={null}
      resolveAssetUrl={(ref) => `/api/assets/${ref}`}
      onUploadAsset={async (file) => ({
        path: `assets/${file.name}`,
        name: file.name,
      })}
      activeBlockId={activeBlockId}
      activeBlockStore={activeBlockStore}
      onFocusBlock={onFocusBlock ?? (() => {})}
    />
  )

  if (withMainEditor) {
    return (
      <main id="main-editor" tabIndex={-1}>
        {editor}
      </main>
    )
  }

  return editor
}

// ui-sdk gives the resize handle its tabindex in a microtask after mount, before
// its deferred focus check runs; advancing fake timers first would outrun that.
const settleMount = () => act(async () => {})

async function renderChapter(options: {
  markdown?: string
  activeBlockId?: string | null
  activeBlockStore?: ActiveBlockStore
  onFocusBlock?: (blockId: string | null) => void
  withMainEditor?: boolean
} = {}) {
  const emitted: string[] = []
  const markdown = options.markdown ?? buildChapter()
  const utils = render(
    <Harness
      initialMarkdown={markdown}
      emitted={emitted}
      activeBlockId={options.activeBlockId ?? null}
      activeBlockStore={options.activeBlockStore}
      onFocusBlock={options.onFocusBlock}
      withMainEditor={options.withMainEditor}
    />
  )
  await settleMount()
  return { emitted, markdown, ...utils }
}

function ExternalHarness({
  initialMarkdown,
  remoteMarkdown,
  emitted,
}: {
  initialMarkdown: string
  remoteMarkdown: string
  emitted: string[]
}) {
  const [markdown, setMarkdown] = React.useState(initialMarkdown)
  const handleChange = React.useCallback(
    (next: string) => {
      emitted.push(next)
      setMarkdown(next)
    },
    [emitted]
  )

  return (
    <>
      <button type="button" onClick={() => setMarkdown(remoteMarkdown)}>
        apply remote
      </button>
      <SplitScriptEditor
        markdown={markdown}
        onChange={handleChange}
        activeProfile={null}
        resolveAssetUrl={(ref) => `/api/assets/${ref}`}
        onUploadAsset={async (file) => ({
          path: `assets/${file.name}`,
          name: file.name,
        })}
        activeBlockId={null}
        onFocusBlock={() => {}}
      />
    </>
  )
}

const tlTextareas = () => screen.queryAllByLabelText(/^TL for /)

const lastDoc = (emitted: string[]) => parseComicScript(emitted[emitted.length - 1])

describe("SplitScriptEditor surgical page rendering", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test("mounts only the active page of a 20-page / 200-block chapter", async () => {
    await renderChapter()

    expect(tlTextareas()).toHaveLength(BLOCKS_PER_PAGE)
    expect(screen.getByLabelText("TL for p01_010")).toBeTruthy()
    expect(screen.queryByLabelText("TL for p02_001")).toBeNull()
    expect(screen.queryByLabelText("TL for p20_010")).toBeNull()

    const headings = screen.getAllByRole("heading", { level: 2 })
    expect(headings).toHaveLength(1)
    expect(headings[0].textContent).toContain("Page 01")
  })

  test("debounces keystrokes and flushes one serialized chapter", async () => {
    const { emitted } = await renderChapter()
    const handle = screen.getByRole("separator", {
      name: "Resize image and script panes",
    })
    expect(handle.getAttribute("tabindex")).toBe("0")
    const tl = screen.getByLabelText<HTMLTextAreaElement>("TL for p01_001")

    fireEvent.input(tl, { target: { value: "edited -001" } })
    expect(emitted).toHaveLength(0)

    act(() => {
      vi.advanceTimersByTime(60)
    })
    fireEvent.input(tl, { target: { value: "edited again -001" } })
    expect(emitted).toHaveLength(0)

    act(() => {
      vi.advanceTimersByTime(134)
    })
    expect(emitted).toHaveLength(0)

    act(() => {
      vi.advanceTimersByTime(2)
    })
    expect(emitted).toHaveLength(1)

    const doc = lastDoc(emitted)
    expect(doc.pages).toHaveLength(PAGE_COUNT)
    expect(doc.pages.flatMap((page) => page.blocks)).toHaveLength(
      PAGE_COUNT * BLOCKS_PER_PAGE
    )
    expect(doc.pages[0].blocks[0].tl).toBe("edited again -001")
    expect(doc.pages[0].blocks[9].tl).toBe("tl 01-010")
    expect(doc.pages[19].blocks[9].tl).toBe("tl 20-010")
    expect(tl.value).toBe("edited again -001")
  })

  test("flushes pending draft immediately on page switch without double-emitting", async () => {
    const { emitted } = await renderChapter()

    fireEvent.input(screen.getByLabelText("TL for p01_001"), {
      target: { value: "switch flush" },
    })
    fireEvent.click(screen.getByLabelText("Next Page"))

    expect(emitted).toHaveLength(1)
    expect(lastDoc(emitted).pages[0].blocks[0].tl).toBe("switch flush")

    expect(tlTextareas()).toHaveLength(BLOCKS_PER_PAGE)
    expect(screen.getByLabelText("TL for p02_001")).toBeTruthy()
    expect(screen.queryByLabelText("TL for p01_001")).toBeNull()

    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(emitted).toHaveLength(1)

    fireEvent.click(screen.getByLabelText("Previous Page"))
    expect(
      screen.getByLabelText<HTMLTextAreaElement>("TL for p01_001").value
    ).toBe("switch flush")
  })

  test("follows an external activeBlockId to its page and never snaps back", async () => {
    const markdown = buildChapter()
    const parsed = parseComicScript(markdown)
    const targetBlock = parsed.pages[14].blocks[3]

    const { emitted, rerender } = await renderChapter({ markdown })
    expect(screen.getByLabelText("TL for p01_001")).toBeTruthy()

    rerender(
      <Harness
        initialMarkdown={markdown}
        emitted={emitted}
        activeBlockId={targetBlock.id}
      />
    )

    expect(screen.getByLabelText(`TL for ${targetBlock.id}`)).toBeTruthy()
    expect(screen.queryByLabelText("TL for p01_001")).toBeNull()

    fireEvent.click(screen.getByLabelText("Next Page"))
    expect(screen.getByLabelText("TL for p16_001")).toBeTruthy()

    fireEvent.click(screen.getByLabelText("Previous Page"))
    expect(screen.getByLabelText(`TL for ${targetBlock.id}`)).toBeTruthy()
  })

  test("keeps a pending draft when a structural action runs in the same tick", async () => {
    const { emitted } = await renderChapter()

    fireEvent.input(screen.getByLabelText("TL for p01_002"), {
      target: { value: "draft survives" },
    })
    fireEvent.click(screen.getByRole("switch", { name: "Skip p01_002" }))

    expect(emitted.length).toBeGreaterThanOrEqual(1)
    const doc = lastDoc(emitted)
    expect(doc.pages[0].blocks[1].tl).toBe("draft survives")
    expect(doc.pages[0].blocks[1].skip).toBe(true)
    expect(doc.pages.flatMap((page) => page.blocks)).toHaveLength(
      PAGE_COUNT * BLOCKS_PER_PAGE
    )
  })

  test("rebases a pending draft on an unrelated external update", async () => {
    const markdown = buildChapter(2, 3)
    const remote = markdown.replace("tl 01-003", "remote tl 01-003")
    const emitted: string[] = []

    render(
      <ExternalHarness
        initialMarkdown={markdown}
        remoteMarkdown={remote}
        emitted={emitted}
      />
    )
    await settleMount()

    fireEvent.input(screen.getByLabelText("TL for p01_001"), {
      target: { value: "local edit -001" },
    })
    expect(emitted).toHaveLength(0)

    fireEvent.click(screen.getByRole("button", { name: "apply remote" }))

    expect(emitted).toHaveLength(1)
    const doc = lastDoc(emitted)
    expect(doc.pages[0].blocks[0].tl).toBe("local edit -001")
    expect(doc.pages[0].blocks[2].tl).toBe("remote tl 01-003")
    expect(
      screen.getByLabelText<HTMLTextAreaElement>("TL for p01_001").value
    ).toBe("local edit -001")
  })

  test("keeps orphan blocks editable outside the active page", async () => {
    await renderChapter({ markdown: buildChapter(2, 3, true) })

    expect(
      screen.getByRole("heading", { level: 2, name: /Orphan blocks/ })
    ).toBeTruthy()
    expect(screen.getByLabelText("TL for p00_900")).toBeTruthy()
    expect(tlTextareas()).toHaveLength(4)
  })

  test("adds a page and a block to the active page", async () => {
    const { emitted } = await renderChapter({ markdown: buildChapter(2, 3) })

    fireEvent.click(screen.getByRole("button", { name: "Add Page" }))
    const afterAddPage = lastDoc(emitted)
    expect(afterAddPage.pages).toHaveLength(3)
    expect(afterAddPage.pages[2].heading).toBe("Page 03")
    expect(screen.getByLabelText("TL for p03_001")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Add Block" }))
    const afterAddBlock = lastDoc(emitted)
    expect(afterAddBlock.pages[2].blocks.map((block) => block.id)).toEqual([
      "p03_001",
      "p03_002",
    ])
    expect(screen.getByLabelText("TL for p03_002")).toBeTruthy()
  })

  test("deleting the last block on Page 01 when Page 02 exists focuses the previous block on Page 01", async () => {
    const activeBlockStore = createActiveBlockStore("p01_002")
    const onFocusBlock = vi.fn((blockId: string | null) => {
      activeBlockStore.setActiveBlockId(blockId)
    })

    await renderChapter({
      markdown: buildChapter(2, 2),
      activeBlockStore,
      onFocusBlock,
      withMainEditor: true,
    })

    const deleteBtn = screen.getByRole("button", {
      name: "Delete block p01_002",
    })
    deleteBtn.focus()
    fireEvent.click(deleteBtn)

    expect(document.querySelector('[data-block-id="p01_002"]')).toBeNull()
    const prevCard = document.querySelector<HTMLElement>(
      '[data-block-id="p01_001"]'
    )
    expect(prevCard).not.toBeNull()
    expect(prevCard!.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(
      document.getElementById("main-editor")
    )
    expect(activeBlockStore.getSnapshot()).toBe("p01_001")
    expect(onFocusBlock).toHaveBeenLastCalledWith("p01_001")
  })

  test("deleting the sole block on Page 01 focuses Page 01 Add Block and clears activeBlockStore", async () => {
    const activeBlockStore = createActiveBlockStore("p01_001")
    const onFocusBlock = vi.fn((blockId: string | null) => {
      activeBlockStore.setActiveBlockId(blockId)
    })

    await renderChapter({
      markdown: buildChapter(2, 1),
      activeBlockStore,
      onFocusBlock,
      withMainEditor: true,
    })

    const deleteBtn = screen.getByRole("button", {
      name: "Delete block p01_001",
    })
    deleteBtn.focus()
    fireEvent.click(deleteBtn)

    expect(document.querySelector('[data-block-id="p01_001"]')).toBeNull()
    expect(screen.getByRole("heading", { level: 2 }).textContent).toContain(
      "Page 01"
    )
    const addBlockBtn = document.querySelector<HTMLElement>("[data-add-block]")
    expect(addBlockBtn).not.toBeNull()
    expect(document.activeElement).toBe(addBlockBtn)
    expect(document.activeElement).not.toBe(
      document.getElementById("main-editor")
    )
    expect(onFocusBlock).toHaveBeenCalledWith(null)
    expect(activeBlockStore.getSnapshot()).toBeNull()
  })

  test("deleting the last orphan block while viewing Page 02 focuses the first block of Page 02", async () => {
    const activeBlockStore = createActiveBlockStore(null)
    const onFocusBlock = vi.fn((blockId: string | null) => {
      activeBlockStore.setActiveBlockId(blockId)
    })

    await renderChapter({
      markdown: buildChapter(2, 2, true),
      activeBlockStore,
      onFocusBlock,
      withMainEditor: true,
    })

    fireEvent.click(screen.getByLabelText("Next Page"))
    expect(screen.getByLabelText("TL for p02_001")).toBeTruthy()
    expect(screen.queryByLabelText("TL for p01_001")).toBeNull()

    const deleteBtn = screen.getByRole("button", {
      name: "Delete block p00_900",
    })
    deleteBtn.focus()
    fireEvent.click(deleteBtn)

    expect(document.querySelector('[data-block-id="p00_900"]')).toBeNull()
    const page2FirstCard = document.querySelector<HTMLElement>(
      '[data-block-id="p02_001"]'
    )
    expect(page2FirstCard).not.toBeNull()
    expect(page2FirstCard!.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(
      document.getElementById("main-editor")
    )
    expect(activeBlockStore.getSnapshot()).toBe("p02_001")
    expect(onFocusBlock).toHaveBeenLastCalledWith("p02_001")
  })

  test("deleting the sole orphan block in a document with zero pages falls back to #main-editor and clears activeBlockStore", async () => {
    const activeBlockStore = createActiveBlockStore("p00_900")
    const onFocusBlock = vi.fn((blockId: string | null) => {
      activeBlockStore.setActiveBlockId(blockId)
    })

    await renderChapter({
      markdown: buildChapter(0, 0, true),
      activeBlockStore,
      onFocusBlock,
      withMainEditor: true,
    })

    expect(document.querySelector("[data-add-block]")).toBeNull()

    const deleteBtn = screen.getByRole("button", {
      name: "Delete block p00_900",
    })
    deleteBtn.focus()
    fireEvent.click(deleteBtn)

    expect(document.querySelector('[data-block-id="p00_900"]')).toBeNull()
    expect(document.activeElement).toBe(document.getElementById("main-editor"))
    expect(onFocusBlock).toHaveBeenCalledWith(null)
    expect(activeBlockStore.getSnapshot()).toBeNull()
  })

  test("Issue #111: standalone Previous Page and Next Page buttons retain focus with aria-disabled at page bounds", async () => {
    await renderChapter({ markdown: buildChapter(2, 2) })

    const prevBtn = screen.getByRole<HTMLButtonElement>("button", {
      name: "Previous Page",
    })
    const nextBtn = screen.getByRole<HTMLButtonElement>("button", {
      name: "Next Page",
    })

    // Page 1 of 2: Previous Page is aria-disabled, focusable, and not natively disabled.
    expect(prevBtn.hasAttribute("disabled")).toBe(false)
    expect(prevBtn.getAttribute("aria-disabled")).toBe("true")
    expect(prevBtn.getAttribute("data-disabled")).toBe("")
    expect(nextBtn.hasAttribute("disabled")).toBe(false)
    expect(nextBtn.getAttribute("aria-disabled")).toBeNull()
    expect(nextBtn.getAttribute("data-disabled")).toBeNull()

    // Activating Next Page on page 1 reaches the last page while keeping focus on Next Page.
    nextBtn.focus()
    expect(document.activeElement).toBe(nextBtn)
    fireEvent.click(nextBtn)

    expect(screen.getByLabelText("TL for p02_001")).toBeTruthy()
    expect(document.activeElement).toBe(nextBtn)
    expect(nextBtn.hasAttribute("disabled")).toBe(false)
    expect(nextBtn.getAttribute("aria-disabled")).toBe("true")
    expect(nextBtn.getAttribute("data-disabled")).toBe("")
    expect(prevBtn.getAttribute("aria-disabled")).toBeNull()

    // Pressing Next Page again at the upper bound is a no-op and keeps focus on Next Page.
    fireEvent.click(nextBtn)
    fireEvent.keyDown(nextBtn, { key: "Enter" })
    fireEvent.keyDown(nextBtn, { key: " " })
    expect(screen.getByLabelText("TL for p02_001")).toBeTruthy()
    expect(document.activeElement).toBe(nextBtn)

    // Activating Previous Page on page 2 reaches page 1 while keeping focus on Previous Page.
    prevBtn.focus()
    expect(document.activeElement).toBe(prevBtn)
    fireEvent.click(prevBtn)

    expect(screen.getByLabelText("TL for p01_001")).toBeTruthy()
    expect(document.activeElement).toBe(prevBtn)
    expect(prevBtn.hasAttribute("disabled")).toBe(false)
    expect(prevBtn.getAttribute("aria-disabled")).toBe("true")
    expect(prevBtn.getAttribute("data-disabled")).toBe("")
    expect(nextBtn.getAttribute("aria-disabled")).toBeNull()

    // Pressing Previous Page again at the lower bound is a no-op and keeps focus on Previous Page.
    fireEvent.click(prevBtn)
    fireEvent.keyDown(prevBtn, { key: "Enter" })
    fireEvent.keyDown(prevBtn, { key: " " })
    expect(screen.getByLabelText("TL for p01_001")).toBeTruthy()
    expect(document.activeElement).toBe(prevBtn)
  })
})
