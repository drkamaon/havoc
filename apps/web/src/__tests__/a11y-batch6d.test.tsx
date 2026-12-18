/// <reference types="vite/client" />
import { parseComicScript } from "@havoc/shared"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { App } from "../App"
import { PanelRail } from "../components/ActivityBar"
import { MarkdownCodeView } from "../components/MarkdownCodeView"
import { ExplorerPanel, TyperPanel } from "../components/PrimarySideBar"
import { SettingsDialog } from "../components/SettingsDialog"
import { SplitScriptEditor } from "../components/SplitScriptEditor"
import { TitleBar } from "../components/TitleBar"
import { LexicalObsidianEditor } from "../editor/LexicalObsidianEditor"
import { createMemoryApiClient } from "../lib/api"
import { defaultPanelLayout } from "../lib/panelLayout"
import { legacyImporterPlugin } from "../plugins/legacyImporterPlugin"
import { PluginProvider, type PluginInspectorContext } from "../plugins/registry"
import { typerPlugin } from "../plugins/typerPlugin"

const COMPONENT_AND_PLUGIN_SOURCES = import.meta.glob<string>(
  ["../components/**/*.{ts,tsx}", "../plugins/**/*.{ts,tsx}"],
  { query: "?raw", import: "default", eager: true }
)

const SAMPLE_SCRIPT = `---
chapter: ch01
src: ZH-hant-tw
tgt: pt-br
status: done
---

## Page 01

### p01_001 \`bubble\`
> 對話

[n]Olá
`

function expectInlineError(control: HTMLElement, message: string | RegExp) {
  expect(control.getAttribute("aria-invalid")).toBe("true")
  const describedBy = control.getAttribute("aria-describedby")?.trim()
  expect(describedBy).toBeTruthy()
  const alertId = describedBy!.split(/\s+/)[0]
  const alert = document.getElementById(alertId)
  expect(alert).not.toBeNull()
  expect(alert?.getAttribute("role")).toBe("alert")
  if (typeof message === "string") {
    expect(alert?.textContent).toContain(message)
  } else {
    expect(alert?.textContent).toMatch(message)
  }
}

beforeEach(() => {
  window.localStorage.clear()
})

describe("Batch 6D-Web-A11y-1", () => {
  test("removes hardcoded pixel Tailwind font classes and rigid px chrome typography/switch rules", async () => {
    const entries = Object.entries(COMPONENT_AND_PLUGIN_SOURCES)
    expect(entries.length).toBeGreaterThan(0)
    const offenders: string[] = []
    for (const [file, text] of entries) {
      const matches = text.match(/text-\[\d+(?:\.\d+)?px\]/g)
      if (matches) {
        offenders.push(`${file}: ${matches.join(", ")}`)
      }
    }
    expect(offenders).toEqual([])

    const fsModuleName = "node:fs"
    const fsMod = (await import(/* @vite-ignore */ fsModuleName)) as {
      readFileSync: (filePath: string, encoding: "utf8") => string
    }
    const indexCssRaw = fsMod.readFileSync("src/index.css", "utf8")
    expect(indexCssRaw.length).toBeGreaterThan(0)
    expect(indexCssRaw).not.toMatch(/font-size:\s*\d+(?:\.\d+)?px/)
    expect(indexCssRaw).not.toContain(".havoc-skip-switch")

    expect(indexCssRaw).toMatch(
      /\.havoc-doc-tabs \[data-doc-tab\][\s\S]*?min-height:\s*1\.9375rem/
    )
    expect(indexCssRaw).toMatch(
      /\.havoc-tree \[data-slot="tree-item-label"\][\s\S]*?min-height:\s*1\.5rem/
    )
    expect(indexCssRaw).toMatch(
      /\[data-slot="switch"\][\s\S]*?min-height:\s*24px;[\s\S]*?height:\s*24px;[\s\S]*?width:\s*36px;/
    )
    expect(indexCssRaw).toMatch(
      /\[data-slot="switch-thumb"\][\s\S]*?width:\s*18px;[\s\S]*?height:\s*18px;/
    )
  })

  test("applies BCP-47 lang attributes to Lexical rich editor, quote nodes, MarkdownCodeView, and TypeR surfaces", async () => {
    const { rerender, unmount } = render(
      <LexicalObsidianEditor
        docKey="chapters/ch01.md"
        markdown={SAMPLE_SCRIPT}
        srcLang="zh-Hant-TW"
        tlLang="pt-BR"
        onChange={vi.fn()}
        onOpenWikilink={vi.fn()}
        resolveAssetUrl={(ref) => ref}
      />
    )

    const richEditor = screen.getByRole("textbox", { name: "Rich text editor" })
    expect(richEditor.getAttribute("lang")).toBe("pt-BR")

    await waitFor(() => {
      const quote = richEditor.querySelector("blockquote")
      expect(quote).not.toBeNull()
      expect(quote?.getAttribute("lang")).toBe("zh-Hant-TW")
    })

    rerender(
      <LexicalObsidianEditor
        docKey="chapters/ch02.md"
        markdown={`---\nchapter: ch02\nsrc: ja\n---\n\n> セリフ\n`}
        onChange={vi.fn()}
        onOpenWikilink={vi.fn()}
        resolveAssetUrl={(ref) => ref}
      />
    )
    const fallbackEditor = screen.getByRole("textbox", { name: "Rich text editor" })
    expect(fallbackEditor.getAttribute("lang")).toBe("ja")
    unmount()

    const { rerender: rerenderCode, unmount: unmountCode } = render(
      <MarkdownCodeView
        markdown={SAMPLE_SCRIPT}
        srcLang="zh-Hant-TW"
        tlLang="pt-BR"
        wordWrap={false}
        onChange={vi.fn()}
      />
    )
    expect(
      screen.getByRole("textbox", { name: "Obsidian Markdown Source" }).getAttribute("lang")
    ).toBe("pt-BR")
    rerenderCode(
      <MarkdownCodeView
        markdown={SAMPLE_SCRIPT}
        srcLang="ja"
        wordWrap={false}
        onChange={vi.fn()}
      />
    )
    expect(
      screen.getByRole("textbox", { name: "Obsidian Markdown Source" }).getAttribute("lang")
    ).toBe("ja")
    unmountCode()

    const api = createMemoryApiClient()
    const profiles = await api.listTyperProfiles()
    const parsedDoc = parseComicScript(SAMPLE_SCRIPT)
    const ctx: PluginInspectorContext = {
      docPath: "chapters/ch01.md",
      markdown: SAMPLE_SCRIPT,
      parsedDoc,
      srcLang: "zh-Hant-TW",
      tlLang: "pt-BR",
      issues: [],
      onChangeMarkdown: vi.fn(),
      activeBlockId: "p01_001",
      activeProfile: profiles[0] ?? null,
      profiles,
      onSelectProfile: vi.fn(),
      onImportProfile: vi.fn(),
      onApplyPrefixToActiveBlock: vi.fn(),
      onCreateDocumentFromImport: vi.fn(),
      notify: vi.fn(),
    }

    render(
      <PluginProvider api={api} initialPlugins={[typerPlugin]}>
        <TyperPanel
          parsedDoc={parsedDoc}
          activeDocPath="chapters/ch01.md"
          inspectorContext={ctx}
          onNotify={vi.fn()}
        />
      </PluginProvider>
    )

    const preview = screen.getByRole("region", { name: "TypeR export preview" })
    expect(preview.getAttribute("lang")).toBe("pt-BR")
    expect(screen.getByText("[n]").getAttribute("lang")).toBe("pt-BR")
    expect(screen.getByText("[n] Normal Oval").getAttribute("lang")).toBe("pt-BR")
  })

  test("validates SplitScriptEditor frontmatter fields with required and InlineFormError in wide and compact layouts", () => {
    const invalidScript = `---
chapter: ""
src: 42
tgt: ""
status: invalid
---

## Page 01

### p01_001 \`bubble\`
> 對話

Olá
`
    const { unmount } = render(
      <SplitScriptEditor
        embeddedInShell
        markdown={invalidScript}
        activeProfile={null}
        activeBlockId={null}
        onChange={vi.fn()}
        onFocusBlock={vi.fn()}
        resolveAssetUrl={(ref) => ref}
        onUploadAsset={vi.fn()}
      />
    )

    const chapterInput = screen.getByLabelText("Chapter ID") as HTMLInputElement
    const srcInput = screen.getByLabelText("Source Lang") as HTMLInputElement
    const tgtInput = screen.getByLabelText("Target Lang") as HTMLInputElement
    const statusTrigger = screen.getByRole("combobox", {
      name: "invalid, Script Status",
    })

    expect(chapterInput.required).toBe(true)
    expect(srcInput.required).toBe(true)
    expect(tgtInput.required).toBe(true)

    expectInlineError(chapterInput, "Enter a chapter ID")
    expectInlineError(srcInput, "valid BCP-47")
    expectInlineError(tgtInput, "Enter a target language tag")
    expectInlineError(statusTrigger, "valid script status")
    unmount()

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
      render(
        <SplitScriptEditor
          embeddedInShell
          markdown={invalidScript}
          activeProfile={null}
          activeBlockId={null}
          onChange={vi.fn()}
          onFocusBlock={vi.fn()}
          resolveAssetUrl={(ref) => ref}
          onUploadAsset={vi.fn()}
        />
      )
      fireEvent.click(screen.getByRole("button", { name: "Meta" }))
      const compactChapter = screen.getByLabelText("Chapter ID") as HTMLInputElement
      const compactSrc = screen.getByLabelText("Source Lang") as HTMLInputElement
      const compactTgt = screen.getByLabelText("Target Lang") as HTMLInputElement
      const compactStatus = screen.getByRole("combobox", {
        name: "invalid, Script Status",
      })
      expect(compactChapter.required).toBe(true)
      expectInlineError(compactChapter, "Enter a chapter ID")
      expectInlineError(compactSrc, "valid BCP-47")
      expectInlineError(compactTgt, "Enter a target language tag")
      expectInlineError(compactStatus, "valid script status")
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      })
    }
  })

  test("shows inline errors instead of silently resetting empty Author Display Name in ActivityBar and SettingsDialog", () => {
    const onChangeUserName = vi.fn()
    const { unmount } = render(
      <PanelRail
        side="left"
        order={["explorer"]}
        activeId={null}
        issueCount={0}
        revisionCount={0}
        userName="Mina"
        peers={[]}
        syncStatus="offline"
        onTogglePanel={vi.fn()}
        onChangeUserName={onChangeUserName}
        onOpenSettings={vi.fn()}
      />
    )

    fireEvent.click(screen.getByRole("button", { name: "Collaborator Account" }))
    const accountInput = screen.getByLabelText("Author Display Name") as HTMLInputElement
    expect(accountInput.required).toBe(true)

    fireEvent.input(accountInput, { target: { value: "   " } })
    expect(accountInput.value).toBe("   ")
    expect(onChangeUserName).not.toHaveBeenCalled()
    expectInlineError(accountInput, "Enter an author display name.")

    fireEvent.input(accountInput, { target: { value: "  Ren  " } })
    expect(onChangeUserName).toHaveBeenCalledWith("Ren")
    expect(accountInput.getAttribute("aria-invalid")).toBe("false")
    unmount()

    const onChangeAuthorName = vi.fn()
    render(
      <SettingsDialog
        open
        onOpenChange={vi.fn()}
        theme="cutting-mat"
        onChangeTheme={vi.fn()}
        wordWrap={false}
        onChangeWordWrap={vi.fn()}
        authorName="Mina"
        onChangeAuthorName={onChangeAuthorName}
      />
    )

    const settingsInput = screen.getByLabelText("Author Display Name") as HTMLInputElement
    expect(settingsInput.required).toBe(true)

    fireEvent.input(settingsInput, { target: { value: "" } })
    expect(settingsInput.value).toBe("")
    expect(onChangeAuthorName).not.toHaveBeenCalled()
    expectInlineError(settingsInput, "Enter an author display name.")

    fireEvent.input(settingsInput, { target: { value: "Sora" } })
    expect(onChangeAuthorName).toHaveBeenCalledWith("Sora")
    expect(settingsInput.getAttribute("aria-invalid")).toBe("false")
  })

  test("marks required fields on Create New Document and Legacy Importer and validates language tags", async () => {
    const api = createMemoryApiClient()
    const { unmount } = render(<App apiClient={api} collabEnabled={false} />)

    fireEvent.click(await screen.findByRole("button", { name: /New Comic Script/ }))
    const dialog = await screen.findByRole("dialog", { name: "Create New Document" })
    const pathInput = within(dialog).getByLabelText("Document Path") as HTMLInputElement
    expect(pathInput.required).toBe(true)
    fireEvent.input(pathInput, { target: { value: "" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "Create File" }))
    expectInlineError(pathInput, "relative vault path")
    unmount()

    const onCreateDocumentFromImport = vi.fn()
    const ctx: PluginInspectorContext = {
      docPath: "chapters/ch01.md",
      markdown: SAMPLE_SCRIPT,
      parsedDoc: parseComicScript(SAMPLE_SCRIPT),
      issues: [],
      onChangeMarkdown: vi.fn(),
      activeBlockId: null,
      activeProfile: null,
      profiles: [],
      onSelectProfile: vi.fn(),
      onImportProfile: vi.fn(),
      onApplyPrefixToActiveBlock: vi.fn(),
      onCreateDocumentFromImport,
      notify: vi.fn(),
    }

    render(<>{legacyImporterPlugin.renderInspector!(ctx)}</>)
    fireEvent.click(screen.getByRole("button", { name: "Open Legacy Importer" }))
    const importDialog = screen.getByRole("dialog", { name: "Import Legacy Script" })
    const importChapter = within(importDialog).getByLabelText("Import Chapter ID") as HTMLInputElement
    const importSrcLang = within(importDialog).getByLabelText("Import Source Lang") as HTMLInputElement
    const importTgtLang = within(importDialog).getByLabelText("Import Target Lang") as HTMLInputElement
    const importSource = within(importDialog).getByLabelText("Legacy Source Text") as HTMLTextAreaElement

    expect(importChapter.required).toBe(true)
    expect(importSrcLang.required).toBe(true)
    expect(importTgtLang.required).toBe(true)
    expect(importSource.required).toBe(true)

    fireEvent.input(importSrcLang, { target: { value: "bad_lang" } })
    fireEvent.input(importTgtLang, { target: { value: "" } })
    fireEvent.input(importSource, { target: { value: "==01\nセリフ" } })
    fireEvent.click(within(importDialog).getByRole("button", { name: "Create Chapter File" }))

    expectInlineError(importSrcLang, "valid BCP-47")
    expectInlineError(importTgtLang, "Enter a target language tag")
    expect(onCreateDocumentFromImport).not.toHaveBeenCalled()
  })

  test("preserves Label-in-Name on Notifications trigger when count > 0", () => {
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
        notifications={[
          { id: "1", title: "Saved", timestamp: 1700000000000 },
          { id: "2", title: "Imported", timestamp: 1700000060000 },
          { id: "3", title: "Exported", timestamp: 1700000120000 },
        ]}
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

    const notifButton = screen.getByRole("button", { name: "3, Notifications" })
    expect(notifButton.getAttribute("aria-label")).toBe("3, Notifications")
    expect(notifButton.getAttribute("aria-label")).not.toContain("(")
    const visibleCount = within(notifButton).getByText("3")
    expect(visibleCount.getAttribute("aria-hidden")).not.toBe("true")
    expect(notifButton.getAttribute("aria-label")).toContain(visibleCount.textContent!.trim())
  })

  test("renders Explorer Open Editors focus and close buttons at >= 24px target height", () => {
    render(
      <ExplorerPanel
        tree={[]}
        openDocPaths={["chapters/ch01.md", "chapters/ch02.md"]}
        dirtyPaths={new Set()}
        activeDocPath="chapters/ch01.md"
        scriptStatus="draft"
        onSetStatus={vi.fn()}
        onSelectDoc={vi.fn()}
        onCloseDoc={vi.fn()}
        onRequestDelete={vi.fn()}
        onOpenNewDoc={vi.fn()}
      />
    )

    const focusBtn = screen.getByRole("button", {
      name: "Focus open editor chapters/ch01.md",
    })
    const closeBtn = screen.getByRole("button", {
      name: "Close open editor chapters/ch01.md",
    })

    expect(focusBtn.className).toContain("min-h-6")
    expect(focusBtn.className).toContain("h-6")
    expect(focusBtn.className).not.toContain("h-5")
    expect(closeBtn.className).toContain("min-h-6")
    expect(closeBtn.className).toContain("h-6")
  })
})
