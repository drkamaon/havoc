import { parseComicScript } from "@havoc/shared"
import { fireEvent, render, screen } from "@testing-library/react"
import * as React from "react"
import { describe, expect, test, vi } from "vitest"
import { EditorArea } from "../components/EditorArea"

async function readIndexCss(): Promise<string> {
  const fsModuleName = "node:fs"
  const fsMod = (await import(/* @vite-ignore */ fsModuleName)) as {
    readFileSync: (filePath: string, encoding: "utf8") => string
  }
  return fsMod.readFileSync("src/index.css", "utf8")
}

function renderWelcomeEditorArea(overrides?: {
  onNewScript?: () => void
  onOpenCommandPalette?: () => void
  onOpenQuickOpen?: () => void
  onOpenSettings?: () => void
}) {
  const richHandleRef = { current: null }
  const handlers = {
    onNewScript: overrides?.onNewScript ?? vi.fn(),
    onOpenCommandPalette: overrides?.onOpenCommandPalette ?? vi.fn(),
    onOpenQuickOpen: overrides?.onOpenQuickOpen ?? vi.fn(),
    onOpenSettings: overrides?.onOpenSettings ?? vi.fn(),
  }

  render(
    <EditorArea
      openDocPaths={[]}
      dirtyPaths={new Set()}
      activeDocPath={null}
      markdown=""
      parsedDoc={parseComicScript("")}
      mode="split"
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
      onNewScript={handlers.onNewScript}
      onOpenCommandPalette={handlers.onOpenCommandPalette}
      onOpenQuickOpen={handlers.onOpenQuickOpen}
      onOpenSettings={handlers.onOpenSettings}
    />
  )

  return handlers
}

describe("Issue #17 (8f3ff9cd): ProofTableCard rem sizing and wrapping shortcut buttons", () => {
  test("ProofTableCard uses rem max-width, responsive padding, and min-w-0 inside a min-w-0 scrollable parent", () => {
    renderWelcomeEditorArea()

    const main = document.getElementById("main-editor")
    expect(main).not.toBeNull()
    expect(main!.classList.contains("min-w-0")).toBe(true)

    const heading = screen.getByRole("heading", { name: "Proof Table Ready" })
    const card = heading.parentElement
    expect(card).not.toBeNull()

    expect(card!.classList.contains("max-w-[32.5rem]")).toBe(true)
    expect(card!.classList.contains("max-w-[520px]")).toBe(false)
    expect(card!.classList.contains("min-w-0")).toBe(true)
    expect(card!.classList.contains("p-4")).toBe(true)
    expect(card!.classList.contains("sm:p-6")).toBe(true)
    expect(card!.classList.contains("p-6")).toBe(false)

    const wrapper = card!.parentElement
    expect(wrapper).not.toBeNull()
    expect(wrapper!.parentElement).toBe(main)
    expect(wrapper!.classList.contains("min-w-0")).toBe(true)
    expect(wrapper!.classList.contains("overflow-y-auto")).toBe(true)
  })

  test("all four [data-proof-action] buttons use auto height, wrapping layout, wrappable labels, and contained kbd badges", () => {
    const handlers = renderWelcomeEditorArea()

    const buttons = Array.from(
      document.querySelectorAll<HTMLButtonElement>("[data-proof-action]")
    )
    expect(buttons).toHaveLength(4)

    const expectedActions = [
      { action: "new", variant: "solid", handler: handlers.onNewScript },
      { action: "palette", variant: null, handler: handlers.onOpenCommandPalette },
      { action: "open", variant: null, handler: handlers.onOpenQuickOpen },
      { action: "settings", variant: null, handler: handlers.onOpenSettings },
    ] as const

    for (const { action, variant, handler } of expectedActions) {
      const btn = document.querySelector<HTMLButtonElement>(
        `[data-proof-action="${action}"]`
      )
      expect(btn).not.toBeNull()
      expect(btn!.getAttribute("data-variant")).toBe(variant)

      expect(btn!.classList.contains("h-auto")).toBe(true)
      expect(btn!.classList.contains("min-h-10")).toBe(true)
      expect(btn!.classList.contains("py-2")).toBe(true)
      expect(btn!.classList.contains("flex-wrap")).toBe(true)
      expect(btn!.classList.contains("gap-x-3")).toBe(true)
      expect(btn!.classList.contains("gap-y-1.5")).toBe(true)
      expect(btn!.classList.contains("whitespace-normal")).toBe(true)
      expect(btn!.classList.contains("text-left")).toBe(true)
      expect(btn!.classList.contains("h-10")).toBe(false)

      const labelSpan = btn!.querySelector("span")
      expect(labelSpan).not.toBeNull()
      expect(labelSpan!.classList.contains("min-w-0")).toBe(true)
      expect(labelSpan!.classList.contains("break-words")).toBe(true)

      const kbd = btn!.querySelector("kbd")
      expect(kbd).not.toBeNull()
      expect(kbd!.classList.contains("shrink-0")).toBe(true)
      expect(kbd!.classList.contains("max-w-full")).toBe(true)
      expect(kbd!.classList.contains("whitespace-normal")).toBe(true)

      fireEvent.click(btn!)
      expect(handler).toHaveBeenCalledTimes(1)
    }
  })

  test("global index.css keeps @ui-sdk/core/web.css in layer(components) without altering base [data-slot='button'] layout rules", async () => {
    const css = await readIndexCss()
    expect(css).toMatch(
      /@import\s+"tailwindcss";\s*@import\s+"@ui-sdk\/core\/web\.css"\s+layer\(components\);/s
    )
    expect(css).not.toMatch(/\[data-slot="button"\]\s*\{/)
  })
})

void React
