import { parseComicScript } from "@havoc/shared"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { App } from "../App"
import * as React from "react"
import { afterEach, expect, test, vi } from "vitest"
import { PanelRail } from "../components/ActivityBar"
import { EditorToolbar } from "../components/EditorToolbar"
import { PanelBody, type PanelBodyProps } from "../components/PrimarySideBar"
import { SplitScriptEditor } from "../components/SplitScriptEditor"
import { TitleBar } from "../components/TitleBar"
import {
  EMPTY_RICH_FORMAT,
  LexicalObsidianEditor,
} from "../editor/LexicalObsidianEditor"
import { createMemoryApiClient } from "../lib/api"
import { defaultPanelLayout } from "../lib/panelLayout"
import { PluginProvider, type PluginInspectorContext } from "../plugins/registry"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const SAMPLE_SCRIPT = `---
chapter: ch01
src: ja
tgt: vi
status: draft
---

## Page 01
![[p01.png]]

### p01_001 \`bubble\`
> テスト

[n]Xin chào
`

function makePanelProps(overrides: Partial<PanelBodyProps> = {}): PanelBodyProps {
  const api = createMemoryApiClient()
  const parsedDoc = parseComicScript(SAMPLE_SCRIPT)
  const inspectorContext: PluginInspectorContext = {
    docPath: "chapters/ch01.md",
    markdown: SAMPLE_SCRIPT,
    parsedDoc,
    onChangeMarkdown: () => {},
    activeBlockId: null,
    activeProfile: null,
    profiles: [],
    onSelectProfile: async () => {},
    onImportProfile: async () => {},
    onApplyPrefixToActiveBlock: () => {},
    onCreateDocumentFromImport: async () => {},
    notify: () => {},
  }
  return {
    panelId: "explorer",
    tree: [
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
    ],
    openDocPaths: ["chapters/a.md", "chapters/b.md", "chapters/c.md"],
    dirtyPaths: new Set(),
    activeDocPath: "chapters/a.md",
    markdown: SAMPLE_SCRIPT,
    parsedDoc,
    issues: [],
    outline: [
      { id: "p1", label: "Page 01", level: 2, line: 7 },
      { id: "b1", label: "p01_001", level: 3, line: 10, blockId: "p01_001" },
    ],
    revisions: [
      {
        id: 7,
        doc_path: "chapters/ch01.md",
        author: "Tester",
        message: "Initial pass",
        content_hash: "abc123",
        created_at: 1765929600000,
        bytes: 120,
        lines: 12,
      },
    ],
    api,
    inspectorContext,
    peers: [],
    syncStatus: "offline",
    activeBlockId: null,
    scriptStatus: "draft",
    onSetStatus: () => {},
    onSelectDoc: () => {},
    onCloseDoc: () => {},
    onRequestDelete: () => {},
    onOpenNewDoc: () => {},
    onCommitSnapshot: async () => {},
    onRestoreRevision: async () => {},
    onJumpToOutline: () => {},
    onNotify: () => {},
    ...overrides,
  }
}

test("Label-in-Name matches visible text on Diff, Outline, PanelRail badges, and Lexical toolbar", () => {
  const scmProps = makePanelProps({ panelId: "scm" })
  const { rerender } = render(
    <PluginProvider api={scmProps.api} initialPlugins={[]}>
      <PanelBody {...scmProps} />
    </PluginProvider>
  )
  const diffBtn = screen.getByRole("button", { name: /^Diff, Inspect revision #7$/ })
  expect(diffBtn.textContent?.trim()).toBe("Diff")

  const outlineProps = makePanelProps({ panelId: "outline" })
  rerender(
    <PluginProvider api={outlineProps.api} initialPlugins={[]}>
      <PanelBody {...outlineProps} />
    </PluginProvider>
  )
  const outlineBtn = screen.getByRole("button", {
    name: /^Page 01 :7, Jump to outline$/,
  })
  expect(outlineBtn.textContent).toContain("Page 01")
  expect(outlineBtn.textContent).toContain(":7")

  render(
    <PanelRail
      side="left"
      order={["explorer", "validator", "scm"]}
      activeId={null}
      issueCount={3}
      revisionCount={2}
      userName="Translator"
      peers={[]}
      syncStatus="offline"
      onTogglePanel={() => {}}
      onChangeUserName={() => {}}
      onOpenSettings={() => {}}
    />
  )
  expect(screen.getByLabelText("Panel: Explorer")).toBeTruthy()
  expect(screen.getByLabelText("3, Panel: Proof Validator")).toBeTruthy()
  expect(screen.getByLabelText("2, Panel: Source Control")).toBeTruthy()

  render(
    <LexicalObsidianEditor
      docKey="test-doc"
      markdown="Hello world"
      onChange={() => {}}
      onOpenWikilink={() => {}}
      resolveAssetUrl={(ref) => `/api/assets/${ref}`}
    />
  )
  expect(screen.getByRole("button", { name: "Paragraph, Block format" })).toBeTruthy()
  expect(screen.getByRole("button", { name: "[[Link]], Insert Wikilink" })).toBeTruthy()
  expect(
    screen.getByRole("button", { name: "![[Embed]], Insert Image Embed" })
  ).toBeTruthy()
  expect(
    screen.getByRole("button", { name: "%% Note %%, Insert Obsidian Comment" })
  ).toBeTruthy()
  expect(screen.getByRole("region", { name: "Rich text viewport" }).tabIndex).toBe(0)
})

test("Havoc Vault disclosure collapses and re-expands the Vault Explorer tree", () => {
  const explorerProps = makePanelProps({ panelId: "explorer" })
  render(
    <PluginProvider api={explorerProps.api} initialPlugins={[]}>
      <PanelBody {...explorerProps} />
    </PluginProvider>
  )
  const trigger = screen.getByRole("button", { name: /Havoc Vault/ })
  expect(trigger.getAttribute("aria-expanded")).toBe("true")
  expect(screen.getByLabelText("Vault Explorer")).toBeTruthy()

  fireEvent.click(trigger)
  expect(trigger.getAttribute("aria-expanded")).toBe("false")
  expect(screen.queryByLabelText("Vault Explorer")).toBeNull()

  fireEvent.click(trigger)
  expect(trigger.getAttribute("aria-expanded")).toBe("true")
  expect(screen.getByLabelText("Vault Explorer")).toBeTruthy()
})

test("Open Editors close restores focus to next item, previous item, then #main-editor", () => {
  const main = document.createElement("div")
  main.id = "main-editor"
  main.tabIndex = -1
  document.body.appendChild(main)

  function Harness() {
    const [openDocs, setOpenDocs] = React.useState([
      "chapters/a.md",
      "chapters/b.md",
      "chapters/c.md",
    ])
    const props = makePanelProps({
      panelId: "explorer",
      openDocPaths: openDocs,
      activeDocPath: openDocs[0] ?? null,
      onCloseDoc: (path) =>
        setOpenDocs((prev) => prev.filter((item) => item !== path)),
    })
    return (
      <PluginProvider api={props.api} initialPlugins={[]}>
        <PanelBody {...props} />
      </PluginProvider>
    )
  }

  render(<Harness />)

  // Close first -> focus moves to next (b.md)
  fireEvent.click(screen.getByLabelText("Close open editor chapters/a.md"))
  expect(document.activeElement?.getAttribute("data-open-editor-focus")).toBe(
    "chapters/b.md"
  )

  // Close last -> focus moves to previous (b.md)
  fireEvent.click(screen.getByLabelText("Close open editor chapters/c.md"))
  expect(document.activeElement?.getAttribute("data-open-editor-focus")).toBe(
    "chapters/b.md"
  )

  // Close sole remaining -> focus moves to #main-editor
  fireEvent.click(screen.getByLabelText("Close open editor chapters/b.md"))
  expect(document.activeElement).toBe(main)

  main.remove()
})

test("SplitScriptEditor compact Meta disclosure exposes aria-expanded/aria-controls and region roles", () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
  )

  const baseProps = {
    markdown: SAMPLE_SCRIPT,
    onChange: () => {},
    activeProfile: null,
    resolveAssetUrl: (ref: string) => `/api/assets/${ref}`,
    onUploadAsset: async (file: File) => ({
      path: `assets/${file.name}`,
      name: file.name,
    }),
    activeBlockId: null,
    onFocusBlock: () => {},
  }

  const { rerender } = render(<SplitScriptEditor {...baseProps} />)

  expect(screen.getByRole("region", { name: "Script Split View" })).toBeTruthy()
  const metaBtn = screen.getByRole("button", { name: "Meta" })
  expect(metaBtn.getAttribute("aria-expanded")).toBe("false")
  expect(metaBtn.hasAttribute("aria-controls")).toBe(false)
  expect(metaBtn.getAttribute("aria-controls")).toBeNull()
  expect(document.getElementById("compact-script-meta")).toBeNull()

  fireEvent.click(metaBtn)
  expect(metaBtn.getAttribute("aria-expanded")).toBe("true")
  expect(metaBtn.getAttribute("aria-controls")).toBe("compact-script-meta")
  expect(metaBtn.textContent).toBe("Hide Meta")
  expect(document.getElementById("compact-script-meta")).toBeTruthy()

  fireEvent.click(metaBtn)
  expect(metaBtn.getAttribute("aria-expanded")).toBe("false")
  expect(metaBtn.hasAttribute("aria-controls")).toBe(false)
  expect(metaBtn.getAttribute("aria-controls")).toBeNull()
  expect(metaBtn.textContent).toBe("Meta")
  expect(document.getElementById("compact-script-meta")).toBeNull()

  // Programmatic expansion via focusRequest.frontmatterField binds aria-controls and mounts panel
  rerender(
    <SplitScriptEditor
      {...baseProps}
      focusRequest={{ seq: 1, frontmatterField: "chapter" }}
    />
  )
  expect(metaBtn.getAttribute("aria-expanded")).toBe("true")
  expect(metaBtn.getAttribute("aria-controls")).toBe("compact-script-meta")
  expect(document.getElementById("compact-script-meta")).toBeTruthy()

  // Switch to scan pane and verify Page scan viewport region role
  fireEvent.click(screen.getByRole("button", { name: /Scan/ }))
  expect(screen.getByRole("region", { name: "Page scan viewport" })).toBeTruthy()
})

test("EditorToolbar exposes drawer aria-expanded and semantic radio/checkbox Rich Formatting menu items", () => {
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

  const onRichFormat = vi.fn()
  const onRichBlockType = vi.fn()
  render(
    <EditorToolbar
      mode="rich"
      onModeChange={() => {}}
      hasDoc={true}
      vaultOpen={true}
      proofOpen={false}
      wordWrap={true}
      onToggleWordWrap={() => {}}
      onAction={() => {}}
      splitPages={[{ value: "0", label: "Page 01" }]}
      splitPageIndex={0}
      onSplitPageIndexChange={() => {}}
      splitZoom={100}
      onSplitZoomChange={() => {}}
      hasActiveBlock={false}
      activeBlockType="bubble"
      activeBlockSkip={false}
      prefixItems={[]}
      onSetBlockType={() => {}}
      onToggleBlockSkip={() => {}}
      onApplyPrefix={() => {}}
      richFormat={{ ...EMPTY_RICH_FORMAT, blockType: "h2", bold: true }}
      onRichFormat={onRichFormat}
      onRichBlockType={onRichBlockType}
      onRichInsert={() => {}}
    />
  )

  expect(
    screen.getByLabelText("Toggle Vault Drawer").getAttribute("aria-expanded")
  ).toBe("true")
  expect(
    screen.getByLabelText("Toggle Proof Drawer").getAttribute("aria-expanded")
  ).toBe("false")

  fireEvent.click(screen.getByLabelText("Overflow Actions"))
  const richSubTrigger = screen.getByText("Rich Formatting")
  act(() => {
    fireEvent.click(richSubTrigger)
  })

  const h2Radio = screen.getByRole("menuitemradio", { name: "H2" })
  const h1Radio = screen.getByRole("menuitemradio", { name: "H1" })
  expect(h2Radio.getAttribute("aria-checked")).toBe("true")
  expect(h1Radio.getAttribute("aria-checked")).toBe("false")
  fireEvent.click(h1Radio)
  expect(onRichBlockType).toHaveBeenCalledWith("h1")

  const boldCheckbox = screen.getByRole("menuitemcheckbox", { name: "Bold" })
  const italicCheckbox = screen.getByRole("menuitemcheckbox", { name: "Italic" })
  expect(boldCheckbox.textContent).not.toContain("✓")
  expect(boldCheckbox.getAttribute("aria-checked")).toBe("true")
  expect(italicCheckbox.getAttribute("aria-checked")).toBe("false")
  fireEvent.click(italicCheckbox)
  expect(onRichFormat).toHaveBeenCalledWith("italic")
})

test("TitleBar renders distinct non-color sync icons and scrollable Notification history region", () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
  )

  const baseProps: React.ComponentProps<typeof TitleBar> = {
    theme: "cutting-mat",
    activeDocPath: "chapters/ch01.md",
    mode: "markdown",
    cursorLine: 1,
    cursorCol: 1,
    pageIndex: 0,
    pageCount: 1,
    activeBlockId: null,
    issueCount: 0,
    syncStatus: "offline",
    peers: [],
    notifications: [],
    canGoBack: false,
    canGoForward: false,
    panelLayout: defaultPanelLayout(),
    onMenuAction: () => {},
    onGoBack: () => {},
    onGoForward: () => {},
    onOpenQuickOpen: () => {},
    onClearNotifications: () => {},
  }

  const { rerender } = render(<TitleBar {...baseProps} syncStatus="offline" />)
  const offlineBtn = screen.getByRole("button", { name: /Co-authoring Status/ })
  const offlineIcon = offlineBtn.querySelector("svg")
  expect(offlineIcon?.getAttribute("aria-hidden")).toBe("true")

  rerender(<TitleBar {...baseProps} syncStatus="connected" />)
  const connectedIcon = screen
    .getByRole("button", { name: /Co-authoring Status/ })
    .querySelector("svg")
  expect(connectedIcon?.getAttribute("class")).not.toBe(
    offlineIcon?.getAttribute("class")
  )

  rerender(<TitleBar {...baseProps} syncStatus="synced" />)
  const syncedIcon = screen
    .getByRole("button", { name: /Co-authoring Status/ })
    .querySelector("svg")
  expect(syncedIcon?.getAttribute("class")).not.toBe(
    connectedIcon?.getAttribute("class")
  )

  fireEvent.click(screen.getByLabelText("Notifications (0)"))
  const notifRegion = screen.getByRole("region", { name: "Notification history" })
  expect(notifRegion.tabIndex).toBe(0)
  expect(within(notifRegion).getByText("No new notifications.")).toBeTruthy()
})

test("Preview containers expose role=region and App updates document.title dynamically", async () => {
  const typerProps = makePanelProps({ panelId: "typer" })
  const { rerender, unmount } = render(
    <PluginProvider api={typerProps.api} initialPlugins={[]}>
      <PanelBody {...typerProps} />
    </PluginProvider>
  )
  expect(screen.getByRole("region", { name: "TypeR export preview" }).tabIndex).toBe(0)

  const datasetProps = makePanelProps({ panelId: "dataset" })
  rerender(
    <PluginProvider api={datasetProps.api} initialPlugins={[]}>
      <PanelBody {...datasetProps} />
    </PluginProvider>
  )
  expect(screen.getByRole("region", { name: "Dataset pairs preview" }).tabIndex).toBe(0)
  unmount()

  window.localStorage.clear()
  const api = createMemoryApiClient()
  render(<App apiClient={api} collabEnabled={false} />)
  expect(document.title).toBe("Havoc — Proof Table")

  fireEvent.click(screen.getByLabelText("Panel: Explorer"))
  fireEvent.click(await screen.findByText("ch01.md"))
  await waitFor(() => {
    expect(document.title).toBe("ch01.md — Split — Havoc")
  })
})
