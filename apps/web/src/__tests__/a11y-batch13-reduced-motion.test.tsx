import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import * as React from "react"
import { describe, expect, test, vi } from "vitest"
import { ExplorerPanel } from "../components/PrimarySideBar"
import { SplitScriptEditor } from "../components/SplitScriptEditor"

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

### p01_002 \`bubble\`
> ありがとう
[n]Cảm ơn
`

describe("Issue #7 (04d7781b): Disable remaining interactive UI transitions under prefers-reduced-motion (SC 2.3.3)", () => {
  test("apps/web/src/index.css disables resizable-handle::after transition alongside .havoc-sheet and .havoc-panel-float without wildcard override", async () => {
    const css = await readIndexCss()
    const block = extractMediaBlock(css, "@media (prefers-reduced-motion: reduce)")
    expect(block.length).toBeGreaterThan(0)

    const withoutComments = block.replace(/\/\*[\s\S]*?\*\//g, "")

    // Scoped selectors — no global `*` wildcard hammer
    expect(withoutComments).not.toMatch(/(^|[,{\s])\*\s*[,{]/m)

    expect(withoutComments).toContain(".havoc-sheet")
    expect(withoutComments).toContain(".havoc-panel-float")
    expect(withoutComments).toContain(
      '.havoc-workbench [data-slot="resizable-handle"]::after'
    )
    expect(withoutComments).toMatch(
      /\.havoc-sheet,\s*\.havoc-panel-float,\s*\.havoc-workbench \[data-slot="resizable-handle"\]::after\s*\{[^}]*transition:\s*none;[^}]*animation:\s*none;/s
    )

    // Instant hover/focus-visible/dragging highlight rules remain intact
    expect(css).toMatch(
      /\.havoc-workbench \[data-slot="resizable-handle"\]:hover::after,\s*\.havoc-workbench \[data-slot="resizable-handle"\]:focus-visible::after,\s*\.havoc-workbench \[data-slot="resizable-handle"\]\[data-dragging\]::after\s*\{\s*background:\s*var\(--ui-ring\);/s
    )
  })

  test("ExplorerPanel disclosure ChevronRightIcon elements include motion-reduce:transition-none while preserving instant rotate-90 toggle", async () => {
    const user = userEvent.setup()

    render(
      <ExplorerPanel
        tree={[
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
            ],
          },
        ]}
        openDocPaths={["chapters/ch01.md"]}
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

    const vaultTrigger = screen.getByRole("button", { name: "Havoc Vault" })
    const folderTrigger = screen.getByRole("treeitem", { name: "chapters" })
    const openEditorsTrigger = screen.getByRole("button", {
      name: "Open Editors (1)",
    })

    for (const trigger of [vaultTrigger, folderTrigger, openEditorsTrigger]) {
      const chevron = trigger.querySelector("svg")
      expect(chevron).not.toBeNull()
      const cls = chevron?.getAttribute("class") ?? ""
      expect(cls).toContain("transition-transform")
      expect(cls).toContain("motion-reduce:transition-none")
      expect(cls).toContain("in-data-open:rotate-90")
    }

    // State change still toggles immediately on click
    expect(folderTrigger.getAttribute("aria-expanded")).toBe("true")
    await user.click(folderTrigger)
    expect(folderTrigger.getAttribute("aria-expanded")).toBe("false")
  })

  test("SplitScriptEditor ScriptBlockCard includes motion-reduce:transition-none and switches active border immediately on focus", async () => {
    const user = userEvent.setup()

    function Harness() {
      const [md, setMd] = React.useState(SAMPLE_SCRIPT)
      const [activeBlock, setActiveBlock] = React.useState<string | null>("p01_001")
      return (
        <SplitScriptEditor
          markdown={md}
          onChange={setMd}
          activeProfile={null}
          resolveAssetUrl={(ref) => ref}
          onUploadAsset={vi.fn(async () => ({ path: "", name: "" }))}
          activeBlockId={activeBlock}
          onFocusBlock={setActiveBlock}
        />
      )
    }

    render(<Harness />)

    const firstCard = document.querySelector<HTMLElement>(
      '[data-block-id="p01_001"]'
    )
    const secondCard = document.querySelector<HTMLElement>(
      '[data-block-id="p01_002"]'
    )
    expect(firstCard).not.toBeNull()
    expect(secondCard).not.toBeNull()

    for (const card of [firstCard!, secondCard!]) {
      expect(card.className).toContain("transition-colors")
      expect(card.className).toContain("motion-reduce:transition-none")
    }

    expect(firstCard!.className).toContain("border-[var(--ui-ring-border)]")
    expect(secondCard!.className).toContain("border-[var(--havoc-hairline)]")

    const secondTl = screen.getByLabelText("TL for p01_002")
    await user.click(secondTl)

    expect(secondCard!.className).toContain("border-[var(--ui-ring-border)]")
    expect(firstCard!.className).toContain("border-[var(--havoc-hairline)]")
  })
})
