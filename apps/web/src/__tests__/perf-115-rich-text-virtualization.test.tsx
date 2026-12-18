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
import {
  computeSectionLayout,
  partitionDocumentSections,
  shouldVirtualizeSections,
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
