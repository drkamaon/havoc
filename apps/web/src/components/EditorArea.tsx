import type { ComicScriptDocument } from "@havoc/shared"
import { Button } from "@ui-sdk/react/button"
import { XIcon } from "lucide-react"
import * as React from "react"
import type {
  EditorToolbarAction,
  RichEditorHandle,
  RichFormatState,
} from "../editor/richTypes"
import type { StoredTyperProfile } from "../lib/api"
import { normalizeBcp47Lang } from "../lib/a11y"
import type { ActiveBlockStore } from "../lib/activeBlockStore"
import type { BlockByIdLookup } from "../lib/blockIndex"
import { LoadingStatusFallback } from "./LoadingStatusFallback"
import type {
  EditorFocusRequest,
  EditorMode,
  MarkdownChangeMeta,
} from "./types"

type SplitScriptEditorComponent =
  typeof import("./SplitScriptEditor")["SplitScriptEditor"]
let cachedSplitScriptEditor: SplitScriptEditorComponent | null = null
let splitScriptEditorPromise: Promise<{
  default: SplitScriptEditorComponent
}> | null = null

export function preloadSplitScriptEditor(): Promise<{
  default: SplitScriptEditorComponent
}> {
  if (!splitScriptEditorPromise) {
    splitScriptEditorPromise = import("./SplitScriptEditor").then((m) => {
      cachedSplitScriptEditor = m.SplitScriptEditor
      return { default: m.SplitScriptEditor }
    })
  }
  return splitScriptEditorPromise
}

const LazySplitScriptEditor = React.lazy(preloadSplitScriptEditor)

const SplitScriptEditorHost = React.memo(function SplitScriptEditorHost(
  props: React.ComponentProps<SplitScriptEditorComponent>
) {
  const [SyncComponent] = React.useState<SplitScriptEditorComponent | null>(
    () => cachedSplitScriptEditor
  )
  if (SyncComponent) {
    return <SyncComponent {...props} />
  }
  return (
    <React.Suspense fallback={EDITOR_FALLBACK}>
      <LazySplitScriptEditor {...props} />
    </React.Suspense>
  )
})

const LexicalObsidianEditor = React.lazy(() =>
  import("../editor/LexicalObsidianEditor").then((m) => ({
    default: m.LexicalObsidianEditor,
  }))
)

const MarkdownCodeView = React.lazy(() =>
  import("./MarkdownCodeView").then((m) => ({
    default: m.MarkdownCodeView,
  }))
)

const EDITOR_FALLBACK = (
  <LoadingStatusFallback
    label="Loading editor…"
    className="p-4 text-xs text-[var(--ui-muted-foreground)]"
  />
)

const RULER_MARKS = [0, 120, 240, 360, 480, 600, 720, 840, 960, 1080, 1200]

const MODE_LABEL: Record<EditorMode, string> = {
  split: "Split Script Editor",
  rich: "Rich Text Editor",
  markdown: "Markdown Source Editor",
}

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
    <div className="my-auto mx-auto w-full min-w-0 max-w-[32.5rem] rounded-[6px] border border-[var(--ui-border)] bg-[var(--ui-card)] p-4 sm:p-6 shadow-[var(--havoc-sheet-shadow)]">
      <h1 className="text-[1.125rem] leading-tight font-semibold">Proof Table Ready</h1>
      <p className="mt-1 text-xs text-[var(--ui-muted-foreground)]">
        Open a comic script from the vault or start a new chapter sheet.
      </p>
      <div className="mt-4 flex flex-col gap-2">
        {SHORTCUTS.map((row) => (
          <Button
            key={row.label}
            data-variant={row.action === "new" ? "solid" : undefined}
            data-proof-action={row.action}
            className="flex h-auto min-h-10 w-full flex-wrap items-center justify-between gap-x-3 gap-y-1.5 whitespace-normal px-3 py-2 text-left text-sm"
            onClick={handlers[row.action]}
          >
            <span className="min-w-0 break-words">{row.label}</span>
            <kbd className="shrink-0 max-w-full whitespace-normal rounded border border-[var(--ui-border)] px-1.5 py-0.5 font-mono text-[0.6875rem]">
              {row.keys}
            </kbd>
          </Button>
        ))}
      </div>
    </div>
  )
}

export const EditorArea = React.memo(function EditorArea({
  openDocPaths,
  dirtyPaths,
  activeDocPath,
  markdown,
  parsedDoc,
  mode,
  wordWrap,
  activeProfile,
  activeBlockId,
  activeBlockStore,
  blockById,
  focusRequest,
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
  isDocumentActive,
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
  parsedDoc: ComicScriptDocument
  mode: EditorMode
  wordWrap: boolean
  activeProfile: StoredTyperProfile | null
  activeBlockId?: string | null
  activeBlockStore?: ActiveBlockStore
  blockById?: BlockByIdLookup
  focusRequest?: EditorFocusRequest | null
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
  onChangeMarkdown: (next: string, meta?: MarkdownChangeMeta) => void
  onCursorChange: (line: number, col: number) => void
  onOpenWikilink: (target: string) => void
  resolveAssetUrl: (ref: string) => string
  onUploadAsset: (file: File) => Promise<{ path: string; name: string }>
  isDocumentActive?: (path: string) => boolean
  onFocusBlock: (blockId: string | null) => void
  onNewScript: () => void
  onOpenCommandPalette: () => void
  onOpenQuickOpen: () => void
  onOpenSettings: () => void
}) {
  // Which document tab to focus once `openDocPaths` settles after a close.
  const pendingTabFocusRef = React.useRef<string | null>(null)
  const tabRefs = React.useRef(new Map<string, HTMLButtonElement | null>())

  React.useLayoutEffect(() => {
    const target = pendingTabFocusRef.current
    if (!target) return
    pendingTabFocusRef.current = null
    if (target === "__main__") {
      document.getElementById("main-editor")?.focus()
      return
    }
    const node = tabRefs.current.get(target)
    if (node) node.focus()
    else document.getElementById("main-editor")?.focus()
  }, [openDocPaths])

  const handleTabClose = React.useCallback(
    (tabPath: string) => {
      // Decide the destination before the list mutates so the resolver stays
      // deterministic across the concurrent close + document-select updates.
      const index = openDocPaths.indexOf(tabPath)
      const nextPath =
        openDocPaths[index + 1] ?? openDocPaths[index - 1] ?? null
      pendingTabFocusRef.current = nextPath ?? "__main__"
      onCloseDoc(tabPath)
    },
    [onCloseDoc, openDocPaths]
  )

  const srcLang = React.useMemo(
    () => normalizeBcp47Lang(parsedDoc.frontmatter.src),
    [parsedDoc.frontmatter.src]
  )
  const tlLang = React.useMemo(
    () => normalizeBcp47Lang(parsedDoc.frontmatter.tgt),
    [parsedDoc.frontmatter.tgt]
  )

  const editor = activeDocPath ? (
    mode === "split" ? (
      <SplitScriptEditorHost
        docKey={activeDocPath}
        markdown={markdown}
        parsedDoc={parsedDoc}
        onChange={onChangeMarkdown}
        activeProfile={activeProfile}
        resolveAssetUrl={resolveAssetUrl}
        onUploadAsset={onUploadAsset}
        isDocumentActive={isDocumentActive}
        activeBlockId={activeBlockId}
        activeBlockStore={activeBlockStore}
        blockById={blockById}
        focusRequest={focusRequest}
        onFocusBlock={onFocusBlock}
        embeddedInShell
        pageIndex={splitPageIndex}
        onPageIndexChange={onSplitPageIndexChange}
        zoom={splitZoom}
        onZoomChange={onSplitZoomChange}
      />
    ) : mode === "rich" ? (
      <React.Suspense fallback={EDITOR_FALLBACK}>
        <LexicalObsidianEditor
          docKey={activeDocPath}
          markdown={markdown}
          parsedDoc={parsedDoc}
          srcLang={srcLang}
          tlLang={tlLang}
          focusRequest={focusRequest}
          onChange={onChangeMarkdown}
          onOpenWikilink={onOpenWikilink}
          resolveAssetUrl={resolveAssetUrl}
          enableObsidian={enableObsidian}
          extraActions={extraActions}
          embeddedInShell
          shellHandleRef={richHandleRef}
          onFormatStateChange={onRichFormatState}
        />
      </React.Suspense>
    ) : (
      <React.Suspense fallback={EDITOR_FALLBACK}>
        <MarkdownCodeView
          docKey={activeDocPath}
          markdown={markdown}
          srcLang={srcLang}
          tlLang={tlLang}
          wordWrap={wordWrap}
          focusRequest={focusRequest}
          onChange={onChangeMarkdown}
          onCursorChange={onCursorChange}
        />
      </React.Suspense>
    )
  ) : null

  const activeFileName = activeDocPath
    ? (activeDocPath.split("/").pop() ?? activeDocPath)
    : null

  if (!activeDocPath) {
    return (
      <main
        id="main-editor"
        aria-label="Editor Workspace"
        tabIndex={-1}
        className="havoc-pasteboard flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        <CoordinateRuler />
        <div className="flex min-h-0 min-w-0 flex-1 overflow-y-auto p-3 sm:p-6">
          <ProofTableCard
            onNewScript={onNewScript}
            onOpenCommandPalette={onOpenCommandPalette}
            onOpenQuickOpen={onOpenQuickOpen}
            onOpenSettings={onOpenSettings}
          />
        </div>
      </main>
    )
  }

  return (
    <main
      id="main-editor"
      aria-label="Editor Workspace"
      tabIndex={-1}
      className="havoc-pasteboard flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <CoordinateRuler />
      {/* Keeps exactly one <h1> on every view while the visible title lives in
          the menubar stamp and the active document tab. */}
      <h1 className="sr-only">
        {activeFileName}, {MODE_LABEL[mode]}
      </h1>
      <div
        className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto p-2 sm:p-4"
        style={{ scrollbarGutter: "stable" }}
      >
        <div
          className="havoc-sheet mx-auto flex h-full min-h-[min(26rem,100%)] w-full flex-col"
          style={
            {
              "--havoc-sheet-max": mode === "split" ? "1040px" : "780px",
            } as React.CSSProperties
          }
        >
          {openDocPaths.length > 0 ? (
            <>
              <nav
                aria-label="Open Documents"
                className="havoc-doc-tabs flex min-h-8 shrink-0 items-center border-b border-[var(--havoc-hairline)]"
              >
                <ul className="flex min-w-0 flex-1 items-center overflow-x-auto">
                  {openDocPaths.map((tabPath) => {
                    const fileName = tabPath.split("/").pop() ?? tabPath
                    const isDirty = dirtyPaths.has(tabPath)
                    const isActive = tabPath === activeDocPath
                    return (
                      <li
                        key={tabPath}
                        className="flex shrink-0 items-center border-e border-[var(--havoc-hairline)]"
                      >
                        <button
                          type="button"
                          data-doc-tab={tabPath}
                          ref={(node) => {
                            if (node) tabRefs.current.set(tabPath, node)
                            else tabRefs.current.delete(tabPath)
                          }}
                          aria-current={isActive ? "page" : undefined}
                          onClick={() => onSelectDoc(tabPath)}
                        >
                          <span className="truncate">{fileName}</span>
                          {isDirty ? (
                            <>
                              <span
                                aria-hidden="true"
                                className="havoc-unsaved-dot size-1.5 shrink-0 rounded-full bg-[var(--ui-primary)]"
                              />
                              <span className="sr-only"> (unsaved)</span>
                            </>
                          ) : null}
                        </button>
                        <Button
                          aria-label={`Close ${fileName}`}
                          data-doc-close={tabPath}
                          className="havoc-icon-btn me-1 px-0"
                          onClick={() => handleTabClose(tabPath)}
                        >
                          <XIcon className="size-3" aria-hidden="true" />
                        </Button>
                      </li>
                    )
                  })}
                </ul>
              </nav>

              <div className="flex min-h-0 flex-1 flex-col">{editor}</div>
            </>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">{editor}</div>
          )}
        </div>
      </div>
    </main>
  )
})
