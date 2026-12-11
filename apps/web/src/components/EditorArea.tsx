import { isComicScript } from "@havoc/shared"
import { Button } from "@ui-sdk/react/button"
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu"
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs"
import {
  BookmarkCheckIcon,
  FilePlus2Icon,
  FileTextIcon,
  MoreHorizontalIcon,
  PlusIcon,
  ScrollTextIcon,
  XIcon,
} from "lucide-react"
import type {
  EditorToolbarAction,
} from "../editor/LexicalObsidianEditor"
import { LexicalObsidianEditor } from "../editor/LexicalObsidianEditor"
import type { StoredTyperProfile } from "../lib/api"
import { MarkdownCodeView } from "./MarkdownCodeView"
import { SplitScriptEditor } from "./SplitScriptEditor"
import type { EditorMode } from "./types"

function EmptyWelcomeScreen({
  onNewScript,
  onOpenCommandPalette,
  onOpenQuickOpen,
  onOpenSettings,
}: {
  onNewScript: () => void
  onOpenCommandPalette: () => void
  onOpenQuickOpen: () => void
  onOpenSettings: () => void
}) {
  const rows = [
    {
      label: "New Comic Script",
      keys: ["Ctrl", "Alt", "N"],
      onClick: onNewScript,
    },
    {
      label: "Show All Commands",
      keys: ["Ctrl", "Shift", "P"],
      onClick: onOpenCommandPalette,
    },
    {
      label: "Quick Open File",
      keys: ["Ctrl", "P"],
      onClick: onOpenQuickOpen,
    },
    {
      label: "Open Settings",
      keys: ["Ctrl", ","],
      onClick: onOpenSettings,
    },
  ]

  return (
    <div className="flex h-full flex-col items-center justify-center-safe overflow-y-auto bg-[var(--vsc-editor-bg)] p-3 select-none">
      <svg
        aria-hidden="true"
        viewBox="0 0 120 120"
        className="mb-8 size-40 text-[var(--vsc-watermark)]"
        fill="currentColor"
      >
        <path d="M14 25 53 9v39l14-6V23l39-16v88l-39 16V72l-14 6v19l-39 16Z" />
      </svg>

      <div className="w-full max-w-xs space-y-2 text-[13px] text-[var(--ui-muted-foreground)]">
        {rows.map((row) => (
          <div key={row.label} className="flex flex-wrap items-center justify-between gap-2">
            <Button
              onClick={row.onClick}
              className="h-6 border-0 bg-transparent px-1 text-xs font-normal text-[var(--ui-muted-foreground)] hover:text-[var(--ui-foreground)]"
            >
              {row.label}
            </Button>
            <div className="flex items-center gap-1">
              {row.keys.map((k, idx) => (
                <span key={k} className="inline-flex items-center gap-1">
                  {idx > 0 ? <span className="opacity-60">+</span> : null}
                  <kbd className="rounded border border-[var(--ui-border)] bg-[var(--vsc-sidebar-bg)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ui-foreground)]">
                    {k}
                  </kbd>
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export function EditorArea({
  openTabs,
  dirtyPaths,
  activePath,
  markdown,
  mode,
  wordWrap,
  activeProfile,
  activeBlockId,
  enableObsidian,
  extraActions,
  exporters,
  onSelectTab,
  onCloseTab,
  onNewUntitledTab,
  onModeChange,
  onChangeMarkdown,
  onCursorChange,
  onOpenWikilink,
  resolveAssetUrl,
  onUploadAsset,
  onFocusBlock,
  onSaveSnapshot,
  onExportAction,
  onOpenNewScriptDialog,
  onOpenCommandPalette,
  onOpenQuickOpen,
  onOpenSettings,
}: {
  openTabs: string[]
  dirtyPaths: ReadonlySet<string>
  activePath: string | null
  markdown: string
  mode: EditorMode
  wordWrap: boolean
  activeProfile: StoredTyperProfile | null
  activeBlockId: string | null
  enableObsidian: boolean
  extraActions: EditorToolbarAction[]
  exporters: Array<{ id: string; label: string }>
  onSelectTab: (path: string) => void
  onCloseTab: (path: string) => void
  onNewUntitledTab: () => void
  onModeChange: (mode: EditorMode) => void
  onChangeMarkdown: (next: string) => void
  onCursorChange: (line: number, col: number) => void
  onOpenWikilink: (target: string) => void
  resolveAssetUrl: (ref: string) => string
  onUploadAsset: (file: File) => Promise<{ path: string; name: string }>
  onFocusBlock: (blockId: string) => void
  onSaveSnapshot: () => void
  onExportAction: (action: string) => void
  onOpenNewScriptDialog: () => void
  onOpenCommandPalette: () => void
  onOpenQuickOpen: () => void
  onOpenSettings: () => void
}) {

  if (!activePath || openTabs.length === 0) {
    return (
      <EmptyWelcomeScreen
        onNewScript={onOpenNewScriptDialog}
        onOpenCommandPalette={onOpenCommandPalette}
        onOpenQuickOpen={onOpenQuickOpen}
        onOpenSettings={onOpenSettings}
      />
    )
  }

  return (
    <Tabs
      value={mode}
      onValueChange={(val) => {
        if (val === "rich" || val === "split" || val === "markdown") {
          onModeChange(val)
        }
      }}
      className="flex h-full min-h-0 flex-col bg-[var(--vsc-editor-bg)]"
    >
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--ui-border)] bg-[var(--vsc-tab-strip-bg)]">
        <div className="flex min-w-0 flex-1 items-center overflow-x-auto">
          {openTabs.map((tabPath) => {
            const isActive = tabPath === activePath
            const isDirty = dirtyPaths.has(tabPath)
            const fileName = tabPath.split("/").pop() ?? tabPath
            const looksScript = tabPath.startsWith("chapters/") || (isActive && isComicScript(markdown))

            return (
              <div
                key={tabPath}
                className={`group relative flex h-9 shrink-0 items-center border-r border-[var(--ui-border)] ${
                  isActive
                    ? "bg-[var(--vsc-tab-active-bg)] text-[var(--ui-foreground)]"
                    : "bg-[var(--vsc-tab-strip-bg)] text-[var(--ui-muted-foreground)] hover:bg-[var(--vsc-hover-bg)]"
                }`}
              >
                {isActive ? (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 top-0 h-[2px] bg-[var(--ui-primary)]"
                  />
                ) : null}
                <Button
                  aria-label={`Open tab ${tabPath}`}
                  onClick={() => onSelectTab(tabPath)}
                  className="flex h-9 items-center gap-1.5 rounded-none border-0 bg-transparent px-2.5 text-xs font-normal text-inherit"
                >
                  {looksScript ? (
                    <ScrollTextIcon className="size-3.5 shrink-0 text-[var(--ui-primary)]" aria-hidden="true" />
                  ) : (
                    <FileTextIcon className="size-3.5 shrink-0 text-sky-400" aria-hidden="true" />
                  )}
                  <span className="max-w-36 truncate">{fileName}</span>
                  {isDirty ? (
                    <span className="text-[10px] text-[var(--ui-primary)]">●</span>
                  ) : null}
                </Button>
                <Button
                  aria-label={`Close tab ${tabPath}`}
                  onClick={() => onCloseTab(tabPath)}
                  className="vsc-icon-btn mr-1 h-5 min-w-5 px-0 opacity-70 hover:opacity-100"
                >
                  <XIcon className="size-3" aria-hidden="true" />
                </Button>
              </div>
            )
          })}

          <Button
            aria-label="New Tab"
            onClick={onNewUntitledTab}
            className="vsc-icon-btn mx-1"
          >
            <PlusIcon className="size-3.5" aria-hidden="true" />
          </Button>
        </div>

        <div className="vsc-mode-tabs flex shrink-0 items-center gap-1 border-l border-[var(--ui-border)] px-2">
          <TabsList aria-label="Editor Mode" className="flex items-center">
            <TabsTab value="rich">Rich Text</TabsTab>
            <TabsTab value="split">Split Script</TabsTab>
            <TabsTab value="markdown">Markdown</TabsTab>
          </TabsList>

          <Button
            aria-label="Save Snapshot"
            onClick={onSaveSnapshot}
            className="vsc-icon-btn ml-1"
          >
            <BookmarkCheckIcon className="size-3.5" aria-hidden="true" />
          </Button>

          <Menu onAction={onExportAction}>
            <MenuTrigger aria-label="Editor Actions" className="vsc-icon-btn">
              <MoreHorizontalIcon className="size-3.5" aria-hidden="true" />
            </MenuTrigger>
            <MenuContent align="end">
              <MenuItem value="new-script">
                <FilePlus2Icon className="mr-1.5 size-3.5" aria-hidden="true" />
                New Comic Script…
              </MenuItem>
              <MenuItem value="obsidian-md">Export Obsidian Markdown (.md)</MenuItem>
              {exporters.map((exp) => (
                <MenuItem key={exp.id} value={exp.id}>
                  Export {exp.label}
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
        </div>
      </div>

      <TabsPanel value="rich" className="min-h-0 flex-1">
        <LexicalObsidianEditor
          docKey={activePath}
          markdown={markdown}
          onChange={onChangeMarkdown}
          onOpenWikilink={onOpenWikilink}
          resolveAssetUrl={resolveAssetUrl}
          enableObsidian={enableObsidian}
          extraActions={extraActions}
        />
      </TabsPanel>

      <TabsPanel value="split" className="min-h-0 flex-1">
        <SplitScriptEditor
          markdown={markdown}
          onChange={onChangeMarkdown}
          activeProfile={activeProfile}
          resolveAssetUrl={resolveAssetUrl}
          onUploadAsset={onUploadAsset}
          activeBlockId={activeBlockId}
          onFocusBlock={onFocusBlock}
        />
      </TabsPanel>

      <TabsPanel value="markdown" className="min-h-0 flex-1">
        <MarkdownCodeView
          markdown={markdown}
          wordWrap={wordWrap}
          onChange={onChangeMarkdown}
          onCursorChange={onCursorChange}
        />
      </TabsPanel>
    </Tabs>
  )
}
