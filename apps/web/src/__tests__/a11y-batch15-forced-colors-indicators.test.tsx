import { parseTyperExport } from "@havoc/shared"
import {
  Menu,
  MenuContent,
  MenuRadioGroup,
  MenuTrigger,
} from "@ui-sdk/react/menu"
import { Select, SelectContent } from "@ui-sdk/react/select"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import * as React from "react"
import { describe, expect, test, vi } from "vitest"
import { EditorToolbar } from "../components/EditorToolbar"
import { LabeledSelectTrigger } from "../components/LabeledSelectTrigger"
import { SplitScriptEditor } from "../components/SplitScriptEditor"
import { TitleBar } from "../components/TitleBar"
import { WorkbenchMenuRadioItem } from "../components/WorkbenchMenuRadioItem"
import { WorkbenchSelectItem } from "../components/WorkbenchSelectItem"
import { EMPTY_RICH_FORMAT } from "../editor/richTypes"
import { defaultPanelLayout } from "../lib/panelLayout"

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

const SAMPLE_PROFILE = parseTyperExport({
  profileName: "DefaultProfile",
  version: "3.0.1",
  folders: [{ id: "f1", name: "Dialogue", parentId: null, order: 0 }],
  styles: [
    {
      id: "normal",
      name: "[n] Normal",
      folder: "f1",
      prefixes: ["[n]"],
      prefixColor: "#FFF3B0",
      textProps: {
        layerText: {
          textStyleRange: [{ textStyle: { fontName: "Wild Words", size: 16 } }],
          paragraphStyleRange: [{ paragraphStyle: { alignment: "center" } }],
        },
      },
    },
  ],
})

describe("Issue #37 (0227256d): Inline SVG select/menu indicators & forced-colors CSS (SC 1.4.11)", () => {
  test("LabeledSelectTrigger renders a direct child inline SVG chevron and preserves formatSelectTriggerName", () => {
    const items = [
      { value: "cutting-mat", label: "Cutting Mat (Default)" },
      { value: "dark", label: "Studio Dark" },
    ]

    render(
      <Select items={items} value="cutting-mat">
        <LabeledSelectTrigger
          label="Color Theme"
          items={items}
          value="cutting-mat"
        />
        <SelectContent>
          {items.map((item) => (
            <WorkbenchSelectItem key={item.value} value={item.value}>
              {item.label}
            </WorkbenchSelectItem>
          ))}
        </SelectContent>
      </Select>
    )

    const trigger = screen.getByRole("combobox", {
      name: "Cutting Mat (Default), Color Theme",
    })
    expect(trigger.getAttribute("data-slot")).toBe("select-trigger")

    const chevron = trigger.querySelector(":scope > svg")
    expect(chevron).not.toBeNull()
    expect(chevron?.getAttribute("aria-hidden")).toBe("true")
    expect(chevron?.getAttribute("stroke")).toBe("currentColor")
  })

  test("WorkbenchSelectItem renders an aria-hidden inline SVG checkmark indicator on the selected option", async () => {
    const user = userEvent.setup()
    const items = [
      { value: "draft", label: "draft" },
      { value: "done", label: "done" },
    ]

    function Harness() {
      const [value, setValue] = React.useState("draft")
      return (
        <Select
          items={items}
          value={value}
          onValueChange={(next) => {
            if (typeof next === "string") setValue(next)
          }}
        >
          <LabeledSelectTrigger
            label="Script Status"
            items={items}
            value={value}
          />
          <SelectContent>
            {items.map((item) => (
              <WorkbenchSelectItem key={item.value} value={item.value}>
                {item.label}
              </WorkbenchSelectItem>
            ))}
          </SelectContent>
        </Select>
      )
    }

    render(<Harness />)

    const trigger = screen.getByRole("combobox", {
      name: "draft, Script Status",
    })
    await user.click(trigger)

    const draftOption = screen.getByRole("option", { name: "draft" })
    const doneOption = screen.getByRole("option", { name: "done" })

    const draftIndicator = draftOption.querySelector(
      '[data-slot="select-item-indicator"]'
    )
    const draftSvg = draftIndicator?.querySelector("svg")
    expect(draftIndicator).not.toBeNull()
    expect(draftSvg).not.toBeNull()
    expect(draftSvg?.getAttribute("aria-hidden")).toBe("true")
    expect(draftSvg?.getAttribute("stroke")).toBe("currentColor")

    expect(
      doneOption.querySelector('[data-slot="select-item-indicator"] svg')
    ).toBeNull()

    await user.click(doneOption)
    await user.click(
      screen.getByRole("combobox", { name: "done, Script Status" })
    )

    const updatedDoneOption = screen.getByRole("option", { name: "done" })
    const updatedDoneSvg = updatedDoneOption.querySelector(
      '[data-slot="select-item-indicator"] svg'
    )
    expect(updatedDoneSvg).not.toBeNull()
    expect(updatedDoneSvg?.getAttribute("aria-hidden")).toBe("true")
  })

  test("WorkbenchMenuRadioItem renders an aria-hidden inline SVG checkmark indicator on checked items", async () => {
    const user = userEvent.setup()

    function Harness() {
      const [mode, setMode] = React.useState("split")
      return (
        <Menu>
          <MenuTrigger>Script</MenuTrigger>
          <MenuContent>
            <MenuRadioGroup
              value={mode}
              onValueChange={(next) => {
                if (typeof next === "string") setMode(next)
              }}
            >
              <WorkbenchMenuRadioItem value="split">
                Mode: Split
              </WorkbenchMenuRadioItem>
              <WorkbenchMenuRadioItem value="rich">
                Mode: Rich
              </WorkbenchMenuRadioItem>
            </MenuRadioGroup>
          </MenuContent>
        </Menu>
      )
    }

    render(<Harness />)

    await user.click(screen.getByRole("button", { name: "Script" }))

    const splitItem = screen.getByRole("menuitemradio", { name: "Mode: Split" })
    const richItem = screen.getByRole("menuitemradio", { name: "Mode: Rich" })

    const splitSvg = splitItem.querySelector(
      '[data-slot="menu-item-indicator"] svg'
    )
    expect(splitSvg).not.toBeNull()
    expect(splitSvg?.getAttribute("aria-hidden")).toBe("true")
    expect(splitSvg?.getAttribute("stroke")).toBe("currentColor")
    expect(
      richItem.querySelector('[data-slot="menu-item-indicator"] svg')
    ).toBeNull()

    await user.click(richItem)
    const updatedRichSvg = screen
      .getByRole("menuitemradio", { name: "Mode: Rich" })
      .querySelector('[data-slot="menu-item-indicator"] svg')
    expect(updatedRichSvg).not.toBeNull()
    expect(updatedRichSvg?.getAttribute("aria-hidden")).toBe("true")
  })

  test("TitleBar Script and View radio items render inline SVG checkmarks for active mode and theme", async () => {
    const user = userEvent.setup()
    render(
      <TitleBar
        theme="cutting-mat"
        activeDocPath="chapters/ch01.md"
        mode="split"
        cursorLine={1}
        cursorCol={1}
        pageIndex={0}
        pageCount={1}
        activeBlockId={null}
        issueCount={0}
        syncStatus="offline"
        peers={[]}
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

    await user.click(screen.getByRole("menuitem", { name: "Script" }))
    const splitRadio = screen.getByRole("menuitemradio", {
      name: "Mode: Split",
    })
    expect(
      splitRadio
        .querySelector('[data-slot="menu-item-indicator"] svg')
        ?.getAttribute("aria-hidden")
    ).toBe("true")

    await user.keyboard("{Escape}")
    await user.click(screen.getByRole("menuitem", { name: "View" }))
    const themeRadio = screen.getByRole("menuitemradio", {
      name: "Cutting Mat",
    })
    expect(
      themeRadio
        .querySelector('[data-slot="menu-item-indicator"] svg')
        ?.getAttribute("aria-hidden")
    ).toBe("true")
  })

  test("EditorToolbar and SplitScriptEditor render direct child inline SVG chevrons on every SelectTrigger", () => {
    const { container: splitToolbarContainer } = render(
      <EditorToolbar
        mode="split"
        onModeChange={vi.fn()}
        hasDoc
        wordWrap={false}
        onToggleWordWrap={vi.fn()}
        onAction={vi.fn()}
        splitPages={[
          { value: "0", label: "Page 01" },
          { value: "1", label: "Page 02" },
        ]}
        splitPageIndex={0}
        onSplitPageIndexChange={vi.fn()}
        splitZoom={100}
        onSplitZoomChange={vi.fn()}
        hasActiveBlock
        activeBlockType="bubble"
        activeBlockSkip={false}
        prefixItems={[{ value: "[n]", label: "[n] Normal" }]}
        onSetBlockType={vi.fn()}
        onToggleBlockSkip={vi.fn()}
        onApplyPrefix={vi.fn()}
        richFormat={EMPTY_RICH_FORMAT}
        onRichFormat={vi.fn()}
        onRichBlockType={vi.fn()}
        onRichInsert={vi.fn()}
      />
    )

    const splitToolbarTriggers =
      splitToolbarContainer.querySelectorAll<HTMLButtonElement>(
        '[role="combobox"]'
      )
    expect(splitToolbarTriggers.length).toBe(2)
    for (const trigger of splitToolbarTriggers) {
      expect(trigger.getAttribute("data-slot")).toBe("select-trigger")
      const chevron = trigger.querySelector(":scope > svg")
      expect(chevron).not.toBeNull()
      expect(chevron?.getAttribute("aria-hidden")).toBe("true")
      expect(chevron?.getAttribute("stroke")).toBe("currentColor")
    }

    const { container: richToolbarContainer } = render(
      <EditorToolbar
        mode="rich"
        onModeChange={vi.fn()}
        hasDoc
        wordWrap={false}
        onToggleWordWrap={vi.fn()}
        onAction={vi.fn()}
        splitPages={[]}
        splitPageIndex={0}
        onSplitPageIndexChange={vi.fn()}
        splitZoom={100}
        onSplitZoomChange={vi.fn()}
        prefixItems={[]}
        onSetBlockType={vi.fn()}
        onToggleBlockSkip={vi.fn()}
        onApplyPrefix={vi.fn()}
        richFormat={EMPTY_RICH_FORMAT}
        onRichFormat={vi.fn()}
        onRichBlockType={vi.fn()}
        onRichInsert={vi.fn()}
      />
    )

    const richTriggers = richToolbarContainer.querySelectorAll<HTMLButtonElement>(
      '[role="combobox"]'
    )
    expect(richTriggers.length).toBe(1)
    expect(richTriggers[0]?.getAttribute("data-slot")).toBe("select-trigger")
    expect(
      richTriggers[0]?.querySelector(":scope > svg")?.getAttribute("aria-hidden")
    ).toBe("true")

    const { container: splitEditorContainer } = render(
      <SplitScriptEditor
        markdown={SAMPLE_SCRIPT}
        onChange={vi.fn()}
        activeProfile={SAMPLE_PROFILE}
        resolveAssetUrl={(ref) => ref}
        onUploadAsset={vi.fn(async () => ({ path: "", name: "" }))}
        onFocusBlock={vi.fn()}
      />
    )

    const editorTriggers =
      splitEditorContainer.querySelectorAll<HTMLButtonElement>(
        '[data-slot="select-trigger"]'
      )
    expect(editorTriggers.length).toBeGreaterThanOrEqual(4)
    for (const trigger of editorTriggers) {
      const chevron = trigger.querySelector(":scope > svg")
      expect(chevron).not.toBeNull()
      expect(chevron?.getAttribute("aria-hidden")).toBe("true")
      expect(chevron?.getAttribute("stroke")).toBe("currentColor")
    }
  })

  test("apps/web/src/index.css rotates open select chevrons, respects reduced motion, and styles forced-colors separators and highlighted items with system colors only", async () => {
    const css = await readIndexCss()

    // Open-state inline chevron rotation & reduced-motion support
    expect(css).toMatch(
      /\[data-slot="select-trigger"\]\s*>\s*svg\s*\{[^}]*transition:\s*transform/s
    )
    expect(css).toMatch(
      /\[data-slot="select-trigger"\]\[data-open\]\s*>\s*svg\s*\{[^}]*transform:\s*rotate\(180deg\);/s
    )

    const reducedMotionBlock = extractMediaBlock(
      css,
      "@media (prefers-reduced-motion: reduce)"
    )
    expect(reducedMotionBlock).toMatch(
      /\[data-slot="select-trigger"\]\s*>\s*svg\s*\{[^}]*transition:\s*none;/s
    )

    // Forced-colors block: strictly CSS Color 4 system colors
    const forcedColorsBlock = extractMediaBlock(
      css,
      "@media (forced-colors: active)"
    )
    const withoutComments = forcedColorsBlock.replace(/\/\*[\s\S]*?\*\//g, "")
    expect(withoutComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(withoutComments).not.toMatch(
      /\b(?:rgb|rgba|hsl|hsla|oklch|oklab|color-mix)\s*\(/i
    )
    expect(withoutComments).not.toMatch(/\bvar\s*\(--/)

    // Menu and command separators paint with CanvasText border
    expect(withoutComments).toMatch(
      /:is\(\[data-slot="menu-separator"\],\s*\[data-slot="command-separator"\]\)\s*\{[^}]*background:\s*transparent;[^}]*border-top:\s*1px solid CanvasText;/s
    )

    // Highlighted menu/select/command items use Highlight / HighlightText
    for (const slot of [
      "menu-item",
      "menu-radio-item",
      "menu-checkbox-item",
      "menu-sub-trigger",
      "select-item",
      "command-item",
    ]) {
      expect(withoutComments).toContain(`[data-slot="${slot}"]`)
    }
    expect(withoutComments).toMatch(
      /\[data-highlighted\][\s\S]*?\{[^}]*forced-color-adjust:\s*none;[^}]*background-color:\s*Highlight;[^}]*color:\s*HighlightText;/s
    )
    expect(withoutComments).toMatch(
      /\[data-slot="menu-content"\][\s\S]*?\[data-slot="menu-trigger"\]:is\(\[data-highlighted\],\s*\[data-open\]\)/s
    )
    expect(withoutComments).toMatch(
      /outline:\s*2px solid CanvasText;[^}]*outline-offset:\s*-2px;/s
    )

    // Select trigger chevrons override muted author ink with ButtonText / GrayText (Issue #59)
    const enabledChevronMatch = withoutComments.match(
      /(?:^|[}\n;])\s*\[data-slot="select-trigger"\]\s*>\s*svg\s*\{([^}]*)\}/s
    )
    const disabledChevronMatch = withoutComments.match(
      /(?:^|[}\n;])\s*\[data-slot="select-trigger"\]:is\(:disabled,\s*\[data-disabled\]\)\s*>\s*svg\s*\{([^}]*)\}/s
    )
    expect(enabledChevronMatch).not.toBeNull()
    expect(disabledChevronMatch).not.toBeNull()
    expect(enabledChevronMatch?.[1]).toMatch(/\bcolor:\s*ButtonText;/)
    expect(disabledChevronMatch?.[1]).toMatch(/\bcolor:\s*GrayText;/)
    expect(disabledChevronMatch!.index!).toBeGreaterThan(
      enabledChevronMatch!.index!
    )
  })
})

describe("Issue #61 (c4fb8a8d): TitleBar .havoc-stamp panel toggle pressed state (SC 1.4.11 & SC 1.4.3)", () => {
  test("TitleBar sets aria-pressed only on validator and collab .havoc-stamp panel toggles, leaving non-toggle stamps untouched", () => {
    const baseLayout = defaultPanelLayout()
    const openLayout = {
      ...baseLayout,
      left: { ...baseLayout.left, activeId: "validator" as const },
      right: { ...baseLayout.right, activeId: "collab" as const },
    }

    const { container } = render(
      <TitleBar
        theme="cutting-mat"
        activeDocPath="chapters/ch01.md"
        mode="split"
        cursorLine={1}
        cursorCol={1}
        pageIndex={0}
        pageCount={3}
        activeBlockId="p01_001"
        issueCount={2}
        syncStatus="synced"
        peers={[]}
        notifications={[]}
        canGoBack={false}
        canGoForward={false}
        panelLayout={openLayout}
        onMenuAction={vi.fn()}
        onGoBack={vi.fn()}
        onGoForward={vi.fn()}
        onOpenQuickOpen={vi.fn()}
        onClearNotifications={vi.fn()}
      />
    )

    const validatorToggle = container.querySelector<HTMLButtonElement>(
      '.havoc-stamp[data-panel-toggle="validator"]'
    )
    const collabToggle = container.querySelector<HTMLButtonElement>(
      '.havoc-stamp[data-panel-toggle="collab"]'
    )
    expect(validatorToggle?.getAttribute("aria-pressed")).toBe("true")
    expect(validatorToggle?.querySelector("span")).not.toBeNull()
    expect(collabToggle?.getAttribute("aria-pressed")).toBe("true")
    expect(collabToggle?.querySelector("svg")).not.toBeNull()
    expect(collabToggle?.querySelector("span")).not.toBeNull()

    const nonToggleStamps = Array.from(
      container.querySelectorAll<HTMLElement>(".havoc-stamp")
    ).filter((el) => !el.hasAttribute("data-panel-toggle"))
    expect(nonToggleStamps.length).toBe(3)
    for (const stamp of nonToggleStamps) {
      expect(stamp.hasAttribute("aria-pressed")).toBe(false)
      expect(stamp.hasAttribute("data-pressed")).toBe(false)
    }
  })

  test("apps/web/src/index.css styles pressed .havoc-stamp toggles in standard themes and forced-colors mode with system colors only", async () => {
    const css = await readIndexCss()
    const forcedColorsStart = css.indexOf("@media (forced-colors: active)")
    expect(forcedColorsStart).toBeGreaterThan(0)
    const baseCss = css.slice(0, forcedColorsStart)

    // Standard theme rules: pressed rule follows :hover and preserves border/inset ring on :hover without touching outline
    const stampHoverMatch = baseCss.match(/\.havoc-stamp:hover\s*\{([^}]*)\}/s)
    const stampPressedMatch = baseCss.match(
      /\.havoc-stamp:is\(\[data-pressed\],\s*\[aria-pressed="true"\]\)\s*\{([^}]*)\}/s
    )
    const stampPressedHoverMatch = baseCss.match(
      /\.havoc-stamp:is\(\[data-pressed\],\s*\[aria-pressed="true"\]\):hover\s*\{([^}]*)\}/s
    )

    expect(stampHoverMatch).not.toBeNull()
    expect(stampPressedMatch).not.toBeNull()
    expect(stampPressedHoverMatch).not.toBeNull()
    expect(stampPressedMatch!.index!).toBeGreaterThan(stampHoverMatch!.index!)
    expect(stampPressedHoverMatch!.index!).toBeGreaterThan(
      stampPressedMatch!.index!
    )

    expect(stampPressedMatch?.[1]).toMatch(/\bbackground:\s*var\(--ui-secondary\);/)
    expect(stampPressedMatch?.[1]).toMatch(/\bcolor:\s*var\(--ui-foreground\);/)
    expect(stampPressedMatch?.[1]).toMatch(/\bborder-color:\s*var\(--ui-primary\);/)
    expect(stampPressedMatch?.[1]).toMatch(
      /\bbox-shadow:\s*inset 0 0 0 1px var\(--ui-primary\);/
    )
    expect(stampPressedMatch?.[1]).not.toMatch(/\boutline\b/)

    expect(stampPressedHoverMatch?.[1]).toMatch(
      /\bborder-color:\s*var\(--ui-primary\);/
    )
    expect(stampPressedHoverMatch?.[1]).toMatch(
      /\bbox-shadow:\s*inset 0 0 0 1px var\(--ui-primary\);/
    )
    expect(stampPressedHoverMatch?.[1]).not.toMatch(/\boutline\b/)

    // Forced-colors rules: CSS Color 4 system colors only, Highlight / HighlightText for button and svg/span children
    const forcedColorsBlock = extractMediaBlock(
      css,
      "@media (forced-colors: active)"
    )
    const withoutComments = forcedColorsBlock.replace(/\/\*[\s\S]*?\*\//g, "")
    expect(withoutComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(withoutComments).not.toMatch(
      /\b(?:rgb|rgba|hsl|hsla|oklch|oklab|color-mix)\s*\(/i
    )
    expect(withoutComments).not.toMatch(/\bvar\s*\(--/)

    const forcedStampPressedMatch = withoutComments.match(
      /\.havoc-stamp:is\(\[data-pressed\],\s*\[aria-pressed="true"\]\)\s*\{([^}]*)\}/s
    )
    const forcedStampChildrenMatch = withoutComments.match(
      /\.havoc-stamp:is\(\[data-pressed\],\s*\[aria-pressed="true"\]\)\s+:is\(svg,\s*span\)\s*\{([^}]*)\}/s
    )

    expect(forcedStampPressedMatch).not.toBeNull()
    expect(forcedStampChildrenMatch).not.toBeNull()
    expect(forcedStampPressedMatch?.[1]).toMatch(/\bforced-color-adjust:\s*none;/)
    expect(forcedStampPressedMatch?.[1]).toMatch(/\bbackground-color:\s*Highlight;/)
    expect(forcedStampPressedMatch?.[1]).toMatch(/\bcolor:\s*HighlightText;/)
    expect(forcedStampPressedMatch?.[1]).toMatch(
      /\bborder:\s*1px solid Highlight;/
    )
    expect(forcedStampPressedMatch?.[1]).toMatch(/\bbox-shadow:\s*none;/)
    expect(forcedStampPressedMatch?.[1]).not.toMatch(/\boutline\b/)
    expect(forcedStampChildrenMatch?.[1]).toMatch(/\bcolor:\s*HighlightText;/)
  })
})
