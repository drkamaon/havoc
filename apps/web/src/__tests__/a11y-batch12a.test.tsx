import { parseComicScript, type ValidationIssue } from "@havoc/shared"
import { fireEvent, render, screen, within } from "@testing-library/react"
import * as React from "react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { PanelFrame } from "../components/PanelFrame"
import {
  DatasetPanel,
  ExplorerPanel,
  TyperPanel,
  ValidatorPanel,
} from "../components/PrimarySideBar"
import { SettingsDialog } from "../components/SettingsDialog"
import { SplitScriptEditor } from "../components/SplitScriptEditor"
import { NewDocDialog } from "../components/WorkbenchDialogs"
import { resolveSelectOptionLabel } from "../lib/a11y"
import {
  createMemoryApiClient,
  type StoredTyperProfile,
} from "../lib/api"
import { PluginProvider, type PluginInspectorContext } from "../plugins/registry"
import { typerPlugin, TyperStudioInspector } from "../plugins/typerPlugin"

const SAMPLE_SCRIPT = `---
chapter: ch01
src: ja
tgt: vi
status: draft
---

## Page 01
![[p01.png]]

### p01_001 \`bubble\`
> こんにちは
[n]Xin chào
`

const EMPTY_IMAGE_SCRIPT = `---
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

const SAMPLE_PROFILE: StoredTyperProfile = {
  id: "profile-default",
  name: "Default Studio",
  version: "1.0.0",
  active: true,
  updatedAt: 1,
  ignoreLinePrefixes: [],
  ignoreTags: [],
  folders: [{ id: "f1", name: "Dialogue", parentId: null }],
  styles: [
    {
      id: "s1",
      name: "Normal Dialogue",
      folder: "f1",
      prefixes: ["[n]"],
      prefixColor: "#0e7490",
      fontName: "WildWords",
      fontPostScriptName: "WildWords-Regular",
      fontSize: 16,
      syntheticBold: false,
      syntheticItalic: false,
      color: "#111111",
      alignment: "center",
    },
  ],
}

function makeInspectorContext(
  overrides: Partial<PluginInspectorContext> = {}
): PluginInspectorContext {
  return {
    docPath: "chapters/ch01.md",
    markdown: SAMPLE_SCRIPT,
    onChangeMarkdown: vi.fn(),
    activeBlockId: "p01_001",
    activeProfile: null,
    profiles: [SAMPLE_PROFILE],
    onSelectProfile: vi.fn(async () => {}),
    onImportProfile: vi.fn(async () => {}),
    onApplyPrefixToActiveBlock: vi.fn(),
    onCreateDocumentFromImport: vi.fn(async () => {}),
    notify: vi.fn(),
    ...overrides,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("Batch 12A-Web-A11y regressions", () => {
  test("[39893244] ValidatorPanel issue rows and DatasetPanel header wrap cleanly without horizontal overflow", () => {
    const parsed = parseComicScript(SAMPLE_SCRIPT)
    const api = createMemoryApiClient()
    const issues: ValidationIssue[] = [
      {
        severity: "warning",
        line: 14,
        blockId: "p01_001",
        filePath: "chapters/ch01.md",
        message:
          "Block p01_001 has source dialogue with a very long diagnostic explanation that must wrap inside narrow floating panels without overflowing horizontally.",
      },
    ]

    const { unmount } = render(
      <PluginProvider api={api} initialPlugins={[]}>
        <ValidatorPanel
          issues={issues}
          inspectorContext={makeInspectorContext()}
          onSelectDoc={vi.fn()}
        />
      </PluginProvider>
    )

    const issueBtn = screen.getByRole("button", {
      name: /Ln 14.*p01_001.*very long diagnostic explanation/i,
    })
    expect(issueBtn.className).toContain("whitespace-normal")
    expect(issueBtn.className).toContain("break-words")
    expect(issueBtn.className).toContain("items-start")
    expect(issueBtn.className).toContain("min-w-0")
    expect(issueBtn.className).toContain("w-full")
    expect(issueBtn.className).toContain("h-auto")

    const lineBadge = within(issueBtn).getByText("Ln 14")
    const blockBadge = within(issueBtn).getByText("p01_001")
    const msgSpan = within(issueBtn).getByText(/very long diagnostic explanation/i)
    expect(lineBadge.className).toContain("shrink-0")
    expect(blockBadge.className).toContain("shrink-0")
    expect(msgSpan.className).toContain("min-w-0")
    expect(msgSpan.className).toContain("flex-1")
    expect(msgSpan.className).toContain("break-words")
    unmount()

    render(
      <DatasetPanel
        parsedDoc={parsed}
        activeDocPath="chapters/ch01.md"
        issues={[]}
        onNotify={vi.fn()}
      />
    )

    const downloadBtn = screen.getByRole("button", { name: /Download \.jsonl/i })
    expect(downloadBtn.className).toContain("max-w-full")
    expect(downloadBtn.className).toContain("min-h-8")
    expect(downloadBtn.className).toContain("h-auto")
    expect(downloadBtn.className).toContain("whitespace-normal")

    const headerRow = downloadBtn.parentElement as HTMLElement
    expect(headerRow.className).toContain("flex-wrap")
    const statusText = within(headerRow).getByText(/Gate locked/i)
    expect(statusText.className).toContain("min-w-0")
    expect(statusText.className).toContain("flex-1")
  })

  test("[fa3ea8dc] SplitScriptEditor zoomed scan uses mx-auto without flex justify-center so left edge stays reachable", () => {
    const { unmount } = render(
      <SplitScriptEditor
        embeddedInShell
        markdown={SAMPLE_SCRIPT}
        activeProfile={null}
        activeBlockId={null}
        zoom={175}
        onChange={vi.fn()}
        onFocusBlock={vi.fn()}
        resolveAssetUrl={(ref) => `/assets/${ref}`}
        onUploadAsset={vi.fn()}
      />
    )

    const viewport = screen.getByRole("region", { name: "Page scan viewport" })
    const img = within(viewport).getByRole("img", {
      name: "Page 01 (p01.png)",
    })
    const wrapper = img.parentElement as HTMLElement
    expect(wrapper.className).toContain("flex")
    expect(wrapper.className).toContain("min-h-full")
    expect(wrapper.className).toContain("items-start")
    expect(wrapper.className).not.toContain("justify-center")
    expect(img.className).toContain("mx-auto")
    expect(img.className).toContain("shrink-0")
    expect(img.style.width).toBe("175%")
    unmount()

    render(
      <SplitScriptEditor
        embeddedInShell
        markdown={EMPTY_IMAGE_SCRIPT}
        activeProfile={null}
        activeBlockId={null}
        zoom={150}
        onChange={vi.fn()}
        onFocusBlock={vi.fn()}
        resolveAssetUrl={(ref) => `/assets/${ref}`}
        onUploadAsset={vi.fn()}
      />
    )

    const emptyViewport = screen.getByRole("region", {
      name: "Page scan viewport",
    })
    const emptyMessage = within(emptyViewport).getByText(
      "No image attached to Page 01"
    )
    expect(emptyMessage.parentElement?.className).toContain("justify-center")
  })

  test("[73f47988] resolveSelectOptionLabel resolves visible labels, empty values, and fallback values", () => {
    const items = [
      { value: "cutting-mat", label: "Cutting Mat (Default)" },
      { value: "dark", label: "Studio Dark" },
    ]
    expect(resolveSelectOptionLabel(items, "cutting-mat")).toBe(
      "Cutting Mat (Default)"
    )
    expect(resolveSelectOptionLabel(items, null)).toBe("")
    expect(resolveSelectOptionLabel(items, undefined)).toBe("")
    expect(resolveSelectOptionLabel(items, "custom")).toBe("custom")
  })

  test("[73f47988] all 6 Select comboboxes include their visible value or placeholder in their accessible name", () => {
    const settings = render(
      <SettingsDialog
        open
        onOpenChange={vi.fn()}
        theme="cutting-mat"
        onChangeTheme={vi.fn()}
        wordWrap={false}
        onChangeWordWrap={vi.fn()}
        authorName="Editor"
        onChangeAuthorName={vi.fn()}
      />
    )
    expect(
      screen.getByRole("combobox", {
        name: "Cutting Mat (Default), Color Theme",
      })
    ).toBeTruthy()
    settings.rerender(
      <SettingsDialog
        open
        onOpenChange={vi.fn()}
        theme="dark"
        onChangeTheme={vi.fn()}
        wordWrap={false}
        onChangeWordWrap={vi.fn()}
        authorName="Editor"
        onChangeAuthorName={vi.fn()}
      />
    )
    expect(
      screen.getByRole("combobox", { name: "Studio Dark, Color Theme" })
    ).toBeTruthy()
    settings.unmount()

    const newDoc = render(
      <NewDocDialog
        open
        path="chapters/ch02.md"
        template="script"
        onPathChange={vi.fn()}
        onTemplateChange={vi.fn()}
        onOpenChange={vi.fn()}
        onCreateDoc={vi.fn(async () => {})}
      />
    )
    expect(
      screen.getByRole("combobox", {
        name: "Comic Script (.md), Document Template",
      })
    ).toBeTruthy()
    newDoc.rerender(
      <NewDocDialog
        open
        path="notes/glossary.md"
        template="note"
        onPathChange={vi.fn()}
        onTemplateChange={vi.fn()}
        onOpenChange={vi.fn()}
        onCreateDoc={vi.fn(async () => {})}
      />
    )
    expect(
      screen.getByRole("combobox", {
        name: "Obsidian Note (.md), Document Template",
      })
    ).toBeTruthy()
    newDoc.unmount()

    const splitDesktop = render(
      <SplitScriptEditor
        embeddedInShell
        markdown={SAMPLE_SCRIPT}
        activeProfile={null}
        activeBlockId={null}
        onChange={vi.fn()}
        onFocusBlock={vi.fn()}
        resolveAssetUrl={(ref) => ref}
        onUploadAsset={vi.fn()}
      />
    )
    const desktopStatus = screen.getByRole("combobox", {
      name: "draft, Script Status",
    })
    expect(desktopStatus.getAttribute("data-frontmatter-field")).toBe("status")
    splitDesktop.rerender(
      <SplitScriptEditor
        embeddedInShell
        markdown={SAMPLE_SCRIPT.replace("status: draft", "status: done")}
        activeProfile={null}
        activeBlockId={null}
        onChange={vi.fn()}
        onFocusBlock={vi.fn()}
        resolveAssetUrl={(ref) => ref}
        onUploadAsset={vi.fn()}
      />
    )
    expect(
      screen.getByRole("combobox", { name: "done, Script Status" })
    ).toBeTruthy()
    splitDesktop.unmount()

    const originalMatchMedia = window.matchMedia
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: query === "(max-width: 899px)",
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })
    try {
      const splitCompact = render(
        <SplitScriptEditor
          embeddedInShell
          markdown={SAMPLE_SCRIPT}
          activeProfile={null}
          activeBlockId={null}
          onChange={vi.fn()}
          onFocusBlock={vi.fn()}
          resolveAssetUrl={(ref) => ref}
          onUploadAsset={vi.fn()}
        />
      )
      fireEvent.click(screen.getByRole("button", { name: "Meta" }))
      const compactStatus = screen.getByRole("combobox", {
        name: "draft, Script Status",
      })
      expect(compactStatus.getAttribute("data-frontmatter-field")).toBe("status")
      splitCompact.rerender(
        <SplitScriptEditor
          embeddedInShell
          markdown={SAMPLE_SCRIPT.replace("status: draft", "status: in-review")}
          activeProfile={null}
          activeBlockId={null}
          onChange={vi.fn()}
          onFocusBlock={vi.fn()}
          resolveAssetUrl={(ref) => ref}
          onUploadAsset={vi.fn()}
        />
      )
      expect(
        screen.getByRole("combobox", { name: "in-review, Script Status" })
      ).toBeTruthy()
      splitCompact.unmount()
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      })
    }

    const explorer = render(
      <ExplorerPanel
        tree={[]}
        openDocPaths={["chapters/ch01.md"]}
        dirtyPaths={new Set()}
        activeDocPath="chapters/ch01.md"
        editorMode="markdown"
        scriptStatus="draft"
        onSetStatus={vi.fn()}
        onSelectDoc={vi.fn()}
        onCloseDoc={vi.fn()}
        onRequestDelete={vi.fn()}
        onOpenNewDoc={vi.fn()}
      />
    )
    expect(
      screen.getByRole("combobox", { name: "draft, Script Status" })
    ).toBeTruthy()
    explorer.rerender(
      <ExplorerPanel
        tree={[]}
        openDocPaths={["chapters/ch01.md"]}
        dirtyPaths={new Set()}
        activeDocPath="chapters/ch01.md"
        editorMode="markdown"
        scriptStatus="done"
        onSetStatus={vi.fn()}
        onSelectDoc={vi.fn()}
        onCloseDoc={vi.fn()}
        onRequestDelete={vi.fn()}
        onOpenNewDoc={vi.fn()}
      />
    )
    expect(
      screen.getByRole("combobox", { name: "done, Script Status" })
    ).toBeTruthy()
    explorer.unmount()

    const typer = render(
      <TyperStudioInspector ctx={makeInspectorContext({ activeProfile: null })} />
    )
    expect(
      screen.getByRole("combobox", { name: "Choose profile, TypeR Profile" })
    ).toBeTruthy()
    typer.rerender(
      <TyperStudioInspector
        ctx={makeInspectorContext({ activeProfile: SAMPLE_PROFILE })}
      />
    )
    expect(
      screen.getByRole("combobox", { name: "Default Studio, TypeR Profile" })
    ).toBeTruthy()
    typer.unmount()
  })

  test("[104daa54] Open Editors exposes unsaved state in button accessible name and marks dirty dot decorative", () => {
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

    const dirtyBtn = screen.getByRole("button", {
      name: "Focus open editor chapters/ch01.md, unsaved changes",
    })
    const cleanBtn = screen.getByRole("button", {
      name: "Focus open editor chapters/ch02.md",
    })
    expect(dirtyBtn).toBeTruthy()
    expect(cleanBtn).toBeTruthy()

    expect(screen.queryByRole("img", { name: "Unsaved changes" })).toBeNull()
    const dirtyDot = dirtyBtn.querySelector('span[aria-hidden="true"]')
    expect(dirtyDot).not.toBeNull()
    expect(dirtyDot?.getAttribute("role")).toBeNull()
    expect(dirtyDot?.getAttribute("aria-label")).toBeNull()
  })

  test("[578305da] floating PanelFrame and TypeR controls scale cleanly at 200% text resize", async () => {
    const fsModuleName = "node:fs"
    const fsMod = (await import(/* @vite-ignore */ fsModuleName)) as {
      readFileSync: (filePath: string, encoding: "utf8") => string
    }
    const indexCss = fsMod.readFileSync("src/index.css", "utf8")
    expect(indexCss).toMatch(
      /--havoc-panel-float-width:\s*min\(clamp\(16rem,\s*32vw,\s*28rem\),\s*calc\(100%\s*-\s*1rem\)\)/
    )

    const parsed = parseComicScript(SAMPLE_SCRIPT)
    const api = createMemoryApiClient()
    const { rerender } = render(
      <PluginProvider api={api} initialPlugins={[typerPlugin]}>
        <PanelFrame
          panelId="typer"
          side="right"
          pinned={false}
          floating
          hasOpenTabs
          onClose={vi.fn()}
          onTogglePin={vi.fn()}
          onMove={vi.fn()}
        >
          <TyperPanel
            parsedDoc={parsed}
            activeDocPath="chapters/ch01.md"
            inspectorContext={makeInspectorContext({
              activeProfile: SAMPLE_PROFILE,
            })}
            onNotify={vi.fn()}
          />
        </PanelFrame>
      </PluginProvider>
    )

    const frame = screen.getByRole("region", { name: "TypeR Export Panel" })
    expect(frame.className).toContain("min-w-0")
    expect(frame.style.width).toContain("--havoc-panel-float-width")
    expect(frame.style.top).toContain("--havoc-panel-float-tabs-top")
    expect(frame.style.top).toContain("88px")

    const header = frame.querySelector("header") as HTMLElement
    expect(header.className).toContain("flex-nowrap")
    const title = within(header).getByRole("heading", { name: "TypeR Export" })
    expect(title.className).toContain("truncate")
    const actions = header.querySelector("div") as HTMLElement
    expect(actions.className).toContain("shrink-0")

    const bodyRegion = screen.getByRole("region", {
      name: "TypeR Export content",
    })
    expect(bodyRegion.className).toContain("min-w-0")

    const copyBtn = within(bodyRegion).getByRole("button", { name: /Copy/i })
    expect(copyBtn.parentElement?.className).toContain("flex-wrap")
    expect(copyBtn.className).toContain("max-w-full")
    expect(copyBtn.className).toContain("whitespace-normal")

    const exportBtn = within(bodyRegion).getByRole("button", {
      name: /Export TypeR \.txt/i,
    })
    expect(exportBtn.className).toContain("max-w-full")
    expect(exportBtn.className).toContain("whitespace-normal")

    rerender(
      <PluginProvider api={api} initialPlugins={[typerPlugin]}>
        <PanelFrame
          panelId="typer"
          side="right"
          pinned={false}
          floating
          hasOpenTabs={false}
          onClose={vi.fn()}
          onTogglePin={vi.fn()}
          onMove={vi.fn()}
        >
          <div>Empty</div>
        </PanelFrame>
      </PluginProvider>
    )
    expect(frame.style.top).toContain("--havoc-panel-float-top")
    expect(frame.style.top).toContain("24px")
  })
})
