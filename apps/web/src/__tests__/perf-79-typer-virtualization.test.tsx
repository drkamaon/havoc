import { exportToTyperScript, parseComicScript } from "@havoc/shared"
import {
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

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe("Issue #79 / #105: TyperPanel bounded paged preview", () => {
  test("renders <= 40 phrasing-only wrapped lines per page for a 2,000-block script and navigates pages with polite status announcements", () => {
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
    expect(preview.className).toContain("whitespace-pre-wrap")
    expect(preview.className).toContain("break-words")
    expect(preview.className).toContain("overflow-x-hidden")
    expect(preview.className).toContain("overflow-y-auto")
    expect(preview.className).toContain("max-h-64")
    expect(preview.querySelectorAll("div")).toHaveLength(0)

    const initialLines = preview.querySelectorAll("[data-typer-line]")
    expect(initialLines.length).toBeGreaterThan(0)
    expect(initialLines.length).toBeLessThanOrEqual(40)
    for (const lineEl of initialLines) {
      expect(lineEl.tagName).toBe("SPAN")
    }
    expect(preview.textContent).toContain("Page 1")
    expect(preview.textContent).toContain("[n]DocA block 0001")
    expect(preview.textContent).not.toContain("[n]DocA block 1500")

    const status = screen.getByRole("status")
    expect(status.getAttribute("aria-live")).toBe("polite")
    expect(status.getAttribute("aria-atomic")).toBe("true")
    expect(status.textContent).toBe("")

    const prevBtn = screen.getByRole<HTMLButtonElement>("button", {
      name: "Previous preview page",
    })
    const nextBtn = screen.getByRole<HTMLButtonElement>("button", {
      name: "Next preview page",
    })
    expect(prevBtn.disabled).toBe(false)
    expect(prevBtn.getAttribute("aria-disabled")).toBe("true")
    expect(prevBtn.getAttribute("data-disabled")).toBe("")
    expect(nextBtn.disabled).toBe(false)
    expect(nextBtn.getAttribute("aria-disabled")).toBeNull()

    // Navigate forward with Next.
    fireEvent.click(nextBtn)
    const page2Lines = preview.querySelectorAll("[data-typer-line]")
    expect(page2Lines.length).toBeLessThanOrEqual(40)
    expect(Number(page2Lines[0].getAttribute("data-typer-line"))).toBe(40)
    expect(prevBtn.disabled).toBe(false)
    expect(prevBtn.getAttribute("aria-disabled")).toBeNull()
    expect(status.textContent).toMatch(/^Page 2 of \d+, lines 41 to 80 of \d+$/)

    // Navigate back with Previous.
    fireEvent.click(prevBtn)
    expect(
      Number(preview.querySelector("[data-typer-line]")?.getAttribute("data-typer-line"))
    ).toBe(0)
    expect(status.textContent).toMatch(/^Page 1 of \d+, lines 1 to 40 of \d+$/)

    // Jump directly to a deep page via labeled input + Enter.
    const jumpInput = screen.getByLabelText<HTMLInputElement>("Go to page")
    fireEvent.input(jumpInput, { target: { value: "40" } })
    fireEvent.keyDown(jumpInput, { key: "Enter" })
    const jumpedLines = preview.querySelectorAll("[data-typer-line]")
    expect(jumpedLines.length).toBeGreaterThan(0)
    expect(jumpedLines.length).toBeLessThanOrEqual(40)
    expect(Number(jumpedLines[0].getAttribute("data-typer-line"))).toBe(39 * 40)
    expect(preview.textContent).not.toContain("[n]DocA block 0001")
    expect(status.textContent).toMatch(/^Page 40 of \d+, lines 1561 to 1600 of \d+$/)
    expect(preview.querySelectorAll("div")).toHaveLength(0)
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

  test("preserves empty fallback, tabIndex, lang attribute, and resets page and scrollTop on activeDocPath change", () => {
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

    // Move to page 3 and scroll down inside DocA.
    const jumpInput = screen.getByLabelText<HTMLInputElement>("Go to page")
    fireEvent.change(jumpInput, { target: { value: "3" } })
    preview.scrollTop = 180
    expect(preview.textContent).not.toContain("[n]DocA block 0001")
    expect(screen.getByRole("status").textContent).toContain("Page 3 of")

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
    expect(
      Number(preview.querySelector("[data-typer-line]")?.getAttribute("data-typer-line"))
    ).toBe(0)
    expect(preview.querySelectorAll("[data-typer-line]").length).toBeLessThanOrEqual(40)
    expect(screen.getByRole("status").textContent).toBe("")
  })
})
