import { parseComicScript } from "@havoc/shared"
import { render, screen } from "@testing-library/react"
import * as React from "react"
import { describe, expect, test, vi } from "vitest"
import { EditorArea } from "../components/EditorArea"
import { ExplorerPanel } from "../components/PrimarySideBar"
import { SettingsDialog } from "../components/SettingsDialog"

async function readIndexCss(): Promise<string> {
  const fsModuleName = "node:fs"
  const fsMod = (await import(/* @vite-ignore */ fsModuleName)) as {
    readFileSync: (filePath: string, encoding: "utf8") => string
  }
  return fsMod.readFileSync("src/index.css", "utf8")
}

function extractMediaBlock(css: string, header: string): string {
  const start = css.indexOf(header)
  if (start === -1) return ""
  const openBrace = css.indexOf("{", start)
  if (openBrace === -1) return ""
  let depth = 0
  for (let i = openBrace; i < css.length; i++) {
    if (css[i] === "{") depth++
    else if (css[i] === "}") {
      depth--
      if (depth === 0) {
        return css.slice(openBrace + 1, i)
      }
    }
  }
  return ""
}

const SAMPLE_SCRIPT = `---
chapter: ch01
src: ja
tgt: vi
status: draft
---

## Page 01

### p01_001 \`bubble\`
> こんにちは
[n]Xin chào
`

describe("Issue #5 (36f994f0): Forced-colors system-color CSS layer (SC 1.4.11)", () => {
  test("apps/web/src/index.css defines a centralized @media (forced-colors: active) layer using only CSS system colors", async () => {
    const css = await readIndexCss()
    const block = extractMediaBlock(css, "@media (forced-colors: active)")
    expect(block.length).toBeGreaterThan(200)

    // Strict system palette rule: zero hardcoded colors or theme CSS vars inside forced-colors
    const withoutComments = block.replace(/\/\*[\s\S]*?\*\//g, "")
    expect(withoutComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(withoutComments).not.toMatch(/\b(?:rgb|rgba|hsl|hsla|oklch|oklab|color-mix)\s*\(/i)
    expect(withoutComments).not.toMatch(/\bvar\s*\(--/)

    // 1. Switches: unchecked, checked, disabled tracks + thumbs
    expect(withoutComments).toMatch(
      /\[data-slot="switch"\]\s*\{[^}]*forced-color-adjust:\s*none;[^}]*background-color:\s*Canvas;[^}]*border:\s*1px solid ButtonBorder;/s
    )
    expect(withoutComments).toMatch(
      /\[data-slot="switch-thumb"\]\s*\{[^}]*forced-color-adjust:\s*none;[^}]*background-color:\s*ButtonText;[^}]*border:\s*1px solid ButtonText;/s
    )
    expect(withoutComments).toMatch(
      /\[data-slot="switch"\]:is\(\[data-checked\],\s*\[aria-checked="true"\],\s*\[data-state="checked"\]\)\s*\{[^}]*background-color:\s*Highlight;[^}]*border-color:\s*Highlight;/s
    )
    expect(withoutComments).toMatch(
      /\[data-slot="switch-thumb"\]:is\(\[data-checked\],\s*\[data-state="checked"\]\)\s*\{[^}]*background-color:\s*HighlightText;[^}]*border-color:\s*HighlightText;/s
    )
    expect(withoutComments).toMatch(
      /\[data-slot="switch"\]:is\(:disabled,\s*\[data-disabled\],\s*\[aria-disabled="true"\]\)\s*\{[^}]*border-color:\s*GrayText;[^}]*opacity:\s*1;/s
    )
    expect(withoutComments).toMatch(
      /\[data-slot="switch-thumb"\]\[data-disabled\]\s*\{[^}]*background-color:\s*GrayText;[^}]*border-color:\s*GrayText;/s
    )

    // 2. Unsaved document dot
    expect(withoutComments).toMatch(
      /\.havoc-unsaved-dot\s*\{[^}]*forced-color-adjust:\s*none;[^}]*border:\s*3px solid currentColor;[^}]*background-color:\s*currentColor;/s
    )

    // 3. Active document tab, pressed toolbar/toggle-group controls, and selected tree items
    expect(withoutComments).toMatch(
      /\.havoc-doc-tabs\s+\[data-doc-tab\]\[aria-current="page"\]\s*\{[^}]*forced-color-adjust:\s*none;[^}]*background-color:\s*Highlight;[^}]*color:\s*HighlightText;[^}]*border:\s*1px solid Highlight;/s
    )
    expect(withoutComments).toMatch(
      /\.havoc-toolbar[\s\S]*?\[data-slot="toggle-group"\][\s\S]*?\[data-slot="toggle"\]:is\(\s*\[data-pressed\],\s*\[aria-pressed="true"\],\s*\[data-state="on"\]\s*\)[\s\S]*?\{[^}]*forced-color-adjust:\s*none;[^}]*background-color:\s*Highlight;[^}]*color:\s*HighlightText;[^}]*border:\s*1px solid Highlight;/s
    )
    expect(withoutComments).toMatch(
      /\.havoc-tree\s+\[data-slot="tree-item-label"\]\[data-selected\][\s\S]*?\{[^}]*forced-color-adjust:\s*none;[^}]*background-color:\s*Highlight;[^}]*color:\s*HighlightText;[^}]*border:\s*1px solid Highlight;/s
    )

    // 4. Active rail buttons, ::before accent bar, and rail badges
    expect(withoutComments).toMatch(
      /\.havoc-rail-btn:is\(\s*\[data-pressed\],\s*\[aria-pressed="true"\],\s*\[data-active\],\s*\[data-active="true"\]\s*\)\s*\{[^}]*forced-color-adjust:\s*none;[^}]*background-color:\s*Highlight;[^}]*color:\s*HighlightText;[^}]*border:\s*1px solid Highlight;/s
    )
    expect(withoutComments).toMatch(
      /\.havoc-rail\[data-side="left"\][\s\S]*?\.havoc-rail-btn:is\([\s\S]*?\)::before[\s\S]*?\.havoc-rail\[data-side="right"\][\s\S]*?::before\s*\{[^}]*forced-color-adjust:\s*none;[^}]*background:\s*transparent;[^}]*border-left:\s*2px solid Highlight;/s
    )
    expect(withoutComments).toMatch(
      /\.havoc-rail-badge\s*\{[^}]*forced-color-adjust:\s*none;[^}]*border:\s*1px solid ButtonBorder;[^}]*background-color:\s*Canvas;[^}]*color:\s*CanvasText;/s
    )

    // 5. Split-pane dividers & toolbar separators
    expect(withoutComments).toMatch(
      /\.havoc-workbench\s+\[data-slot="resizable-handle"\]::after\s*\{[^}]*forced-color-adjust:\s*none;[^}]*background:\s*transparent;[^}]*border-left:\s*1px solid ButtonBorder;/s
    )
    expect(withoutComments).toMatch(
      /\.havoc-workbench\s+\[data-slot="resizable-handle"\]\[data-orientation="vertical"\]::after\s*\{[^}]*border-top:\s*1px solid ButtonBorder;/s
    )
    expect(withoutComments).toMatch(
      /\.havoc-workbench\s+\[data-slot="resizable-handle"\]:is\([^)]*:hover[^)]*:focus-visible[^)]*\[data-dragging\][^)]*\)::after\s*\{[^}]*border-left:\s*2px solid Highlight;/s
    )
    expect(withoutComments).toMatch(
      /\.havoc-toolbar\s+\[data-slot="toolbar-separator"\]\s*\{[^}]*background:\s*transparent;[^}]*border-left:\s*1px solid ButtonBorder;/s
    )

    // 6. Visible :focus-visible outlines on Highlight-backed controls
    expect(withoutComments).toMatch(
      /:focus-visible\s*\{[^}]*outline:\s*2px solid Highlight;[^}]*outline-offset:\s*2px;/s
    )
    expect(withoutComments).toMatch(
      /\[data-slot="switch"\]:focus-visible,[\s\S]*?\.havoc-doc-tabs\s+\[data-doc-tab\]\[aria-current="page"\]:focus-visible,[\s\S]*?\.havoc-rail-btn:is\([\s\S]*?\):focus-visible,[\s\S]*?\.havoc-tree\s+\[data-slot="tree-item-label"\]\[data-selected\]:focus-visible[\s\S]*?\{[^}]*outline:\s*2px solid CanvasText;[^}]*outline-offset:\s*2px;/s
    )
  })

  test("EditorArea renders .havoc-unsaved-dot with aria-hidden='true' on dirty tabs only", () => {
    const parsedDoc = parseComicScript(SAMPLE_SCRIPT)
    const richHandleRef = { current: null }

    render(
      <EditorArea
        openDocPaths={["chapters/ch01.md", "chapters/ch02.md"]}
        dirtyPaths={new Set(["chapters/ch01.md"])}
        activeDocPath="chapters/ch01.md"
        markdown={SAMPLE_SCRIPT}
        parsedDoc={parsedDoc}
        mode="markdown"
        wordWrap={false}
        activeProfile={null}
        activeBlockId={null}
        enableObsidian
        extraActions={[]}
        splitPageIndex={0}
        splitZoom={100}
        onSplitPageIndexChange={vi.fn()}
        onSplitZoomChange={vi.fn()}
        richHandleRef={richHandleRef}
        onRichFormatState={vi.fn()}
        onSelectDoc={vi.fn()}
        onCloseDoc={vi.fn()}
        onChangeMarkdown={vi.fn()}
        onCursorChange={vi.fn()}
        onOpenWikilink={vi.fn()}
        resolveAssetUrl={(ref) => ref}
        onUploadAsset={vi.fn(async () => ({ path: "", name: "" }))}
        onFocusBlock={vi.fn()}
        onNewScript={vi.fn()}
        onOpenCommandPalette={vi.fn()}
        onOpenQuickOpen={vi.fn()}
        onOpenSettings={vi.fn()}
      />
    )

    const dirtyTab = document.querySelector<HTMLButtonElement>(
      '[data-doc-tab="chapters/ch01.md"]'
    )
    const cleanTab = document.querySelector<HTMLButtonElement>(
      '[data-doc-tab="chapters/ch02.md"]'
    )

    expect(dirtyTab?.getAttribute("aria-current")).toBe("page")
    const dirtyDot = dirtyTab?.querySelector(".havoc-unsaved-dot")
    expect(dirtyDot).not.toBeNull()
    expect(dirtyDot?.getAttribute("aria-hidden")).toBe("true")
    expect(cleanTab?.querySelector(".havoc-unsaved-dot")).toBeNull()
  })

  test("PrimarySideBar Open Editors renders .havoc-unsaved-dot with aria-hidden='true' on dirty rows only", () => {
    render(
      <ExplorerPanel
        tree={[]}
        openDocPaths={["chapters/ch01.md", "chapters/ch02.md"]}
        dirtyPaths={new Set(["chapters/ch01.md"])}
        activeDocPath="chapters/ch01.md"
        editorMode="split"
        scriptStatus="draft"
        onSetStatus={vi.fn()}
        onSelectDoc={vi.fn()}
        onCloseDoc={vi.fn()}
        onRequestDelete={vi.fn()}
        onOpenNewDoc={vi.fn()}
      />
    )

    const dirtyRow = screen.getByRole("button", {
      name: "Focus open editor chapters/ch01.md, unsaved changes",
    })
    const cleanRow = screen.getByRole("button", {
      name: "Focus open editor chapters/ch02.md",
    })

    const dirtyDot = dirtyRow.querySelector(".havoc-unsaved-dot")
    expect(dirtyDot).not.toBeNull()
    expect(dirtyDot?.getAttribute("aria-hidden")).toBe("true")
    expect(cleanRow.querySelector(".havoc-unsaved-dot")).toBeNull()
  })

  test("Switch renders data-slot and checked state attributes matched by forced-colors rules", () => {
    const { rerender } = render(
      <SettingsDialog
        open
        onOpenChange={vi.fn()}
        theme="cutting-mat"
        onChangeTheme={vi.fn()}
        wordWrap={false}
        onChangeWordWrap={vi.fn()}
        authorName="Translator"
        onChangeAuthorName={vi.fn()}
      />
    )

    const sw = screen.getByRole("switch")
    const thumb = sw.querySelector('[data-slot="switch-thumb"]')
    expect(sw.getAttribute("data-slot")).toBe("switch")
    expect(sw.getAttribute("aria-checked")).toBe("false")
    expect(sw.hasAttribute("data-checked")).toBe(false)
    expect(thumb).not.toBeNull()
    expect(thumb?.hasAttribute("data-checked")).toBe(false)

    rerender(
      <SettingsDialog
        open
        onOpenChange={vi.fn()}
        theme="cutting-mat"
        onChangeTheme={vi.fn()}
        wordWrap
        onChangeWordWrap={vi.fn()}
        authorName="Translator"
        onChangeAuthorName={vi.fn()}
      />
    )

    expect(sw.getAttribute("aria-checked")).toBe("true")
    expect(sw.hasAttribute("data-checked")).toBe(true)
    expect(thumb?.hasAttribute("data-checked")).toBe(true)
  })
})

void React
