import { Button } from "@ui-sdk/react/button"
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs"
import { XIcon } from "lucide-react"
import * as React from "react"
import type {
  EditorToolbarAction,
  RichEditorHandle,
  RichFormatState,
} from "../editor/LexicalObsidianEditor"
import { LexicalObsidianEditor } from "../editor/LexicalObsidianEditor"
import type { StoredTyperProfile } from "../lib/api"
import { MarkdownCodeView } from "./MarkdownCodeView"
import { SplitScriptEditor } from "./SplitScriptEditor"
import type { EditorMode } from "./types"

const RULER_MARKS = [0, 120, 240, 360, 480, 600, 720, 840, 960, 1080, 1200]

function CoordinateRuler() {
  return (
    <div className="havoc-ruler shrink-0" aria-hidden="true">
      {RULER_MARKS.map((mark) => (
        <span key={mark} className="havoc-ruler-mark tabular-nums">
          {String(mark).padStart(2, "0")}
        </span>
      ))}
    </div>
  )
}

const SHORTCUTS = [
  { label: "New Comic Script", keys: "Ctrl+Alt+N", action: "new" },
  { label: "Show All Commands", keys: "Ctrl+Shift+P", action: "palette" },
  { label: "Quick Open File", keys: "Ctrl+P", action: "open" },
  { label: "Open Settings", keys: "Ctrl+,", action: "settings" },
] as const

function ProofTableCard({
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
  const handlers: Record<(typeof SHORTCUTS)[number]["action"], () => void> = {
    new: onNewScript,
    palette: onOpenCommandPalette,
    open: onOpenQuickOpen,
    settings: onOpenSettings,
  }

  return (
    <div className="my-auto mx-auto w-full max-w-[520px] rounded-[6px] border border-[var(--ui-border)] bg-[var(--ui-card)] p-6 shadow-[var(--havoc-sheet-shadow)]">
      <h1 className="text-[18px] leading-tight font-semibold">Proof Table Ready</h1>
      <p className="mt-1 text-xs text-[var(--ui-muted-foreground)]">
        Open a comic script from the vault or start a new chapter sheet.
      </p>
      <div className="mt-4 flex flex-col gap-2">
        {SHORTCUTS.map((row) => (
          <Button
            key={row.label}
            data-variant={row.action === "new" ? "solid" : undefined}
            className="flex h-10 w-full items-center justify-between px-3 text-sm"
            onClick={handlers[row.action]}
          >
            <span>{row.label}</span>
            <kbd className="rounded border border-[var(--ui-border)] px-1.5 py-0.5 font-mono text-[11px]">
              {row.keys}
            </kbd>
          </Button>
        ))}
      </div>
    </div>
  )
}

export function EditorArea({
  openDocPaths,
  dirtyPaths,
  activeDocPath,
  markdown,
  mode,
  wordWrap,
  activeProfile,
  activeBlockId,
  enableObsidian,
  extraActions,
  splitPageIndex,
  splitZoom,
  onSplitPageIndexChange,
  onSplitZoomChange,
  richHandleRef,
  onRichFormatState,
  onSelectDoc,
  onCloseDoc,
  onChangeMarkdown,
  onCursorChange,
  onOpenWikilink,
  resolveAssetUrl,
  onUploadAsset,
  onFocusBlock,
  onNewScript,
  onOpenCommandPalette,
  onOpenQuickOpen,
  onOpenSettings,
}: {
  openDocPaths: string[]
  dirtyPaths: ReadonlySet<string>
  activeDocPath: string | null
  markdown: string
  mode: EditorMode
  wordWrap: boolean
  activeProfile: StoredTyperProfile | null
  activeBlockId: string | null
  enableObsidian: boolean
  extraActions: EditorToolbarAction[]
  splitPageIndex: number
  splitZoom: number
  onSplitPageIndexChange: (index: number) => void
  onSplitZoomChange: (zoom: number) => void
  richHandleRef: React.MutableRefObject<RichEditorHandle | null>
  onRichFormatState: (state: RichFormatState) => void
  onSelectDoc: (path: string) => void
  onCloseDoc: (path: string) => void
  onChangeMarkdown: (next: string) => void
  onCursorChange: (line: number, col: number) => void
  onOpenWikilink: (target: string) => void
  resolveAssetUrl: (ref: string) => string
  onUploadAsset: (file: File) => Promise<{ path: string; name: string }>
  onFocusBlock: (blockId: string) => void
  onNewScript: () => void
  onOpenCommandPalette: () => void
  onOpenQuickOpen: () => void
  onOpenSettings: () => void
}) {
  const editor = activeDocPath ? (
    mode === "split" ? (
      <SplitScriptEditor
        markdown={markdown}
        onChange={onChangeMarkdown}
        activeProfile={activeProfile}
        resolveAssetUrl={resolveAssetUrl}
        onUploadAsset={onUploadAsset}
        activeBlockId={activeBlockId}
        onFocusBlock={onFocusBlock}
        embeddedInShell
        pageIndex={splitPageIndex}
        onPageIndexChange={onSplitPageIndexChange}
        zoom={splitZoom}
        onZoomChange={onSplitZoomChange}
      />
    ) : mode === "rich" ? (
      <LexicalObsidianEditor
        docKey={activeDocPath}
        markdown={markdown}
        onChange={onChangeMarkdown}
        onOpenWikilink={onOpenWikilink}
        resolveAssetUrl={resolveAssetUrl}
        enableObsidian={enableObsidian}
        extraActions={extraActions}
        embeddedInShell
        shellHandleRef={richHandleRef}
        onFormatStateChange={onRichFormatState}
      />
    ) : (
      <MarkdownCodeView
        markdown={markdown}
        wordWrap={wordWrap}
        onChange={onChangeMarkdown}
        onCursorChange={onCursorChange}
      />
    )
  ) : null

  if (!activeDocPath) {
    return (
      <div className="havoc-pasteboard flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <CoordinateRuler />
        <div className="flex min-h-0 flex-1 overflow-y-auto p-3 sm:p-6">
          <ProofTableCard
            onNewScript={onNewScript}
            onOpenCommandPalette={onOpenCommandPalette}
            onOpenQuickOpen={onOpenQuickOpen}
            onOpenSettings={onOpenSettings}
          />
        </div>
      </div>
    )
  }

  return (
    <div className="havoc-pasteboard flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <CoordinateRuler />
      <div
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-2 sm:p-4"
        style={{ scrollbarGutter: "stable" }}
      >
        <div
          className="havoc-sheet mx-auto flex h-[calc(100dvh-8.5rem)] min-h-[26rem] flex-col"
          style={
            {
              "--havoc-sheet-max": mode === "split" ? "1040px" : "780px",
            } as React.CSSProperties
          }
        >
          {openDocPaths.length > 0 ? (
            <Tabs
              value={activeDocPath}
              onValueChange={(value) => {
                if (typeof value === "string") onSelectDoc(value)
              }}
              className="flex h-full min-h-0 flex-col"
            >
              <div className="havoc-doc-tabs flex h-8 shrink-0 items-center border-b border-[var(--havoc-hairline)]">
                <TabsList
                  aria-label="Open Documents"
                  className="flex min-w-0 flex-1 items-center overflow-x-auto"
                >
                  {openDocPaths.map((tabPath) => {
                    const fileName = tabPath.split("/").pop() ?? tabPath
                    const isDirty = dirtyPaths.has(tabPath)
                    return (
                      <div
                        key={tabPath}
                        className="flex shrink-0 items-center border-e border-[var(--havoc-hairline)]"
                      >
                        <TabsTab value={tabPath} className="max-w-[200px] truncate">
                          {fileName}
                        </TabsTab>
                        {isDirty ? (
                          <span
                            role="img"
                            aria-label="Unsaved changes"
                            className="mx-1 size-1.5 shrink-0 rounded-full bg-[var(--ui-primary)]"
                          />
                        ) : null}
                        <Button
                          aria-label={`Close ${fileName}`}
                          className="havoc-icon-btn me-1 h-5 min-w-5 px-0"
                          onClick={() => onCloseDoc(tabPath)}
                        >
                          <XIcon className="size-3" aria-hidden="true" />
                        </Button>
                      </div>
                    )
                  })}
                </TabsList>
              </div>

              <TabsPanel
                value={activeDocPath}
                className="flex min-h-0 flex-1 flex-col"
              >
                {editor}
              </TabsPanel>
            </Tabs>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">{editor}</div>
          )}
        </div>
      </div>
    </div>
  )
}
