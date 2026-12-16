import { parseComicScript } from "@havoc/shared"
import { act, fireEvent, render, screen } from "@testing-library/react"
import * as React from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { SplitScriptEditor } from "../components/SplitScriptEditor"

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
}: {
  initialMarkdown: string
  emitted: string[]
  activeBlockId?: string | null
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
      onFocusBlock={() => {}}
    />
  )
}

// ui-sdk gives the resize handle its tabindex in a microtask after mount, before
// its deferred focus check runs; advancing fake timers first would outrun that.
const settleMount = () => act(async () => {})

async function renderChapter(options: {
  markdown?: string
  activeBlockId?: string | null
} = {}) {
  const emitted: string[] = []
  const markdown = options.markdown ?? buildChapter()
  const utils = render(
    <Harness
      initialMarkdown={markdown}
      emitted={emitted}
      activeBlockId={options.activeBlockId ?? null}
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
})
