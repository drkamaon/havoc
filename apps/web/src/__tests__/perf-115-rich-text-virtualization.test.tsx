import {
  normalizeNewlines,
  parseComicScript,
  parseFrontmatter,
} from "@havoc/shared"
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $isParagraphNode,
  type LexicalEditor,
} from "lexical"
import * as React from "react"
import { describe, expect, test, vi } from "vitest"
import type {
  EditorFocusRequest,
  MarkdownChangeMeta,
} from "../components/types"
import {
  LexicalObsidianEditor,
  type EditorToolbarAction,
  type RichEditorHandle,
} from "../editor/LexicalObsidianEditor"
import { splitTopLevelMarkdownBlocks } from "../editor/lexicalBlockSync"
import {
  applyTextRangePatchSafe,
  bodyPatchToDiffRange,
  computeBodyDiffRange,
  computeSectionLayout,
  getFullPartitionCallCount,
  invertTextRangePatch,
  partitionDocumentSections,
  patchDocumentSectionsIncremental,
  resetFullPartitionCallCount,
  resolveFastFullMarkdownPatch,
  shouldVirtualizeSections,
  type DocumentSection,
} from "../editor/lexicalSectionWindow"

function buildComicScript(pageCount: number, blocksPerPage = 7): string {
  const pages: string[] = []
  for (let p = 1; p <= pageCount; p++) {
    const pNum = String(p).padStart(2, "0")
    const blocks: string[] = []
    for (let b = 1; b <= blocksPerPage; b++) {
      const bNum = String(b).padStart(3, "0")
      blocks.push(
        `### p${pNum}_${bNum} \`bubble\`\n> Source line P${pNum} B${bNum}\n\n[n]Translation P${pNum} B${bNum}`
      )
    }
    pages.push(`## Page ${pNum}\n\n![[p${pNum}.png]]\n\n${blocks.join("\n\n")}`)
  }
  return [
    "---",
    "chapter: ch115",
    "src: ja",
    "tgt: vi",
    "status: draft",
    "---",
    "",
    pages.join("\n\n"),
    "",
  ].join("\n")
}

function buildLongProseMarkdown(paragraphCount: number): string {
  const paras: string[] = ["# Long Prose Document"]
  for (let i = 1; i <= paragraphCount; i++) {
    paras.push(
      `Paragraph ${String(i).padStart(3, "0")}: This is a standalone non-comic markdown paragraph with **bold** and *italic* text.`
    )
  }
  return `${paras.join("\n\n")}\n`
}

async function flushAnimationFrames(count = 2) {
  for (let i = 0; i < count; i++) {
    await new Promise<void>((resolve) => {
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => resolve())
      } else {
        setTimeout(resolve, 0)
      }
    })
  }
}

function setViewportMetrics(
  viewport: HTMLElement,
  clientHeight: number,
  scrollTop = 0
) {
  Object.defineProperty(viewport, "clientHeight", {
    configurable: true,
    value: clientHeight,
  })
  viewport.scrollTop = scrollTop
}

describe("Issue #115 — Viewport-windowed section virtualization for Rich Text editor", () => {
  test("partitionDocumentSections reproduces comic scripts (with preamble) and non-comic prose byte-for-byte", () => {
    const comicWithPreamble = [
      "---",
      "chapter: ch01",
      "src: ja",
      "tgt: vi",
      "---",
      "",
      "# Chapter Intro",
      "",
      "Leading preamble note.",
      "",
      "## Page 01",
      "",
      "![[p01.png]]",
      "",
      "### p01_001 `bubble`",
      "> Src 1",
      "",
      "[n]TL 1",
      "",
      "## Page 02",
      "",
      "![[p02.png]]",
      "",
      "### p02_001 `bubble`",
      "> Src 2",
      "",
      "[n]TL 2",
      "",
    ].join("\n")

    const fm = parseFrontmatter(comicWithPreamble)
    const body = fm.body.replace(/^\n+/, "").replace(/\n$/, "")
    const parsedDoc = parseComicScript(comicWithPreamble)
    const leadingStripped = fm.body.length - fm.body.replace(/^\n+/, "").length
    const bodyCharOffset =
      comicWithPreamble.length - fm.body.length + leadingStripped

    const withParsed = partitionDocumentSections(body, {
      bodyStartLine: fm.bodyStartLine + leadingStripped,
      bodyCharOffset,
      parsedDoc,
    })
    expect(withParsed.map((s) => s.kind)).toEqual(["preamble", "page", "page"])
    expect(
      withParsed.map((s) => body.slice(s.startOffset, s.endOffset)).join("")
    ).toBe(body)

    // Without parsedDoc (standalone caller) produces identical spans
    const withoutParsed = partitionDocumentSections(body, {
      bodyStartLine: fm.bodyStartLine + leadingStripped,
    })
    expect(withoutParsed.map((s) => s.kind)).toEqual([
      "preamble",
      "page",
      "page",
    ])
    expect(
      withoutParsed.map((s) => body.slice(s.startOffset, s.endOffset)).join("")
    ).toBe(body)
    expect(withoutParsed.map((s) => [s.startOffset, s.endOffset])).toEqual(
      withParsed.map((s) => [s.startOffset, s.endOffset])
    )

    // Long non-comic markdown (260 paragraphs, no `## Page` headings)
    const prose = buildLongProseMarkdown(260)
    const proseBody = normalizeNewlines(prose).replace(/\n$/, "")
    const proseSections = partitionDocumentSections(proseBody)
    expect(shouldVirtualizeSections(proseSections)).toBe(true)
    expect(proseSections.length).toBeGreaterThanOrEqual(10)
    expect(
      proseSections
        .map((s) => proseBody.slice(s.startOffset, s.endOffset))
        .join("")
    ).toBe(proseBody)
  })

  test("opening a 100-page comic script (~2,200 blocks) mounts only bounded visible + overscan window and unmounts off-screen embeds", async () => {
    const md100 = buildComicScript(100, 7)
    const parsedDoc = parseComicScript(md100)
    const resolveAssetUrl = vi.fn((ref: string) => `/assets/${ref}`)

    render(
      <LexicalObsidianEditor
        docKey="chapters/ch100.md"
        markdown={md100}
        parsedDoc={parsedDoc}
        onChange={vi.fn()}
        onOpenWikilink={vi.fn()}
        resolveAssetUrl={resolveAssetUrl}
      />
    )

    const viewport = screen.getByLabelText("Rich text viewport")
    const editable = screen.getByLabelText("Rich text editor")

    await waitFor(() => {
      expect(editable.querySelector("h2")?.textContent).toBe("Page 01")
    })

    expect(viewport.getAttribute("data-virtualized")).toBe("true")
    expect(viewport.getAttribute("data-total-sections")).toBe("100")

    // Only a bounded window of sections (3–6 pages) is mounted — NOT 100 pages!
    const h2sAtTop = Array.from(editable.querySelectorAll("h2")).map(
      (el) => el.textContent
    )
    expect(h2sAtTop.length).toBeGreaterThanOrEqual(3)
    expect(h2sAtTop.length).toBeLessThanOrEqual(6)
    expect(h2sAtTop[0]).toBe("Page 01")
    expect(editable.textContent).not.toContain("Page 50")
    expect(editable.textContent).not.toContain("Page 100")

    // DOM top-level block count is bounded (far below ~2,200 blocks in 100 pages)
    expect(editable.children.length).toBeLessThan(200)

    // Only embeds in the mounted window are rendered; off-screen embeds are NOT mounted
    const imgsAtTop = Array.from(editable.querySelectorAll("img")).map((img) =>
      img.getAttribute("alt")
    )
    expect(imgsAtTop).toContain("p01.png")
    expect(imgsAtTop).not.toContain("p50.png")
    expect(imgsAtTop).not.toContain("p99.png")

    // Bottom spacer preserves scroll height while top spacer is absent at top
    expect(
      viewport.querySelector('[data-lexical-spacer="top"]')
    ).toBeNull()
    const bottomSpacer = viewport.querySelector(
      '[data-lexical-spacer="bottom"]'
    ) as HTMLElement
    expect(bottomSpacer).toBeTruthy()
    expect(Number.parseInt(bottomSpacer.style.height, 10)).toBeGreaterThan(10000)

    // Scroll down to Page 50 -> Page 01 & its embed unmount cleanly; Page 50 mounts
    const fm = parseFrontmatter(md100)
    const body = fm.body.replace(/^\n+/, "").replace(/\n$/, "")
    const sections = partitionDocumentSections(body)
    const layout = computeSectionLayout(sections, new Map())
    setViewportMetrics(viewport, 720, layout.offsets[49])

    await act(async () => {
      fireEvent.scroll(viewport)
      await flushAnimationFrames(3)
    })

    await waitFor(() => {
      expect(editable.textContent).toContain("Page 50")
    })
    const h2sAtMid = Array.from(editable.querySelectorAll("h2")).map(
      (el) => el.textContent
    )
    expect(h2sAtMid.length).toBeGreaterThanOrEqual(3)
    expect(h2sAtMid.length).toBeLessThanOrEqual(7)
    expect(h2sAtMid).toContain("Page 50")
    expect(editable.textContent).not.toContain("Page 01")

    const imgsAtMid = Array.from(editable.querySelectorAll("img")).map((img) =>
      img.getAttribute("alt")
    )
    expect(imgsAtMid).toContain("p50.png")
    expect(imgsAtMid).not.toContain("p01.png")
    expect(viewport.querySelector('[data-lexical-spacer="top"]')).toBeTruthy()
    expect(viewport.querySelector('[data-lexical-spacer="bottom"]')).toBeTruthy()
  })

  test("long non-comic markdown files (260 paragraphs, no ## Page headings) virtualize cleanly with exact round-trip parity", async () => {
    const proseMd = buildLongProseMarkdown(260)
    const changes: Array<{ next: string; meta?: MarkdownChangeMeta }> = []
    let activeEditor: LexicalEditor | null = null

    const actions: EditorToolbarAction[] = [
      {
        id: "edit-first-para",
        label: "Edit First Para",
        onRun: (editor) => {
          activeEditor = editor
          editor.update(() => {
            const p = $getRoot().getChildren()[1]
            if ($isParagraphNode(p)) {
              p.append($createTextNode(" [EDITED]"))
            }
          })
        },
      },
    ]

    render(
      <LexicalObsidianEditor
        docKey="notes/long-prose.md"
        markdown={proseMd}
        onChange={(next, meta) => changes.push({ next, meta })}
        onOpenWikilink={vi.fn()}
        resolveAssetUrl={(r) => r}
        extraActions={actions}
      />
    )

    const viewport = screen.getByLabelText("Rich text viewport")
    const editable = screen.getByLabelText("Rich text editor")

    await waitFor(() => {
      expect(editable.textContent).toContain("Paragraph 001:")
    })

    expect(viewport.getAttribute("data-virtualized")).toBe("true")
    expect(editable.textContent).not.toContain("Paragraph 260:")
    expect(editable.children.length).toBeLessThan(120)

    // Edit mounted paragraph and flush via blur
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Edit First Para" }))
    })
    expect(activeEditor).toBeTruthy()
    await act(async () => {
      fireEvent.blur(editable)
    })

    expect(changes.length).toBe(1)
    const { next, meta } = changes[0]
    expect(next).toContain("Paragraph 001:")
    expect(next).toContain("[EDITED]")
    expect(next).toContain("Paragraph 260:")
    expect(meta?.patch).toBeTruthy()
    const p = meta!.patch!
    expect(
      proseMd.slice(0, p.index) + p.insert + proseMd.slice(p.index + p.remove)
    ).toBe(next)
  })

  test("typing in a scrolled mounted window emits exact document-offset TextRangePatch without corrupting off-screen sections", async () => {
    const md40 = buildComicScript(40, 4)
    const fm = parseFrontmatter(md40)
    const body = fm.body.replace(/^\n+/, "").replace(/\n$/, "")
    const sections = partitionDocumentSections(body)
    const layout = computeSectionLayout(sections, new Map())

    const emitted: Array<{ next: string; meta?: MarkdownChangeMeta }> = []
    const actions: EditorToolbarAction[] = [
      {
        id: "edit-p25",
        label: "Edit P25",
        onRun: (editor) => {
          editor.update(() => {
            const children = $getRoot().getChildren()
            const target = children.find((node) =>
              node.getTextContent().includes("Translation P25 B001")
            )
            if (target && $isParagraphNode(target)) {
              target.append($createTextNode(" — Verified P25"))
            }
          })
        },
      },
    ]

    function Harness() {
      const [md, setMd] = React.useState(md40)
      return (
        <LexicalObsidianEditor
          docKey="chapters/ch40.md"
          markdown={md}
          onChange={(next, meta) => {
            emitted.push({ next, meta })
            setMd(next)
          }}
          onOpenWikilink={vi.fn()}
          resolveAssetUrl={(r) => `/assets/${r}`}
          extraActions={actions}
        />
      )
    }

    render(<Harness />)

    const viewport = screen.getByLabelText("Rich text viewport")
    const editable = screen.getByLabelText("Rich text editor")
    await waitFor(() => {
      expect(editable.textContent).toContain("Page 01")
    })

    // Scroll to Page 25
    setViewportMetrics(viewport, 720, layout.offsets[24])
    await act(async () => {
      fireEvent.scroll(viewport)
      await flushAnimationFrames(3)
    })
    await waitFor(() => {
      expect(editable.textContent).toContain("Translation P25 B001")
    })

    // Edit Page 25 and flush via blur
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Edit P25" }))
    })
    await act(async () => {
      fireEvent.blur(editable)
    })

    expect(emitted).toHaveLength(1)
    const { next, meta } = emitted[0]
    expect(meta?.patch).toBeTruthy()
    const patch = meta!.patch!

    // Exact document-offset TextRangePatch reconstruction
    const reconstructed =
      md40.slice(0, patch.index) +
      patch.insert +
      md40.slice(patch.index + patch.remove)
    expect(reconstructed).toBe(next)
    expect(next).toContain("[n]Translation P25 B001 — Verified P25")

    // Off-screen sections above (Page 01..Page 20) and below (Page 30..Page 40)
    // plus frontmatter & embeds remain 100% byte-for-byte intact!
    const page21Start = md40.indexOf("## Page 21")
    const page30Start = md40.indexOf("## Page 30")
    expect(next.slice(0, page21Start)).toBe(md40.slice(0, page21Start))
    expect(next.slice(next.indexOf("## Page 30"))).toBe(md40.slice(page30Start))
    expect(patch.index).toBeGreaterThanOrEqual(page21Start)

    // Second edit inside Page 25 (with warm blockCache) emits a pinpoint patch strictly inside Page 25!
    const prevMd = next
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Edit P25" }))
    })
    await act(async () => {
      fireEvent.blur(editable)
    })
    expect(emitted).toHaveLength(2)
    const second = emitted[1]
    expect(second.meta?.patch).toBeTruthy()
    const p2 = second.meta!.patch!
    expect(
      prevMd.slice(0, p2.index) + p2.insert + prevMd.slice(p2.index + p2.remove)
    ).toBe(second.next)
    expect(p2.index).toBeGreaterThan(prevMd.indexOf("## Page 25"))
    expect(p2.index).toBeLessThan(prevMd.indexOf("## Page 26"))
  })

  test("active caret and IME composition pin the focused section against unmounting when scrolling away", async () => {
    const md30 = buildComicScript(30, 3)
    const fm = parseFrontmatter(md30)
    const body = fm.body.replace(/^\n+/, "").replace(/\n$/, "")
    const sections = partitionDocumentSections(body)
    const layout = computeSectionLayout(sections, new Map())

    render(
      <LexicalObsidianEditor
        docKey="chapters/pin.md"
        markdown={md30}
        onChange={vi.fn()}
        onOpenWikilink={vi.fn()}
        resolveAssetUrl={(r) => `/assets/${r}`}
      />
    )

    const viewport = screen.getByLabelText("Rich text viewport")
    const editable = screen.getByLabelText("Rich text editor")
    await waitFor(() => {
      expect(editable.querySelector("h2")?.textContent).toBe("Page 01")
    })

    const page1HeadingBefore = editable.querySelector("h2")
    expect(page1HeadingBefore).toBeTruthy()

    // 1. Active caret focus in Page 01 -> scrolling away to Page 20 keeps Page 01 mounted & identical
    await act(async () => {
      fireEvent.focus(editable)
    })
    setViewportMetrics(viewport, 720, layout.offsets[19])
    await act(async () => {
      fireEvent.scroll(viewport)
      await flushAnimationFrames(3)
    })

    expect(editable.textContent).toContain("Page 01")
    expect(editable.querySelector("h2")).toBe(page1HeadingBefore)

    // 2. Blur releases pin -> Page 01 unmounts cleanly, leaving bounded window around Page 20
    await act(async () => {
      fireEvent.blur(editable)
      await flushAnimationFrames(3)
    })
    await waitFor(() => {
      expect(editable.textContent).toContain("Page 20")
      expect(editable.textContent).not.toContain("Page 01")
    })

    // 3. Active IME composition in Page 20 -> scrolling back to Page 01 freezes window until compositionend
    const page20HeadingBefore = Array.from(editable.querySelectorAll("h2")).find(
      (h) => h.textContent === "Page 20"
    )
    expect(page20HeadingBefore).toBeTruthy()

    await act(async () => {
      fireEvent.focus(editable)
      fireEvent.compositionStart(editable)
    })
    setViewportMetrics(viewport, 720, 0)
    await act(async () => {
      fireEvent.scroll(viewport)
      await flushAnimationFrames(3)
    })

    // During active IME composition, window is completely frozen — Page 20 stays untouched!
    expect(editable.textContent).toContain("Page 20")
    expect(editable.textContent).not.toContain("Page 01")
    const page20HeadingDuringIme = Array.from(
      editable.querySelectorAll("h2")
    ).find((h) => h.textContent === "Page 20")
    expect(page20HeadingDuringIme).toBe(page20HeadingBefore)

    // compositionEnd + blur releases the pin and mounts Page 01
    await act(async () => {
      fireEvent.compositionEnd(editable)
      fireEvent.blur(editable)
      await flushAnimationFrames(3)
    })
    await waitFor(() => {
      expect(editable.textContent).toContain("Page 01")
      expect(editable.textContent).not.toContain("Page 20")
    })
  })

  test("remote/external updates targeting off-screen sections update canonical state without touching mounted Lexical DOM, and appear on scroll", async () => {
    const md40 = buildComicScript(40, 3)
    const fm = parseFrontmatter(md40)
    const body = fm.body.replace(/^\n+/, "").replace(/\n$/, "")
    const sections = partitionDocumentSections(body)
    const layout = computeSectionLayout(sections, new Map())

    const { rerender } = render(
      <LexicalObsidianEditor
        docKey="chapters/collab.md"
        markdown={md40}
        onChange={vi.fn()}
        onOpenWikilink={vi.fn()}
        resolveAssetUrl={(r) => `/assets/${r}`}
      />
    )

    const viewport = screen.getByLabelText("Rich text viewport")
    const editable = screen.getByLabelText("Rich text editor")
    await waitFor(() => {
      expect(editable.querySelector("h2")?.textContent).toBe("Page 01")
      expect(editable.querySelector("img")?.getAttribute("alt")).toBe("p01.png")
    })

    const h2Before = editable.querySelector("h2")
    const imgBefore = editable.querySelector("img")

    // Remote collaborator edits Page 35 (strictly AFTER mounted window [0..4])
    const remoteUpdatedAfter = md40.replace(
      "[n]Translation P35 B001",
      "[n]REMOTE EDIT ON PAGE 35"
    )
    rerender(
      <LexicalObsidianEditor
        docKey="chapters/collab.md"
        markdown={remoteUpdatedAfter}
        onChange={vi.fn()}
        onOpenWikilink={vi.fn()}
        resolveAssetUrl={(r) => `/assets/${r}`}
      />
    )

    await act(async () => {
      await flushAnimationFrames(2)
    })

    // Mounted Lexical DOM and embed are 100% untouched!
    expect(editable.querySelector("h2")).toBe(h2Before)
    expect(editable.querySelector("img")).toBe(imgBefore)

    // Now scroll to Page 35 -> the remote edit appears immediately!
    setViewportMetrics(viewport, 720, layout.offsets[34])
    await act(async () => {
      fireEvent.scroll(viewport)
      await flushAnimationFrames(3)
    })

    await waitFor(() => {
      expect(editable.textContent).toContain("REMOTE EDIT ON PAGE 35")
    })

    const h2Page35Before = Array.from(editable.querySelectorAll("h2")).find(
      (el) => el.textContent === "Page 35"
    )
    expect(h2Page35Before).toBeTruthy()

    // Remote collaborator edits Page 01 (strictly BEFORE mounted window around Page 35)
    const remoteUpdatedBefore = remoteUpdatedAfter.replace(
      "[n]Translation P01 B001",
      "[n]REMOTE EDIT ON PAGE 01"
    )
    rerender(
      <LexicalObsidianEditor
        docKey="chapters/collab.md"
        markdown={remoteUpdatedBefore}
        onChange={vi.fn()}
        onOpenWikilink={vi.fn()}
        resolveAssetUrl={(r) => `/assets/${r}`}
      />
    )
    await act(async () => {
      await flushAnimationFrames(2)
    })

    // Page 35 DOM node stays 100% untouched!
    const h2Page35After = Array.from(editable.querySelectorAll("h2")).find(
      (el) => el.textContent === "Page 35"
    )
    expect(h2Page35After).toBe(h2Page35Before)

    // Scroll back to Page 01 -> remote edit on Page 01 is rendered!
    setViewportMetrics(viewport, 720, 0)
    await act(async () => {
      fireEvent.scroll(viewport)
      await flushAnimationFrames(3)
    })
    await waitFor(() => {
      expect(editable.textContent).toContain("REMOTE EDIT ON PAGE 01")
    })
  })

  test("typing in Section 1 -> scrolling to Section 50 -> typing -> Undo/Redo restores edits cleanly across section unmounts/remounts", async () => {
    const md60 = buildComicScript(60, 3)
    const fm = parseFrontmatter(md60)
    const body = fm.body.replace(/^\n+/, "").replace(/\n$/, "")
    const sections = partitionDocumentSections(body)
    const layout = computeSectionLayout(sections, new Map())

    const handleRef: React.MutableRefObject<RichEditorHandle | null> = {
      current: null,
    }
    const patchLog: Array<{ next: string; meta?: MarkdownChangeMeta }> = []
    let latestMd = md60

    const actions: EditorToolbarAction[] = [
      {
        id: "edit-page-1",
        label: "Edit Page 1",
        onRun: (editor) => {
          editor.update(() => {
            const target = $getRoot()
              .getChildren()
              .find((n) => n.getTextContent().includes("Translation P01 B001"))
            if (target && $isParagraphNode(target)) {
              target.append($createTextNode(" [S1-EDIT]"))
            }
          })
        },
      },
      {
        id: "edit-page-50",
        label: "Edit Page 50",
        onRun: (editor) => {
          editor.update(() => {
            const target = $getRoot()
              .getChildren()
              .find((n) => n.getTextContent().includes("Translation P50 B001"))
            if (target && $isParagraphNode(target)) {
              target.append($createTextNode(" [S50-EDIT]"))
            }
          })
        },
      },
    ]

    function Harness() {
      const [md, setMd] = React.useState(md60)
      return (
        <LexicalObsidianEditor
          docKey="chapters/undo-cross.md"
          markdown={md}
          shellHandleRef={handleRef}
          onChange={(next, meta) => {
            // Verify every single emitted TextRangePatch reconstructs exact markdown (Yjs safety)
            if (meta?.patch) {
              const p = meta.patch
              const applied =
                latestMd.slice(0, p.index) +
                p.insert +
                latestMd.slice(p.index + p.remove)
              expect(applied).toBe(next)
            }
            latestMd = next
            patchLog.push({ next, meta })
            setMd(next)
          }}
          onOpenWikilink={vi.fn()}
          resolveAssetUrl={(r) => `/assets/${r}`}
          extraActions={actions}
        />
      )
    }

    render(<Harness />)

    const viewport = screen.getByLabelText("Rich text viewport")
    const editable = screen.getByLabelText("Rich text editor")
    await waitFor(() => {
      expect(editable.textContent).toContain("Translation P01 B001")
    })

    // Step 1: Type in Section 1 and flush
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Edit Page 1" }))
    })
    await act(async () => {
      fireEvent.blur(editable)
    })
    expect(latestMd).toContain("[S1-EDIT]")

    // Step 2: Scroll to Section 50 (Page 1 unmounts, Page 50 mounts)
    setViewportMetrics(viewport, 720, layout.offsets[49])
    await act(async () => {
      fireEvent.scroll(viewport)
      await flushAnimationFrames(3)
    })
    await waitFor(() => {
      expect(editable.textContent).toContain("Translation P50 B001")
      expect(editable.textContent).not.toContain("Page 01")
    })

    // Step 3: Type in Section 50 and flush
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Edit Page 50" }))
    })
    await act(async () => {
      fireEvent.blur(editable)
    })
    expect(latestMd).toContain("[S1-EDIT]")
    expect(latestMd).toContain("[S50-EDIT]")

    // Step 4: Undo #1 -> undoes Section 50 edit while keeping Section 1 edit intact
    await act(async () => {
      handleRef.current?.undo()
      await flushAnimationFrames(2)
    })
    expect(latestMd).toContain("[S1-EDIT]")
    expect(latestMd).not.toContain("[S50-EDIT]")
    expect(editable.textContent).not.toContain("[S50-EDIT]")

    // Step 5: Undo #2 -> scrolls back, hydrates Section 1, and undoes Section 1 edit
    await act(async () => {
      handleRef.current?.undo()
      await flushAnimationFrames(2)
    })
    expect(latestMd).toBe(md60)
    await waitFor(() => {
      expect(editable.textContent).toContain("Translation P01 B001")
      expect(editable.textContent).not.toContain("[S1-EDIT]")
    })

    // Step 6: Redo #1 -> restores Section 1 edit
    await act(async () => {
      handleRef.current?.redo()
      await flushAnimationFrames(2)
    })
    expect(latestMd).toContain("[S1-EDIT]")
    expect(latestMd).not.toContain("[S50-EDIT]")
    expect(editable.textContent).toContain("[S1-EDIT]")

    // Step 7: Redo #2 -> scrolls to Section 50, hydrates it, and restores Section 50 edit
    await act(async () => {
      handleRef.current?.redo()
      await flushAnimationFrames(2)
    })
    expect(latestMd).toContain("[S1-EDIT]")
    expect(latestMd).toContain("[S50-EDIT]")
    await waitFor(() => {
      expect(editable.textContent).toContain("[S50-EDIT]")
    })
  })

  test("focusRequest targeting Page 80 (by blockId and by line) scrolls to, hydrates, and focuses Page 80 under StrictMode", async () => {
    const md100 = buildComicScript(100, 3)
    const parsedDoc = parseComicScript(md100)
    const page80 = parsedDoc.pages[79]
    expect(page80.heading).toBe("Page 80")

    const focusByBlockId: EditorFocusRequest = {
      seq: 1,
      blockId: "p80_002",
      consumed: false,
    }

    const { rerender } = render(
      <React.StrictMode>
        <LexicalObsidianEditor
          docKey="chapters/ch100-focus.md"
          markdown={md100}
          parsedDoc={parsedDoc}
          focusRequest={focusByBlockId}
          onChange={vi.fn()}
          onOpenWikilink={vi.fn()}
          resolveAssetUrl={(r) => `/assets/${r}`}
        />
      </React.StrictMode>
    )

    const viewport = screen.getByLabelText("Rich text viewport")
    const editable = screen.getByLabelText("Rich text editor")

    await act(async () => {
      await flushAnimationFrames(3)
    })

    await waitFor(() => {
      expect(focusByBlockId.consumed).toBe(true)
      expect(editable.textContent).toContain("Page 80")
      expect(editable.textContent).toContain("p80_002")
    })
    expect(document.activeElement).toBe(editable)
    expect(viewport.scrollTop).toBeGreaterThan(0)
    expect(editable.textContent).not.toContain("Page 01")

    // Now test jumping by line number to Page 20
    const page20 = parsedDoc.pages[19]
    const focusByLine: EditorFocusRequest = {
      seq: 2,
      line: page20.line,
      consumed: false,
    }

    rerender(
      <React.StrictMode>
        <LexicalObsidianEditor
          docKey="chapters/ch100-focus.md"
          markdown={md100}
          parsedDoc={parsedDoc}
          focusRequest={focusByLine}
          onChange={vi.fn()}
          onOpenWikilink={vi.fn()}
          resolveAssetUrl={(r) => `/assets/${r}`}
        />
      </React.StrictMode>
    )

    await act(async () => {
      await flushAnimationFrames(3)
    })

    await waitFor(() => {
      expect(focusByLine.consumed).toBe(true)
      expect(editable.textContent).toContain("Page 20")
    })
    expect(document.activeElement).toBe(editable)
    expect(editable.textContent).not.toContain("Page 80")
  })

  test("scroll anchoring compensates scrollTop when an above-viewport mounted section grows (e.g. embed image loads)", async () => {
    const md20 = buildComicScript(20, 3)
    const fm = parseFrontmatter(md20)
    const body = fm.body.replace(/^\n+/, "").replace(/\n$/, "")
    const sections = partitionDocumentSections(body)
    const layout = computeSectionLayout(sections, new Map())

    render(
      <LexicalObsidianEditor
        docKey="chapters/anchor.md"
        markdown={md20}
        onChange={vi.fn()}
        onOpenWikilink={vi.fn()}
        resolveAssetUrl={(r) => `/assets/${r}`}
      />
    )

    const viewport = screen.getByLabelText("Rich text viewport")
    const editable = screen.getByLabelText("Rich text editor")
    await waitFor(() => {
      expect(editable.textContent).toContain("Page 01")
    })

    // Scroll to Page 10 (mounted window covers ~Page 8..Page 12)
    const initialScrollTop = layout.offsets[9]
    setViewportMetrics(viewport, 720, initialScrollTop)
    await act(async () => {
      fireEvent.scroll(viewport)
      await flushAnimationFrames(3)
    })
    await waitFor(() => {
      expect(editable.textContent).toContain("Page 10")
      expect(editable.textContent).toContain("Page 08")
    })

    // Mock layout geometry so Page 08 (above viewport) grows by +200px when its image loads
    const mountedRangeAttr = viewport.getAttribute("data-mounted-sections")!
    const [mStart, mEnd] = mountedRangeAttr.split("-").map(Number)
    const h2Els = Array.from(editable.querySelectorAll("h2"))
    let runningTop = 0
    const heightsByHeading = new Map<string, number>()
    for (let s = mStart; s <= mEnd; s++) {
      const base = sections[s].estimatedHeight
      // Page at mStart (above Page 10) grows by +200px
      const h = s === mStart ? base + 200 : base
      heightsByHeading.set(sections[s].heading!, h)
    }

    const totalMockHeight = Array.from(heightsByHeading.values()).reduce(
      (a, b) => a + b,
      0
    )
    vi.spyOn(editable, "getBoundingClientRect").mockReturnValue({
      top: 0,
      bottom: totalMockHeight,
      height: totalMockHeight,
      left: 0,
      right: 700,
      width: 700,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect)

    for (const h2 of h2Els) {
      const top = runningTop
      const h = heightsByHeading.get(h2.textContent!.trim()) ?? 400
      vi.spyOn(h2, "getBoundingClientRect").mockReturnValue({
        top,
        bottom: top + 40,
        height: 40,
        left: 0,
        right: 700,
        width: 700,
        x: 0,
        y: top,
        toJSON: () => ({}),
      } as DOMRect)
      runningTop += h
    }

    const firstImg = editable.querySelector("img")
    expect(firstImg).toBeTruthy()
    await act(async () => {
      fireEvent.load(firstImg!)
      await flushAnimationFrames(3)
    })

    // scrollTop was anchored upward by +200px so Page 10 stays visually stationary!
    expect(Math.round(viewport.scrollTop - initialScrollTop)).toBe(200)
  })

  test("short documents (<= 3 sections) remain non-virtualized with zero spacers", async () => {
    const shortMd = buildComicScript(3, 2)
    render(
      <LexicalObsidianEditor
        docKey="chapters/short.md"
        markdown={shortMd}
        onChange={vi.fn()}
        onOpenWikilink={vi.fn()}
        resolveAssetUrl={(r) => `/assets/${r}`}
      />
    )

    const viewport = screen.getByLabelText("Rich text viewport")
    const editable = screen.getByLabelText("Rich text editor")
    await waitFor(() => {
      expect(editable.textContent).toContain("Page 03")
    })
    expect(viewport.getAttribute("data-virtualized")).toBe("false")
    expect(viewport.querySelector('[data-lexical-spacer="top"]')).toBeNull()
    expect(viewport.querySelector('[data-lexical-spacer="bottom"]')).toBeNull()
    expect(editable.querySelectorAll("h2").length).toBe(3)
  })
})

function extractNormalizedBody(md: string): {
  body: string
  bodyStartLine: number
  frontmatterPrefix: string
} {
  const fm = parseFrontmatter(md)
  const rawBody =
    fm.hasFrontmatter && !fm.error
      ? fm.body.replace(/^\n+/, "")
      : normalizeNewlines(md)
  const leadingStripped =
    fm.hasFrontmatter && !fm.error ? fm.body.length - rawBody.length : 0
  const body = normalizeNewlines(rawBody).replace(/\n$/, "")
  const bodyStartLine =
    fm.hasFrontmatter && !fm.error ? fm.bodyStartLine + leadingStripped : 1
  const frontmatterPrefix =
    fm.hasFrontmatter && !fm.error ? `---\n${fm.rawFrontmatter}\n---\n\n` : ""
  return { body, bodyStartLine, frontmatterPrefix }
}

function assertValidBlocksSections(
  sections: readonly DocumentSection[],
  body: string,
  bodyStartLine: number
) {
  expect(sections.length).toBeGreaterThan(0)
  expect(sections[0].startOffset).toBe(0)
  expect(sections[0].startLine).toBe(bodyStartLine)
  expect(sections[sections.length - 1].endOffset).toBe(body.length)
  expect(sections[sections.length - 1].contentEndOffset).toBe(body.length)

  let reconstructed = ""
  let expectedLine = bodyStartLine
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i]
    expect(s.kind).toBe("blocks")
    expect(s.index).toBe(i)
    expect(s.id).toBe(`blocks:${i}`)
    expect(s.pageIndex).toBeNull()
    expect(s.heading).toBeNull()
    if (i > 0) {
      expect(s.startOffset).toBe(sections[i - 1].endOffset)
    }
    expect(s.contentEndOffset).toBeGreaterThanOrEqual(s.startOffset)
    expect(s.contentEndOffset).toBeLessThanOrEqual(s.endOffset)
    expect(s.startLine).toBe(expectedLine)

    const fullSlice = body.slice(s.startOffset, s.endOffset)
    reconstructed += fullSlice
    const contentSlice = body.slice(s.startOffset, s.contentEndOffset)
    const split = splitTopLevelMarkdownBlocks(contentSlice)
    expect(split.hasUnclosedFence).toBe(false)
    expect(s.blockCount).toBe(split.blocks.length)

    const newlinesInFull = fullSlice.split("\n").length - 1
    if (i + 1 < sections.length) {
      expect(s.endLine).toBe(Math.max(s.startLine, s.startLine + newlinesInFull - 1))
      expectedLine = s.endLine + 1
    } else {
      expect(s.endLine).toBe(s.startLine + newlinesInFull)
    }
  }
  expect(reconstructed).toBe(body)
}

describe("Issue #121 — Incremental section patching and fast canonical patch verification", () => {
  test("in-page comic edits (single-line and multi-line) match partitionDocumentSections field-for-field and reuse prefix references", () => {
    const md = buildComicScript(20, 4)
    const { body: body0, bodyStartLine } = extractNormalizedBody(md)
    const sections0 = partitionDocumentSections(body0, { bodyStartLine })

    // Single-line edit inside Page 10 (index 9)
    const body1 = body0.replace(
      "[n]Translation P10 B002",
      "[n]Translation P10 B002 — single line edit"
    )
    const diff1 = computeBodyDiffRange(body0, body1)
    resetFullPartitionCallCount()
    const patched1 = patchDocumentSectionsIncremental(sections0, body1, diff1, {
      bodyStartLine,
    })
    expect(getFullPartitionCallCount()).toBe(0)

    const full1 = partitionDocumentSections(body1, { bodyStartLine })
    expect(patched1).toEqual(full1)
    // Untouched prefix sections (Pages 01..09) reused by reference (`===`)
    for (let i = 0; i < 9; i++) {
      expect(patched1[i]).toBe(sections0[i])
    }

    // Multi-line edit inside Page 10 adding 3 lines and a new ### block heading
    const body2 = body1.replace(
      "[n]Translation P10 B002 — single line edit",
      "[n]Line A\n[n]Line B\n\n### p10_002b `bubble`\n> Extra src\n\n[n]Line C"
    )
    const diff2 = computeBodyDiffRange(body1, body2)
    resetFullPartitionCallCount()
    const patched2 = patchDocumentSectionsIncremental(patched1, body2, diff2, {
      bodyStartLine,
    })
    expect(getFullPartitionCallCount()).toBe(0)

    const full2 = partitionDocumentSections(body2, { bodyStartLine })
    expect(patched2).toEqual(full2)
    for (let i = 0; i < 9; i++) {
      expect(patched2[i]).toBe(patched1[i])
    }
    // Downstream Page 11..20 lines & offsets shifted accurately
    expect(patched2[10].startLine).toBe(patched1[10].startLine + 6)
    expect(patched2[9].blockIds).toContain("p10_002b")
  })

  test("inserting and deleting ## Page headings shifts downstream pageIndex & IDs and merges deleted heading at startSec > 0 into startSec - 1", () => {
    const md = buildComicScript(12, 2)
    const { body: body0, bodyStartLine } = extractNormalizedBody(md)
    const sections0 = partitionDocumentSections(body0, { bodyStartLine })
    expect(sections0).toHaveLength(12)

    // 1. Insert a new `## Page 05b` inside Page 05 (index 4)
    const body1 = body0.replace(
      "[n]Translation P05 B001",
      "[n]Translation P05 B001\n\n## Page 05b\n\n![[p05b.png]]\n\n### p05b_001 `bubble`\n> Src 5b"
    )
    const diff1 = computeBodyDiffRange(body0, body1)
    resetFullPartitionCallCount()
    const patched1 = patchDocumentSectionsIncremental(sections0, body1, diff1, {
      bodyStartLine,
    })
    expect(getFullPartitionCallCount()).toBe(0)
    const full1 = partitionDocumentSections(body1, { bodyStartLine })
    expect(patched1).toEqual(full1)
    expect(patched1).toHaveLength(13)
    expect(patched1[5].id).toBe("page:5:Page 05b")
    expect(patched1[6].pageIndex).toBe(6)
    expect(patched1[6].id).toBe("page:6:Page 06")
    for (let i = 0; i < 4; i++) {
      expect(patched1[i]).toBe(sections0[i])
    }

    // 2. Delete `## Page 06` heading line at startSec > 0 (merges Page 06 into Page 05b)
    const body2 = body1.replace("## Page 06", "### p05b_002 `free`")
    const diff2 = computeBodyDiffRange(body1, body2)
    resetFullPartitionCallCount()
    const patched2 = patchDocumentSectionsIncremental(patched1, body2, diff2, {
      bodyStartLine,
    })
    expect(getFullPartitionCallCount()).toBe(0)
    const full2 = partitionDocumentSections(body2, { bodyStartLine })
    expect(patched2).toEqual(full2)
    expect(patched2).toHaveLength(12)
    expect(patched2[5].heading).toBe("Page 05b")
    expect(patched2[5].blockIds).toContain("p05b_002")
    expect(patched2[5].blockIds).toContain("p06_001")
    expect(patched2[6].heading).toBe("Page 07")
    expect(patched2[6].pageIndex).toBe(6)
    expect(patched2[6].id).toBe("page:6:Page 07")

    // 3. Delete the entire trailing last page (Page 12) and trailing newlines
    const page12Marker = "\n\n## Page 12"
    const cutIdx = body2.indexOf(page12Marker)
    const body3 = body2.slice(0, cutIdx)
    const diff3 = computeBodyDiffRange(body2, body3)
    resetFullPartitionCallCount()
    const patched3 = patchDocumentSectionsIncremental(patched2, body3, diff3, {
      bodyStartLine,
    })
    expect(getFullPartitionCallCount()).toBe(0)
    const full3 = partitionDocumentSections(body3, { bodyStartLine })
    expect(patched3).toEqual(full3)
    expect(patched3).toHaveLength(11)

    // 4. Delete the boundary newlines right before `## Page 08` so it joins onto Page 07's last line
    const body4 = body3.replace("\n\n## Page 08", " ## Page 08")
    const diff4 = computeBodyDiffRange(body3, body4)
    resetFullPartitionCallCount()
    const patched4 = patchDocumentSectionsIncremental(patched3, body4, diff4, {
      bodyStartLine,
    })
    expect(getFullPartitionCallCount()).toBe(0)
    expect(patched4).toEqual(
      partitionDocumentSections(body4, { bodyStartLine })
    )
    expect(patched4).toHaveLength(10)
  })

  test("preamble edits (insert, modify, delete, and converting Page 01 into preamble) match partitionDocumentSections field-for-field", () => {
    const md = buildComicScript(10, 2)
    const { body: body0, bodyStartLine } = extractNormalizedBody(md)
    const sections0 = partitionDocumentSections(body0, { bodyStartLine })
    expect(sections0[0].kind).toBe("page")

    // 1. Insert a new preamble before Page 01
    const body1 = `# Chapter Intro\n\nLeading note.\n\n${body0}`
    const diff1 = computeBodyDiffRange(body0, body1)
    resetFullPartitionCallCount()
    const patched1 = patchDocumentSectionsIncremental(sections0, body1, diff1, {
      bodyStartLine,
    })
    expect(getFullPartitionCallCount()).toBe(0)
    expect(patched1).toEqual(
      partitionDocumentSections(body1, { bodyStartLine })
    )
    expect(patched1[0].kind).toBe("preamble")
    expect(patched1[1].index).toBe(1)
    expect(patched1[1].pageIndex).toBe(0)
    expect(patched1[1].id).toBe("page:0:Page 01")

    // 2. Edit inside preamble (adding a second paragraph + orphan block)
    const body2 = body1.replace(
      "Leading note.",
      "Leading note updated.\n\n### orphan_001 `free`\n> Orphan"
    )
    const diff2 = computeBodyDiffRange(body1, body2)
    resetFullPartitionCallCount()
    const patched2 = patchDocumentSectionsIncremental(patched1, body2, diff2, {
      bodyStartLine,
    })
    expect(getFullPartitionCallCount()).toBe(0)
    expect(patched2).toEqual(
      partitionDocumentSections(body2, { bodyStartLine })
    )
    expect(patched2[0].blockIds).toEqual(["orphan_001"])

    // 3. Delete entire preamble
    const body3 = body0
    const diff3 = computeBodyDiffRange(body2, body3)
    resetFullPartitionCallCount()
    const patched3 = patchDocumentSectionsIncremental(patched2, body3, diff3, {
      bodyStartLine,
    })
    expect(getFullPartitionCallCount()).toBe(0)
    expect(patched3).toEqual(
      partitionDocumentSections(body3, { bodyStartLine })
    )
    expect(patched3[0].kind).toBe("page")
    expect(patched3[0].index).toBe(0)

    // 4. Remove `## Page 01` heading -> Page 01 text becomes preamble and Page 02..10 shift pageIndex by -1
    const body4 = body3.replace("## Page 01", "# Prologue")
    const diff4 = computeBodyDiffRange(body3, body4)
    resetFullPartitionCallCount()
    const patched4 = patchDocumentSectionsIncremental(patched3, body4, diff4, {
      bodyStartLine,
    })
    expect(getFullPartitionCallCount()).toBe(0)
    expect(patched4).toEqual(
      partitionDocumentSections(body4, { bodyStartLine })
    )
    expect(patched4[0].kind).toBe("preamble")
    expect(patched4[1].pageIndex).toBe(0)
    expect(patched4[1].id).toBe("page:0:Page 02")
  })

  test("non-comic prose paragraph edits match partitionDocumentSections field-for-field, and paragraph splits maintain contiguous byte-exact block metadata without full scans", () => {
    const proseMd = buildLongProseMarkdown(260)
    const body0 = normalizeNewlines(proseMd).replace(/\n$/, "")
    const sections0 = partitionDocumentSections(body0)
    expect(sections0.length).toBeGreaterThan(8)

    // 1. In-place paragraph edit (same block count) in Section 3 -> exact field-for-field match
    const body1 = body0.replace(
      "Paragraph 080: This is a standalone",
      "Paragraph 080: This is a modified standalone"
    )
    const diff1 = computeBodyDiffRange(body0, body1)
    resetFullPartitionCallCount()
    const patched1 = patchDocumentSectionsIncremental(sections0, body1, diff1)
    expect(getFullPartitionCallCount()).toBe(0)
    expect(patched1).toEqual(partitionDocumentSections(body1))
    for (let i = 0; i < 3; i++) {
      expect(patched1[i]).toBe(sections0[i])
    }

    // 2. Paragraph split (`Enter` keystroke creating a new paragraph block) in Section 3
    const body2 = body1.replace(
      "Paragraph 080: This is a modified standalone non-comic markdown paragraph",
      "Paragraph 080 part A.\n\nParagraph 080 part B: split by Enter"
    )
    const diff2 = computeBodyDiffRange(body1, body2)
    resetFullPartitionCallCount()
    const patched2 = patchDocumentSectionsIncremental(patched1, body2, diff2)
    expect(getFullPartitionCallCount()).toBe(0)
    assertValidBlocksSections(patched2, body2, 1)
    expect(patched2[3].blockCount).toBe(patched1[3].blockCount + 1)
    for (let i = 0; i < 3; i++) {
      expect(patched2[i]).toBe(patched1[i])
    }
    // Downstream block counts and IDs stay intact; offsets and lines shift
    for (let i = 4; i < patched2.length; i++) {
      expect(patched2[i].blockCount).toBe(patched1[i].blockCount)
      expect(patched2[i].startOffset).toBe(patched1[i].startOffset + diff2.delta)
      expect(patched2[i].startLine).toBe(patched1[i].startLine + 2)
    }

    // 3. Undo the split -> exact restoration back to patched1
    const diffUndo = computeBodyDiffRange(body2, body1)
    resetFullPartitionCallCount()
    const patchedUndo = patchDocumentSectionsIncremental(
      patched2,
      body1,
      diffUndo
    )
    expect(getFullPartitionCallCount()).toBe(0)
    expect(patchedUndo).toEqual(partitionDocumentSections(body1))

    // 4. Delete blank-line separator between Section 2 and Section 3 (merging boundary paragraphs)
    const sepStart = patchedUndo[2].contentEndOffset
    const sepEnd = patchedUndo[2].endOffset
    const bodyMerged = `${body1.slice(0, sepStart)}\n${body1.slice(sepEnd)}`
    const diffMerged = computeBodyDiffRange(body1, bodyMerged)
    resetFullPartitionCallCount()
    const patchedMerged = patchDocumentSectionsIncremental(
      patchedUndo,
      bodyMerged,
      diffMerged
    )
    expect(getFullPartitionCallCount()).toBe(0)
    assertValidBlocksSections(patchedMerged, bodyMerged, 1)

    // 5. Large paste inside Section 3 (> 2 * blocksPerSection) re-chunks edited window and shifts downstream IDs
    const extraBlocks = Array.from(
      { length: 30 },
      (_, idx) => `Pasted paragraph ${idx + 1}.`
    ).join("\n\n")
    const bodyPasted = body1.replace(
      "Paragraph 080:",
      `${extraBlocks}\n\nParagraph 080:`
    )
    const diffPasted = computeBodyDiffRange(body1, bodyPasted)
    resetFullPartitionCallCount()
    const patchedPasted = patchDocumentSectionsIncremental(
      patchedUndo,
      bodyPasted,
      diffPasted
    )
    expect(getFullPartitionCallCount()).toBe(0)
    assertValidBlocksSections(patchedPasted, bodyPasted, 1)
    expect(patchedPasted.length).toBe(patchedUndo.length + 1)
    for (let i = 0; i < 3; i++) {
      expect(patchedPasted[i]).toBe(patchedUndo[i])
    }
  })

  test("undo and redo patches across sections via bodyPatchToDiffRange match partitionDocumentSections without full scans", () => {
    const md = buildComicScript(30, 3)
    const { body: body0, bodyStartLine } = extractNormalizedBody(md)
    const sections0 = partitionDocumentSections(body0, { bodyStartLine })

    // Edit 1 in Page 02
    const idx1 = body0.indexOf("Translation P02 B001")
    const fwd1 = { index: idx1, remove: 20, insert: "Translation P02 B001\nLine 2" }
    const inv1 = invertTextRangePatch(body0, fwd1)
    const body1 = applyTextRangePatchSafe(body0, fwd1)!
    resetFullPartitionCallCount()
    const sections1 = patchDocumentSectionsIncremental(
      sections0,
      body1,
      bodyPatchToDiffRange(fwd1),
      { bodyStartLine }
    )
    expect(getFullPartitionCallCount()).toBe(0)
    expect(sections1).toEqual(
      partitionDocumentSections(body1, { bodyStartLine })
    )

    // Edit 2 in Page 25 (inserting a new page heading)
    const idx2 = body1.indexOf("Translation P25 B001")
    const fwd2 = {
      index: idx2,
      remove: 20,
      insert: "Translation P25 B001\n\n## Page 25b\n\nExtra page",
    }
    const inv2 = invertTextRangePatch(body1, fwd2)
    const body2 = applyTextRangePatchSafe(body1, fwd2)!
    resetFullPartitionCallCount()
    const sections2 = patchDocumentSectionsIncremental(
      sections1,
      body2,
      bodyPatchToDiffRange(fwd2),
      { bodyStartLine }
    )
    expect(getFullPartitionCallCount()).toBe(0)
    expect(sections2).toEqual(
      partitionDocumentSections(body2, { bodyStartLine })
    )

    // Undo Edit 2
    const bodyUndo2 = applyTextRangePatchSafe(body2, inv2)!
    expect(bodyUndo2).toBe(body1)
    resetFullPartitionCallCount()
    const sectionsUndo2 = patchDocumentSectionsIncremental(
      sections2,
      bodyUndo2,
      bodyPatchToDiffRange(inv2),
      { bodyStartLine }
    )
    expect(getFullPartitionCallCount()).toBe(0)
    expect(sectionsUndo2).toEqual(
      partitionDocumentSections(bodyUndo2, { bodyStartLine })
    )

    // Undo Edit 1
    const bodyUndo1 = applyTextRangePatchSafe(bodyUndo2, inv1)!
    expect(bodyUndo1).toBe(body0)
    resetFullPartitionCallCount()
    const sectionsUndo1 = patchDocumentSectionsIncremental(
      sectionsUndo2,
      bodyUndo1,
      bodyPatchToDiffRange(inv1),
      { bodyStartLine }
    )
    expect(getFullPartitionCallCount()).toBe(0)
    expect(sectionsUndo1).toEqual(
      partitionDocumentSections(bodyUndo1, { bodyStartLine })
    )

    // Redo Edit 1 and Edit 2
    const bodyRedo1 = applyTextRangePatchSafe(bodyUndo1, fwd1)!
    resetFullPartitionCallCount()
    const sectionsRedo1 = patchDocumentSectionsIncremental(
      sectionsUndo1,
      bodyRedo1,
      bodyPatchToDiffRange(fwd1),
      { bodyStartLine }
    )
    const bodyRedo2 = applyTextRangePatchSafe(bodyRedo1, fwd2)!
    const sectionsRedo2 = patchDocumentSectionsIncremental(
      sectionsRedo1,
      bodyRedo2,
      bodyPatchToDiffRange(fwd2),
      { bodyStartLine }
    )
    expect(getFullPartitionCallCount()).toBe(0)
    expect(sectionsRedo2).toEqual(
      partitionDocumentSections(bodyRedo2, { bodyStartLine })
    )
  })

  test("unclosed triple-backtick code fences and comic <-> prose mode transitions fall back safely to partitionDocumentSections", () => {
    const comicMd = buildComicScript(10, 2)
    const { body: comicBody, bodyStartLine } = extractNormalizedBody(comicMd)
    const comicSections = partitionDocumentSections(comicBody, { bodyStartLine })

    // 1. Closed code fence inside Page 05 stays incremental (0 full rescans)
    const withClosedFence = comicBody.replace(
      "[n]Translation P05 B001",
      "```ts\nconst x = 1\n```\n\n[n]Translation P05 B001"
    )
    resetFullPartitionCallCount()
    const patchedClosed = patchDocumentSectionsIncremental(
      comicSections,
      withClosedFence,
      computeBodyDiffRange(comicBody, withClosedFence),
      { bodyStartLine }
    )
    expect(getFullPartitionCallCount()).toBe(0)
    expect(patchedClosed).toEqual(
      partitionDocumentSections(withClosedFence, { bodyStartLine })
    )

    // 2. Unclosed triple-backtick code fence in Page 05 -> falls back to full partition
    const withUnclosedFence = comicBody.replace(
      "[n]Translation P05 B001",
      "```ts\nconst broken = true"
    )
    resetFullPartitionCallCount()
    const patchedUnclosed = patchDocumentSectionsIncremental(
      comicSections,
      withUnclosedFence,
      computeBodyDiffRange(comicBody, withUnclosedFence),
      { bodyStartLine }
    )
    expect(getFullPartitionCallCount()).toBe(1)
    expect(patchedUnclosed).toEqual(
      partitionDocumentSections(withUnclosedFence, { bodyStartLine })
    )
    // Unclosed fence swallowed Pages 06..10
    expect(patchedUnclosed.length).toBe(5)

    // 3b. Unclosed code fence in prose doc -> fallback to single section
    const proseBody = normalizeNewlines(buildLongProseMarkdown(120)).replace(
      /\n$/,
      ""
    )
    const proseSections = partitionDocumentSections(proseBody)
    expect(proseSections[0].kind).toBe("blocks")
    const proseUnclosed = proseBody.replace(
      "Paragraph 050:",
      "```js\nconst unclosed = 1\nParagraph 050:"
    )
    resetFullPartitionCallCount()
    const patchedProseUnclosed = patchDocumentSectionsIncremental(
      proseSections,
      proseUnclosed,
      computeBodyDiffRange(proseBody, proseUnclosed)
    )
    expect(getFullPartitionCallCount()).toBe(1)
    expect(patchedProseUnclosed).toEqual(
      partitionDocumentSections(proseUnclosed)
    )

    // 3. Prose -> Comic transition (inserting first `## Page 01` into a prose doc) -> fallback
    const proseToComic = proseBody.replace(
      "Paragraph 050:",
      "## Page 01\n\nParagraph 050:"
    )
    resetFullPartitionCallCount()
    const patchedToComic = patchDocumentSectionsIncremental(
      proseSections,
      proseToComic,
      computeBodyDiffRange(proseBody, proseToComic)
    )
    expect(getFullPartitionCallCount()).toBe(1)
    expect(patchedToComic).toEqual(partitionDocumentSections(proseToComic))
    expect(patchedToComic.some((s) => s.kind === "page")).toBe(true)

    // 4. Comic -> Prose transition (deleting all remaining `## Page` headings) -> fallback
    const comicToProse = comicBody.replace(/^## Page \d+/gm, "### Section")
    resetFullPartitionCallCount()
    const patchedToProse = patchDocumentSectionsIncremental(
      comicSections,
      comicToProse,
      computeBodyDiffRange(comicBody, comicToProse),
      { bodyStartLine }
    )
    expect(getFullPartitionCallCount()).toBe(1)
    expect(patchedToProse).toEqual(
      partitionDocumentSections(comicToProse, { bodyStartLine })
    )
    expect(patchedToProse.every((s) => s.kind === "blocks")).toBe(true)

    // 5. Empty body fallback
    resetFullPartitionCallCount()
    const patchedEmpty = patchDocumentSectionsIncremental(
      comicSections,
      "",
      computeBodyDiffRange(comicBody, ""),
      { bodyStartLine }
    )
    expect(getFullPartitionCallCount()).toBe(1)
    expect(patchedEmpty).toEqual(
      partitionDocumentSections("", { bodyStartLine })
    )
  })

  test("resolveFastFullMarkdownPatch verifies canonical patches in O(frontmatter + insert) without full-document slice concatenation", () => {
    const md = buildComicScript(50, 3)
    const { body: prevBody, frontmatterPrefix } = extractNormalizedBody(md)
    const editOffset = prevBody.indexOf("Translation P25 B001")
    const bodyPatch = {
      index: editOffset,
      remove: "Translation P25 B001".length,
      insert: "Translation P25 B001 [FAST]",
    }
    const nextBody =
      prevBody.slice(0, bodyPatch.index) +
      bodyPatch.insert +
      prevBody.slice(bodyPatch.index + bodyPatch.remove)
    const nextMarkdown = `${frontmatterPrefix}${nextBody}\n`

    const sliceSpy = vi.spyOn(String.prototype, "slice")
    try {
      const fast = resolveFastFullMarkdownPatch({
        prevCommittedMarkdown: md,
        nextMarkdown,
        prevCanonicalBody: prevBody,
        lastCommittedBody: prevBody,
        frontmatterPrefix,
        bodyPatch,
      })
      expect(sliceSpy).not.toHaveBeenCalled()
      expect(fast).toEqual({
        index: frontmatterPrefix.length + bodyPatch.index,
        remove: bodyPatch.remove,
        insert: bodyPatch.insert,
      })
      expect(
        md.slice(0, fast!.index) +
          fast!.insert +
          md.slice(fast!.index + fast!.remove)
      ).toBe(nextMarkdown)

      // Precondition failure: stale lastCommittedBody -> returns null (triggers fallback)
      expect(
        resolveFastFullMarkdownPatch({
          prevCommittedMarkdown: md,
          nextMarkdown,
          prevCanonicalBody: prevBody,
          lastCommittedBody: `${prevBody} stale`,
          frontmatterPrefix,
          bodyPatch,
        })
      ).toBeNull()

      // Precondition failure: CRLF / length mismatch in prevCommittedMarkdown -> returns null
      expect(
        resolveFastFullMarkdownPatch({
          prevCommittedMarkdown: md.replace(/\n/g, "\r\n"),
          nextMarkdown,
          prevCanonicalBody: prevBody,
          lastCommittedBody: prevBody,
          frontmatterPrefix,
          bodyPatch,
        })
      ).toBeNull()

      // Precondition failure: wrong insert text at candidate.index -> returns null
      expect(
        resolveFastFullMarkdownPatch({
          prevCommittedMarkdown: md,
          nextMarkdown,
          prevCanonicalBody: prevBody,
          lastCommittedBody: prevBody,
          frontmatterPrefix,
          bodyPatch: {
            ...bodyPatch,
            insert: "Translation P25 B001 [XXXX]",
          },
        })
      ).toBeNull()
    } finally {
      sliceSpy.mockRestore()
    }
  })

  test("regression: 200-page comic local edit flushes, undo/redo, and remote syncs (with parsedDoc) trigger ZERO full-document partitionDocumentSections scans", async () => {
    const md200 = buildComicScript(200, 3)
    const parsedDoc200 = parseComicScript(md200)
    const { body: body200 } = extractNormalizedBody(md200)
    const initialSections = partitionDocumentSections(body200, {
      parsedDoc: parsedDoc200,
    })
    const initialLayout = computeSectionLayout(initialSections, new Map())

    const handleRef: React.MutableRefObject<RichEditorHandle | null> = {
      current: null,
    }
    let latestMd = md200
    const emitted: Array<{ next: string; meta?: MarkdownChangeMeta }> = []
    let setExternalMd: ((next: string, nextParsed?: ReturnType<typeof parseComicScript>) => void) | null =
      null
    let switchDoc: ((nextDocKey: string, nextMd: string) => void) | null = null

    const actions: EditorToolbarAction[] = [
      {
        id: "edit-p01",
        label: "Edit P01",
        onRun: (editor) => {
          editor.update(() => {
            const target = $getRoot()
              .getChildren()
              .find((n) => n.getTextContent().includes("Translation P01 B001"))
            if (target && $isParagraphNode(target)) {
              target.append($createTextNode(" [LOCAL-P01]"))
            }
          })
        },
      },
      {
        id: "edit-p100",
        label: "Edit P100",
        onRun: (editor) => {
          editor.update(() => {
            const target = $getRoot()
              .getChildren()
              .find((n) => n.getTextContent().includes("Translation P100 B001"))
            if (target && $isParagraphNode(target)) {
              target.append($createTextNode(" [LOCAL-P100]"))
            }
          })
        },
      },
    ]

    function Harness() {
      const [docKey, setDocKey] = React.useState("chapters/ch200.md")
      const [md, setMd] = React.useState(md200)
      const [doc, setDoc] = React.useState<
        ReturnType<typeof parseComicScript> | undefined
      >(parsedDoc200)

      setExternalMd = (next, nextParsed) => {
        latestMd = next
        setMd(next)
        setDoc(nextParsed)
      }
      switchDoc = (nextKey, nextMd) => {
        latestMd = nextMd
        setDocKey(nextKey)
        setMd(nextMd)
        setDoc(parseComicScript(nextMd))
      }

      return (
        <LexicalObsidianEditor
          docKey={docKey}
          markdown={md}
          parsedDoc={doc}
          shellHandleRef={handleRef}
          onChange={(next, meta) => {
            if (meta?.patch) {
              const p = meta.patch
              expect(
                latestMd.slice(0, p.index) +
                  p.insert +
                  latestMd.slice(p.index + p.remove)
              ).toBe(next)
            }
            latestMd = next
            emitted.push({ next, meta })
            setMd(next)
          }}
          onOpenWikilink={vi.fn()}
          resolveAssetUrl={(r) => `/assets/${r}`}
          extraActions={actions}
        />
      )
    }

    resetFullPartitionCallCount()
    render(<Harness />)

    const viewport = screen.getByLabelText("Rich text viewport")
    const editable = screen.getByLabelText("Rich text editor")
    await waitFor(() => {
      expect(editable.textContent).toContain("Translation P01 B001")
    })
    // Initial mount MUST use partitionDocumentSections
    expect(getFullPartitionCallCount()).toBeGreaterThanOrEqual(1)

    // Reset counter after initial mount — every subsequent local edit, undo/redo,
    // and remote sync MUST NOT trigger a full partitionDocumentSections scan!
    resetFullPartitionCallCount()

    // 1. Local edit flush on Page 01
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Edit P01" }))
    })
    await act(async () => {
      fireEvent.blur(editable)
    })
    expect(latestMd).toContain("[LOCAL-P01]")
    expect(getFullPartitionCallCount()).toBe(0)

    // 2. Scroll to Page 100 and local edit flush on Page 100
    setViewportMetrics(viewport, 720, initialLayout.offsets[99])
    await act(async () => {
      fireEvent.scroll(viewport)
      await flushAnimationFrames(3)
    })
    await waitFor(() => {
      expect(editable.textContent).toContain("Translation P100 B001")
    })
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Edit P100" }))
    })
    await act(async () => {
      fireEvent.blur(editable)
    })
    expect(latestMd).toContain("[LOCAL-P100]")
    expect(getFullPartitionCallCount()).toBe(0)

    // 3. Cross-section Undo and Redo -> 0 full scans
    await act(async () => {
      handleRef.current?.undo()
      await flushAnimationFrames(2)
    })
    expect(latestMd).not.toContain("[LOCAL-P100]")
    expect(getFullPartitionCallCount()).toBe(0)

    await act(async () => {
      handleRef.current?.redo()
      await flushAnimationFrames(2)
    })
    expect(latestMd).toContain("[LOCAL-P100]")
    expect(getFullPartitionCallCount()).toBe(0)

    // 4. Remote sync targeting Page 180 (after mounted window) WITH parsedDoc -> 0 full scans
    const remoteAfter = latestMd.replace(
      "[n]Translation P180 B001",
      "[n]REMOTE-P180"
    )
    await act(async () => {
      setExternalMd!(remoteAfter, parseComicScript(remoteAfter))
      await flushAnimationFrames(2)
    })
    expect(getFullPartitionCallCount()).toBe(0)

    // 5. Remote sync targeting Page 01 (before mounted window, inserting a new ## Page heading!) WITH parsedDoc -> 0 full scans & DOM untouched
    const page100HeadingBefore = Array.from(editable.querySelectorAll("h2")).find(
      (el) => el.textContent === "Page 100"
    )
    expect(page100HeadingBefore).toBeTruthy()
    const remoteBefore = remoteAfter.replace(
      "[n]Translation P01 B002",
      "[n]REMOTE-P01-B2\n\n## Page 01b\n\n![[p01b.png]]\n\n### p01b_001 `bubble`\n> Src 1b\n\n[n]TL 1b"
    )
    await act(async () => {
      setExternalMd!(remoteBefore, parseComicScript(remoteBefore))
      await flushAnimationFrames(2)
    })
    expect(getFullPartitionCallCount()).toBe(0)
    expect(viewport.getAttribute("data-total-sections")).toBe("201")
    const page100HeadingAfter = Array.from(editable.querySelectorAll("h2")).find(
      (el) => el.textContent === "Page 100"
    )
    expect(page100HeadingAfter).toBe(page100HeadingBefore)

    // 6. Remote sync targeting mounted Page 100 WITH parsedDoc -> 0 full scans
    const remoteMounted = remoteBefore.replace(
      "[n]Translation P100 B002",
      "[n]REMOTE-P100-B2"
    )
    await act(async () => {
      setExternalMd!(remoteMounted, parseComicScript(remoteMounted))
      await flushAnimationFrames(2)
    })
    expect(getFullPartitionCallCount()).toBe(0)
    await waitFor(() => {
      expect(editable.textContent).toContain("REMOTE-P100-B2")
    })

    // 7. docKey switch MUST still call partitionDocumentSections
    const mdOther = buildComicScript(10, 2)
    await act(async () => {
      switchDoc!("chapters/ch010.md", mdOther)
      await flushAnimationFrames(2)
    })
    expect(getFullPartitionCallCount()).toBeGreaterThanOrEqual(1)
  })

  test("regression: multi-section non-comic prose edits, paragraph splits, and remote syncs trigger ZERO full-document partitionDocumentSections scans", async () => {
    const proseMd = buildLongProseMarkdown(260)
    let latestMd = proseMd
    let setExternalMd: ((next: string) => void) | null = null

    const actions: EditorToolbarAction[] = [
      {
        id: "edit-prose-p1",
        label: "Edit Prose P1",
        onRun: (editor) => {
          editor.update(() => {
            const p = $getRoot().getChildren()[1]
            if ($isParagraphNode(p)) {
              p.append($createTextNode(" [PROSE-EDIT]"))
            }
          })
        },
      },
      {
        id: "split-prose-p1",
        label: "Split Prose P1",
        onRun: (editor) => {
          editor.update(() => {
            const root = $getRoot()
            const p = root.getChildren()[1]
            const extra = $createParagraphNode()
            extra.append($createTextNode("Inserted split paragraph via Enter."))
            if (p) {
              p.insertAfter(extra)
            }
          })
        },
      },
    ]

    function Harness() {
      const [md, setMd] = React.useState(proseMd)
      setExternalMd = (next) => {
        latestMd = next
        setMd(next)
      }
      return (
        <LexicalObsidianEditor
          docKey="notes/long-prose-121.md"
          markdown={md}
          onChange={(next, meta) => {
            if (meta?.patch) {
              const p = meta.patch
              expect(
                latestMd.slice(0, p.index) +
                  p.insert +
                  latestMd.slice(p.index + p.remove)
              ).toBe(next)
            }
            latestMd = next
            setMd(next)
          }}
          onOpenWikilink={vi.fn()}
          resolveAssetUrl={(r) => r}
          extraActions={actions}
        />
      )
    }

    resetFullPartitionCallCount()
    render(<Harness />)

    const editable = screen.getByLabelText("Rich text editor")
    await waitFor(() => {
      expect(editable.textContent).toContain("Paragraph 001:")
    })
    expect(getFullPartitionCallCount()).toBeGreaterThanOrEqual(1)

    resetFullPartitionCallCount()

    // 1. Local paragraph edit flush
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Edit Prose P1" }))
    })
    await act(async () => {
      fireEvent.blur(editable)
    })
    expect(latestMd).toContain("[PROSE-EDIT]")
    expect(getFullPartitionCallCount()).toBe(0)

    // 2. Local paragraph split (adding a new block)
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Split Prose P1" }))
    })
    await act(async () => {
      fireEvent.blur(editable)
    })
    expect(latestMd).toContain("Inserted split paragraph via Enter.")
    expect(getFullPartitionCallCount()).toBe(0)

    // 3. Remote sync targeting off-screen Paragraph 250
    const remoteProse = latestMd.replace(
      "Paragraph 250:",
      "Paragraph 250 [REMOTE]:"
    )
    await act(async () => {
      setExternalMd!(remoteProse)
      await flushAnimationFrames(2)
    })
    expect(getFullPartitionCallCount()).toBe(0)
  })
})
