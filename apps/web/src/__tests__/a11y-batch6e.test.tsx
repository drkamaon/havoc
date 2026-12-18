/// <reference types="vite/client" />
import { parseComicScript } from "@havoc/shared"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { describe, expect, test, vi } from "vitest"
import { App } from "../App"
import { PanelFrame } from "../components/PanelFrame"
import { SplitScriptEditor } from "../components/SplitScriptEditor"
import { TypeRPrefixBadge } from "../components/TypeRPrefixBadge"
import { createMemoryApiClient, type StoredTyperProfile } from "../lib/api"
import type { PluginInspectorContext } from "../plugins/registry"
import { typerPlugin } from "../plugins/typerPlugin"

const TWO_PAGE_SCRIPT = `---
chapter: ch01
src: ja
tgt: vi
status: draft
tags:
  - comic-tl
---

## Page 01
![[p01.png]]

### p01_001 \`bubble\`
> こんにちは
[n]Xin chào

## Page 02
![[p02.png]]

### p02_001 \`bubble\`
> ありがとう
[n]Cảm ơn
`

const SCRIPT_WITH_ISSUES = `---
src: ja
tgt: vi
status: done
---

## Page 01

### p01_001 \`bubble\`
> こんにちは
[n]Xin chào

## Page 02

### p02_001 \`bubble\`
> ありがとう
[n]Cảm ơn

### p02_001 \`bubble\`
> もう一回
[n]Lần nữa
`

const SECOND_SCRIPT = `---
chapter: ch02
src: ja
tgt: vi
status: draft
---

## Page 01

### p01_001 \`bubble\`
> 次の章へ
[n]Sang chương tiếp theo
`

const PLAIN_NOTE = `# Project Glossary

## Character Names

Hero keeps the obsidian blade.

## Style Notes

Keep SFX short.
`

const PROHIBITED_ARIA_LABEL_TAGS = new Set(["DIV", "SPAN"])
const GENERIC_ROLES = new Set(["", "generic", "presentation", "none"])

function assertNoProhibitedAriaLabels(root: HTMLElement) {
  const labeled = Array.from(root.querySelectorAll<HTMLElement>("[aria-label]"))
  const violations: string[] = []
  for (const el of labeled) {
    if (!PROHIBITED_ARIA_LABEL_TAGS.has(el.tagName)) continue
    const role = (el.getAttribute("role") ?? "").trim().toLowerCase()
    if (GENERIC_ROLES.has(role)) {
      violations.push(
        `<${el.tagName.toLowerCase()} aria-label="${el.getAttribute("aria-label")}" role="${role || "(none)"}">`
      )
    }
  }
  expect(violations).toEqual([])
}

describe("Batch 6E-Web-A11y-2", () => {
  describe("6b10ac5f: TypeRPrefixBadge neutral pill surface with swatch dot", () => {
    test("renders neutral themed pill surface with decorative swatch dot and lang", () => {
      const { container } = render(
        <TypeRPrefixBadge
          prefix="[n]"
          prefixColor="#111827"
          detail="CCVictorySpeech (20px)"
          lang="vi"
          title="[n] CCVictorySpeech (20px)"
        />
      )

      const badge = container.querySelector<HTMLElement>(
        '[data-slot="typer-prefix-badge"]'
      )
      expect(badge).toBeTruthy()
      expect(badge?.className).toContain("bg-[var(--ui-secondary)]")
      expect(badge?.className).toContain("text-[var(--ui-foreground)]")
      expect(badge?.style.backgroundColor).toBe("")

      const swatch = badge?.querySelector<HTMLElement>(
        '[data-slot="typer-prefix-swatch"]'
      )
      expect(swatch).toBeTruthy()
      expect(swatch?.getAttribute("aria-hidden")).toBe("true")
      expect(swatch?.style.backgroundColor).toBe("rgb(17, 24, 39)")

      expect(screen.getByText("[n]").getAttribute("lang")).toBe("vi")
      expect(screen.getByText("CCVictorySpeech (20px)")).toBeTruthy()
    })

    test("SplitScriptEditor and typerPlugin both use TypeRPrefixBadge instead of raw colored text containers", async () => {
      const api = createMemoryApiClient()
      const baseProfiles = await api.listTyperProfiles()
      const base = baseProfiles[0]
      expect(base).toBeTruthy()

      const darkProfile: StoredTyperProfile = {
        ...base,
        styles: [
          {
            ...base.styles[0],
            id: "dark-narration",
            name: "Dark Narration",
            prefixes: ["[n]"],
            prefixColor: "#111827",
            fontName: "CCVictorySpeech",
            fontSize: 20,
          },
        ],
      }

      const { container: splitContainer } = render(
        <SplitScriptEditor
          markdown={TWO_PAGE_SCRIPT}
          onChange={vi.fn()}
          activeProfile={darkProfile}
          resolveAssetUrl={(ref) => `/assets/${ref}`}
          onUploadAsset={vi.fn(async () => ({
            path: "assets/p01.png",
            name: "p01.png",
          }))}
          activeBlockId="p01_001"
          onFocusBlock={vi.fn()}
        />
      )

      const splitBadge = splitContainer.querySelector<HTMLElement>(
        '[data-slot="typer-prefix-badge"]'
      )
      expect(splitBadge).toBeTruthy()
      expect(splitBadge?.style.backgroundColor).toBe("")
      expect(splitBadge?.className).toContain("bg-[var(--ui-secondary)]")
      const splitSwatch = splitBadge?.querySelector<HTMLElement>(
        '[data-slot="typer-prefix-swatch"]'
      )
      expect(splitSwatch?.getAttribute("aria-hidden")).toBe("true")
      expect(splitSwatch?.style.backgroundColor).toBe("rgb(17, 24, 39)")

      const ctx: PluginInspectorContext = {
        docPath: "chapters/ch01.md",
        markdown: TWO_PAGE_SCRIPT,
        parsedDoc: parseComicScript(TWO_PAGE_SCRIPT),
        srcLang: "ja",
        tlLang: "vi",
        issues: [],
        activeBlockId: "p01_001",
        profiles: [darkProfile],
        activeProfile: darkProfile,
        onChangeMarkdown: vi.fn(),
        onApplyPrefixToActiveBlock: vi.fn(),
        onSelectProfile: vi.fn(async () => {}),
        onImportProfile: vi.fn(async () => {}),
        onCreateDocumentFromImport: vi.fn(async () => {}),
        notify: vi.fn(),
      }

      const { container: pluginContainer } = render(
        <>{typerPlugin.renderInspector?.(ctx)}</>
      )
      const pluginBadge = pluginContainer.querySelector<HTMLElement>(
        '[data-slot="typer-prefix-badge"]'
      )
      expect(pluginBadge).toBeTruthy()
      expect(pluginBadge?.style.backgroundColor).toBe("")
      expect(pluginBadge?.className).toContain("bg-[var(--ui-secondary)]")
      const pluginSwatch = pluginBadge?.querySelector<HTMLElement>(
        '[data-slot="typer-prefix-swatch"]'
      )
      expect(pluginSwatch?.getAttribute("aria-hidden")).toBe("true")
      expect(pluginSwatch?.style.backgroundColor).toBe("rgb(17, 24, 39)")
    })
  })

  describe("cfbff879: Floating PanelFrame offsets below open document tab bar", () => {
    test("PanelFrame switches floating top token when hasOpenTabs toggles", () => {
      const { rerender } = render(
        <PanelFrame
          panelId="explorer"
          side="left"
          pinned={false}
          floating
          hasOpenTabs={false}
          onClose={vi.fn()}
          onTogglePin={vi.fn()}
          onMove={vi.fn()}
        >
          <div>Empty state</div>
        </PanelFrame>
      )

      const frame = screen.getByLabelText("Explorer Panel")
      expect(frame.getAttribute("data-mode")).toBe("floating")
      expect(frame.getAttribute("data-has-open-tabs")).toBe("false")
      expect(frame.style.top).toContain("--havoc-panel-float-top")

      rerender(
        <PanelFrame
          panelId="explorer"
          side="left"
          pinned={false}
          floating
          hasOpenTabs
          onClose={vi.fn()}
          onTogglePin={vi.fn()}
          onMove={vi.fn()}
        >
          <div>Open tabs state</div>
        </PanelFrame>
      )

      expect(frame.getAttribute("data-has-open-tabs")).toBe("true")
      expect(frame.style.top).toContain("--havoc-panel-float-tabs-top")
    })

    test("App updates floating panel top offset when a document tab is opened and index.css defines rem tokens", async () => {
      window.localStorage.clear()
      const api = createMemoryApiClient({
        docs: {
          "chapters/ch01.md": TWO_PAGE_SCRIPT,
        },
      })
      render(<App apiClient={api} collabEnabled={false} />)

      fireEvent.click(screen.getByLabelText("Panel: Explorer"))
      const explorerBefore = screen.getByLabelText("Explorer Panel")
      expect(explorerBefore.getAttribute("data-mode")).toBe("floating")
      expect(explorerBefore.getAttribute("data-has-open-tabs")).toBe("false")
      expect(explorerBefore.style.top).toContain("--havoc-panel-float-top")

      fireEvent.click(await screen.findByText("ch01.md"))
      await waitFor(() => {
        expect(screen.getByLabelText("Open Documents")).toBeTruthy()
      })

      fireEvent.click(screen.getByLabelText("Panel: Outline"))
      const outlinePanel = screen.getByLabelText("Outline Panel")
      expect(outlinePanel.getAttribute("data-mode")).toBe("floating")
      expect(outlinePanel.getAttribute("data-has-open-tabs")).toBe("true")
      expect(outlinePanel.style.top).toContain("--havoc-panel-float-tabs-top")

      const fsModuleName = "node:fs"
      const fsMod = (await import(/* @vite-ignore */ fsModuleName)) as {
        readFileSync: (filePath: string, encoding: "utf8") => string
      }
      const indexCssRaw = fsMod.readFileSync("src/index.css", "utf8")
      expect(indexCssRaw).toMatch(/--havoc-panel-float-top:\s*1\.25rem/)
      expect(indexCssRaw).toMatch(/--havoc-panel-float-tabs-top:\s*4\.25rem/)
      expect(indexCssRaw).toMatch(
        /@media \(width < 640px\)[\s\S]*--havoc-panel-float-tabs-top:\s*2\.75rem/
      )
    })
  })

  describe("8a07633c: Sidebar jump actions move keyboard focus into the editor", () => {
    test("Outline jumps move focus into Split editor blocks and pages, and into Markdown Code textarea at the jumped line", async () => {
      window.localStorage.clear()
      const api = createMemoryApiClient({
        docs: {
          "chapters/ch01.md": TWO_PAGE_SCRIPT,
        },
      })
      render(<App apiClient={api} collabEnabled={false} />)

      fireEvent.click(screen.getByLabelText("Panel: Explorer"))
      fireEvent.click(await screen.findByText("ch01.md"))
      await screen.findByLabelText("TL for p01_001")

      // Jump to block on Page 2 from Outline in Split mode
      fireEvent.click(screen.getByLabelText("Panel: Outline"))
      fireEvent.click(await screen.findByRole("button", { name: /p02_001/ }))

      await waitFor(() => {
        const tl2 = screen.getByLabelText("TL for p02_001")
        expect(document.activeElement).toBe(tl2)
        expect(
          document.getElementById("main-editor")?.contains(document.activeElement)
        ).toBe(true)
      })

      // Jump back to Page 01 block from Outline in Split mode -> stays in Split mode
      fireEvent.click(screen.getByLabelText("Panel: Outline"))
      fireEvent.click(await screen.findByRole("button", { name: /p01_001/ }))

      await waitFor(() => {
        const tl1 = screen.getByLabelText("TL for p01_001")
        expect(document.activeElement).toBe(tl1)
      })

      // Jump to unrendered Page 01 heading from Outline in Split mode -> switches to Code mode at ## Page 01
      fireEvent.click(screen.getByLabelText("Panel: Outline"))
      fireEvent.click(await screen.findByRole("button", { name: /Page 01/ }))

      const sourceBox = await screen.findByLabelText<HTMLTextAreaElement>(
        "Obsidian Markdown Source"
      )
      await waitFor(() => {
        expect(document.activeElement).toBe(sourceBox)
        expect(
          sourceBox.value.slice(
            sourceBox.selectionStart,
            sourceBox.selectionStart + 12
          )
        ).toContain("## Page 01")
      })

      // Jump via Outline while in Markdown Code mode
      fireEvent.click(screen.getByLabelText("Panel: Outline"))
      fireEvent.click(await screen.findByRole("button", { name: /p02_001/ }))

      await waitFor(() => {
        expect(document.activeElement).toBe(sourceBox)
        expect(sourceBox.selectionStart).toBeGreaterThan(0)
        expect(
          sourceBox.value.slice(
            sourceBox.selectionStart,
            sourceBox.selectionStart + 12
          )
        ).toContain("### p02_001")
      })
    })

    test("Proof Validator jumps move focus for BOTH non-blockId frontmatter issues and blockId issues", async () => {
      window.localStorage.clear()
      const api = createMemoryApiClient({
        docs: {
          "chapters/ch01.md": SCRIPT_WITH_ISSUES,
        },
      })
      render(<App apiClient={api} collabEnabled={false} />)

      fireEvent.click(screen.getByLabelText("Panel: Explorer"))
      fireEvent.click(await screen.findByText("ch01.md"))
      await screen.findByLabelText("TL for p01_001")

      // Non-blockId frontmatter issue (missing chapter)
      fireEvent.click(screen.getByLabelText(/Panel: Proof Validator/))
      const validatorPanel = screen.getByLabelText("Proof Validator Panel")
      const chapterIssueBtn = await within(validatorPanel).findByRole("button", {
        name: /frontmatter key 'chapter'/i,
      })
      fireEvent.click(chapterIssueBtn)

      await waitFor(() => {
        const chapterInput = screen.getByLabelText("Chapter ID")
        expect(document.activeElement).toBe(chapterInput)
        expect(
          document.getElementById("main-editor")?.contains(document.activeElement)
        ).toBe(true)
      })

      // Block-level issue on Page 2 (p02_001 missing translation)
      fireEvent.click(screen.getByLabelText(/Panel: Proof Validator/))
      const validatorPanel2 = screen.getByLabelText("Proof Validator Panel")
      const blockIssueBtn = await within(validatorPanel2).findByRole("button", {
        name: /p02_001/i,
      })
      fireEvent.click(blockIssueBtn)

      await waitFor(() => {
        const tl2 = screen.getAllByLabelText("TL for p02_001")[0]
        expect(document.activeElement).toBe(tl2)
      })
    })

    test("Search jumps move focus into the editor for same-doc and cross-doc matches", async () => {
      window.localStorage.clear()
      const api = createMemoryApiClient({
        docs: {
          "chapters/ch01.md": TWO_PAGE_SCRIPT,
          "chapters/ch02.md": SECOND_SCRIPT,
        },
      })
      render(<App apiClient={api} collabEnabled={false} />)

      fireEvent.click(screen.getByLabelText("Panel: Explorer"))
      fireEvent.click(await screen.findByText("ch01.md"))
      await screen.findByLabelText("TL for p01_001")

      // Same-doc match on Page 2
      fireEvent.click(screen.getByLabelText("Panel: Search"))
      const searchInput = await screen.findByLabelText("Search Vault")
      fireEvent.input(searchInput, { target: { value: "Cảm ơn" } })
      const sameDocHit = await screen.findByRole("button", { name: /Cảm ơn/ })
      fireEvent.click(sameDocHit)

      await waitFor(() => {
        const tl2 = screen.getByLabelText("TL for p02_001")
        expect(document.activeElement).toBe(tl2)
      })

      // Cross-doc match in ch02.md
      fireEvent.click(screen.getByLabelText("Panel: Search"))
      const searchInput2 = await screen.findByLabelText("Search Vault")
      fireEvent.input(searchInput2, {
        target: { value: "Sang chương tiếp theo" },
      })
      const crossDocHit = await screen.findByRole("button", {
        name: /Sang chương tiếp theo/,
      })
      fireEvent.click(crossDocHit)

      await waitFor(() => {
        const ch2Tl = screen.getByLabelText<HTMLTextAreaElement>("TL for p01_001")
        expect(ch2Tl.value).toContain("Sang chương tiếp theo")
        expect(document.activeElement).toBe(ch2Tl)
      })
    })

    test("Outline jump in Rich mode moves focus into the Lexical contenteditable editor", async () => {
      window.localStorage.clear()
      const api = createMemoryApiClient({
        docs: {
          "notes/glossary.md": PLAIN_NOTE,
        },
      })
      render(<App apiClient={api} collabEnabled={false} />)

      fireEvent.click(screen.getByLabelText("Panel: Explorer"))
      fireEvent.click(await screen.findByText("glossary.md"))
      const richRoot = await screen.findByLabelText("Rich text editor")
      expect(richRoot.getAttribute("contenteditable")).toBe("true")

      fireEvent.click(screen.getByLabelText("Panel: Outline"))
      fireEvent.click(
        await screen.findByRole("button", { name: /Character Names/ })
      )

      await waitFor(() => {
        expect(document.activeElement).toBe(richRoot)
        expect(
          document.getElementById("main-editor")?.contains(document.activeElement)
        ).toBe(true)
      })
    })
  })

  describe("5e19c8cb: No prohibited aria-label on generic HTML containers", () => {
    test("TitleBar Cursor Readout uses a non-live <span> with sr-only label, Resizable and Accordion carry valid ARIA roles, and no generic div/span carries aria-label", async () => {
      window.localStorage.clear()
      const api = createMemoryApiClient({
        docs: {
          "chapters/ch01.md": TWO_PAGE_SCRIPT,
        },
      })
      const { container } = render(<App apiClient={api} collabEnabled={false} />)

      // Welcome state audit (no active doc -> readout omitted)
      expect(screen.queryByTestId("cursor-readout")).toBeNull()
      assertNoProhibitedAriaLabels(container)

      // Open script -> Split mode + TypeR panel open
      fireEvent.click(screen.getByLabelText("Panel: Explorer"))
      fireEvent.click(await screen.findByText("ch01.md"))
      await screen.findByLabelText("TL for p01_001")

      const readout = screen.getByTestId("cursor-readout")
      expect(readout.tagName).toBe("SPAN")
      expect(readout.getAttribute("role")).toBeNull()
      expect(readout.getAttribute("aria-live")).toBeNull()
      expect(readout.getAttribute("aria-label")).toBeNull()
      const srLabel = readout.querySelector(".sr-only")
      expect(srLabel).toBeTruthy()
      expect(srLabel?.textContent).toBe("Cursor position: ")
      expect(srLabel?.getAttribute("role")).toBeNull()
      expect(srLabel?.getAttribute("aria-live")).toBeNull()
      expect(srLabel?.getAttribute("aria-label")).toBeNull()
      expect(readout.textContent).toMatch(/^Cursor position: PG \d+\/\d+/)

      const workbenchLayout = screen.getByLabelText("Workbench Layout")
      expect(workbenchLayout.getAttribute("role")).toBe("group")

      const splitView = screen.getByRole("region", { name: "Script Split View" })
      expect(splitView).toBeTruthy()

      fireEvent.click(screen.getByLabelText("Panel: TypeR Export"))
      const styleFolders = await screen.findByRole("region", {
        name: "TypeR Style Folders",
      })
      expect(styleFolders).toBeTruthy()

      assertNoProhibitedAriaLabels(container)

      // Switch to Code mode and re-audit
      fireEvent.click(screen.getByText("Code"))
      await screen.findByLabelText("Obsidian Markdown Source")
      const codeReadout = screen.getByTestId("cursor-readout")
      expect(codeReadout.tagName).toBe("SPAN")
      expect(codeReadout.getAttribute("role")).toBeNull()
      expect(codeReadout.getAttribute("aria-live")).toBeNull()
      expect(codeReadout.getAttribute("aria-label")).toBeNull()
      expect(codeReadout.textContent).toMatch(/^Cursor position: Ln \d+, Col \d+$/)
      assertNoProhibitedAriaLabels(container)

      // Switch to Rich mode and re-audit
      fireEvent.click(screen.getByText("Rich"))
      await screen.findByLabelText("Rich text editor")
      assertNoProhibitedAriaLabels(container)
    })
  })
})
