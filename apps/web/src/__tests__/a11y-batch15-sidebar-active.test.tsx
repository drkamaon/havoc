import { render, screen } from "@testing-library/react"
import * as React from "react"
import { describe, expect, test, vi } from "vitest"
import { ExplorerPanel, OutlinePanel } from "../components/PrimarySideBar"
import type { VaultTreeNode } from "../lib/api"
import type { OutlineSymbol } from "../components/types"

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

const SAMPLE_TREE: VaultTreeNode[] = [
  {
    kind: "folder",
    name: "chapters",
    path: "chapters",
    children: [
      {
        kind: "doc",
        name: "ch01.md",
        path: "chapters/ch01.md",
        docKind: "script",
      },
      {
        kind: "doc",
        name: "ch02.md",
        path: "chapters/ch02.md",
        docKind: "note",
      },
    ],
  },
]

const SAMPLE_OUTLINE: OutlineSymbol[] = [
  {
    id: "sym-page-1",
    label: "Page 01",
    level: 2,
    line: 8,
  },
  {
    id: "sym-b1",
    label: "p01_001 · bubble",
    level: 3,
    line: 10,
    blockId: "p01_001",
  },
  {
    id: "sym-b2",
    label: "p01_002 · bubble",
    level: 3,
    line: 15,
    blockId: "p01_002",
  },
]

describe("Issue #15 (cef11310): Shared active-row accent rail and semibold text across sidebar lists", () => {
  test("Explorer Vault Tree active row carries shared active-row class/attributes, aria-current='page', truncate, and no conflicting font-normal", () => {
    const { rerender } = render(
      <ExplorerPanel
        tree={SAMPLE_TREE}
        openDocPaths={["chapters/ch01.md", "chapters/ch02.md"]}
        dirtyPaths={new Set()}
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

    const ch01Btn = screen.getByRole("treeitem", { name: "Open chapters/ch01.md" })
    const ch02Btn = screen.getByRole("treeitem", { name: "Open chapters/ch02.md" })

    expect(ch01Btn.classList.contains("havoc-sidebar-row")).toBe(true)
    expect(ch01Btn.hasAttribute("data-active")).toBe(true)
    expect(ch01Btn.getAttribute("aria-current")).toBe("page")
    expect(ch01Btn.classList.contains("font-semibold")).toBe(true)
    expect(ch01Btn.classList.contains("font-normal")).toBe(false)
    expect(ch01Btn.classList.contains("min-h-6")).toBe(true)
    expect(ch01Btn.querySelector("span.truncate")?.textContent).toBe("ch01.md")

    expect(ch02Btn.classList.contains("havoc-sidebar-row")).toBe(true)
    expect(ch02Btn.hasAttribute("data-active")).toBe(false)
    expect(ch02Btn.getAttribute("aria-current")).toBeNull()
    expect(ch02Btn.classList.contains("font-normal")).toBe(true)
    expect(ch02Btn.classList.contains("font-semibold")).toBe(false)

    rerender(
      <ExplorerPanel
        tree={SAMPLE_TREE}
        openDocPaths={["chapters/ch01.md", "chapters/ch02.md"]}
        dirtyPaths={new Set()}
        activeDocPath="chapters/ch02.md"
        editorMode="split"
        scriptStatus="draft"
        onSetStatus={vi.fn()}
        onSelectDoc={vi.fn()}
        onCloseDoc={vi.fn()}
        onRequestDelete={vi.fn()}
        onOpenNewDoc={vi.fn()}
      />
    )

    expect(ch01Btn.hasAttribute("data-active")).toBe(false)
    expect(ch01Btn.getAttribute("aria-current")).toBeNull()
    expect(ch01Btn.classList.contains("font-normal")).toBe(true)
    expect(ch01Btn.classList.contains("font-semibold")).toBe(false)

    expect(ch02Btn.hasAttribute("data-active")).toBe(true)
    expect(ch02Btn.getAttribute("aria-current")).toBe("page")
    expect(ch02Btn.classList.contains("font-semibold")).toBe(true)
    expect(ch02Btn.classList.contains("font-normal")).toBe(false)
  })

  test("Open Editors active row carries data-open-editor-row, data-active, shared class, aria-current='page', semibold text without font-normal, truncate, and unsaved dot", () => {
    render(
      <ExplorerPanel
        tree={SAMPLE_TREE}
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

    const activeFocusBtn = screen.getByRole("button", {
      name: "Focus open editor chapters/ch01.md, unsaved changes",
    })
    const inactiveFocusBtn = screen.getByRole("button", {
      name: "Focus open editor chapters/ch02.md",
    })

    const activeRow = activeFocusBtn.closest("li")
    const inactiveRow = inactiveFocusBtn.closest("li")
    expect(activeRow).not.toBeNull()
    expect(inactiveRow).not.toBeNull()

    // Active row + inner button
    expect(activeRow!.hasAttribute("data-open-editor-row")).toBe(true)
    expect(activeRow!.hasAttribute("data-active")).toBe(true)
    expect(activeRow!.classList.contains("havoc-sidebar-row")).toBe(true)
    expect(activeRow!.classList.contains("font-semibold")).toBe(true)
    expect(activeRow!.classList.contains("font-normal")).toBe(false)

    expect(activeFocusBtn.getAttribute("aria-current")).toBe("page")
    expect(activeFocusBtn.classList.contains("font-semibold")).toBe(true)
    expect(activeFocusBtn.classList.contains("font-normal")).toBe(false)
    expect(activeFocusBtn.classList.contains("min-h-6")).toBe(true)
    expect(activeFocusBtn.classList.contains("truncate")).toBe(true)
    expect(activeFocusBtn.querySelector("span.truncate")?.textContent).toBe("ch01.md")

    const unsavedDot = activeFocusBtn.querySelector(".havoc-unsaved-dot")
    expect(unsavedDot).not.toBeNull()
    expect(unsavedDot?.getAttribute("aria-hidden")).toBe("true")

    // Inactive row + inner button
    expect(inactiveRow!.hasAttribute("data-open-editor-row")).toBe(true)
    expect(inactiveRow!.hasAttribute("data-active")).toBe(false)
    expect(inactiveRow!.classList.contains("havoc-sidebar-row")).toBe(true)
    expect(inactiveRow!.classList.contains("font-semibold")).toBe(false)

    expect(inactiveFocusBtn.getAttribute("aria-current")).toBeNull()
    expect(inactiveFocusBtn.classList.contains("font-normal")).toBe(true)
    expect(inactiveFocusBtn.classList.contains("font-semibold")).toBe(false)
  })

  test("Outline active row carries shared active-row class/attributes, aria-current='location', truncate, and no conflicting font-normal", () => {
    const { rerender } = render(
      <OutlinePanel
        outline={SAMPLE_OUTLINE}
        activeBlockId="p01_001"
        onJumpToOutline={vi.fn()}
      />
    )

    const b1Btn = screen.getByRole("button", { name: /p01_001 · bubble :10/ })
    const b2Btn = screen.getByRole("button", { name: /p01_002 · bubble :15/ })

    expect(b1Btn.classList.contains("havoc-sidebar-row")).toBe(true)
    expect(b1Btn.hasAttribute("data-active")).toBe(true)
    expect(b1Btn.getAttribute("aria-current")).toBe("location")
    expect(b1Btn.classList.contains("font-semibold")).toBe(true)
    expect(b1Btn.classList.contains("font-normal")).toBe(false)
    expect(b1Btn.classList.contains("min-h-6")).toBe(true)
    expect(b1Btn.querySelector("span.truncate")?.textContent).toBe(
      "p01_001 · bubble"
    )

    expect(b2Btn.classList.contains("havoc-sidebar-row")).toBe(true)
    expect(b2Btn.hasAttribute("data-active")).toBe(false)
    expect(b2Btn.getAttribute("aria-current")).toBeNull()
    expect(b2Btn.classList.contains("font-normal")).toBe(true)
    expect(b2Btn.classList.contains("font-semibold")).toBe(false)

    rerender(
      <OutlinePanel
        outline={SAMPLE_OUTLINE}
        activeBlockId="p01_002"
        onJumpToOutline={vi.fn()}
      />
    )

    expect(b1Btn.hasAttribute("data-active")).toBe(false)
    expect(b1Btn.getAttribute("aria-current")).toBeNull()
    expect(b1Btn.classList.contains("font-normal")).toBe(true)
    expect(b1Btn.classList.contains("font-semibold")).toBe(false)

    expect(b2Btn.hasAttribute("data-active")).toBe(true)
    expect(b2Btn.getAttribute("aria-current")).toBe("location")
    expect(b2Btn.classList.contains("font-semibold")).toBe(true)
    expect(b2Btn.classList.contains("font-normal")).toBe(false)
  })

  test("apps/web/src/index.css defines shared 3px var(--ui-primary) inline-start ::before accent rail, font-weight: 600, and aligned forced-colors rules", async () => {
    const css = await readIndexCss()
    const forcedColorsBlock = extractMediaBlock(
      css,
      "@media (forced-colors: active)"
    )
    const baseCss = css.slice(0, css.indexOf("@media (forced-colors: active)"))

    // Base active-row rule covers Explorer/Outline (.havoc-sidebar-row & .havoc-tree button),
    // Open Editors ([data-open-editor-row][data-active] + :has()), and .havoc-tree tree-item-label
    expect(baseCss).toMatch(
      /\.havoc-sidebar-row:is\(\[data-active\],\s*\[aria-current="page"\],\s*\[aria-current="location"\]\),\s*\.havoc-tree button:is\(\[data-active\],\s*\[aria-current="page"\],\s*\[aria-current="location"\]\),\s*\[data-open-editor-row\]\[data-active\],\s*\[data-open-editor-row\]:has\(\[data-open-editor-focus\]\[aria-current="page"\]\),\s*\.havoc-tree \[data-slot="tree-item-label"\]\[data-selected\]\s*\{[^}]*position:\s*relative;[^}]*background:\s*var\(--ui-secondary\);[^}]*color:\s*var\(--ui-foreground\);[^}]*font-weight:\s*600;/s
    )

    // Ensure no border-left is used on the active-row style (prevents horizontal jitter)
    const activeRuleMatch = baseCss.match(
      /\.havoc-sidebar-row:is\(\[data-active\][^}]*\}/s
    )
    expect(activeRuleMatch).not.toBeNull()
    expect(activeRuleMatch![0]).not.toContain("border-left")

    // Inner Open Editors focus button inherits semibold foreground text
    expect(baseCss).toMatch(
      /:is\(\s*\[data-open-editor-row\]\[data-active\],\s*\[data-open-editor-row\]:has\(\[data-open-editor-focus\]\[aria-current="page"\]\)\s*\)\s*\[data-open-editor-focus\]\s*\{[^}]*color:\s*var\(--ui-foreground\);[^}]*font-weight:\s*600;/s
    )

    // 3px inline-start ::before vertical accent bar using var(--ui-primary) across all four targets
    expect(baseCss).toMatch(
      /\.havoc-sidebar-row:is\(\[data-active\],\s*\[aria-current="page"\],\s*\[aria-current="location"\]\)::before,\s*\.havoc-tree button:is\(\[data-active\],\s*\[aria-current="page"\],\s*\[aria-current="location"\]\)::before,\s*\[data-open-editor-row\]\[data-active\]::before,\s*\[data-open-editor-row\]:has\(\[data-open-editor-focus\]\[aria-current="page"\]\)::before,\s*\.havoc-tree \[data-slot="tree-item-label"\]\[data-selected\]::before\s*\{[^}]*content:\s*"";[^}]*position:\s*absolute;[^}]*inset-inline-start:\s*0;[^}]*width:\s*3px;[^}]*background:\s*var\(--ui-primary\);[^}]*pointer-events:\s*none;/s
    )

    // Distinct :focus-visible ring and >= 24px row floor preserved
    expect(baseCss).toMatch(
      /:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--ui-ring\);/s
    )
    expect(baseCss).toMatch(
      /\.havoc-sidebar-row,\s*\[data-open-editor-row\]\s*\{[^}]*position:\s*relative;[^}]*min-height:\s*24px;/s
    )

    // Forced-colors layer preserves Highlight / HighlightText and renders ::before accent bar in HighlightText
    const forcedWithoutComments = forcedColorsBlock.replace(
      /\/\*[\s\S]*?\*\//g,
      ""
    )
    expect(forcedWithoutComments).toMatch(
      /\.havoc-tree \[data-slot="tree-item-label"\]\[data-selected\],[\s\S]*?\.havoc-sidebar-row:is\(\[data-active\],\s*\[aria-current="page"\],\s*\[aria-current="location"\]\),[\s\S]*?\[data-open-editor-row\]\[data-active\],[\s\S]*?\[data-open-editor-row\]:has\(\[data-open-editor-focus\]\[aria-current="page"\]\),[\s\S]*?\[data-open-editor-focus\]\[aria-current="page"\]\s*\{[^}]*forced-color-adjust:\s*none;[^}]*background-color:\s*Highlight;[^}]*color:\s*HighlightText;[^}]*border:\s*1px solid Highlight;/s
    )
    expect(forcedWithoutComments).toMatch(
      /\.havoc-sidebar-row:is\(\[data-active\],\s*\[aria-current="page"\],\s*\[aria-current="location"\]\)::before,[\s\S]*?\[data-open-editor-row\]\[data-active\]::before,[\s\S]*?\.havoc-tree \[data-slot="tree-item-label"\]\[data-selected\]::before\s*\{[^}]*forced-color-adjust:\s*none;[^}]*background-color:\s*HighlightText;/s
    )
    expect(forcedWithoutComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(forcedWithoutComments).not.toMatch(/\bvar\s*\(--/)
  })
})

void React
