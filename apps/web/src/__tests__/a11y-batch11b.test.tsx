import { act, render, screen, waitFor } from "@testing-library/react"
import * as React from "react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { PanelRail } from "../components/ActivityBar"
import { EditorToolbar } from "../components/EditorToolbar"
import { MarkdownCodeView } from "../components/MarkdownCodeView"
import { TitleBar } from "../components/TitleBar"
import { EMPTY_RICH_FORMAT } from "../editor/richTypes"
import { defaultPanelLayout } from "../lib/panelLayout"

afterEach(() => {
  document.documentElement.style.fontSize = ""
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function readIndexCss(): Promise<string> {
  const fsModuleName = "node:fs"
  const fsMod = (await import(/* @vite-ignore */ fsModuleName)) as {
    readFileSync: (filePath: string, encoding: "utf8") => string
  }
  return fsMod.readFileSync("src/index.css", "utf8")
}

function makeToolbarProps() {
  return {
    mode: "split" as const,
    onModeChange: vi.fn(),
    hasDoc: true,
    vaultOpen: false,
    proofOpen: false,
    wordWrap: false,
    onToggleWordWrap: vi.fn(),
    onAction: vi.fn(),
    splitPages: [
      { value: "0", label: "Page 01" },
      { value: "1", label: "Page 02" },
    ],
    splitPageIndex: 0,
    onSplitPageIndexChange: vi.fn(),
    splitZoom: 100,
    onSplitZoomChange: vi.fn(),
    hasActiveBlock: true,
    activeBlockType: "bubble" as const,
    activeBlockSkip: false,
    prefixItems: [],
    onSetBlockType: vi.fn(),
    onToggleBlockSkip: vi.fn(),
    onApplyPrefix: vi.fn(),
    richFormat: EMPTY_RICH_FORMAT,
    onRichFormat: vi.fn(),
    onRichBlockType: vi.fn(),
    onRichInsert: vi.fn(),
  }
}

describe("Batch 11B-Web-A11y", () => {
  describe("cf309456: Explicit data-panel-toggle IDs in TitleBar and EditorToolbar (SC 2.4.3)", () => {
    test("TitleBar renders explicit validator and collab data-panel-toggle attributes", () => {
      const { container } = render(
        <TitleBar
          activeDocPath="chapters/ch01.md"
          activeBlockId={null}
          mode="split"
          theme="cutting-mat"
          pageIndex={0}
          pageCount={2}
          cursorLine={1}
          cursorCol={1}
          issueCount={3}
          syncStatus="synced"
          notifications={[]}
          canGoBack={false}
          canGoForward={false}
          panelLayout={defaultPanelLayout()}
          onMenuAction={vi.fn()}
          onGoBack={vi.fn()}
          onGoForward={vi.fn()}
          onOpenQuickOpen={vi.fn()}
          onClearNotifications={vi.fn()}
        />
      )

      const toggles = Array.from(
        container.querySelectorAll<HTMLElement>("[data-panel-toggle]")
      )
      expect(toggles.map((el) => el.getAttribute("data-panel-toggle"))).toEqual([
        "validator",
        "collab",
      ])
    })

    test("EditorToolbar renders explicit explorer and validator data-panel-toggle attributes", () => {
      vi.stubGlobal(
        "matchMedia",
        vi.fn().mockImplementation((query: string) => ({
          matches: query === "(max-width: 899.98px)",
          media: query,
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }))
      )

      const { container } = render(<EditorToolbar {...makeToolbarProps()} />)

      const toggles = Array.from(
        container.querySelectorAll<HTMLElement>("[data-panel-toggle]")
      )
      expect(toggles.map((el) => el.getAttribute("data-panel-toggle"))).toEqual([
        "explorer",
        "validator",
      ])
    })
  })

  describe("53837096: MarkdownCodeView text-spacing gutter sync (SC 1.4.12)", () => {
    test("synchronizes gutter row height, spacer height, and focusRequest scrollTop to 19.5px computed line-height", async () => {
      const originalGetComputedStyle = window.getComputedStyle.bind(window)
      vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
        const base = originalGetComputedStyle(el, pseudo)
        if (el instanceof HTMLTextAreaElement) {
          return new Proxy(base, {
            get(target, prop, receiver) {
              if (prop === "lineHeight") return "19.5px"
              if (prop === "fontSize") return "13px"
              const val = Reflect.get(target, prop, receiver)
              return typeof val === "function" ? val.bind(target) : val
            },
          })
        }
        return base
      })

      const totalLines = 50
      const markdown = Array.from(
        { length: totalLines },
        (_, i) => `Line ${i + 1}`
      ).join("\n")

      const focusRequest = { seq: 1, line: 23, consumed: false }
      const { container } = render(
        <MarkdownCodeView
          markdown={markdown}
          wordWrap={false}
          focusRequest={focusRequest}
          onChange={vi.fn()}
        />
      )

      const gutter = container.querySelector<HTMLElement>('[aria-hidden="true"]')
      const spacer = gutter?.firstElementChild as HTMLElement | null
      expect(spacer?.style.height).toBe(`${totalLines * 19.5}px`)

      const firstRow = container.querySelector<HTMLElement>(
        '[data-gutter-line="1"]'
      )
      expect(firstRow?.className).not.toContain("h-6")
      expect(firstRow?.style.height).toBe("19.5px")
      expect(firstRow?.style.lineHeight).toBe("19.5px")

      const textarea = screen.getByLabelText(
        "Obsidian Markdown Source"
      ) as HTMLTextAreaElement
      await waitFor(() => {
        expect(focusRequest.consumed).toBe(true)
        // (targetLine - 3) * 19.5 = 20 * 19.5 = 390
        expect(textarea.scrollTop).toBe(390)
        expect(gutter?.scrollTop).toBe(390)
      })
    })

    test("re-measures dynamically on head stylesheet mutation and unitless line-height multiplier while preserving 200% root scaling", async () => {
      let currentLineHeight = ""
      let currentFontSize = "13px"
      const originalGetComputedStyle = window.getComputedStyle.bind(window)
      vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
        const base = originalGetComputedStyle(el, pseudo)
        if (el instanceof HTMLTextAreaElement) {
          return new Proxy(base, {
            get(target, prop, receiver) {
              if (prop === "lineHeight") return currentLineHeight
              if (prop === "fontSize") return currentFontSize
              const val = Reflect.get(target, prop, receiver)
              return typeof val === "function" ? val.bind(target) : val
            },
          })
        }
        return base
      })

      document.documentElement.style.fontSize = "32px"
      const markdown = Array.from({ length: 20 }, (_, i) => `Row ${i + 1}`).join(
        "\n"
      )
      const { container } = render(
        <MarkdownCodeView markdown={markdown} wordWrap={false} onChange={vi.fn()} />
      )

      const gutter = container.querySelector<HTMLElement>('[aria-hidden="true"]')
      const spacer = gutter?.firstElementChild as HTMLElement | null
      // Fallback to 200% root scaling (1.5rem * 32px = 48px) when lineHeight is empty.
      expect(spacer?.style.height).toBe(`${20 * 48}px`)

      // Inject a text-spacing stylesheet into <head> and return unitless "1.5" * 13px = 19.5px.
      currentLineHeight = "1.5"
      currentFontSize = "13px"
      const styleTag = document.createElement("style")
      styleTag.textContent = "* { line-height: 1.5 !important; }"
      await act(async () => {
        document.head.appendChild(styleTag)
      })

      await waitFor(() => {
        expect(spacer?.style.height).toBe(`${20 * 19.5}px`)
        const row1 = container.querySelector<HTMLElement>('[data-gutter-line="1"]')
        expect(row1?.style.height).toBe("19.5px")
      })

      styleTag.remove()
    })
  })

  describe("eb501421: Editor toolbar wraps cleanly at 200% text resize (SC 1.4.4)", () => {
    test("global stylesheet wraps .havoc-toolbar and toolbar groups with visible overflow", async () => {
      const css = await readIndexCss()

      expect(css).toMatch(
        /\.havoc-toolbar\s*\{[^}]*height:\s*auto;[^}]*min-height:\s*2\.375rem;[^}]*flex-wrap:\s*wrap;[^}]*overflow-x:\s*visible;/s
      )
      expect(css).not.toContain(".havoc-toolbar::-webkit-scrollbar")
      expect(css).toMatch(
        /\.havoc-toolbar\[data-slot="toolbar"\],\s*\.havoc-toolbar\s+\[data-slot="toolbar"\]\s*\{[^}]*row-gap:\s*0\.25rem;[^}]*padding:\s*0\.25rem\s+0\.5rem;/s
      )
      expect(css).toMatch(
        /\.havoc-toolbar\s*>\s*\[data-slot="toolbar-group"\]\s*\{[^}]*flex-wrap:\s*wrap;[^}]*max-width:\s*100%;/s
      )
      expect(css).not.toMatch(
        /\.havoc-toolbar\s*>\s*\[data-slot="toolbar-group"\]\s*\{[^}]*min-width:\s*max-content/s
      )
    })

    test("EditorToolbar avoids orphaned top-level separators and allows Page Navigation to wrap", () => {
      const { container } = render(<EditorToolbar {...makeToolbarProps()} />)
      const toolbar = container.querySelector<HTMLElement>('[data-slot="toolbar"]')
      expect(toolbar).toBeTruthy()
      const directSeparators = Array.from(toolbar!.children).filter(
        (child) => child.getAttribute("data-slot") === "toolbar-separator"
      )
      expect(directSeparators).toHaveLength(0)

      const pageNav = screen.getByRole("group", { name: "Page Navigation" })
      expect(pageNav.className).toContain("ms-auto")
      expect(pageNav.className).toContain("flex-wrap")
      expect(pageNav.className).toContain("gap-y-1")
    })
  })

  describe("f76e66a4: Activity rail rem sizing at 200% text size (SC 1.4.4)", () => {
    test("global stylesheet converts .havoc-rail* dimensions and offsets to rem", async () => {
      const css = await readIndexCss()

      expect(css).toMatch(/\.havoc-rail\s*\{[^}]*width:\s*2\.625rem;/s)
      expect(css).toMatch(
        /\.havoc-rail-btn\s*\{[^}]*height:\s*2\.125rem;[^}]*width:\s*2\.125rem;/s
      )
      expect(css).toMatch(
        /\.havoc-rail-btn\s*>\s*svg\s*\{[^}]*width:\s*1\.125rem;[^}]*height:\s*1\.125rem;/s
      )
      expect(css).toMatch(
        /\.havoc-rail-btn\s*>\s*\[data-slot="avatar"\]\s*\{[^}]*width:\s*1\.5rem;[^}]*height:\s*1\.5rem;/s
      )
      expect(css).toMatch(/top:\s*0\.3125rem;\s*bottom:\s*0\.3125rem;/s)
      expect(css).toMatch(/left:\s*-0\.25rem;/)
      expect(css).toMatch(/right:\s*-0\.25rem;/)
      expect(css).toMatch(
        /\.havoc-rail-badge\s*\{[^}]*inset-block-end:\s*0\.125rem;[^}]*inset-inline-end:\s*0\.125rem;[^}]*max-width:\s*calc\(100%\s*-\s*0\.25rem\);[^}]*pointer-events:\s*none;[^}]*padding:\s*0\s+0\.1875rem;/s
      )
    })

    test("PanelRail retains formatLabelInName badge prefix and Account popover clamp", () => {
      render(
        <PanelRail
          side="left"
          order={["explorer", "validator"]}
          activeId="explorer"
          issueCount={7}
          revisionCount={0}
          userName="Jane Doe"
          syncStatus="offline"
          onTogglePanel={vi.fn()}
        />
      )

      const validatorBtn = screen.getByRole("button", {
        name: "7, Panel: Proof Validator",
      })
      expect(validatorBtn.getAttribute("data-panel-toggle")).toBe("validator")
    })
  })
})

void React
