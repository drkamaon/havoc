import { exportToTyperScript, parseComicScript } from "@havoc/shared"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { TyperPanel } from "../components/PrimarySideBar"
import { createMemoryApiClient } from "../lib/api"
import { PluginProvider, type PluginInspectorContext } from "../plugins/registry"

function buildLargeScript(
  blockCount: number,
  labelPrefix: string,
  tgtLang = "vi"
): string {
  const blocksPerPage = 10
  const pageCount = Math.ceil(blockCount / blocksPerPage)
  const parts: string[] = [
    `---\nchapter: ch01\nsrc: ja\ntgt: ${tgtLang}\nstatus: draft\n---`,
  ]
  let emitted = 0
  for (let p = 1; p <= pageCount; p++) {
    const pageStr = String(p).padStart(3, "0")
    parts.push(`## Page ${pageStr}\n![[p${pageStr}.png]]`)
    for (let b = 1; b <= blocksPerPage && emitted < blockCount; b++) {
      emitted += 1
      const id = `p${pageStr}_${String(b).padStart(3, "0")}`
      const seq = String(emitted).padStart(4, "0")
      parts.push(`### ${id} \`bubble\`\n> 原文${seq}\n\n[n]${labelPrefix} block ${seq}`)
    }
  }
  return `${parts.join("\n\n")}\n`
}

function makeInspectorContext(
  markdown: string,
  parsedDoc: ReturnType<typeof parseComicScript>,
  docPath: string | null,
  tlLang?: string
): PluginInspectorContext {
  return {
    docPath,
    markdown,
    parsedDoc,
    srcLang: "ja",
    tlLang,
    issues: [],
    onChangeMarkdown: vi.fn(),
    activeBlockId: null,
    activeProfile: null,
    profiles: [],
    onSelectProfile: vi.fn(),
    onImportProfile: vi.fn(),
    onApplyPrefixToActiveBlock: vi.fn(),
    onCreateDocumentFromImport: vi.fn(),
    notify: vi.fn(),
  }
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
  vi.restoreAllMocks()
})

describe("Issue #79: TyperPanel virtualized preview", () => {
  test("renders a bounded subset of lines (< 60) for a 2,000-block script and updates visible slice on scroll", async () => {
    const markdown = buildLargeScript(2000, "DocA", "vi")
    const parsedDoc = parseComicScript(markdown)
    const api = createMemoryApiClient()
    const ctx = makeInspectorContext(markdown, parsedDoc, "chapters/ch01.md", "vi")

    render(
      <PluginProvider api={api} initialPlugins={[]}>
        <TyperPanel
          parsedDoc={parsedDoc}
          activeDocPath="chapters/ch01.md"
          inspectorContext={ctx}
          onNotify={vi.fn()}
        />
      </PluginProvider>
    )

    const preview = screen.getByRole("region", { name: "TypeR export preview" })
    expect(preview.tagName).toBe("PRE")
    expect(preview.tabIndex).toBe(0)
    expect(preview.getAttribute("lang")).toBe("vi")
    expect(preview.className).toContain("whitespace-pre")
    expect(preview.className).toContain("overflow-auto")
    expect(preview.className).toContain("max-h-64")

    const initialLines = preview.querySelectorAll("[data-typer-line]")
    expect(initialLines.length).toBeGreaterThan(0)
    expect(initialLines.length).toBeLessThan(60)
    expect(preview.textContent).toContain("Page 1")
    expect(preview.textContent).toContain("[n]DocA block 0001")
    expect(preview.textContent).not.toContain("[n]DocA block 1500")

    fireEvent.scroll(preview, { target: { scrollTop: 1500 * 18 } })
    await flushAnimationFrame()

    const scrolledLines = preview.querySelectorAll("[data-typer-line]")
    expect(scrolledLines.length).toBeGreaterThan(0)
    expect(scrolledLines.length).toBeLessThan(60)
    expect(preview.textContent).not.toContain("[n]DocA block 0001")
    const firstRenderedIndex = Number(
      scrolledLines[0].getAttribute("data-typer-line")
    )
    expect(firstRenderedIndex).toBeGreaterThan(1000)
  })

  test("Copy writes the complete full-script typerOutput (all 2,000 blocks) to clipboard", async () => {
    const markdown = buildLargeScript(2000, "CopyFull", "vi")
    const parsedDoc = parseComicScript(markdown)
    const expectedOutput = exportToTyperScript(parsedDoc)
    const api = createMemoryApiClient()
    const onNotify = vi.fn()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    })

    render(
      <PluginProvider api={api} initialPlugins={[]}>
        <TyperPanel
          parsedDoc={parsedDoc}
          activeDocPath="chapters/ch01.md"
          inspectorContext={makeInspectorContext(
            markdown,
            parsedDoc,
            "chapters/ch01.md",
            "vi"
          )}
          onNotify={onNotify}
        />
      </PluginProvider>
    )

    fireEvent.click(screen.getByRole("button", { name: /Copy/i }))

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1)
    })
    const copied = writeText.mock.calls[0][0] as string
    expect(copied).toBe(expectedOutput)
    expect(copied).toContain("[n]CopyFull block 0001")
    expect(copied).toContain("[n]CopyFull block 2000")
    expect(onNotify).toHaveBeenCalledWith(
      "Copied TypeR script",
      "Ready to paste in Photoshop"
    )
  })

  test("preserves empty fallback, tabIndex, lang attribute, and resets scrollTop on activeDocPath change", async () => {
    const emptyDoc = parseComicScript("")
    const mdA = buildLargeScript(2000, "DocA", "vi")
    const docA = parseComicScript(mdA)
    const mdB = buildLargeScript(2000, "DocB", "en-US")
    const docB = parseComicScript(mdB)
    const api = createMemoryApiClient()
    const onNotify = vi.fn()

    const { rerender } = render(
      <PluginProvider api={api} initialPlugins={[]}>
        <TyperPanel
          parsedDoc={emptyDoc}
          activeDocPath={null}
          inspectorContext={makeInspectorContext("", emptyDoc, null, "vi")}
          onNotify={onNotify}
        />
      </PluginProvider>
    )

    const preview = screen.getByRole("region", { name: "TypeR export preview" })
    expect(preview.tabIndex).toBe(0)
    expect(preview.getAttribute("lang")).toBeNull()
    expect(preview.textContent).toBe("No TypeR output for this document.")
    expect(preview.querySelectorAll("[data-typer-line]").length).toBe(0)

    rerender(
      <PluginProvider api={api} initialPlugins={[]}>
        <TyperPanel
          parsedDoc={docA}
          activeDocPath="chapters/doc-a.md"
          inspectorContext={makeInspectorContext(mdA, docA, "chapters/doc-a.md", "vi")}
          onNotify={onNotify}
        />
      </PluginProvider>
    )

    expect(preview.getAttribute("lang")).toBe("vi")
    expect(preview.textContent).toContain("[n]DocA block 0001")

    fireEvent.scroll(preview, { target: { scrollTop: 18000 } })
    await flushAnimationFrame()
    expect(preview.scrollTop).toBe(18000)
    expect(preview.textContent).not.toContain("[n]DocA block 0001")

    rerender(
      <PluginProvider api={api} initialPlugins={[]}>
        <TyperPanel
          parsedDoc={docB}
          activeDocPath="chapters/doc-b.md"
          inspectorContext={makeInspectorContext(
            mdB,
            docB,
            "chapters/doc-b.md",
            "en-US"
          )}
          onNotify={onNotify}
        />
      </PluginProvider>
    )

    expect(preview.scrollTop).toBe(0)
    expect(preview.getAttribute("lang")).toBe("en-US")
    expect(preview.textContent).toContain("Page 1")
    expect(preview.textContent).toContain("[n]DocB block 0001")
    expect(preview.querySelectorAll("[data-typer-line]").length).toBeLessThan(60)
  })
})
