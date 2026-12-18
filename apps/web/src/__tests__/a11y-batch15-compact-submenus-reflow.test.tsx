import { fireEvent, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import * as React from "react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { EditorToolbar } from "../components/EditorToolbar"
import { TitleBar } from "../components/TitleBar"
import { EMPTY_RICH_FORMAT } from "../editor/richTypes"
import { defaultPanelLayout } from "../lib/panelLayout"

function stubViewportWidth(widthPx: number) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => {
      const maxMatch = query.match(/max-width:\s*([\d.]+)px/)
      const minMatch = query.match(/min-width:\s*([\d.]+)px/)
      let matches = false
      if (maxMatch) {
        matches = widthPx <= Number.parseFloat(maxMatch[1]!)
      } else if (minMatch) {
        matches = widthPx >= Number.parseFloat(minMatch[1]!)
      }
      return {
        matches,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }
    })
  )
}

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

function renderTitleBar(
  overrides: Partial<React.ComponentProps<typeof TitleBar>> = {}
) {
  return render(
    <TitleBar
      theme="cutting-mat"
      activeDocPath="chapters/ch01.md"
      mode="split"
      cursorLine={1}
      cursorCol={1}
      pageIndex={0}
      pageCount={2}
      activeBlockId="p01_001"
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
      {...overrides}
    />
  )
}

function renderEditorToolbar(
  overrides: Partial<React.ComponentProps<typeof EditorToolbar>> = {}
) {
  return render(
    <EditorToolbar
      mode="rich"
      onModeChange={vi.fn()}
      hasDoc
      vaultOpen={false}
      proofOpen={false}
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
      prefixItems={[]}
      onSetBlockType={vi.fn()}
      onToggleBlockSkip={vi.fn()}
      onApplyPrefix={vi.fn()}
      richFormat={{ ...EMPTY_RICH_FORMAT, blockType: "h2", bold: true }}
      onRichFormat={vi.fn()}
      onRichBlockType={vi.fn()}
      onRichInsert={vi.fn()}
      {...overrides}
    />
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("Issue #39 (9fecb8ae): Compact submenus inline popover groups below 640px (SC 1.4.10)", () => {
  test("at 320px, TitleBar Application Menus renders all 6 labeled groups inline with zero submenu flyouts and keyboard/click operability", async () => {
    stubViewportWidth(320)
    const user = userEvent.setup()
    const onMenuAction = vi.fn()

    renderTitleBar({ onMenuAction })

    expect(screen.queryByRole("menubar")).toBeNull()
    const trigger = screen.getByRole("button", { name: "Application Menus" })
    await user.click(trigger)

    const menu = screen.getByRole("menu")
    expect(menu.classList.contains("havoc-compact-menu-content")).toBe(true)

    // Zero nested MenuSub triggers or flyouts inside the compact popover.
    expect(menu.querySelectorAll('[aria-haspopup="menu"]')).toHaveLength(0)
    expect(menu.querySelectorAll("[data-nested]")).toHaveLength(0)

    // All 6 sections render as labeled ARIA groups directly inside the menu.
    const expectedSections = ["File", "Edit", "Script", "Panels", "View", "Export"]
    const groupLabels = Array.from(
      menu.querySelectorAll<HTMLElement>('[data-slot="menu-group-label"]')
    ).map((el) => el.textContent?.trim())
    expect(groupLabels).toEqual(expectedSections)

    for (const sectionName of expectedSections) {
      expect(
        within(menu).getByRole("group", { name: sectionName })
      ).toBeTruthy()
    }

    // All 42 actions across the 6 sections are directly reachable in the single menu.
    const allItems = menu.querySelectorAll(
      '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]'
    )
    expect(allItems.length).toBe(42)

    // Inline SVG radio indicators remain intact inside compact mode (PR #38).
    const splitRadio = within(menu).getByRole("menuitemradio", {
      name: "Mode: Split",
    })
    expect(
      splitRadio
        .querySelector('[data-slot="menu-item-indicator"] svg')
        ?.getAttribute("aria-hidden")
    ).toBe("true")
    const themeRadio = within(menu).getByRole("menuitemradio", {
      name: "Cutting Mat",
    })
    expect(
      themeRadio
        .querySelector('[data-slot="menu-item-indicator"] svg')
        ?.getAttribute("aria-hidden")
    ).toBe("true")

    // Radio items in distinct groups fire their respective actions.
    await user.click(
      within(menu).getByRole("menuitemradio", { name: "Mode: Rich" })
    )
    expect(onMenuAction).toHaveBeenCalledWith("mode:rich")

    await user.click(
      within(menu).getByRole("menuitemradio", { name: "Studio Dark" })
    )
    expect(onMenuAction).toHaveBeenCalledWith("theme:dark")

    // Clicking a plain action from the last section (Export) runs and closes the menu.
    await user.click(
      within(menu).getByRole("menuitem", { name: "Open Legacy Importer" })
    )
    expect(onMenuAction).toHaveBeenCalledWith(
      "import-legacy",
      expect.objectContaining({ source: expect.any(String) })
    )
    expect(screen.queryByRole("menu")).toBeNull()

    // Keyboard navigation: ArrowDown opens on first item, skips group labels & separators,
    // End/ArrowUp traverses to the last section, and Enter activates.
    trigger.focus()
    await user.keyboard("{ArrowDown}")
    const reopenedMenu = screen.getByRole("menu")
    const firstItem = within(reopenedMenu).getByRole("menuitem", {
      name: /New Comic Script/,
    })
    expect(document.activeElement).toBe(firstItem)

    await user.keyboard("{End}")
    const lastItem = within(reopenedMenu).getByRole("menuitem", {
      name: "Open Legacy Importer",
    })
    expect(document.activeElement).toBe(lastItem)

    await user.keyboard("{ArrowUp}")
    const prevLastItem = within(reopenedMenu).getByRole("menuitem", {
      name: /Export Dataset JSON\/CSV/,
    })
    expect(document.activeElement).toBe(prevLastItem)

    await user.keyboard("{Home}{ArrowDown}")
    const secondItem = within(reopenedMenu).getByRole("menuitem", {
      name: /Quick Open File/,
    })
    expect(document.activeElement).toBe(secondItem)

    await user.keyboard("{Enter}")
    expect(onMenuAction).toHaveBeenCalledWith(
      "quick-open",
      expect.objectContaining({ source: expect.any(String) })
    )
  })

  test("at 320px in Rich mode, EditorToolbar Overflow Actions renders Rich Formatting inline as a group with all 13 controls and zero nested flyouts", async () => {
    stubViewportWidth(320)
    const user = userEvent.setup()
    const onRichBlockType = vi.fn()
    const onRichFormat = vi.fn()
    const onRichInsert = vi.fn()

    renderEditorToolbar({
      mode: "rich",
      onRichBlockType,
      onRichFormat,
      onRichInsert,
    })

    await user.click(screen.getByLabelText("Overflow Actions"))

    const menu = screen.getByRole("menu")
    expect(menu.classList.contains("havoc-compact-menu-content")).toBe(true)
    expect(menu.querySelectorAll('[aria-haspopup="menu"]')).toHaveLength(0)
    expect(menu.querySelectorAll("[data-nested]")).toHaveLength(0)

    const richGroup = within(menu).getByRole("group", {
      name: "Rich Formatting",
    })
    expect(
      richGroup.querySelector('[data-slot="menu-group-label"]')?.textContent?.trim()
    ).toBe("Rich Formatting")

    const richControls = richGroup.querySelectorAll(
      '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]'
    )
    expect(richControls).toHaveLength(13)

    // Verify block radio, inline checkbox, and insert action directly without submenu trigger.
    const h2Radio = within(richGroup).getByRole("menuitemradio", { name: "H2" })
    expect(h2Radio.getAttribute("aria-checked")).toBe("true")
    expect(
      h2Radio
        .querySelector('[data-slot="menu-item-indicator"] svg')
        ?.getAttribute("aria-hidden")
    ).toBe("true")

    await user.click(
      within(richGroup).getByRole("menuitemradio", { name: "H1" })
    )
    expect(onRichBlockType).toHaveBeenCalledWith("h1")

    const italicCheckbox = within(richGroup).getByRole("menuitemcheckbox", {
      name: "Italic",
    })
    await user.click(italicCheckbox)
    expect(onRichFormat).toHaveBeenCalledWith("italic")

    await user.click(
      within(richGroup).getByRole("menuitem", { name: "Insert [[Wikilink]]" })
    )
    expect(onRichInsert).toHaveBeenCalledWith("wikilink")
  })

  test("at 768px (>= 640px, < 900px), TitleBar keeps desktop Menubar and EditorToolbar keeps Rich Formatting as a MenuSub flyout", () => {
    stubViewportWidth(768)

    const { unmount } = renderTitleBar()
    expect(screen.getByRole("menubar")).toBeTruthy()
    expect(screen.queryByLabelText("Application Menus")).toBeNull()
    unmount()

    renderEditorToolbar({ mode: "rich" })
    fireEvent.click(screen.getByLabelText("Overflow Actions"))

    const menu = screen.getByRole("menu")
    const richSubTrigger = within(menu).getByRole("menuitem", {
      name: "Rich Formatting",
    })
    expect(richSubTrigger.getAttribute("aria-haspopup")).toBe("menu")
    expect(
      richSubTrigger.querySelector(":scope > svg")?.getAttribute("aria-hidden")
    ).toBe("true")
    expect(
      within(menu).queryByRole("group", { name: "Rich Formatting" })
    ).toBeNull()

    // Opening the submenu reveals the 13 Rich Formatting controls in a nested menu.
    fireEvent.click(richSubTrigger)
    expect(screen.getByRole("menuitemradio", { name: "H2" })).toBeTruthy()
    expect(screen.getByRole("menuitemcheckbox", { name: "Bold" })).toBeTruthy()
    expect(
      screen.getByRole("menuitem", { name: "Insert [[Wikilink]]" })
    ).toBeTruthy()
  })

  test("apps/web/src/index.css defines viewport-clamped .havoc-compact-menu-content, preserves .havoc-shell overflow-x: clip, and keeps forced-colors strictly system colors", async () => {
    const css = await readIndexCss()

    expect(css).toMatch(/\.havoc-shell\s*\{[^}]*overflow-x:\s*clip;/s)
    expect(css).toMatch(
      /\.havoc-compact-menu-content\s*\{[^}]*max-width:\s*calc\(100vw - 16px\);[^}]*max-height:\s*min\(var\(--available-height,\s*75dvh\),\s*75dvh\);[^}]*overflow-y:\s*auto;[^}]*overflow-x:\s*hidden;/s
    )
    expect(css).toMatch(
      /\[data-slot="menu-group-label"\]\s*\{[^}]*text-transform:\s*uppercase;/s
    )

    const forcedColorsBlock = extractMediaBlock(
      css,
      "@media (forced-colors: active)"
    )
    const withoutComments = forcedColorsBlock.replace(/\/\*[\s\S]*?\*\//g, "")
    expect(withoutComments).toMatch(
      /\[data-slot="menu-group-label"\]\s*\{[^}]*color:\s*CanvasText;/s
    )
    expect(withoutComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(withoutComments).not.toMatch(
      /\b(?:rgb|rgba|hsl|hsla|oklch|oklab|color-mix)\s*\(/i
    )
    expect(withoutComments).not.toMatch(/\bvar\s*\(--/)
  })
})
