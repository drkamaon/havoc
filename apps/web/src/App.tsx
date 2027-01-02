import type {
  ComicScriptDocument,
  ScriptBlock,
  TextDeltaRange,
  ValidationIssue,
} from "@havoc/shared/script-format"
import {
  createResizableController,
  Resizable,
  ResizableHandle,
  ResizablePanel,
} from "@ui-sdk/react/resizable"
import { useShortcut } from "@ui-sdk/react/shortcuts"
import {
  Toast,
  ToastDescription,
  ToastRegion,
  ToastTitle,
  createToaster,
} from "@ui-sdk/react/toast"
import * as React from "react"
import { PanelRail } from "./components/ActivityBar"
import type { CollabBridgeHandle } from "./components/CollabBridge"
import { createCollabPersistVerifier } from "./lib/collabPersistVerify"
import { EditorArea, preloadSplitScriptEditor } from "./components/EditorArea"
import { ExternalEditConflictBanner } from "./components/ExternalEditConflictBanner"
import {
  LoadingAnnouncementProvider,
  LoadingStatusFallback,
} from "./components/LoadingStatusFallback"
import { PanelFrame } from "./components/PanelFrame"
import { TitleBar } from "./components/TitleBar"
import type {
  EditorFocusRequest,
  EditorMode,
  FrontmatterFocusField,
  MarkdownChangeMeta,
  NotificationEntry,
  OutlineSymbol,
  PanelId,
  PanelLayoutState,
  WorkbenchTheme,
} from "./components/types"
import {
  EMPTY_RICH_FORMAT,
  type InlineFormat,
  type RichEditorHandle,
  type RichFormatState,
} from "./editor/richTypes"
import { normalizeBcp47Lang } from "./lib/a11y"
import {
  createActiveBlockStore,
  type ActiveBlockStore,
} from "./lib/activeBlockStore"
import {
  getBlockByIdMap,
  reconcileBlockFormatMap,
  type BlockByIdMap,
  type BlockFormatByIdLookup,
} from "./lib/blockIndex"
import {
  createAwarenessPeerStore,
  useCollabPeerCount,
  type AwarenessPeerStore,
  type SyncStatus,
} from "./lib/collabStore"
import { createCursorStore, type CursorStore } from "./lib/cursorStore"
import type { DocumentEngine } from "./lib/documentEngine"
import { DocumentHistory } from "./lib/documentHistory"
import {
  LocalFileError,
  pickLocalFileVaultPath,
  readLocalTextFile,
} from "./lib/localFile"
import {
  createHttpApiClient,
  HttpError,
  type ApiClient,
  type RevisionSummary,
  type StoredTyperProfile,
  type VaultTreeNode,
} from "./lib/httpApi"
import { suggestChapterPath } from "./lib/chapterPath"
import {
  clearPendingPanelFocusHandoff,
  getPanelOpener,
  restoreFocusAfterClose,
  suppressNextFloatingFocus,
} from "./lib/panelFocus"
import {
  closePanelSide,
  focusPanel,
  movePanel,
  readPanelLayout,
  setPanelPinned,
  togglePanel,
  writePanelLayout,
} from "./lib/panelLayout"
import { obsidianPlugin } from "./plugins/obsidianPlugin"
import {
  PluginProvider,
  usePlugins,
  type HavocWebPlugin,
  type PluginInspectorContext,
} from "./plugins/registry"

type CommandPaletteComponent =
  typeof import("./components/CommandPalette")["CommandPalette"]
let cachedCommandPalette: CommandPaletteComponent | null = null
let commandPalettePromise: Promise<{ default: CommandPaletteComponent }> | null =
  null

function loadCommandPalette(): Promise<{ default: CommandPaletteComponent }> {
  if (!commandPalettePromise) {
    commandPalettePromise = import("./components/CommandPalette").then((m) => {
      cachedCommandPalette = m.CommandPalette
      return { default: m.CommandPalette }
    })
  }
  return commandPalettePromise
}

const LazyCommandPalette = React.lazy(loadCommandPalette)

const LazySettingsDialog = React.lazy(() =>
  import("./components/SettingsDialog").then((m) => ({
    default: m.SettingsDialog,
  }))
)

type EditorToolbarComponent =
  typeof import("./components/EditorToolbar")["EditorToolbar"]
let cachedEditorToolbar: EditorToolbarComponent | null = null
let editorToolbarPromise: Promise<{ default: EditorToolbarComponent }> | null =
  null

function loadEditorToolbar(): Promise<{ default: EditorToolbarComponent }> {
  if (!editorToolbarPromise) {
    editorToolbarPromise = import("./components/EditorToolbar").then((m) => {
      cachedEditorToolbar = m.EditorToolbar
      return { default: m.EditorToolbar }
    })
  }
  return editorToolbarPromise
}

const LazyEditorToolbar = React.lazy(loadEditorToolbar)

type CollabBridgeComponent =
  typeof import("./components/CollabBridge")["CollabBridge"]
let cachedCollabBridge: CollabBridgeComponent | null = null
let collabBridgePromise: Promise<{ default: CollabBridgeComponent }> | null =
  null

function loadCollabBridge(): Promise<{ default: CollabBridgeComponent }> {
  if (!collabBridgePromise) {
    collabBridgePromise = import("./components/CollabBridge").then((m) => {
      cachedCollabBridge = m.CollabBridge
      return { default: m.CollabBridge }
    })
  }
  return collabBridgePromise
}

const LazyCollabBridge = React.lazy(loadCollabBridge)

let cachedDocumentEngine: DocumentEngine | null = null
let documentEnginePromise: Promise<DocumentEngine> | null = null

function loadDocumentEngine(): Promise<DocumentEngine> {
  if (!documentEnginePromise) {
    documentEnginePromise = import("./lib/documentEngine").then((m) => {
      cachedDocumentEngine = m.documentEngine
      return m.documentEngine
    })
  }
  return documentEnginePromise
}

type WorkbenchDialogsModule = typeof import("./components/WorkbenchDialogs")
let cachedWorkbenchDialogs: WorkbenchDialogsModule | null = null
let workbenchDialogsPromise: Promise<WorkbenchDialogsModule> | null = null

function loadWorkbenchDialogs(): Promise<WorkbenchDialogsModule> {
  if (!workbenchDialogsPromise) {
    workbenchDialogsPromise = import("./components/WorkbenchDialogs").then(
      (m) => {
        cachedWorkbenchDialogs = m
        return m
      }
    )
  }
  return workbenchDialogsPromise
}

type WorkbenchDialogKey = "SnapshotDialog" | "NewDocDialog" | "DeleteDocDialog"

type WorkbenchDialogSlotProps = {
  [K in WorkbenchDialogKey]: {
    dialog: K
    dialogProps: React.ComponentProps<WorkbenchDialogsModule[K]>
  }
}[WorkbenchDialogKey]

function renderWorkbenchDialog(
  mod: WorkbenchDialogsModule,
  slot: WorkbenchDialogSlotProps
): React.ReactNode {
  switch (slot.dialog) {
    case "SnapshotDialog":
      return <mod.SnapshotDialog {...slot.dialogProps} />
    case "NewDocDialog":
      return <mod.NewDocDialog {...slot.dialogProps} />
    case "DeleteDocDialog":
      return <mod.DeleteDocDialog {...slot.dialogProps} />
  }
}

const LazyWorkbenchDialogSlot = React.lazy(() =>
  loadWorkbenchDialogs().then((m) => ({
    default: function WorkbenchDialogSlot(slot: WorkbenchDialogSlotProps) {
      return <>{renderWorkbenchDialog(m, slot)}</>
    },
  }))
)

/**
 * Renders a deferred workbench dialog synchronously if its chunk was already
 * preloaded before mount, or via React.Suspense otherwise — locking the branch
 * for the lifetime of the mount so a mid-session resolve never unmounts inputs.
 */
function WorkbenchDialogHost(slot: WorkbenchDialogSlotProps) {
  const [syncMod] = React.useState<WorkbenchDialogsModule | null>(
    () => cachedWorkbenchDialogs
  )
  if (syncMod) {
    return <>{renderWorkbenchDialog(syncMod, slot)}</>
  }
  return (
    <React.Suspense fallback={null}>
      <LazyWorkbenchDialogSlot {...slot} />
    </React.Suspense>
  )
}

type PrimarySideBarModule = typeof import("./components/PrimarySideBar")
let primarySideBarPromise: Promise<PrimarySideBarModule> | null = null

function loadPrimarySideBar(): Promise<PrimarySideBarModule> {
  if (!primarySideBarPromise) {
    primarySideBarPromise = import("./components/PrimarySideBar")
  }
  return primarySideBarPromise
}

type PrimarySideBarPanelKey =
  | "ExplorerPanel"
  | "SearchPanel"
  | "ScmPanel"
  | "ExtensionsPanel"
  | "ValidatorPanel"
  | "TyperPanel"
  | "OutlinePanel"
  | "CollabPanel"
  | "DatasetPanel"

type PrimarySideBarSlotProps = {
  [K in PrimarySideBarPanelKey]: {
    panel: K
    panelProps: React.ComponentProps<PrimarySideBarModule[K]>
  }
}[PrimarySideBarPanelKey]

const LazyPrimarySideBarSlot = React.lazy(() =>
  loadPrimarySideBar().then((m) => ({
    default: function PrimarySideBarSlot(slot: PrimarySideBarSlotProps) {
      const Component = m[slot.panel] as React.ComponentType<
        Record<string, unknown>
      >
      return <Component {...(slot.panelProps as Record<string, unknown>)} />
    },
  }))
)

const TOOLBAR_PLACEHOLDER = (
  <div
    role="toolbar"
    aria-label="Editor Toolbar"
    className="havoc-toolbar flex shrink-0 items-center border-b border-[var(--havoc-hairline)] px-2 py-1"
  />
)

const EMPTY_PARSED_DOC: ComicScriptDocument = {
  hasFrontmatter: false,
  frontmatter: {},
  rawFrontmatter: "",
  preamble: "",
  pages: [],
  orphanBlocks: [],
  bodyLines: [""],
  bodyStartLine: 1,
  structuralRevision: 0,
}

interface CachedValidationEntry {
  docPath: string
  doc: ComicScriptDocument
  structuralRevision: number
  issues: ValidationIssue[]
}

export function collectBlockLines(
  doc: ComicScriptDocument,
  engine?: Pick<DocumentEngine, "getBlockLine"> | null
): number[] {
  const lines: number[] = []
  for (const block of doc.orphanBlocks) {
    lines.push(block.line)
  }
  for (let pageIndex = 0; pageIndex < doc.pages.length; pageIndex++) {
    const blocks = doc.pages[pageIndex].blocks
    for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
      lines.push(
        engine
          ? engine.getBlockLine(doc, pageIndex, blockIndex)
          : blocks[blockIndex].line
      )
    }
  }
  return lines
}

const NOOP_COLLAB_HANDLE: CollabBridgeHandle = {
  status: "offline",
  setRemoteMarkdown: () => {},
  applyTextPatch: () => {},
  setActiveBlockAwareness: () => {},
  evictDoc: () => {},
  clearDocPool: () => {},
}

const LazyTyperInspector = React.lazy(() =>
  import("./plugins/typerPlugin").then((m) => ({
    default: React.memo(function TyperInspectorBridge({
      ctx,
    }: {
      ctx: PluginInspectorContext
    }) {
      return <>{m.typerPlugin.renderInspector?.(ctx)}</>
    }),
  }))
)

const LazyValidatorInspector = React.lazy(() =>
  import("./plugins/validatorPlugin").then((m) => ({
    default: React.memo(function ValidatorInspectorBridge({
      ctx,
    }: {
      ctx: PluginInspectorContext
    }) {
      return <>{m.validatorPlugin.renderInspector?.(ctx)}</>
    }),
  }))
)

const LazyLegacyImporterInspector = React.lazy(() =>
  import("./plugins/legacyImporterPlugin").then((m) => ({
    default: React.memo(function LegacyImporterInspectorBridge({
      ctx,
    }: {
      ctx: PluginInspectorContext
    }) {
      return <>{m.legacyImporterPlugin.renderInspector?.(ctx)}</>
    }),
  }))
)

const INSPECTOR_FALLBACK = (
  <LoadingStatusFallback
    label="Loading inspector…"
    className="p-3 text-xs text-[var(--ui-muted-foreground)]"
  />
)

const BUILTIN_PLUGINS: HavocWebPlugin[] = [
  obsidianPlugin,
  {
    manifest: {
      id: "typer-studio",
      name: "TypeR Studio",
      version: "3.0.1",
      description:
        "Integrates TypeR style libraries, prefix autocomplete/badges, live typography preview, and TypeR .txt export.",
      builtIn: true,
    },
    defaultEnabled: true,
    inspectorTitle: "TypeR",
    renderInspector: (ctx) => (
      <React.Suspense fallback={INSPECTOR_FALLBACK}>
        <LazyTyperInspector ctx={ctx} />
      </React.Suspense>
    ),
    exporters: [
      {
        id: "typer-txt",
        label: "TypeR Script (.txt)",
        extension: "txt",
        mimeType: "text/plain",
        exportDocument: (markdown) =>
          cachedDocumentEngine?.exportToTyperScript(markdown) ?? "",
      },
    ],
  },
  {
    manifest: {
      id: "script-validator",
      name: "Script Validator & Dataset",
      version: "1.0.0",
      description:
        "Validates Obsidian Comic Script syntax, duplicate block IDs, and exports sanitized JSONL pairs.",
      builtIn: true,
    },
    defaultEnabled: true,
    inspectorTitle: "Validator",
    renderInspector: (ctx) => (
      <React.Suspense fallback={INSPECTOR_FALLBACK}>
        <LazyValidatorInspector ctx={ctx} />
      </React.Suspense>
    ),
  },
  {
    manifest: {
      id: "legacy-importer",
      name: "Legacy Script Importer",
      version: "1.0.0",
      description:
        "Converts ==01 multi-chapter and {ja}/{vi} oneshot scripts into Obsidian Comic Script format.",
      builtIn: true,
    },
    defaultEnabled: true,
    inspectorTitle: "Import",
    renderInspector: (ctx) => (
      <React.Suspense fallback={INSPECTOR_FALLBACK}>
        <LazyLegacyImporterInspector ctx={ctx} />
      </React.Suspense>
    ),
  },
]

function sortTyperProfiles(
  list: StoredTyperProfile[]
): StoredTyperProfile[] {
  return [...list].sort(
    (a, b) =>
      Number(b.active) - Number(a.active) ||
      (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
  )
}

function isSelectableTextInput(
  element: EventTarget | null
): element is HTMLInputElement | HTMLTextAreaElement {
  return (
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLInputElement &&
      element.selectionStart !== null)
  )
}

// Find ONLY a visible, enabled, editable script control inside the editor for
// the newly created document. Explicitly excludes the hidden @ui-sdk Select
// form-input (<textarea aria-hidden="true" tabindex="-1"> for e.g. Script
// Status), disabled/readonly/zero-rect elements, so a dialog close hands focus
// to the real editable field (Split/Code <textarea>, Rich [contenteditable])
// rather than a hidden surrogate. Falls back to #main-editor itself so the
// caller can still position focus into the workspace.
function findEditableEditorTarget(
  root: ParentNode | null | undefined
): HTMLElement | null {
  if (!root) return null
  const candidates = Array.from(
    root.querySelectorAll<HTMLElement>(
      'textarea, [contenteditable="true"], .cm-content, .cm-editor'
    )
  )
  for (const el of candidates) {
    if (
      el.getAttribute("aria-hidden") === "true" ||
      el.getAttribute("data-testid") === "select-form-input" ||
      el.closest('[data-testid="select-form-input"]') ||
      el.tabIndex < 0 ||
      el.hasAttribute("disabled") ||
      el.getAttribute("readonly") !== null ||
      el.hidden
    ) {
      continue
    }
    // In a real browser the control must have a non-empty layout rect; in
    // jsdom getClientRects() is empty, so fall back to the attribute checks
    // already applied above rather than rejecting the control outright.
    const rects = el.getClientRects()
    if (rects.length > 0) {
      const rect = rects[0]
      if (rect.width === 0 && rect.height === 0) continue
    }
    return el
  }
  return null
}


type TextInputSelection = {
  element: HTMLInputElement | HTMLTextAreaElement
  start: number
  end: number
  direction: "forward" | "backward" | "none"
}

function getPageSelectionText(field?: TextInputSelection["element"]): string {
  const selection = window.getSelection()
  // Chromium exposes native field text in toString() while the DOM range
  // stays collapsed at the field's wrapper.
  if (
    !selection?.anchorNode ||
    selection.isCollapsed ||
    field?.contains(selection.anchorNode)
  ) {
    return ""
  }
  return selection.toString()
}

function readTextInputSelection(
  element: TextInputSelection["element"]
): TextInputSelection {
  return {
    element,
    start: element.selectionStart ?? 0,
    end: element.selectionEnd ?? 0,
    direction: element.selectionDirection ?? "none",
  }
}

function restoreTextInputSelection({
  element,
  start,
  end,
  direction,
}: TextInputSelection) {
  if (
    !element.isConnected ||
    element.ownerDocument !== document ||
    !isSelectableTextInput(element) ||
    element.disabled
  ) {
    return false
  }
  element.focus({ preventScroll: true })
  if (document.activeElement !== element) return false
  element.setSelectionRange(start, end, direction)
  return true
}

function findFirstDocPath(nodes: VaultTreeNode[]): string | null {
  for (const n of nodes) {
    if (n.kind === "doc") return n.path
    if (n.children) {
      const found = findFirstDocPath(n.children)
      if (found) return found
    }
  }
  return null
}

function findMatchingDoc(nodes: VaultTreeNode[], target: string): string | null {
  const clean = target.replace(/\.md$/i, "").toLowerCase()
  const stack = [...nodes]
  while (stack.length > 0) {
    const n = stack.shift()!
    if (n.kind === "doc") {
      const candidate = n.path.replace(/\.md$/i, "").toLowerCase()
      const base = n.name.replace(/\.md$/i, "").toLowerCase()
      if (
        n.path.toLowerCase() === target.toLowerCase() ||
        candidate === clean ||
        base === clean
      ) {
        return n.path
      }
    }
    if (n.children) stack.push(...n.children)
  }
  return null
}

function readStoredTheme(): WorkbenchTheme {
  try {
    const raw = window.localStorage.getItem("havoc:theme")
    if (raw === "cutting-mat" || raw === "dark" || raw === "light") return raw
    // One-release migration: legacy markers resolve to the default mat.
    if (raw === "espresso") {
      window.localStorage.setItem("havoc:theme", "cutting-mat")
      return "cutting-mat"
    }
  } catch {
    // Storage is optional; fall through to the default theme.
  }
  return "cutting-mat"
}

function useIsWide(minWidth = 900, onNarrowTransition?: () => void): boolean {
  const [wide, setWide] = React.useState(() =>
    typeof window === "undefined" ? true : window.innerWidth >= minWidth
  )
  const wideRef = React.useRef(wide)
  wideRef.current = wide
  const onNarrowRef = React.useRef(onNarrowTransition)
  onNarrowRef.current = onNarrowTransition
  React.useEffect(() => {
    const update = () => {
      const next = window.innerWidth >= minWidth
      if (wideRef.current && !next) {
        onNarrowRef.current?.()
      }
      wideRef.current = next
      setWide(next)
    }
    update()
    window.addEventListener("resize", update)
    return () => window.removeEventListener("resize", update)
  }, [minWidth])
  return wide
}

function inferFrontmatterField(message?: string): FrontmatterFocusField | null {
  if (!message) return null
  if (/\bstatus\b/i.test(message)) return "status"
  if (/\bsrc\b|source\s+lang/i.test(message)) return "src"
  if (/\btgt\b|target\s+lang/i.test(message)) return "tgt"
  if (/\bchapter\b|frontmatter/i.test(message)) return "chapter"
  return null
}

export function resolveJumpTarget(
  doc: ComicScriptDocument,
  target: { blockId?: string; line?: number; message?: string },
  blockById?: BlockByIdMap,
  engine?: Pick<DocumentEngine, "getBlockLine"> | null
): Omit<EditorFocusRequest, "seq"> {
  if (target.blockId) {
    if (blockById) {
      const entry = blockById.get(target.blockId)
      if (entry) {
        return entry.pageIndex >= 0
          ? {
              blockId: entry.block.id,
              pageIndex: entry.pageIndex,
              line:
                target.line ??
                (engine
                  ? engine.getBlockLine(doc, entry.pageIndex, entry.blockIndex)
                  : (doc.pages[entry.pageIndex]?.blocks[entry.blockIndex]
                      ?.line ?? entry.block.line)),
            }
          : {
              blockId: entry.block.id,
              line:
                target.line ??
                (doc.orphanBlocks[entry.blockIndex]?.line ?? entry.block.line),
            }
      }
      return {
        blockId: target.blockId,
        line: target.line ?? 1,
      }
    }
    for (let pageIdx = 0; pageIdx < doc.pages.length; pageIdx++) {
      const blocks = doc.pages[pageIdx].blocks
      for (let blockIdx = 0; blockIdx < blocks.length; blockIdx++) {
        const block = blocks[blockIdx]
        if (block.id === target.blockId) {
          return {
            blockId: block.id,
            pageIndex: pageIdx,
            line:
              target.line ??
              (engine ? engine.getBlockLine(doc, pageIdx, blockIdx) : block.line),
          }
        }
      }
    }
    const orphan = doc.orphanBlocks.find((b) => b.id === target.blockId)
    return {
      blockId: target.blockId,
      line: target.line ?? orphan?.line ?? 1,
    }
  }

  const targetLine = target.line ?? 1
  const hintedFrontmatter = inferFrontmatterField(target.message)
  const bodyStartLine = doc.bodyStartLine ?? 1
  if (
    hintedFrontmatter ||
    (doc.hasFrontmatter && targetLine < bodyStartLine) ||
    (Boolean(doc.frontmatterError) && targetLine <= bodyStartLine)
  ) {
    return {
      line: targetLine,
      frontmatterField: hintedFrontmatter ?? "chapter",
    }
  }

  const firstPageLine = doc.pages[0]?.line ?? Number.POSITIVE_INFINITY
  if (targetLine < firstPageLine) {
    let matchedOrphan: ScriptBlock | null = null
    for (const block of doc.orphanBlocks) {
      if (block.line <= targetLine) matchedOrphan = block
    }
    if (matchedOrphan) {
      return { blockId: matchedOrphan.id, line: targetLine }
    }
  }

  let matchedPageIdx = -1
  for (let i = 0; i < doc.pages.length; i++) {
    if (doc.pages[i].line <= targetLine) {
      matchedPageIdx = i
    } else {
      break
    }
  }

  if (matchedPageIdx >= 0) {
    const page = doc.pages[matchedPageIdx]
    if (page.line === targetLine) {
      return { pageIndex: matchedPageIdx, line: targetLine }
    }
    let matchedBlock: ScriptBlock | null = null
    for (let blockIdx = 0; blockIdx < page.blocks.length; blockIdx++) {
      const blockLine = engine
        ? engine.getBlockLine(doc, matchedPageIdx, blockIdx)
        : page.blocks[blockIdx].line
      if (blockLine <= targetLine) matchedBlock = page.blocks[blockIdx]
    }
    if (matchedBlock) {
      return {
        blockId: matchedBlock.id,
        pageIndex: matchedPageIdx,
        line: targetLine,
      }
    }
    return { pageIndex: matchedPageIdx, line: targetLine }
  }

  return { line: targetLine }
}

const SPLIT_BLOCK_HEADING_RE =
  /^###\s+((?:\\?_|[A-Za-z0-9-])+)(?:\s+`(bubble|free)`)?(?:\s+(#skip))?\s*$/
const SPLIT_ANY_H3_RE = /^###\s*(.*)$/
const SPLIT_ANY_H2_RE = /^##(?!#)\s+/

function getRawLineInfo(
  text: string,
  targetLine: number
): { text: string; start: number; end: number } | null {
  if (!Number.isFinite(targetLine) || targetLine < 1) return null
  const hasBom = text.charCodeAt(0) === 0xfeff
  const hasCr = text.includes("\r")
  let pos = hasBom ? 1 : 0
  let lineNum = 1
  const len = text.length

  if (!hasCr) {
    while (lineNum < targetLine) {
      const nl = text.indexOf("\n", pos)
      if (nl === -1) return null
      pos = nl + 1
      lineNum++
    }
    const nl = text.indexOf("\n", pos)
    const end = nl === -1 ? len : nl
    return { text: text.slice(pos, end), start: pos, end }
  }

  let lineStart = pos
  while (pos < len) {
    const ch = text.charCodeAt(pos)
    if (ch === 10 || ch === 13) {
      if (lineNum === targetLine) {
        return { text: text.slice(lineStart, pos), start: lineStart, end: pos }
      }
      pos +=
        ch === 13 && pos + 1 < len && text.charCodeAt(pos + 1) === 10 ? 2 : 1
      lineStart = pos
      lineNum++
    } else {
      pos++
    }
  }
  if (lineNum === targetLine) {
    return { text: text.slice(lineStart, len), start: lineStart, end: len }
  }
  return null
}

function findMatchedBlockLocation(
  doc: ComicScriptDocument,
  resolved: Omit<EditorFocusRequest, "seq">,
  blockById?: BlockByIdMap,
  engine?: Pick<DocumentEngine, "getBlockLine"> | null
): { block: ScriptBlock; pageIndex: number; blockIndex: number } | null {
  const blockId = resolved.blockId
  if (!blockId) return null
  const targetLine = resolved.line ?? undefined

  if (
    resolved.pageIndex !== undefined &&
    resolved.pageIndex !== null &&
    resolved.pageIndex >= 0 &&
    resolved.pageIndex < doc.pages.length
  ) {
    const page = doc.pages[resolved.pageIndex]
    const indexed = blockById?.get(blockId)
    if (
      indexed &&
      indexed.pageIndex === resolved.pageIndex &&
      page.blocks[indexed.blockIndex]?.id === blockId
    ) {
      if (targetLine === undefined) {
        return {
          block: page.blocks[indexed.blockIndex],
          pageIndex: resolved.pageIndex,
          blockIndex: indexed.blockIndex,
        }
      }
      const nextBlockLine =
        indexed.blockIndex + 1 < page.blocks.length
          ? engine
            ? engine.getBlockLine(
                doc,
                resolved.pageIndex,
                indexed.blockIndex + 1
              )
            : page.blocks[indexed.blockIndex + 1].line
          : Number.POSITIVE_INFINITY
      const indexedLine = engine
        ? engine.getBlockLine(doc, resolved.pageIndex, indexed.blockIndex)
        : page.blocks[indexed.blockIndex].line
      if (indexedLine <= targetLine && targetLine < nextBlockLine) {
        return {
          block: page.blocks[indexed.blockIndex],
          pageIndex: resolved.pageIndex,
          blockIndex: indexed.blockIndex,
        }
      }
    }

    let matchedIdx = -1
    let firstIdx = -1
    for (let i = 0; i < page.blocks.length; i++) {
      if (page.blocks[i].id !== blockId) continue
      if (firstIdx === -1) firstIdx = i
      const bLine = engine
        ? engine.getBlockLine(doc, resolved.pageIndex, i)
        : page.blocks[i].line
      if (targetLine === undefined || bLine <= targetLine) {
        matchedIdx = i
      }
    }
    const chosen = matchedIdx >= 0 ? matchedIdx : firstIdx
    if (chosen >= 0) {
      return {
        block: page.blocks[chosen],
        pageIndex: resolved.pageIndex,
        blockIndex: chosen,
      }
    }
  }

  const indexed = blockById?.get(blockId)
  if (indexed) {
    if (indexed.pageIndex >= 0) {
      const candidate =
        doc.pages[indexed.pageIndex]?.blocks[indexed.blockIndex]
      if (candidate?.id === blockId) {
        return {
          block: candidate,
          pageIndex: indexed.pageIndex,
          blockIndex: indexed.blockIndex,
        }
      }
    } else {
      let chosenIdx = -1
      if (targetLine !== undefined) {
        for (let i = 0; i < doc.orphanBlocks.length; i++) {
          if (
            doc.orphanBlocks[i].id === blockId &&
            doc.orphanBlocks[i].line <= targetLine
          ) {
            chosenIdx = i
          }
        }
      }
      const candidateIdx =
        chosenIdx >= 0 ? chosenIdx : indexed.blockIndex
      const candidate = doc.orphanBlocks[candidateIdx]
      if (candidate?.id === blockId) {
        return {
          block: candidate,
          pageIndex: -1,
          blockIndex: candidateIdx,
        }
      }
    }
  }

  for (let pageIdx = 0; pageIdx < doc.pages.length; pageIdx++) {
    const blocks = doc.pages[pageIdx].blocks
    for (let blockIdx = 0; blockIdx < blocks.length; blockIdx++) {
      if (blocks[blockIdx].id === blockId) {
        return {
          block: blocks[blockIdx],
          pageIndex: pageIdx,
          blockIndex: blockIdx,
        }
      }
    }
  }

  let matchedOrphanIdx = -1
  let firstOrphanIdx = -1
  for (let i = 0; i < doc.orphanBlocks.length; i++) {
    if (doc.orphanBlocks[i].id !== blockId) continue
    if (firstOrphanIdx === -1) firstOrphanIdx = i
    if (targetLine === undefined || doc.orphanBlocks[i].line <= targetLine) {
      matchedOrphanIdx = i
    }
  }
  const chosenOrphan = matchedOrphanIdx >= 0 ? matchedOrphanIdx : firstOrphanIdx
  if (chosenOrphan >= 0) {
    return {
      block: doc.orphanBlocks[chosenOrphan],
      pageIndex: -1,
      blockIndex: chosenOrphan,
    }
  }

  return null
}

export function canRenderJumpTargetInSplit(
  doc: ComicScriptDocument,
  resolved: Omit<EditorFocusRequest, "seq">,
  target: { blockId?: string; line?: number; message?: string },
  rawMarkdown?: string,
  blockById?: BlockByIdMap,
  engine?: Pick<DocumentEngine, "getBlockLine" | "getBlockSpan"> | null
): boolean {
  if (resolved.frontmatterField) {
    return !doc.frontmatterError
  }

  if (resolved.blockId) {
    const loc = findMatchedBlockLocation(doc, resolved, blockById, engine)
    if (!loc) return false

    if (rawMarkdown !== undefined && target.line !== undefined) {
      const lineInfo = getRawLineInfo(rawMarkdown, target.line)
      if (!lineInfo) return false

      // Any `###` line that fails valid block heading syntax is unrendered as a
      // card in Split mode (even if swallowed into a preceding block's body).
      if (
        SPLIT_ANY_H3_RE.test(lineInfo.text) &&
        !SPLIT_BLOCK_HEADING_RE.test(lineInfo.text)
      ) {
        return false
      }

      if (!target.blockId) {
        const blockSpan =
          loc.pageIndex >= 0
            ? engine
              ? engine.getBlockSpan(doc, loc.pageIndex, loc.blockIndex)
              : loc.block.span
            : loc.block.span
        if (blockSpan) {
          if (
            lineInfo.start < blockSpan.start ||
            lineInfo.end > blockSpan.end
          ) {
            return false
          }
        } else {
          const blockLine =
            loc.pageIndex >= 0
              ? engine
                ? engine.getBlockLine(doc, loc.pageIndex, loc.blockIndex)
                : loc.block.line
              : loc.block.line
          if (target.line < blockLine || SPLIT_ANY_H2_RE.test(lineInfo.text)) {
            return false
          }
        }
      }
    }

    return true
  }

  return false
}

interface CachedOpenTab {
  markdown: string
  parsedDoc: ComicScriptDocument
  revisionCount?: number
}

const CollabStatusLiveRegion = React.memo(function CollabStatusLiveRegion({
  status,
  awarenessStore,
}: {
  status: SyncStatus
  awarenessStore: AwarenessPeerStore
}) {
  const peerCount = useCollabPeerCount(awarenessStore)
  return (
    <div role="status" aria-live="polite" className="sr-only">
      {status === "connected"
        ? `Co-authoring connected${peerCount > 0 ? `, ${peerCount} peer${peerCount === 1 ? "" : "s"}` : ""}`
        : status === "connecting"
          ? "Co-authoring connecting"
          : status === "synced"
            ? "Co-authoring synced"
            : "Co-authoring offline"}
    </div>
  )
})

function HavocWorkbench({
  api,
  collabEnabled,
}: {
  api: ApiClient
  collabEnabled: boolean
}) {
  const { plugins, enabledIds, isEnabled } = usePlugins()
  const [toaster] = React.useState(() => createToaster())
  const [workbenchResize] = React.useState(createResizableController)
  const [theme, setTheme] = React.useState<WorkbenchTheme>(readStoredTheme)
  const [wordWrap, setWordWrap] = React.useState(true)
  const [panelLayout, setPanelLayout] =
    React.useState<PanelLayoutState>(readPanelLayout)

  const [tree, setTree] = React.useState<VaultTreeNode[]>([])
  const [openDocPaths, setOpenDocPaths] = React.useState<string[]>([])
  const [activeDocPath, setActiveDocPath] = React.useState<string | null>(null)
  const [markdown, setMarkdown] = React.useState("")
  const [parsedDoc, setParsedDoc] =
    React.useState<ComicScriptDocument>(EMPTY_PARSED_DOC)
  const [mode, setMode] = React.useState<EditorMode>("split")
  const [dirtyPaths, setDirtyPaths] = React.useState<Set<string>>(() => new Set())
  const [externalEditConflictPaths, setExternalEditConflictPaths] =
    React.useState<ReadonlySet<string>>(() => new Set())
  const markExternalEditConflict = React.useCallback((docPath: string) => {
    setExternalEditConflictPaths((prev) => {
      if (prev.has(docPath)) return prev
      const next = new Set(prev)
      next.add(docPath)
      return next
    })
  }, [])
  const dismissExternalEditConflict = React.useCallback((docPath: string) => {
    setExternalEditConflictPaths((prev) => {
      if (!prev.has(docPath)) return prev
      const next = new Set(prev)
      next.delete(docPath)
      return next
    })
  }, [])
  const [saveErrors, setSaveErrors] = React.useState<
    Record<
      string,
      {
        docPath: string
        content: string
        message: string
        isReadOnly: boolean
        status?: number
        code?: string
      }
    >
  >({})
  const saveErrorsRef = React.useRef(saveErrors)
  saveErrorsRef.current = saveErrors
  const editVersionByPathRef = React.useRef<Map<string, number>>(new Map())
  const saveReqIdByPathRef = React.useRef<Map<string, number>>(new Map())
  const saveChainByPathRef = React.useRef<Map<string, Promise<void>>>(new Map())
  const pendingCloseDraftsRef = React.useRef<Map<string, string>>(new Map())
  const [compactionDrafts, setCompactionDrafts] = React.useState<
    Record<string, string>
  >({})
  const [revisions, setRevisions] = React.useState<RevisionSummary[]>([])
  const [revisionCount, setRevisionCount] = React.useState(0)
  const [revisionsError, setRevisionsError] = React.useState<string | null>(null)
  const [revisionsLoading, setRevisionsLoading] = React.useState(false)
  const [scmDiffOpen, setScmDiffOpen] = React.useState(false)
  const [profiles, setProfiles] = React.useState<StoredTyperProfile[]>([])
  const [activeBlockStore] = React.useState<ActiveBlockStore>(() =>
    createActiveBlockStore(null)
  )
  const [cursorStore] = React.useState<CursorStore>(() =>
    createCursorStore({ line: 1, col: 1 })
  )
  const setActiveBlockId = React.useCallback(
    (next: string | null) => {
      activeBlockStore.setActiveBlockId(next)
    },
    [activeBlockStore]
  )
  const [focusRequest, setFocusRequest] =
    React.useState<EditorFocusRequest | null>(null)
  const focusSeqRef = React.useRef(0)
  const [modeSwitchAnnouncement, setModeSwitchAnnouncement] = React.useState("")
  const lastModeSwitchTextRef = React.useRef("")
  const modeSwitchAnnounceRafRef = React.useRef<number | null>(null)
  const [userName, setUserName] = React.useState("Translator")
  const [splitPageIndex, setSplitPageIndex] = React.useState(0)
  const [splitZoom, setSplitZoom] = React.useState(100)
  const [richFormat, setRichFormat] =
    React.useState<RichFormatState>(EMPTY_RICH_FORMAT)
  const richHandleRef = React.useRef<RichEditorHandle | null>(null)
  const openFileInputRef = React.useRef<HTMLInputElement | null>(null)

  const [historyBack, setHistoryBack] = React.useState<string[]>([])
  const [historyForward, setHistoryForward] = React.useState<string[]>([])

  const [commandOpen, setCommandOpen] = React.useState(false)
  const [commandMounted, setCommandMounted] = React.useState(false)
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [settingsMounted, setSettingsMounted] = React.useState(false)
  const [snapshotOpen, setSnapshotOpen] = React.useState(false)
  const [snapshotMounted, setSnapshotMounted] = React.useState(false)
  const [newDocOpen, setNewDocOpen] = React.useState(false)
  const [newDocMounted, setNewDocMounted] = React.useState(false)
  const [newDocPath, setNewDocPath] = React.useState<string | null>(null)
  const [newDocTemplate, setNewDocTemplate] = React.useState<"script" | "note">(
    "script"
  )
  const newDocCreatedRef = React.useRef(false)
  const [deleteTarget, setDeleteTarget] = React.useState<string | null>(null)
  const [deleteMounted, setDeleteMounted] = React.useState(false)
  const [notifications, setNotifications] = React.useState<NotificationEntry[]>([])
  const [awarenessStore] = React.useState<AwarenessPeerStore>(() =>
    createAwarenessPeerStore()
  )
  const [collabStatus, setCollabStatus] = React.useState<SyncStatus>("offline")
  const [collabMounted, setCollabMounted] = React.useState(false)
  const collabRef = React.useRef<CollabBridgeHandle>(NOOP_COLLAB_HANDLE)

  const saveTimersRef = React.useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  )
  const collabVerifyRef = React.useRef<ReturnType<
    typeof createCollabPersistVerifier
  > | null>(null)
  if (!collabVerifyRef.current) {
    collabVerifyRef.current = createCollabPersistVerifier({
      getDocumentProof: api.getDocumentProof
        ? (docPath) => api.getDocumentProof!(docPath)
        : undefined,
      getDocumentContent: (docPath) =>
        api.getDocument(docPath).then((doc) => doc.content),
      isLatestContent: (docPath, expectedContent) => {
        if (docPath === activePathRef.current) {
          return latestMarkdownRef.current === expectedContent
        }
        const cached = openTabCacheRef.current.get(docPath)
        return cached ? cached.markdown === expectedContent : false
      },
      onVerified: (docPath) => {
        setDirtyPaths((prev) => {
          if (!prev.has(docPath)) return prev
          const next = new Set(prev)
          next.delete(docPath)
          return next
        })
      },
    })
  }
  const activePathRef = React.useRef<string | null>(activeDocPath)
  const pendingRestoresRef = React.useRef(new Map<string, { edited: boolean; draft?: string }>())
  const restoreVersionsRef = React.useRef(new Map<string, number>())
  const latestMarkdownRef = React.useRef(markdown)
  const documentHistoryRef = React.useRef(new DocumentHistory())
  latestMarkdownRef.current = markdown
  const parsedDocRef = React.useRef(parsedDoc)
  parsedDocRef.current = parsedDoc
  const blockByIdEntryRef = React.useRef<{
    doc: ComicScriptDocument
    map: BlockByIdMap
  }>({ doc: EMPTY_PARSED_DOC, map: getBlockByIdMap(EMPTY_PARSED_DOC) })
  const blockById = React.useMemo<BlockByIdMap>(
    () => getBlockByIdMap(parsedDoc, blockByIdEntryRef.current),
    [parsedDoc]
  )
  blockByIdEntryRef.current = { doc: parsedDoc, map: blockById }
  const prevToolbarBlockByIdRef = React.useRef<BlockFormatByIdLookup>(blockById)
  const toolbarBlockById = React.useMemo<BlockFormatByIdLookup>(() => {
    const next = reconcileBlockFormatMap(
      blockById,
      prevToolbarBlockByIdRef.current
    )
    prevToolbarBlockByIdRef.current = next
    return next
  }, [blockById])
  const userNameRef = React.useRef(userName)
  userNameRef.current = userName
  const openDocPathsRef = React.useRef(openDocPaths)
  openDocPathsRef.current = openDocPaths
  const dirtyPathsRef = React.useRef(dirtyPaths)
  dirtyPathsRef.current = dirtyPaths
  const modeRef = React.useRef(mode)
  modeRef.current = mode
  const splitPageIndexRef = React.useRef(splitPageIndex)
  splitPageIndexRef.current = splitPageIndex
  const historyBackRef = React.useRef(historyBack)
  historyBackRef.current = historyBack
  const historyForwardRef = React.useRef(historyForward)
  historyForwardRef.current = historyForward
  const treeRef = React.useRef(tree)
  treeRef.current = tree
  const panelLayoutRef = React.useRef(panelLayout)
  panelLayoutRef.current = panelLayout
  const handleNarrowTransition = React.useCallback(() => {
    const layout = panelLayoutRef.current
    const activePinned: PanelId[] = []
    if (layout.left.activeId && layout.left.pinned) {
      activePinned.push(layout.left.activeId)
    }
    if (layout.right.activeId && layout.right.pinned) {
      activePinned.push(layout.right.activeId)
    }
    for (const id of activePinned) {
      const frame = document.querySelector<HTMLElement>(
        `[data-panel-frame="${id}"]`
      )
      if (!frame?.contains(document.activeElement)) {
        suppressNextFloatingFocus(id)
      }
    }
  }, [])
  const isWide = useIsWide(900, handleNarrowTransition)
  const scmOpen =
    panelLayout.left.activeId === "scm" || panelLayout.right.activeId === "scm"
  const scmOpenRef = React.useRef(scmOpen)
  scmOpenRef.current = scmOpen
  const openTabCacheRef = React.useRef<Map<string, CachedOpenTab>>(new Map())
  const openRequestIdRef = React.useRef(0)
  const revisionsDocPathRef = React.useRef<string | null>(null)
  const revisionRequestIdRef = React.useRef(0)

  React.useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme)
    try {
      window.localStorage.setItem("havoc:theme", theme)
    } catch {
      // Storage failures must never block theming.
    }
  }, [theme])

  React.useEffect(() => {
    writePanelLayout(panelLayout)
  }, [panelLayout])

  const isActiveDocDirty =
    activeDocPath !== null && dirtyPaths.has(activeDocPath)

  React.useEffect(() => {
    if (!activeDocPath) {
      document.title = "Havoc — Proof Table"
      return
    }
    const fileName = activeDocPath.split("/").pop() || activeDocPath
    const modeLabel =
      mode === "split" ? "Split" : mode === "rich" ? "Rich" : "Code"
    document.title = `${isActiveDocDirty ? "• " : ""}${fileName} — ${modeLabel} — Havoc`
  }, [activeDocPath, isActiveDocDirty, mode])

  const notify = React.useCallback(
    (title: string, description?: string) => {
      toaster(title, description ? { description } : undefined)
      setNotifications((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          title,
          description,
          timestamp: Date.now(),
        },
        ...prev.slice(0, 24),
      ])
    },
    [toaster]
  )

  React.useEffect(() => {
    if (activeDocPath) void loadCommandPalette()
  }, [activeDocPath])

  React.useEffect(() => {
    const timers = saveTimersRef.current
    const verifier = collabVerifyRef.current
    return () => {
      toaster.dismiss()
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      verifier?.clearAll()
    }
  }, [toaster])

  const loadProfiles = React.useCallback(async () => {
    const list = await api.listTyperProfiles().catch(() => [])
    setProfiles(list)
  }, [api])

  const loadRevisions = React.useCallback(
    async (docPath: string | null) => {
      const reqId = ++revisionRequestIdRef.current
      if (!docPath) {
        revisionsDocPathRef.current = null
        setRevisions([])
        setRevisionCount(0)
        setRevisionsError(null)
        setRevisionsLoading(false)
        return
      }
      setRevisionsLoading(true)
      setRevisionsError(null)
      let list: RevisionSummary[]
      try {
        list = await api.listRevisions(docPath)
      } catch (err) {
        // On failure, do NOT cache this doc as successfully loaded (so the
        // panel can retry with a real request), do NOT overwrite a previously
        // known revisionCount with 0, and surface the load error + Retry.
        if (
          reqId !== revisionRequestIdRef.current ||
          activePathRef.current !== docPath
        ) {
          return
        }
        setRevisionsLoading(false)
        setRevisionsError(
          err instanceof Error && err.message.trim()
            ? err.message
            : `Could not load revisions. Try again.`
        )
        return
      }
      if (
        reqId !== revisionRequestIdRef.current ||
        activePathRef.current !== docPath
      ) {
        return
      }
      revisionsDocPathRef.current = docPath
      setRevisions(list)
      setRevisionCount(list.length)
      setRevisionsError(null)
      setRevisionsLoading(false)
      const cached = openTabCacheRef.current.get(docPath)
      if (cached) {
        cached.revisionCount = list.length
      }
    },
    [api]
  )

  const retryRevisions = React.useCallback(() => {
    if (!activeDocPath) return
    // Force a real new request even if the doc was previously (mis)tracked.
    void loadRevisions(activeDocPath)
  }, [activeDocPath, loadRevisions])

  const handleOpenExternalEditHistory = React.useCallback(
    (docPath: string) => {
      setPanelLayout((prev) => {
        if (prev.left.activeId === "scm" || prev.right.activeId === "scm") {
          return prev
        }
        return togglePanel(prev, "scm")
      })
      void loadRevisions(docPath)
    },
    [loadRevisions]
  )

  React.useEffect(() => {
    if (!scmOpen) {
      setScmDiffOpen(false)
      return
    }
    if (!activeDocPath) return
    if (revisionsDocPathRef.current === activeDocPath) return
    void loadRevisions(activeDocPath)
  }, [scmOpen, activeDocPath, loadRevisions])

  React.useEffect(() => {
    setScmDiffOpen(false)
    setRevisionsError(null)
    setRevisionsLoading(false)
  }, [activeDocPath])

  const syncDocumentState = React.useCallback(
    (nextMarkdown: string, nextDoc: ComicScriptDocument) => {
      latestMarkdownRef.current = nextMarkdown
      parsedDocRef.current = nextDoc
      setMarkdown(nextMarkdown)
      setParsedDoc(nextDoc)
    },
    []
  )

  const applyLoadedDocument = React.useCallback(
    (
      targetPath: string,
      content: string,
      opts?: {
        recordHistory?: boolean
        modeOverride?: EditorMode
        parsedDoc?: ComicScriptDocument
        onApplied?: (
          doc: ComicScriptDocument,
          rawMarkdown: string,
          effectiveMode: EditorMode
        ) => void
      }
    ) => {
      const prevPath = activePathRef.current
      if (opts?.recordHistory !== false && prevPath && prevPath !== targetPath) {
        setHistoryBack((prev) => [...prev.slice(-24), prevPath])
        setHistoryForward([])
      }
      const engine = cachedDocumentEngine
      const nextDoc =
        opts?.parsedDoc ??
        (engine ? engine.parseComicScript(content) : EMPTY_PARSED_DOC)
      const nextMode: EditorMode =
        opts?.modeOverride ??
        (engine?.isComicScript(nextDoc) ? "split" : "rich")
      if (collabEnabled) {
        setCollabMounted(true)
      }
      documentHistoryRef.current.clear()
      activePathRef.current = targetPath
      setActiveDocPath(targetPath)
      setOpenDocPaths((prev) =>
        prev.includes(targetPath) ? prev : [...prev, targetPath]
      )
      syncDocumentState(content, nextDoc)
      setActiveBlockId(null)
      cursorStore.set(1, 1)
      setSplitPageIndex(0)
      modeRef.current = nextMode
      setMode(nextMode)
      opts?.onApplied?.(nextDoc, content, nextMode)
    },
    [collabEnabled, cursorStore, setActiveBlockId, syncDocumentState]
  )

  const openDocument = React.useCallback(
    async (
      docPath: string,
      opts?: {
        recordHistory?: boolean
        modeOverride?: EditorMode
        onApplied?: (
          doc: ComicScriptDocument,
          rawMarkdown: string,
          effectiveMode: EditorMode
        ) => void
      }
    ) => {
      const requestId = ++openRequestIdRef.current
      const restoreVersion = restoreVersionsRef.current.get(docPath)
      const isCurrentRead = () =>
        requestId === openRequestIdRef.current &&
        restoreVersion === restoreVersionsRef.current.get(docPath) &&
        pendingRestoresRef.current.get(docPath)?.draft === undefined &&
        !pendingRestoresRef.current.get(docPath)?.edited
      const shouldLoadRevisions = scmOpenRef.current
      const pendingDraft =
        pendingRestoresRef.current.get(docPath)?.draft ??
        pendingCloseDraftsRef.current.get(docPath) ??
        saveErrorsRef.current[docPath]?.content
      if (pendingDraft !== undefined && !openTabCacheRef.current.has(docPath) && cachedDocumentEngine) {
        openTabCacheRef.current.set(docPath, {
          markdown: pendingDraft,
          parsedDoc: cachedDocumentEngine.parseComicScript(pendingDraft),
        })
        setDirtyPaths((prev) => {
          if (prev.has(docPath)) return prev
          const next = new Set(prev)
          next.add(docPath)
          return next
        })
      }
      const cached = openTabCacheRef.current.get(docPath)
      if (cached !== undefined) {
        const revReqId = ++revisionRequestIdRef.current
        if (shouldLoadRevisions) {
          revisionsDocPathRef.current = docPath
        } else if (revisionsDocPathRef.current !== docPath) {
          revisionsDocPathRef.current = null
          setRevisions([])
        }
        if (cached.revisionCount !== undefined) {
          setRevisionCount(cached.revisionCount)
        }
        applyLoadedDocument(docPath, cached.markdown, {
          ...opts,
          parsedDoc: cached.parsedDoc,
        })
        if (collabEnabled) {
          if (shouldLoadRevisions) {
            const revs = await api
              .listRevisions(docPath)
              .catch(() => [] as RevisionSummary[])
            if (
              requestId !== openRequestIdRef.current ||
              revReqId !== revisionRequestIdRef.current
            ) {
              return
            }
            revisionsDocPathRef.current = docPath
            setRevisions(revs)
            setRevisionCount(revs.length)
            const entry = openTabCacheRef.current.get(docPath)
            if (entry) entry.revisionCount = revs.length
          }
          return
        }
        const [doc, revs] = await Promise.all([
          api.getDocument(docPath).catch(() => null),
          shouldLoadRevisions
            ? api.listRevisions(docPath).catch(() => [] as RevisionSummary[])
            : Promise.resolve<RevisionSummary[] | null>(null),
        ])
        if (!isCurrentRead()) return
        if (revs !== null && revReqId === revisionRequestIdRef.current) {
          revisionsDocPathRef.current = docPath
          setRevisions(revs)
          setRevisionCount(revs.length)
        } else if (doc?.revisionCount !== undefined) {
          setRevisionCount(doc.revisionCount)
        }
        if (doc && !dirtyPathsRef.current.has(doc.path)) {
          const nextRevCount =
            revs !== null
              ? revs.length
              : (doc.revisionCount ?? cached.revisionCount)
          if (doc.content !== latestMarkdownRef.current) {
            const engine = cachedDocumentEngine ?? (await loadDocumentEngine())
            if (!isCurrentRead()) return
            const nextDoc = engine.parseComicScript(doc.content)
            openTabCacheRef.current.set(doc.path, {
              markdown: doc.content,
              parsedDoc: nextDoc,
              revisionCount: nextRevCount,
            })
            documentHistoryRef.current.clear()
            syncDocumentState(doc.content, nextDoc)
          } else {
            const entry = openTabCacheRef.current.get(doc.path)
            if (entry && nextRevCount !== undefined) {
              entry.revisionCount = nextRevCount
            }
          }
        }
        return
      }
      try {
        const revReqId = ++revisionRequestIdRef.current
        const [doc, revs, engine] = await Promise.all([
          api.getDocument(docPath),
          shouldLoadRevisions
            ? api.listRevisions(docPath).catch(() => [] as RevisionSummary[])
            : Promise.resolve<RevisionSummary[] | null>(null),
          loadDocumentEngine(),
          loadEditorToolbar(),
          opts?.modeOverride !== "rich" && opts?.modeOverride !== "markdown"
            ? preloadSplitScriptEditor()
            : Promise.resolve(null),
          collabEnabled ? loadCollabBridge() : Promise.resolve(null),
        ])
        void loadWorkbenchDialogs()
        if (!isCurrentRead()) return
        const nextDoc = engine.parseComicScript(doc.content)
        const nextRevCount =
          revs !== null ? revs.length : (doc.revisionCount ?? 0)
        openTabCacheRef.current.set(doc.path, {
          markdown: doc.content,
          parsedDoc: nextDoc,
          revisionCount: nextRevCount,
        })
        if (revs !== null && revReqId === revisionRequestIdRef.current) {
          revisionsDocPathRef.current = doc.path
          setRevisions(revs)
          setRevisionCount(revs.length)
        } else {
          revisionsDocPathRef.current = null
          setRevisions([])
          setRevisionCount(nextRevCount)
        }
        applyLoadedDocument(doc.path, doc.content, {
          ...opts,
          parsedDoc: nextDoc,
        })
      } catch (err) {
        if (requestId !== openRequestIdRef.current) return
        notify(
          "Could not open document",
          err instanceof Error ? err.message : String(err)
        )
      }
    },
    [api, applyLoadedDocument, collabEnabled, notify, syncDocumentState]
  )

  const treeRefreshId = React.useRef(0)
  const refreshTree = React.useCallback(async (refresh = false) => {
    const requestId = ++treeRefreshId.current
    const nextTree = await api.getVaultTree(refresh ? { refresh: true } : undefined)
    if (requestId === treeRefreshId.current) setTree(nextTree)
    return nextTree
  }, [api])

  const refreshVaultInBackground = React.useCallback(() => {
    void refreshTree(true).catch(() => undefined)
  }, [refreshTree])

  const createVaultDocument = React.useCallback(
    async (input: Parameters<ApiClient["createDocument"]>[0]) => {
      try {
        return await api.createDocument(input)
      } catch (err) {
        if (err instanceof HttpError && err.status === 409) {
          refreshVaultInBackground()
        }
        throw err
      }
    },
    [api, refreshVaultInBackground]
  )

  React.useEffect(() => {
    void refreshTree()
    void loadProfiles()
  }, [refreshTree, loadProfiles])

  React.useEffect(() => {
    if (!collabEnabled || collabStatus !== "synced") return
    const verifier = collabVerifyRef.current
    if (!verifier) return
    const saveTimers = saveTimersRef.current
    for (const [docPath, timer] of saveTimers.entries()) {
      clearTimeout(timer)
      saveTimers.delete(docPath)
    }
    for (const docPath of dirtyPathsRef.current) {
      const content =
        docPath === activePathRef.current
          ? latestMarkdownRef.current
          : openTabCacheRef.current.get(docPath)?.markdown
      if (content !== undefined) {
        verifier.schedule(docPath, content)
      }
    }
  }, [collabEnabled, collabStatus])

  const handleRemoteMarkdown = React.useCallback(
    (nextMd: string, docPath: string, deltaRange?: TextDeltaRange) => {
      const engine = cachedDocumentEngine
      if (!engine) return
      if (docPath !== activePathRef.current) {
        const cached = openTabCacheRef.current.get(docPath)
        if (cached && cached.markdown !== nextMd) {
          openTabCacheRef.current.set(docPath, {
            ...cached,
            markdown: nextMd,
            parsedDoc: deltaRange
              ? engine.reparseComicScriptIncremental(
                  cached.markdown,
                  cached.parsedDoc,
                  nextMd,
                  deltaRange
                )
              : engine.parseComicScript(nextMd),
          })
          if (
            dirtyPathsRef.current.has(docPath) &&
            collabEnabled &&
            collabRef.current.status === "synced"
          ) {
            collabVerifyRef.current?.schedule(docPath, nextMd)
          }
        }
        return
      }
      if (nextMd === latestMarkdownRef.current) {
        return
      }
      const nextDoc = deltaRange
        ? engine.reparseComicScriptIncremental(
            latestMarkdownRef.current,
            parsedDocRef.current,
            nextMd,
            deltaRange
          )
        : engine.parseComicScript(nextMd)
      const cached = openTabCacheRef.current.get(docPath)
      if (cached) {
        openTabCacheRef.current.set(docPath, {
          ...cached,
          markdown: nextMd,
          parsedDoc: nextDoc,
        })
      }
      documentHistoryRef.current.clear()
      syncDocumentState(nextMd, nextDoc)
      if (
        dirtyPathsRef.current.has(docPath) &&
        collabEnabled &&
        collabRef.current.status === "synced"
      ) {
        collabVerifyRef.current?.schedule(docPath, nextMd)
      }
    },
    [collabEnabled, syncDocumentState]
  )

  const clearCollabVerify = React.useCallback((docPath: string) => {
    collabVerifyRef.current?.clear(docPath)
  }, [])

  const scheduleCollabPersistVerify = React.useCallback(
    (docPath: string, expectedContent: string) => {
      collabVerifyRef.current?.schedule(docPath, expectedContent)
    },
    []
  )

  const clearSaveError = React.useCallback((docPath: string) => {
    setSaveErrors((prev) => {
      if (!prev[docPath]) return prev
      const next = { ...prev }
      delete next[docPath]
      return next
    })
  }, [])

  const handleCompactionReset = React.useCallback(
    (docPath: string, unsentLocalMarkdown: string | null) => {
      const pendingSave = saveTimersRef.current.get(docPath)
      if (pendingSave) {
        clearTimeout(pendingSave)
        saveTimersRef.current.delete(docPath)
      }
      saveReqIdByPathRef.current.set(
        docPath,
        (saveReqIdByPathRef.current.get(docPath) ?? 0) + 1
      )
      editVersionByPathRef.current.set(
        docPath,
        (editVersionByPathRef.current.get(docPath) ?? 0) + 1
      )
      pendingCloseDraftsRef.current.delete(docPath)
      clearSaveError(docPath)
      if (unsentLocalMarkdown !== null) {
        setCompactionDrafts((prev) => ({
          ...prev,
          [docPath]: unsentLocalMarkdown,
        }))
        notify(
          "Document compacted",
          "Your unsent local edits were preserved in a recovery draft."
        )
      }
    },
    [clearSaveError, notify]
  )

  const persistDocumentNow = React.useCallback(
    (docPath: string, nextContent: string) => {
      const editVersion = editVersionByPathRef.current.get(docPath) ?? 0
      const reqId = (saveReqIdByPathRef.current.get(docPath) ?? 0) + 1
      saveReqIdByPathRef.current.set(docPath, reqId)
      const isFresh = () =>
        (saveReqIdByPathRef.current.get(docPath) ?? 0) === reqId &&
        (editVersionByPathRef.current.get(docPath) ?? 0) === editVersion
      const prevChain = saveChainByPathRef.current.get(docPath) ?? Promise.resolve()
      const nextChain = prevChain
        .catch(() => {})
        .then(() => {
          if (!isFresh()) return
          return api
            .saveDocument(docPath, {
              content: nextContent,
              author: userNameRef.current,
            })
            .then((saved) => {
              if (saved.externalEditPreserved) {
                markExternalEditConflict(docPath)
              }
              // Only update cache/dirty/error if no newer local edit or save landed (active or inactive tab).
              if (!isFresh()) return
              pendingCloseDraftsRef.current.delete(docPath)
              const cached = openTabCacheRef.current.get(docPath)
              if (cached) {
                openTabCacheRef.current.set(docPath, {
                  ...cached,
                  markdown: nextContent,
                  revisionCount: saved.revisionCount ?? cached.revisionCount,
                })
              }
              clearSaveError(docPath)
              setDirtyPaths((prev) => {
                if (!prev.has(docPath)) return prev
                const next = new Set(prev)
                next.delete(docPath)
                return next
              })
            })
            .catch((err: unknown) => {
              // Ignore stale failure if a newer edit or save landed (active or inactive tab).
              if (!isFresh()) return
              const status =
                err && typeof err === "object" && "status" in err
                  ? Number((err as { status?: unknown }).status)
                  : undefined
              const code =
                err && typeof err === "object" && "code" in err
                  ? String((err as { code?: unknown }).code)
                  : undefined
              const rawMessage =
                err instanceof Error ? err.message : String(err ?? "Save failed")
              const isReadOnly =
                status === 403 ||
                /EPERM|EACCES|read-?only|permission denied/i.test(
                  `${code ?? ""} ${rawMessage}`
                )
              const message = isReadOnly
                ? "Could not save: file is read-only or permission was denied (403)."
                : `Save failed: ${rawMessage}`
              setSaveErrors((prev) => ({
                ...prev,
                [docPath]: {
                  docPath,
                  content: nextContent,
                  message,
                  isReadOnly,
                  status,
                  code,
                },
              }))
              setDirtyPaths((prev) => {
                if (prev.has(docPath)) return prev
                const next = new Set(prev)
                next.add(docPath)
                return next
              })
              notify("Save failed", message)
            })
        })
      saveChainByPathRef.current.set(docPath, nextChain)
    },
    [api, clearSaveError, markExternalEditConflict, notify]
  )

  const retryFailedSave = React.useCallback(
    (docPath: string) => {
      if (pendingRestoresRef.current.has(docPath)) return
      const failed = saveErrorsRef.current[docPath]
      if (!failed) return
      const contentToSave =
        docPath === activePathRef.current
          ? latestMarkdownRef.current
          : openTabCacheRef.current.get(docPath)?.markdown ??
            pendingCloseDraftsRef.current.get(docPath) ??
            failed.content
      persistDocumentNow(docPath, contentToSave)
    },
    [persistDocumentNow]
  )

  React.useEffect(() => {
    const handleOnline = () => {
      const failedPaths = Object.keys(saveErrorsRef.current)
      for (const docPath of failedPaths) {
        if (
          dirtyPathsRef.current.has(docPath) &&
          !pendingRestoresRef.current.has(docPath)
        ) {
          retryFailedSave(docPath)
        }
      }
    }
    window.addEventListener("online", handleOnline)
    return () => window.removeEventListener("online", handleOnline)
  }, [retryFailedSave])

  const schedulePersist = React.useCallback(
    (docPath: string, nextContent: string) => {
      const timers = saveTimersRef.current
      const pending = timers.get(docPath)
      if (pending) clearTimeout(pending)
      timers.set(
        docPath,
        setTimeout(() => {
          timers.delete(docPath)
          persistDocumentNow(docPath, nextContent)
        }, 400)
      )
    },
    [persistDocumentNow]
  )

  const handleMarkdownChange = React.useCallback(
    (nextMarkdown: string, meta?: MarkdownChangeMeta) => {
      // A change that leaves the document byte-identical (e.g. a mode switch
      // re-serializing unchanged content) must not touch disk or dirty state.
      if (nextMarkdown === latestMarkdownRef.current) return
      if (modeRef.current === "rich") {
        // Lexical owns undo/redo while Rich is active. Drop the document-level
        // history so a later Split/Code Undo cannot resurrect text Rich undid.
        documentHistoryRef.current.clear()
      } else if (!meta?.skipHistory) {
        documentHistoryRef.current.record(
          latestMarkdownRef.current,
          nextMarkdown,
          { patch: meta?.patch }
        )
      }
      const engine = cachedDocumentEngine
      const nextDoc =
        meta?.parsedDoc ??
        (engine
          ? meta?.patch
            ? engine.reparseComicScriptIncremental(
                latestMarkdownRef.current,
                parsedDocRef.current,
                nextMarkdown,
                {
                  start: meta.patch.index,
                  oldEnd: meta.patch.index + meta.patch.remove,
                  newEnd: meta.patch.index + meta.patch.insert.length,
                }
              )
            : engine.parseComicScript(nextMarkdown)
          : parsedDocRef.current)
      syncDocumentState(nextMarkdown, nextDoc)
      const currentPath = activePathRef.current
      if (!currentPath) return
      pendingCloseDraftsRef.current.delete(currentPath)
      editVersionByPathRef.current.set(
        currentPath,
        (editVersionByPathRef.current.get(currentPath) ?? 0) + 1
      )
      const prevCached = openTabCacheRef.current.get(currentPath)
      openTabCacheRef.current.set(currentPath, {
        markdown: nextMarkdown,
        parsedDoc: nextDoc,
        revisionCount: prevCached?.revisionCount,
      })
      setDirtyPaths((prev) => {
        if (prev.has(currentPath)) return prev
        const next = new Set(prev)
        next.add(currentPath)
        return next
      })
      const pendingRestore = pendingRestoresRef.current.get(currentPath)
      if (pendingRestore) {
        pendingRestore.edited = true
        pendingRestore.draft = undefined
        if (!collabEnabled) {
          pendingRestore.draft = nextMarkdown
          clearCollabVerify(currentPath)
          return
        }
      }
      if (meta?.patch) {
        collabRef.current.applyTextPatch(meta.patch, "local-ui", nextMarkdown)
      } else {
        collabRef.current.setRemoteMarkdown(nextMarkdown, "local-ui")
      }
      if (!collabEnabled || collabRef.current.status !== "synced") {
        clearCollabVerify(currentPath)
        schedulePersist(currentPath, nextMarkdown)
      } else {
        const pendingSave = saveTimersRef.current.get(currentPath)
        if (pendingSave) {
          clearTimeout(pendingSave)
          saveTimersRef.current.delete(currentPath)
        }
        scheduleCollabPersistVerify(currentPath, nextMarkdown)
      }
    },
    [
      clearCollabVerify,
      collabEnabled,
      scheduleCollabPersistVerify,
      schedulePersist,
      syncDocumentState,
    ]
  )

  const handlePlainMarkdownChange = React.useCallback(
    (nextMarkdown: string) => {
      handleMarkdownChange(nextMarkdown)
    },
    [handleMarkdownChange]
  )

  // Wait until the active editor's focusable target (textarea / contenteditable
  // / code editor) for the given document is mounted in the DOM, so a dialog
  // close can hand focus into it synchronously with zero BODY gap.
  const waitForEditorFocusTarget = React.useCallback(
    (docPath: string) =>
      new Promise<HTMLElement | null>((resolve) => {
        const deadline = Date.now() + 5000
        let rafId = 0
        let timeoutId: ReturnType<typeof setTimeout> | null = null
        let done = false
        const main = () => document.getElementById("main-editor")
        const finish = (target: HTMLElement | null) => {
          if (done) return
          done = true
          if (rafId && typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(rafId)
          }
          if (timeoutId) clearTimeout(timeoutId)
          resolve(target)
        }
        const check = () => {
          const el = main()
          if (el && activePathRef.current === docPath) {
            const target = findEditableEditorTarget(el)
            if (target && target.isConnected) {
              finish(target)
              return
            }
            if (Date.now() > deadline && el.isConnected) {
              finish(el)
              return
            }
          }
          if (Date.now() > deadline) {
            finish(el ?? null)
            return
          }
          if (typeof requestAnimationFrame === "function") {
            rafId = requestAnimationFrame(check)
          } else {
            timeoutId = setTimeout(check, 16)
          }
        }
        check()
        // Ensure the wait can never hang the dialog open or leak a timer if the
        // component unmounts or the tab suspends before the target resolves.
        return () => finish(main() ?? null)
      }),
    []
  )

  const handleCreateDoc = React.useCallback(
    async (path: string, template: "script" | "note") => {
      setNewDocPath(path)
      const cleanName = path.replace(/^.*\//, "").replace(/\.md$/i, "") || "ch01"
      const content =
        template === "script"
          ? `---\nchapter: ${cleanName}\nsrc: ja\ntgt: vi\nstatus: draft\ntags:\n  - comic-tl\n---\n\n## Page 01\n\n### p01_001 \`bubble\`\n> \n\n`
          : `# ${cleanName}\n\n`
      const [created, engine] = await Promise.all([
        createVaultDocument({
          path,
          content,
          author: userNameRef.current,
          snapshotMessage: "Created document",
        }),
        loadDocumentEngine(),
        loadEditorToolbar(),
        template === "script" ? preloadSplitScriptEditor() : Promise.resolve(null),
        collabEnabled ? loadCollabBridge() : Promise.resolve(null),
      ])
      void loadWorkbenchDialogs()
      openRequestIdRef.current++
      const revReqId = ++revisionRequestIdRef.current
      const parsed = engine.parseComicScript(created.content)
      const initialRevCount = created.revisionCount ?? 1
      openTabCacheRef.current.set(created.path, {
        markdown: created.content,
        parsedDoc: parsed,
        revisionCount: initialRevCount,
      })
      const shouldLoadRevisions = scmOpenRef.current
      if (shouldLoadRevisions) {
        revisionsDocPathRef.current = created.path
      } else {
        revisionsDocPathRef.current = null
        setRevisions([])
      }
      setRevisionCount(initialRevCount)
      applyLoadedDocument(created.path, created.content, { parsedDoc: parsed })
      const [, revs] = await Promise.all([
        refreshTree(),
        shouldLoadRevisions
          ? api.listRevisions(created.path).catch(() => [] as RevisionSummary[])
          : Promise.resolve<RevisionSummary[] | null>(null),
      ])
      if (
        revs !== null &&
        revReqId === revisionRequestIdRef.current &&
        activePathRef.current === created.path
      ) {
        revisionsDocPathRef.current = created.path
        setRevisions(revs)
        setRevisionCount(revs.length)
        const entry = openTabCacheRef.current.get(created.path)
        if (entry) entry.revisionCount = revs.length
      }
      notify("Created document", created.path)
      // Ensure the new document's editor view is actually mounted and its
      // focusable target exists in the DOM before the dialog is allowed to
      // close. This removes the BODY focus gap: when the dialog detaches, the
      // already-mounted editor target can take focus synchronously. The close
      // then transfers focus into it (finalFocus="none" suppresses the SDK
      // restoring focus to the File menu trigger for this successful create).
      const focusTarget = await waitForEditorFocusTarget(created.path)
      newDocCreatedRef.current = true
    },
    [api, applyLoadedDocument, collabEnabled, createVaultDocument, notify, refreshTree]
  )

  const handleCloseDoc = React.useCallback(
    (docPath: string) => {
      const hadPendingTimer = saveTimersRef.current.has(docPath)
      const pendingSave = saveTimersRef.current.get(docPath)
      if (pendingSave) {
        clearTimeout(pendingSave)
        saveTimersRef.current.delete(docPath)
      }
      const isDirty = dirtyPathsRef.current.has(docPath)
      const pendingMarkdown =
        docPath === activePathRef.current
          ? latestMarkdownRef.current
          : openTabCacheRef.current.get(docPath)?.markdown
      if (
        pendingMarkdown !== undefined &&
        (hadPendingTimer ||
          (isDirty &&
            (!collabEnabled ||
              docPath !== activePathRef.current ||
              collabRef.current.status !== "synced")))
      ) {
        pendingCloseDraftsRef.current.set(docPath, pendingMarkdown)
        persistDocumentNow(docPath, pendingMarkdown)
      } else {
        saveReqIdByPathRef.current.set(
          docPath,
          (saveReqIdByPathRef.current.get(docPath) ?? 0) + 1
        )
        clearSaveError(docPath)
      }
      clearCollabVerify(docPath)
      dismissExternalEditConflict(docPath)
      setDirtyPaths((prev) => {
        if (!prev.has(docPath)) return prev
        const next = new Set(prev)
        next.delete(docPath)
        return next
      })
      openTabCacheRef.current.delete(docPath)
      collabRef.current.evictDoc(docPath)
      const currentOpen = openDocPathsRef.current
      const idx = currentOpen.indexOf(docPath)
      const nextDocs = currentOpen.filter((item) => item !== docPath)
      setOpenDocPaths(nextDocs)
      if (activePathRef.current === docPath) {
        const fallback = nextDocs[idx] ?? nextDocs[idx - 1] ?? null
        if (fallback) {
          void openDocument(fallback, { recordHistory: false })
        } else {
          openRequestIdRef.current++
          revisionRequestIdRef.current++
          revisionsDocPathRef.current = null
          activePathRef.current = null
          setActiveDocPath(null)
          syncDocumentState("", EMPTY_PARSED_DOC)
          setActiveBlockId(null)
          cursorStore.set(1, 1)
          setRevisions([])
          setRevisionCount(0)
          // Keep keyboard focus deterministic instead of dropping to <body>.
          document.getElementById("main-editor")?.focus()
        }
      }
    },
    [
      clearCollabVerify,
      clearSaveError,
      collabEnabled,
      cursorStore,
      dismissExternalEditConflict,
      openDocument,
      persistDocumentNow,
      setActiveBlockId,
      syncDocumentState,
    ]
  )

  const announceModeSwitch = React.useCallback((message: string) => {
    if (
      modeSwitchAnnounceRafRef.current !== null &&
      typeof cancelAnimationFrame === "function"
    ) {
      cancelAnimationFrame(modeSwitchAnnounceRafRef.current)
      modeSwitchAnnounceRafRef.current = null
    }
    if (lastModeSwitchTextRef.current === message) {
      lastModeSwitchTextRef.current = ""
      setModeSwitchAnnouncement("")
      if (typeof requestAnimationFrame === "function") {
        modeSwitchAnnounceRafRef.current = requestAnimationFrame(() => {
          modeSwitchAnnounceRafRef.current = null
          lastModeSwitchTextRef.current = message
          setModeSwitchAnnouncement(message)
        })
      } else {
        lastModeSwitchTextRef.current = message
        setModeSwitchAnnouncement(message)
      }
      return
    }
    lastModeSwitchTextRef.current = message
    setModeSwitchAnnouncement(message)
  }, [])

  React.useEffect(() => {
    if (mode !== "markdown" && lastModeSwitchTextRef.current !== "") {
      if (
        modeSwitchAnnounceRafRef.current !== null &&
        typeof cancelAnimationFrame === "function"
      ) {
        cancelAnimationFrame(modeSwitchAnnounceRafRef.current)
        modeSwitchAnnounceRafRef.current = null
      }
      lastModeSwitchTextRef.current = ""
      setModeSwitchAnnouncement("")
    }
  }, [mode])

  React.useEffect(
    () => () => {
      if (
        modeSwitchAnnounceRafRef.current !== null &&
        typeof cancelAnimationFrame === "function"
      ) {
        cancelAnimationFrame(modeSwitchAnnounceRafRef.current)
        modeSwitchAnnounceRafRef.current = null
      }
    },
    []
  )

  const requestEditorFocus = React.useCallback(
    (partial: Omit<EditorFocusRequest, "seq">) => {
      setFocusRequest({ ...partial, seq: ++focusSeqRef.current })
    },
    []
  )

  const applyJumpToDoc = React.useCallback(
    (
      doc: ComicScriptDocument,
      target: {
        blockId?: string
        line?: number
        message?: string
        modeOverride?: EditorMode
      },
      effectiveMode: EditorMode = modeRef.current,
      rawMarkdown: string = latestMarkdownRef.current
    ) => {
      const lookup =
        blockByIdEntryRef.current.doc === doc
          ? blockByIdEntryRef.current.map
          : undefined
      const resolved = resolveJumpTarget(
        doc,
        target,
        lookup,
        cachedDocumentEngine
      )
      const switchedToCode =
        !target.modeOverride &&
        effectiveMode === "split" &&
        !canRenderJumpTargetInSplit(
          doc,
          resolved,
          target,
          rawMarkdown,
          lookup,
          cachedDocumentEngine
        )
      if (switchedToCode) {
        const targetLine = resolved.line ?? target.line ?? 1
        cursorStore.set(targetLine, 1)
        modeRef.current = "markdown"
        setMode("markdown")
        announceModeSwitch(`Switched to Code mode at line ${targetLine}`)
        requestEditorFocus({ line: targetLine })
        return
      }
      if (resolved.line) {
        cursorStore.set(resolved.line, 1)
      }
      if (resolved.blockId) {
        setActiveBlockId(resolved.blockId)
      }
      if (resolved.pageIndex !== undefined && resolved.pageIndex !== null) {
        setSplitPageIndex(resolved.pageIndex)
      }
      if (target.modeOverride) {
        modeRef.current = target.modeOverride
        setMode(target.modeOverride)
      }
      requestEditorFocus(resolved)
    },
    [announceModeSwitch, cursorStore, requestEditorFocus, setActiveBlockId]
  )

  const handleSelectDocWithLine = React.useCallback(
    (path: string, line?: number) => {
      if (line === undefined) {
        if (path) void openDocument(path)
        return
      }
      if (!path || path === activePathRef.current) {
        applyJumpToDoc(parsedDocRef.current, { line })
        return
      }
      void openDocument(path, {
        onApplied: (loadedDoc, loadedMarkdown, loadedMode) => {
          applyJumpToDoc(loadedDoc, { line }, loadedMode, loadedMarkdown)
        },
      })
    },
    [applyJumpToDoc, openDocument]
  )

  const handleJumpToIssue = React.useCallback(
    (issue: ValidationIssue) => {
      const jumpPayload = {
        blockId: issue.blockId,
        line: issue.line,
        message: issue.message,
      }
      if (issue.filePath && issue.filePath !== activePathRef.current) {
        void openDocument(issue.filePath, {
          onApplied: (loadedDoc, loadedMarkdown, loadedMode) => {
            applyJumpToDoc(loadedDoc, jumpPayload, loadedMode, loadedMarkdown)
          },
        })
        return
      }
      applyJumpToDoc(parsedDocRef.current, jumpPayload)
    },
    [applyJumpToDoc, openDocument]
  )

  const handleDeleteDoc = React.useCallback(
    async (docPath: string) => {
      const pendingSave = saveTimersRef.current.get(docPath)
      if (pendingSave) {
        clearTimeout(pendingSave)
        saveTimersRef.current.delete(docPath)
      }
      saveReqIdByPathRef.current.set(
        docPath,
        (saveReqIdByPathRef.current.get(docPath) ?? 0) + 1
      )
      editVersionByPathRef.current.set(
        docPath,
        (editVersionByPathRef.current.get(docPath) ?? 0) + 1
      )
      const prevChain = saveChainByPathRef.current.get(docPath)
      const deleteOp = prevChain
        ? prevChain.catch(() => {}).then(() => api.deleteDocument(docPath))
        : api.deleteDocument(docPath)
      saveChainByPathRef.current.set(
        docPath,
        deleteOp.then(
          () => {},
          () => {}
        )
      )
      await deleteOp
      pendingCloseDraftsRef.current.delete(docPath)
      clearSaveError(docPath)
      setCompactionDrafts((prev) => {
        if (prev[docPath] === undefined) return prev
        const next = { ...prev }
        delete next[docPath]
        return next
      })
      clearCollabVerify(docPath)
      dismissExternalEditConflict(docPath)
      setDirtyPaths((prev) => {
        if (!prev.has(docPath)) return prev
        const next = new Set(prev)
        next.delete(docPath)
        return next
      })
      openTabCacheRef.current.delete(docPath)
      collabRef.current.evictDoc(docPath)
      const nextDocs = openDocPathsRef.current.filter((item) => item !== docPath)
      setOpenDocPaths(nextDocs)
      if (activePathRef.current === docPath && nextDocs[0]) {
        await Promise.all([
          refreshTree(),
          openDocument(nextDocs[0], { recordHistory: false }),
        ])
      } else {
        const nextTree = await refreshTree()
        if (activePathRef.current === docPath) {
          const next = findFirstDocPath(nextTree)
          if (next) {
            await openDocument(next, { recordHistory: false })
          } else {
            openRequestIdRef.current++
            revisionRequestIdRef.current++
            revisionsDocPathRef.current = null
            activePathRef.current = null
            setActiveDocPath(null)
            setActiveBlockId(null)
            cursorStore.set(1, 1)
            syncDocumentState("", EMPTY_PARSED_DOC)
            setRevisions([])
            setRevisionCount(0)
            document.getElementById("main-editor")?.focus()
          }
        }
      }
      notify("Deleted document", docPath)
    },
    [
      api,
      cursorStore,
      notify,
      openDocument,
      refreshTree,
      setActiveBlockId,
      syncDocumentState,
    ]
  )

  const handleCommitSnapshot = React.useCallback(
    async (message: string) => {
      const currentPath = activePathRef.current
      if (!currentPath) throw new Error("Open a document before saving a snapshot.")
      const pendingSave = saveTimersRef.current.get(currentPath)
      if (pendingSave) {
        clearTimeout(pendingSave)
        saveTimersRef.current.delete(currentPath)
      }
      saveReqIdByPathRef.current.set(
        currentPath,
        (saveReqIdByPathRef.current.get(currentPath) ?? 0) + 1
      )
      const content = latestMarkdownRef.current
      const prevChain = saveChainByPathRef.current.get(currentPath)
      const saveOp = prevChain
        ? prevChain.catch(() => {}).then(() =>
            api.saveDocument(currentPath, {
              content,
              author: userNameRef.current,
              snapshotMessage: message,
            })
          )
        : api.saveDocument(currentPath, {
            content,
            author: userNameRef.current,
            snapshotMessage: message,
          })
      saveChainByPathRef.current.set(
        currentPath,
        saveOp.then(
          () => {},
          () => {}
        )
      )
      const saved = await saveOp
      if (saved.externalEditPreserved) {
        markExternalEditConflict(currentPath)
      }
      refreshVaultInBackground()
      const prevCached = openTabCacheRef.current.get(currentPath)
      const nextRevCount =
        saved.revisionCount ?? (prevCached?.revisionCount ?? 0) + 1
      const currentContent =
        currentPath === activePathRef.current
          ? latestMarkdownRef.current
          : prevCached?.markdown
      if (currentContent === content) {
        openTabCacheRef.current.set(currentPath, {
          markdown: content,
          parsedDoc: parsedDocRef.current,
          revisionCount: nextRevCount,
        })
        clearCollabVerify(currentPath)
        clearSaveError(currentPath)
        pendingCloseDraftsRef.current.delete(currentPath)
        setDirtyPaths((prev) => {
          if (!prev.has(currentPath)) return prev
          const next = new Set(prev)
          next.delete(currentPath)
          return next
        })
      } else if (prevCached) {
        openTabCacheRef.current.set(currentPath, {
          ...prevCached,
          revisionCount: nextRevCount,
        })
      }
      if (scmOpenRef.current) {
        const createdRevision = saved.revision
        if (
          createdRevision &&
          revisionsDocPathRef.current === currentPath &&
          activePathRef.current === currentPath
        ) {
          revisionRequestIdRef.current++
          setRevisions((prev) =>
            [
              createdRevision,
              ...prev.filter((r) => r.id !== createdRevision.id),
            ].slice(0, 50)
          )
          setRevisionCount(nextRevCount)
        } else {
          await loadRevisions(currentPath)
        }
      } else {
        revisionsDocPathRef.current = null
        setRevisions([])
        setRevisionCount(nextRevCount)
      }
      notify("Saved snapshot", message)
    },
    [api, loadRevisions, notify, refreshVaultInBackground]
  )

  const handleRestoreRevision = React.useCallback(
    async (revisionId: number) => {
      const currentPath = activePathRef.current
      if (!currentPath || pendingRestoresRef.current.has(currentPath)) return
      const pendingRestore: { edited: boolean; draft?: string } = { edited: false }
      pendingRestoresRef.current.set(currentPath, pendingRestore)
      const pendingSaveBefore = saveTimersRef.current.get(currentPath)
      if (pendingSaveBefore) {
        clearTimeout(pendingSaveBefore)
        saveTimersRef.current.delete(currentPath)
      }
      saveReqIdByPathRef.current.set(
        currentPath,
        (saveReqIdByPathRef.current.get(currentPath) ?? 0) + 1
      )
      const prevSaveChain = saveChainByPathRef.current.get(currentPath)
      if (prevSaveChain) {
        await prevSaveChain.catch(() => {})
      }
      let restored: Awaited<ReturnType<typeof api.restoreRevision>>
      let engine: Awaited<ReturnType<typeof loadDocumentEngine>>
      try {
        ;[restored, engine] = await Promise.all([
          api.restoreRevision(revisionId, currentPath, userNameRef.current),
          loadDocumentEngine(),
        ])
      } catch (err) {
        const message =
          err instanceof Error ? err.message : String(err ?? "Restore failed")
        notify("Restore failed", message)
        throw err
      } finally {
        pendingRestoresRef.current.delete(currentPath)
        if (pendingRestore.draft !== undefined && !collabEnabled) {
          schedulePersist(currentPath, pendingRestore.draft)
        }
      }
      if (restored.externalEditPreserved) {
        markExternalEditConflict(currentPath)
      }
      restoreVersionsRef.current.set(
        currentPath,
        (restoreVersionsRef.current.get(currentPath) ?? 0) + 1
      )
      const restoredDoc = engine.parseComicScript(restored.content)
      const prevCached = openTabCacheRef.current.get(currentPath)
      const nextRevCount =
        restored.revisionCount ?? (prevCached?.revisionCount ?? 0) + 1
      if (pendingRestore.edited) {
        if (prevCached) prevCached.revisionCount = nextRevCount
        if (activePathRef.current === currentPath && scmOpenRef.current) {
          await loadRevisions(currentPath)
        } else if (activePathRef.current === currentPath) {
          setRevisionCount(nextRevCount)
        }
        notify("Restored revision", "Your newer edits were kept.")
        return
      }
      openTabCacheRef.current.set(currentPath, {
        markdown: restored.content,
        parsedDoc: restoredDoc,
        revisionCount: nextRevCount,
      })
      const pendingSave = saveTimersRef.current.get(currentPath)
      if (pendingSave) {
        clearTimeout(pendingSave)
        saveTimersRef.current.delete(currentPath)
      }
      clearCollabVerify(currentPath)
      clearSaveError(currentPath)
      pendingCloseDraftsRef.current.delete(currentPath)
      setDirtyPaths((prev) => {
        if (!prev.has(currentPath)) return prev
        const next = new Set(prev)
        next.delete(currentPath)
        return next
      })
      const isActive = activePathRef.current === currentPath
      if (isActive) {
        documentHistoryRef.current.clear()
        syncDocumentState(restored.content, restoredDoc)
      }
      collabRef.current.evictDoc(currentPath, { reconnect: true })
      if (isActive && scmOpenRef.current) {
        const createdRevision = restored.revision
        if (
          createdRevision &&
          revisionsDocPathRef.current === currentPath
        ) {
          revisionRequestIdRef.current++
          setRevisions((prev) =>
            [
              createdRevision,
              ...prev.filter((r) => r.id !== createdRevision.id),
            ].slice(0, 50)
          )
          setRevisionCount(nextRevCount)
        } else {
          await loadRevisions(currentPath)
        }
      } else if (isActive) {
        revisionsDocPathRef.current = null
        setRevisions([])
        setRevisionCount(nextRevCount)
      }
      notify("Restored revision", `#${revisionId}`)
    },
    [api, loadRevisions, notify, schedulePersist, syncDocumentState]
  )

  const handleGoBack = React.useCallback(() => {
    const back = historyBackRef.current
    const prev = back[back.length - 1]
    if (!prev) return
    setHistoryBack((list) => list.slice(0, -1))
    const currentPath = activePathRef.current
    if (currentPath) setHistoryForward((list) => [currentPath, ...list])
    void openDocument(prev, { recordHistory: false })
  }, [openDocument])

  const handleGoForward = React.useCallback(() => {
    const forward = historyForwardRef.current
    const next = forward[0]
    if (!next) return
    setHistoryForward((list) => list.slice(1))
    const currentPath = activePathRef.current
    if (currentPath) setHistoryBack((list) => [...list, currentPath])
    void openDocument(next, { recordHistory: false })
  }, [openDocument])

  const requestNewDoc = React.useCallback((template: "script" | "note") => {
    // Fresh open: clear any prior successful-create suppression so Cancel /
    // Escape restores focus to the File trigger, not BODY.
    newDocCreatedRef.current = false
    setNewDocMounted(true)
    setNewDocTemplate(template)
    setNewDocPath(template === "script" ? null : "notes/untitled.md")
    setNewDocOpen(true)
    if (template === "script") refreshVaultInBackground()
  }, [refreshVaultInBackground])

  const openSnapshotDialog = React.useCallback(() => {
    setSnapshotMounted(true)
    setSnapshotOpen(true)
  }, [])

  const requestDeleteDoc = React.useCallback((path: string) => {
    setDeleteMounted(true)
    setDeleteTarget(path)
  }, [])

  const openCommandPalette = React.useCallback(() => {
    setCommandMounted(true)
    setCommandOpen(true)
    refreshVaultInBackground()
  }, [refreshVaultInBackground])
  const openSettings = React.useCallback(() => {
    setSettingsMounted(true)
    setSettingsOpen(true)
  }, [])

  const togglePanelWithFocus = React.useCallback((id: PanelId) => {
    const current = panelLayoutRef.current
    const isCurrentlyOpen =
      current.left.activeId === id || current.right.activeId === id
    const frame = isCurrentlyOpen
      ? document.querySelector<HTMLElement>(`[data-panel-frame="${id}"]`)
      : null
    const hadFocusInsideFrame =
      frame !== null && frame.contains(document.activeElement)
    const opener = hadFocusInsideFrame ? getPanelOpener(id) : null

    if (isCurrentlyOpen) {
      clearPendingPanelFocusHandoff(id)
    }

    setPanelLayout((prev) => togglePanel(prev, id))

    if (hadFocusInsideFrame) {
      restoreFocusAfterClose(id, opener)
    }
  }, [])

  useShortcut(
    "mod+alt+n",
    () => requestNewDoc("script"),
    { description: "New Comic Script" }
  )
  useShortcut("mod+p", openCommandPalette, {
    allowInInput: true,
    description: "Quick Open / Command Palette",
  })
  useShortcut("mod+shift+p", openCommandPalette, {
    allowInInput: true,
    description: "Show All Commands",
  })
  useShortcut(
    "mod+b",
    () => togglePanelWithFocus("explorer"),
    { allowInInput: true, description: "Toggle Explorer Panel" }
  )
  useShortcut(
    "mod+j",
    () => togglePanelWithFocus("validator"),
    { allowInInput: true, description: "Toggle Proof Validator Panel" }
  )
  useShortcut("mod+s", () => activeDocPath && openSnapshotDialog(), {
    allowInInput: true,
    description: "Save Revision Snapshot",
  })
  useShortcut("mod+,", openSettings, {
    allowInInput: true,
    description: "Open Settings",
  })

  const activeProfile = React.useMemo(
    () => profiles.find((p) => p.active) ?? profiles[0] ?? null,
    [profiles]
  )
  const activeProfileRef = React.useRef(activeProfile)
  activeProfileRef.current = activeProfile

  const deferredMarkdown = React.useDeferredValue(markdown)
  const deferredParsedDoc = React.useDeferredValue(parsedDoc)

  const scriptStatus = String(parsedDoc.frontmatter.status ?? "draft")

  const handleSetStatus = React.useCallback(
    (status: string) => {
      const engine = cachedDocumentEngine
      if (!engine) return
      const doc = parsedDocRef.current
      if (doc.frontmatterError) {
        notify(
          "Cannot change status",
          "YAML frontmatter is invalid or unclosed. Fix the frontmatter in Code view first."
        )
        return
      }
      handleMarkdownChange(
        engine.serializeComicScript({
          ...doc,
          frontmatter: { ...doc.frontmatter, status },
        })
      )
    },
    [handleMarkdownChange, notify]
  )

  const validationCacheRef = React.useRef<CachedValidationEntry | null>(null)
  const issues = React.useMemo(() => {
    const engine = cachedDocumentEngine
    if (!engine || !activeDocPath || !engine.isComicScript(deferredParsedDoc)) {
      validationCacheRef.current = null
      return [] as ValidationIssue[]
    }
    const revision = deferredParsedDoc.structuralRevision
    const cached = validationCacheRef.current
    if (
      revision !== undefined &&
      cached &&
      cached.docPath === activeDocPath &&
      cached.structuralRevision === revision
    ) {
      const nextIssues = engine.shiftValidationIssuesIncremental(
        cached.doc,
        deferredParsedDoc,
        cached.issues
      )
      if (nextIssues !== null) {
        validationCacheRef.current = {
          docPath: activeDocPath,
          doc: deferredParsedDoc,
          structuralRevision: revision,
          issues: nextIssues,
        }
        return nextIssues
      }
    }

    const nextIssues = engine.validateComicScript(
      deferredParsedDoc,
      activeDocPath
    )
    if (revision !== undefined) {
      validationCacheRef.current = {
        docPath: activeDocPath,
        doc: deferredParsedDoc,
        structuralRevision: revision,
        issues: nextIssues,
      }
    } else {
      validationCacheRef.current = null
    }
    return nextIssues
  }, [activeDocPath, deferredParsedDoc])

  const outlineActive =
    panelLayout.left.activeId === "outline" ||
    panelLayout.right.activeId === "outline"
  const outline = React.useMemo(() => {
    const engine = cachedDocumentEngine
    if (!engine || !activeDocPath || !outlineActive) return [] as OutlineSymbol[]
    return engine.extractComicScriptOutline(deferredParsedDoc)
  }, [activeDocPath, deferredParsedDoc, outlineActive])

  const updateActiveBlock = React.useCallback(
    (updater: (block: ScriptBlock) => ScriptBlock) => {
      const currentBlockId = activeBlockStore.getSnapshot()
      if (!currentBlockId) {
        notify("Select a script block first", "Focus any block in Split mode")
        return
      }
      const engine = cachedDocumentEngine
      if (!engine) return
      const doc = parsedDocRef.current
      const currentMd = latestMarkdownRef.current
      if (blockByIdEntryRef.current.doc === doc) {
        const entry = blockByIdEntryRef.current.map.get(currentBlockId)
        if (!entry) return
        if (entry.pageIndex >= 0) {
          const patched = engine.patchComicScriptBlock(
            currentMd,
            doc,
            entry.pageIndex,
            entry.blockIndex,
            updater
          )
          if (patched) {
            handleMarkdownChange(patched.markdown, {
              parsedDoc: patched.doc,
              patch: patched.patch,
            })
            return
          }
        }
      } else {
        for (let p = 0; p < doc.pages.length; p++) {
          const bIdx = doc.pages[p].blocks.findIndex(
            (block) => block.id === currentBlockId
          )
          if (bIdx !== -1) {
            const patched = engine.patchComicScriptBlock(
              currentMd,
              doc,
              p,
              bIdx,
              updater
            )
            if (patched) {
              handleMarkdownChange(patched.markdown, {
                parsedDoc: patched.doc,
                patch: patched.patch,
              })
              return
            }
            break
          }
        }
      }
      let changed = false
      const mapBlocks = (blocks: ScriptBlock[]) =>
        blocks.map((block) => {
          if (block.id !== currentBlockId) return block
          changed = true
          return updater(block)
        })
      const nextDoc = {
        ...doc,
        orphanBlocks: mapBlocks(doc.orphanBlocks),
        pages: doc.pages.map((page) => ({ ...page, blocks: mapBlocks(page.blocks) })),
      }
      if (changed) handleMarkdownChange(engine.serializeComicScript(nextDoc))
    },
    [activeBlockStore, handleMarkdownChange, notify]
  )

  const applyPrefixToActiveBlock = React.useCallback(
    (prefix: string) => {
      const engine = cachedDocumentEngine
      if (!engine) return
      updateActiveBlock((block) => {
        const lines = block.tl.split("\n")
        lines[0] = engine.applyStylePrefix(
          lines[0] ?? "",
          prefix,
          activeProfileRef.current
        )
        return { ...block, tl: lines.join("\n") }
      })
    },
    [updateActiveBlock]
  )

  const prefixItems = React.useMemo(() => {
    if (!activeProfile) return []
    const items: Array<{ value: string; label: string }> = []
    const seen = new Set<string>()
    for (const style of activeProfile.styles) {
      for (const prefix of style.prefixes) {
        if (!prefix || seen.has(prefix)) continue
        seen.add(prefix)
        items.push({ value: prefix, label: `${prefix} — ${style.name}` })
      }
    }
    return items
  }, [activeProfile])

  const prevSplitPagesRef = React.useRef<
    Array<{ value: string; label: string }>
  >([])
  const splitPages = React.useMemo(() => {
    const pages = parsedDoc.pages
    const prev = prevSplitPagesRef.current
    if (
      prev.length === pages.length &&
      pages.every(
        (page, idx) =>
          prev[idx].value === String(idx) && prev[idx].label === page.heading
      )
    ) {
      return prev
    }
    const next = pages.map((page, idx) => ({
      value: String(idx),
      label: page.heading,
    }))
    prevSplitPagesRef.current = next
    return next
  }, [parsedDoc.pages])

  const exporters = React.useMemo(
    () =>
      plugins
        .filter((p) => enabledIds.has(p.manifest.id))
        .flatMap((p) => p.exporters ?? []),
    [plugins, enabledIds]
  )
  const exportersRef = React.useRef(exporters)
  exportersRef.current = exporters

  const handleExport = React.useCallback((action: string) => {
    const currentPath = activePathRef.current
    if (!currentPath) return
    const currentMarkdown = latestMarkdownRef.current
    if (action === "obsidian-md" || action === "export-md") {
      const blob = new Blob([currentMarkdown], { type: "text/markdown;charset=utf-8" })
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = currentPath.split("/").pop() || "document.md"
      a.click()
      URL.revokeObjectURL(url)
      return
    }
    if (action === "export-typer" || action === "typer-txt") {
      setPanelLayout((prev) => focusPanel(prev, "typer"))
      return
    }
    if (action === "export-jsonl") {
      setPanelLayout((prev) => focusPanel(prev, "dataset"))
      return
    }
    const exporter = exportersRef.current.find((e) => e.id === action)
    if (!exporter) return
    const output = exporter.exportDocument(currentMarkdown, { docPath: currentPath })
    const blob = new Blob([output], { type: `${exporter.mimeType};charset=utf-8` })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${currentPath.replace(/\.md$/i, "").replace(/\//g, "_")}.${exporter.extension}`
    a.click()
    URL.revokeObjectURL(url)
  }, [])

  const runEditorCommand = React.useCallback((command: "undo" | "redo") => {
    if (modeRef.current === "rich" && richHandleRef.current) {
      if (command === "undo") richHandleRef.current.undo()
      else richHandleRef.current.redo()
      return
    }
    const history = documentHistoryRef.current
    const current = latestMarkdownRef.current
    const replay =
      command === "undo" ? history.undo(current) : history.redo(current)
    if (replay !== null) {
      handleMarkdownChange(replay, { skipHistory: true })
      return
    }
    if (typeof document.execCommand === "function") {
      try {
        document.execCommand(command)
      } catch {
        // Browsers may refuse without a focused editable.
      }
    }
  }, [handleMarkdownChange])

  // allowInInput: false leaves a focused text field's native typing undo alone;
  // block actions (skip, type, add, delete) move focus off the field, so these
  // run the document-level history for them.
  useShortcut("mod+z", () => runEditorCommand("undo"), {
    allowInInput: false,
    description: "Undo",
  })
  useShortcut("mod+shift+z mod+y", () => runEditorCommand("redo"), {
    allowInInput: false,
    description: "Redo",
  })
  const lastEditorSelection = React.useRef<TextInputSelection | null>(null)
  const textInputFocus = React.useRef<{
    element: TextInputSelection["element"] | null
    generation: number
  }>({ element: null, generation: 0 })

  React.useLayoutEffect(() => {
    const rememberSelection = (element: EventTarget | null) => {
      if (isSelectableTextInput(element) && element.closest("#main-editor")) {
        lastEditorSelection.current = readTextInputSelection(element)
      }
    }
    const onFocusIn = ({ target }: FocusEvent) => {
      if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
        return
      }
      if (textInputFocus.current.element !== target) {
        textInputFocus.current.element = target
        textInputFocus.current.generation++
      }
      if (target.closest("#main-editor")) rememberSelection(target)
      else lastEditorSelection.current = null
    }
    const onFocusOut = (event: FocusEvent) => rememberSelection(event.target)
    const onSelectionChange = () => {
      const active = document.activeElement
      if (isSelectableTextInput(active)) rememberSelection(active)
      else if (getPageSelectionText(lastEditorSelection.current?.element)) {
        lastEditorSelection.current = null
      }
    }

    document.addEventListener("focusin", onFocusIn)
    document.addEventListener("focusout", onFocusOut)
    document.addEventListener("selectionchange", onSelectionChange)
    return () => {
      document.removeEventListener("focusin", onFocusIn)
      document.removeEventListener("focusout", onFocusOut)
      document.removeEventListener("selectionchange", onSelectionChange)
      lastEditorSelection.current = null
      textInputFocus.current.element = null
    }
  }, [activeDocPath])

  const getClipboardSelection = React.useCallback(() => {
    const active = document.activeElement
    if (isSelectableTextInput(active)) return readTextInputSelection(active)
    const selection = lastEditorSelection.current
    return selection?.element.closest("#main-editor") ? selection : null
  }, [])

  const handleCopy = React.useCallback(async () => {
    const selection = getClipboardSelection()
    let text = getPageSelectionText(selection?.element)
    if (!text && selection && restoreTextInputSelection(selection)) {
      text = selection.element.value.slice(selection.start, selection.end)
    }
    if (!text) {
      notify("Nothing selected", "Select text in the editor to copy")
      return
    }
    try {
      await navigator.clipboard?.writeText(text)
      notify("Copied selection", `${text.length} characters`)
    } catch {
      notify("Clipboard unavailable", "Use your browser copy shortcut")
    }
  }, [getClipboardSelection, notify])

  const handlePaste = React.useCallback(async () => {
    const path = activePathRef.current
    const mode = modeRef.current
    const openRequestId = openRequestIdRef.current
    const focusGeneration = textInputFocus.current.generation
    const selection = getClipboardSelection()
    let text = ""
    try {
      text = (await navigator.clipboard?.readText()) ?? ""
    } catch {
      text = ""
    }
    if (
      path !== activePathRef.current ||
      mode !== modeRef.current ||
      openRequestId !== openRequestIdRef.current ||
      focusGeneration !== textInputFocus.current.generation ||
      (selection && !selection.element.isConnected)
    ) {
      return
    }
    if (!text) {
      notify("Clipboard unavailable", "Use your browser paste shortcut")
      return
    }
    if (modeRef.current === "rich" && richHandleRef.current) {
      richHandleRef.current.insertText(text)
      return
    }
    if (
      selection &&
      !selection.element.readOnly &&
      restoreTextInputSelection(selection)
    ) {
      const { element, start, end } = selection
      // Use the browser edit when available so it records a native undo entry.
      if (document.execCommand?.("insertText", false, text)) return
      element.setRangeText(text, start, end, "end")
      element.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "insertText", data: text })
      )
      return
    }
    notify("No paste target", "Focus the editor, then paste again")
  }, [getClipboardSelection, notify])

  const handleMenuAction = React.useCallback(
    (action: string) => {
      if (action.startsWith("panel:")) {
        const id = action.slice("panel:".length) as PanelId
        togglePanelWithFocus(id)
        return
      }
      if (action.startsWith("theme:")) {
        const next = action.slice("theme:".length)
        if (next === "cutting-mat" || next === "dark" || next === "light") {
          setTheme(next)
        }
        return
      }
      if (action.startsWith("mode:")) {
        const next = action.slice("mode:".length)
        if (next === "split" || next === "rich" || next === "markdown") {
          setMode(next)
        }
        return
      }
      if (action.startsWith("export-")) {
        handleExport(action)
        return
      }
      const currentPath = activePathRef.current
      const currentMarkdown = latestMarkdownRef.current
      const currentOpen = openDocPathsRef.current
      switch (action) {
        case "new-script":
          requestNewDoc("script")
          break
        case "new-note":
          requestNewDoc("note")
          break
        case "save-snapshot":
          if (currentPath) openSnapshotDialog()
          break
        case "delete-active-doc":
          if (currentPath) requestDeleteDoc(currentPath)
          break
        case "import-legacy":
          setPanelLayout((prev) => focusPanel(prev, "validator"))
          break
        case "search-vault":
          setPanelLayout((prev) => focusPanel(prev, "search"))
          break
        case "insert-tn":
          if (currentPath) {
            handleMarkdownChange(`${currentMarkdown.trimEnd()}\n%% TN:  %%\n`)
          }
          break
        case "add-block": {
          const engine = cachedDocumentEngine
          if (currentPath && engine && engine.isComicScript(parsedDocRef.current)) {
            const doc = parsedDocRef.current
            const pageIdx = Math.min(
              splitPageIndexRef.current,
              Math.max(0, doc.pages.length - 1)
            )
            const pages = doc.pages.map((p) => ({ ...p, blocks: [...p.blocks] }))
            let page = pages[pageIdx]
            if (!page) {
              page = {
                heading: "Page 01",
                pageNumber: 1,
                blocks: [],
                line: 1,
              }
              pages.push(page)
            }
            const pNum = String(page.pageNumber ?? pageIdx + 1).padStart(2, "0")
            let seq = page.blocks.length + 1
            const used = new Set(page.blocks.map((b) => b.id))
            while (used.has(`p${pNum}_${String(seq).padStart(3, "0")}`)) seq++
            const newId = `p${pNum}_${String(seq).padStart(3, "0")}`
            page.blocks.push({
              id: newId,
              type: "bubble",
              skip: false,
              src: "",
              tl: "",
              line: 1,
            })
            handleMarkdownChange(engine.serializeComicScript({ ...doc, pages }))
            setActiveBlockId(newId)
            setSplitPageIndex(pages.indexOf(page))
          }
          break
        }
        case "add-page": {
          const engine = cachedDocumentEngine
          if (currentPath && engine) {
            const doc = parsedDocRef.current
            const nextNum =
              doc.pages.reduce((max, p) => Math.max(max, p.pageNumber ?? 0), 0) + 1
            const pLabel = String(nextNum).padStart(2, "0")
            const pages = [
              ...doc.pages,
              {
                heading: `Page ${pLabel}`,
                pageNumber: nextNum,
                blocks: [],
                line: 1,
              },
            ]
            handleMarkdownChange(engine.serializeComicScript({ ...doc, pages }))
            setSplitPageIndex(pages.length - 1)
          }
          break
        }
        case "toggle-skip":
          updateActiveBlock((block) => ({ ...block, skip: !block.skip }))
          break
        case "run-validate":
          setPanelLayout((prev) => focusPanel(prev, "validator"))
          break
        case "panels-reset":
          clearPendingPanelFocusHandoff()
          setPanelLayout((prev) => ({
            ...prev,
            left: { activeId: null, pinned: false },
            right: { activeId: null, pinned: false },
            order: {
              left: ["explorer", "search", "scm", "extensions"],
              right: ["validator", "typer", "outline", "collab", "dataset"],
            },
          }))
          break
        case "command-palette":
        case "quick-open":
          openCommandPalette()
          break
        case "open-file":
          openFileInputRef.current?.click()
          break
        case "close-tab":
          if (currentPath) handleCloseDoc(currentPath)
          break
        case "prev-tab":
          if (currentPath && currentOpen.length > 1) {
            const idx = currentOpen.indexOf(currentPath)
            const next = currentOpen[(idx - 1 + currentOpen.length) % currentOpen.length]
            if (next) void openDocument(next, { recordHistory: false })
          }
          break
        case "next-tab":
          if (currentPath && currentOpen.length > 1) {
            const idx = currentOpen.indexOf(currentPath)
            const next = currentOpen[(idx + 1) % currentOpen.length]
            if (next) void openDocument(next, { recordHistory: false })
          }
          break
        case "zoom-in":
          setSplitZoom((z) => Math.min(220, z + 15))
          break
        case "zoom-out":
          setSplitZoom((z) => Math.max(40, z - 15))
          break
        case "zoom-reset":
          setSplitZoom(100)
          break
        case "prev-page":
          setSplitPageIndex((idx) => Math.max(0, idx - 1))
          break
        case "next-page":
          setSplitPageIndex((idx) =>
            Math.min(Math.max(0, parsedDocRef.current.pages.length - 1), idx + 1)
          )
          break
        case "undo":
          runEditorCommand("undo")
          break
        case "redo":
          runEditorCommand("redo")
          break
        case "copy":
          void handleCopy()
          break
        case "paste":
          void handlePaste()
          break
        case "go-back":
          handleGoBack()
          break
        case "go-forward":
          handleGoForward()
          break
        case "open-workspace":
          notify(
            "Workspace root",
            "Havoc uses the server vault; open a file from the Explorer."
          )
          break
        case "open-settings":
          openSettings()
          break
      }
    },
    [
      handleCloseDoc,
      handleCopy,
      handleExport,
      handleGoBack,
      handleGoForward,
      handleMarkdownChange,
      handlePaste,
      notify,
      openCommandPalette,
      openDocument,
      openSettings,
      openSnapshotDialog,
      requestDeleteDoc,
      requestNewDoc,
      runEditorCommand,
      setActiveBlockId,
      togglePanelWithFocus,
      updateActiveBlock,
    ]
  )

  const handleSelectProfile = React.useCallback(
    async (id: string) => {
      await api.activateTyperProfile(id)
      setProfiles((prev) =>
        sortTyperProfiles(
          prev.map((profile) => ({
            ...profile,
            active: profile.id === id,
          }))
        )
      )
    },
    [api]
  )

  const handleImportProfile = React.useCallback(
    async (name: string, json: unknown) => {
      const imported = await api.importTyperProfile({
        name,
        json,
        activate: true,
      })
      setProfiles((prev) => {
        const next = prev
          .filter((profile) => profile.id !== imported.id)
          .map((profile) =>
            imported.active ? { ...profile, active: false } : profile
          )
        next.push(imported)
        return sortTyperProfiles(next)
      })
    },
    [api]
  )

  const handleCreateDocumentFromImport = React.useCallback(
    async (
      path: string,
      content: string,
      opts?: { snapshotMessage?: string; notifyTitle?: string }
    ) => {
      const [created, engine] = await Promise.all([
        createVaultDocument({
          path,
          content,
          author: userNameRef.current,
          snapshotMessage: opts?.snapshotMessage ?? "Imported from legacy script",
        }),
        loadDocumentEngine(),
        loadEditorToolbar(),
        collabEnabled ? loadCollabBridge() : Promise.resolve(null),
      ])
      void loadWorkbenchDialogs()
      openRequestIdRef.current++
      const revReqId = ++revisionRequestIdRef.current
      const parsed = engine.parseComicScript(created.content)
      const initialRevCount = created.revisionCount ?? 1
      openTabCacheRef.current.set(created.path, {
        markdown: created.content,
        parsedDoc: parsed,
        revisionCount: initialRevCount,
      })
      const shouldLoadRevisions = scmOpenRef.current
      if (shouldLoadRevisions) {
        revisionsDocPathRef.current = created.path
      } else {
        revisionsDocPathRef.current = null
        setRevisions([])
      }
      setRevisionCount(initialRevCount)
      applyLoadedDocument(created.path, created.content, { parsedDoc: parsed })
      // The document already exists once createDocument resolved; a failed
      // tree refresh must not surface as a failed create (a retry would
      // duplicate the file).
      const [nextTree, revs] = await Promise.all([
        refreshTree().catch(() => null),
        shouldLoadRevisions
          ? api.listRevisions(created.path).catch(() => [] as RevisionSummary[])
          : Promise.resolve<RevisionSummary[] | null>(null),
      ])
      if (!nextTree) {
        notify(
          "Explorer not refreshed",
          `${created.path} was created; reload the Explorer to see it`
        )
      }
      if (
        revs !== null &&
        revReqId === revisionRequestIdRef.current &&
        activePathRef.current === created.path
      ) {
        revisionsDocPathRef.current = created.path
        setRevisions(revs)
        setRevisionCount(revs.length)
        const entry = openTabCacheRef.current.get(created.path)
        if (entry) entry.revisionCount = revs.length
      }
      notify(opts?.notifyTitle ?? "Imported legacy script", created.path)
    },
    [api, applyLoadedDocument, collabEnabled, createVaultDocument, notify, refreshTree]
  )

  const handleLocalFileSelected = React.useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const input = event.currentTarget
      const file = input.files?.[0]
      // Reset so picking the same file again still fires onChange.
      input.value = ""
      if (!file) return
      try {
        const content = await readLocalTextFile(file)
        await handleCreateDocumentFromImport(
          pickLocalFileVaultPath(file.name, treeRef.current),
          content,
          {
            snapshotMessage: "Opened from local file",
            notifyTitle: "Opened file",
          }
        )
      } catch (err) {
        notify(
          err instanceof LocalFileError
            ? "Cannot open this file"
            : "Could not open file",
          err instanceof Error ? err.message : String(err)
        )
      }
    },
    [handleCreateDocumentFromImport, notify]
  )

  const getLatestMarkdown = React.useCallback(
    () => latestMarkdownRef.current,
    []
  )
  const getLatestParsedDoc = React.useCallback(() => parsedDocRef.current, [])
  const getLatestActiveBlockId = React.useCallback(
    () => activeBlockStore.getSnapshot(),
    [activeBlockStore]
  )
  const inspectorSrcLang = normalizeBcp47Lang(deferredParsedDoc.frontmatter.src)
  const inspectorTlLang = normalizeBcp47Lang(deferredParsedDoc.frontmatter.tgt)
  const inspectorScriptStatus = String(
    deferredParsedDoc.frontmatter.status ?? "draft"
  )

  const suggestedChapterPath = React.useMemo(
    () => suggestChapterPath(tree),
    [tree]
  )
  const inspectorContext = React.useMemo<PluginInspectorContext>(
    () => ({
      docPath: activeDocPath,
      getMarkdown: getLatestMarkdown,
      getParsedDoc: getLatestParsedDoc,
      scriptStatus: inspectorScriptStatus,
      srcLang: inspectorSrcLang,
      tlLang: inspectorTlLang,
      issues,
      onChangeMarkdown: handlePlainMarkdownChange,
      getActiveBlockId: getLatestActiveBlockId,
      activeBlockStore,
      activeProfile,
      profiles,
      onSelectProfile: handleSelectProfile,
      onImportProfile: handleImportProfile,
      onApplyPrefixToActiveBlock: applyPrefixToActiveBlock,
      onCreateDocumentFromImport: handleCreateDocumentFromImport,
      suggestedChapterPath,
      refreshChapterSuggestions: refreshVaultInBackground,
      notify,
    }),
    [
      activeBlockStore,
      activeDocPath,
      activeProfile,
      applyPrefixToActiveBlock,
      getLatestActiveBlockId,
      getLatestMarkdown,
      getLatestParsedDoc,
      handleCreateDocumentFromImport,
      handleImportProfile,
      handlePlainMarkdownChange,
      handleSelectProfile,
      inspectorScriptStatus,
      inspectorSrcLang,
      inspectorTlLang,
      issues,
      notify,
      profiles,
      refreshVaultInBackground,
      suggestedChapterPath,
    ]
  )

  const pluginToolbarActions = React.useMemo(
    () =>
      plugins
        .filter((p) => enabledIds.has(p.manifest.id))
        .flatMap((p) => p.toolbarActions ?? []),
    [plugins, enabledIds]
  )

  const leftActive = panelLayout.left.activeId
  const rightActive = panelLayout.right.activeId
  const leftDocked = leftActive !== null && panelLayout.left.pinned && isWide
  const rightDocked = rightActive !== null && panelLayout.right.pinned && isWide
  const leftDockedRef = React.useRef(leftDocked)
  leftDockedRef.current = leftDocked

  const resizeDock = React.useCallback(
    (side: "left" | "right", delta: number) => {
      const layout = workbenchResize.getLayout()
      const centerIndex = leftDockedRef.current ? 1 : 0
      const dockIndex = side === "left" ? 0 : centerIndex + 1
      const current = layout[dockIndex]
      const center = layout[centerIndex]
      if (current === undefined || center === undefined) return
      const step = Math.min(Math.max(16 - current, delta), 38 - current, center - 36)
      layout[dockIndex] = current + step
      layout[centerIndex] = center - step
      workbenchResize.setLayout(layout)
    },
    [workbenchResize]
  )

  const handleResizeLeftDock = React.useCallback(
    (delta: number) => resizeDock("left", delta),
    [resizeDock]
  )
  const handleResizeRightDock = React.useCallback(
    (delta: number) => resizeDock("right", delta),
    [resizeDock]
  )

  const handleClosePanel = React.useCallback((side: "left" | "right") => {
    setPanelLayout((prev) => closePanelSide(prev, side))
  }, [])
  const handlePinPanel = React.useCallback(
    (side: "left" | "right", next: boolean) => {
      setPanelLayout((prev) => setPanelPinned(prev, side, next))
    },
    []
  )
  const handleMovePanel = React.useCallback(
    (id: PanelId, side: "left" | "right") => {
      setPanelLayout((prev) =>
        movePanel(prev, id, side === "left" ? "right" : "left")
      )
    },
    []
  )

  const handleCloseLeftPanel = React.useCallback(
    () => handleClosePanel("left"),
    [handleClosePanel]
  )
  const handleCloseRightPanel = React.useCallback(
    () => handleClosePanel("right"),
    [handleClosePanel]
  )
  const handlePinLeftPanel = React.useCallback(
    (next: boolean) => handlePinPanel("left", next),
    [handlePinPanel]
  )
  const handlePinRightPanel = React.useCallback(
    (next: boolean) => handlePinPanel("right", next),
    [handlePinPanel]
  )
  const handleMoveLeftPanel = React.useCallback(() => {
    const id = panelLayoutRef.current.left.activeId
    if (id) handleMovePanel(id, "left")
  }, [handleMovePanel])
  const handleMoveRightPanel = React.useCallback(() => {
    const id = panelLayoutRef.current.right.activeId
    if (id) handleMovePanel(id, "right")
  }, [handleMovePanel])

  const handleJumpToOutline = React.useCallback(
    (symbol: OutlineSymbol) => {
      applyJumpToDoc(parsedDocRef.current, {
        blockId: symbol.blockId,
        line: symbol.line,
      })
    },
    [applyJumpToDoc]
  )

  const explorerOpen = leftActive === "explorer" || rightActive === "explorer"
  const searchOpen = leftActive === "search" || rightActive === "search"
  const extensionsOpen =
    leftActive === "extensions" || rightActive === "extensions"
  const validatorOpen =
    leftActive === "validator" || rightActive === "validator"
  const typerOpen = leftActive === "typer" || rightActive === "typer"
  const outlineOpen = leftActive === "outline" || rightActive === "outline"
  const collabOpen = leftActive === "collab" || rightActive === "collab"
  const datasetOpen = leftActive === "dataset" || rightActive === "dataset"

  const scmMarkdown = scmDiffOpen ? deferredMarkdown : ""

  const explorerBody = React.useMemo(
    () =>
      explorerOpen ? (
        <LazyPrimarySideBarSlot
          panel="ExplorerPanel"
          panelProps={{
            tree,
            openDocPaths,
            dirtyPaths,
            activeDocPath,
            editorMode: mode,
            scriptStatus,
            onSetStatus: handleSetStatus,
            onSelectDoc: handleSelectDocWithLine,
            onCloseDoc: handleCloseDoc,
            onRequestDelete: requestDeleteDoc,
            onOpenNewDoc: requestNewDoc,
          }}
        />
      ) : null,
    [
      explorerOpen,
      tree,
      openDocPaths,
      dirtyPaths,
      activeDocPath,
      mode,
      scriptStatus,
      handleSetStatus,
      handleSelectDocWithLine,
      handleCloseDoc,
      requestDeleteDoc,
      requestNewDoc,
    ]
  )

  const searchBody = React.useMemo(
    () =>
      searchOpen ? (
        <LazyPrimarySideBarSlot
          panel="SearchPanel"
          panelProps={{ api, onSelectDoc: handleSelectDocWithLine }}
        />
      ) : null,
    [searchOpen, api, handleSelectDocWithLine]
  )

  const scmBody = React.useMemo(
    () =>
      scmOpen ? (
        <LazyPrimarySideBarSlot
          panel="ScmPanel"
          panelProps={{
            api,
            activeDocPath,
            markdown: scmMarkdown,
            revisions,
            revisionsError,
            revisionsLoading,
            onCommitSnapshot: handleCommitSnapshot,
            onRestoreRevision: handleRestoreRevision,
            onRetryRevisions: retryRevisions,
            onDiffOpenChange: setScmDiffOpen,
          }}
        />
      ) : null,
    [
      scmOpen,
      api,
      activeDocPath,
      scmMarkdown,
      revisions,
      revisionsError,
      revisionsLoading,
      handleCommitSnapshot,
      handleRestoreRevision,
      retryRevisions,
    ]
  )

  const extensionsBody = React.useMemo(
    () =>
      extensionsOpen ? (
        <LazyPrimarySideBarSlot panel="ExtensionsPanel" panelProps={{}} />
      ) : null,
    [extensionsOpen]
  )

  const validatorBody = React.useMemo(
    () =>
      validatorOpen ? (
        <LazyPrimarySideBarSlot
          panel="ValidatorPanel"
          panelProps={{
            issues,
            inspectorContext,
            onSelectDoc: handleSelectDocWithLine,
            onJumpToIssue: handleJumpToIssue,
            activeBlockStore,
          }}
        />
      ) : null,
    [
      validatorOpen,
      issues,
      inspectorContext,
      handleSelectDocWithLine,
      handleJumpToIssue,
      activeBlockStore,
    ]
  )

  const typerBody = React.useMemo(
    () =>
      typerOpen ? (
        <LazyPrimarySideBarSlot
          panel="TyperPanel"
          panelProps={{
            parsedDoc: deferredParsedDoc,
            activeDocPath,
            inspectorContext,
            onNotify: notify,
          }}
        />
      ) : null,
    [typerOpen, deferredParsedDoc, activeDocPath, inspectorContext, notify]
  )

  const outlineBody = React.useMemo(
    () =>
      outlineOpen ? (
        <LazyPrimarySideBarSlot
          panel="OutlinePanel"
          panelProps={{
            outline,
            onJumpToOutline: handleJumpToOutline,
            activeBlockStore,
          }}
        />
      ) : null,
    [outlineOpen, outline, handleJumpToOutline, activeBlockStore]
  )

  const collabBody = React.useMemo(
    () =>
      collabOpen ? (
        <LazyPrimarySideBarSlot
          panel="CollabPanel"
          panelProps={{
            awarenessStore,
            syncStatus: collabStatus,
            activeDocPath,
          }}
        />
      ) : null,
    [collabOpen, awarenessStore, collabStatus, activeDocPath]
  )

  const datasetBody = React.useMemo(
    () =>
      datasetOpen ? (
        <LazyPrimarySideBarSlot
          panel="DatasetPanel"
          panelProps={{
            parsedDoc: deferredParsedDoc,
            getParsedDoc: getLatestParsedDoc,
            activeDocPath,
            issues,
            onNotify: notify,
          }}
        />
      ) : null,
    [datasetOpen, deferredParsedDoc, getLatestParsedDoc, activeDocPath, issues, notify]
  )

  const getPanelBody = (id: PanelId): React.ReactNode => {
    switch (id) {
      case "explorer":
        return explorerBody
      case "search":
        return searchBody
      case "scm":
        return scmBody
      case "extensions":
        return extensionsBody
      case "validator":
        return validatorBody
      case "typer":
        return typerBody
      case "outline":
        return outlineBody
      case "collab":
        return collabBody
      case "dataset":
        return datasetBody
      default:
        return null
    }
  }

  const hasOpenTabs = openDocPaths.length > 0

  const renderPanel = (id: PanelId, side: "left" | "right") => {
    const pinned = side === "left" ? panelLayout.left.pinned : panelLayout.right.pinned
    const docked = pinned && isWide
    const onResizeStep = docked
      ? side === "left"
        ? handleResizeLeftDock
        : handleResizeRightDock
      : undefined
    return (
      <PanelFrame
        panelId={id}
        side={side}
        pinned={pinned}
        floating={!docked}
        hasOpenTabs={hasOpenTabs}
        onResizeStep={onResizeStep}
        onClose={side === "left" ? handleCloseLeftPanel : handleCloseRightPanel}
        onTogglePin={side === "left" ? handlePinLeftPanel : handlePinRightPanel}
        onMove={side === "left" ? handleMoveLeftPanel : handleMoveRightPanel}
      >
        {getPanelBody(id)}
      </PanelFrame>
    )
  }

  const leftPanel = leftActive ? renderPanel(leftActive, "left") : null
  const rightPanel = rightActive ? renderPanel(rightActive, "right") : null

  const clearNotifications = React.useCallback(() => setNotifications([]), [])
  const handleCancelDelete = React.useCallback(() => setDeleteTarget(null), [])
  const handleConfirmDelete = React.useCallback(
    (path: string) => {
      void handleDeleteDoc(path)
    },
    [handleDeleteDoc]
  )
  const handleTogglePanel = togglePanelWithFocus
  const handleCursorChange = React.useCallback(
    (line: number, col: number) => {
      cursorStore.set(line, col)
    },
    [cursorStore]
  )
  const handleSelectDocPath = React.useCallback(
    (path: string) => {
      void openDocument(path)
    },
    [openDocument]
  )
  const handleNewScriptDoc = React.useCallback(
    () => requestNewDoc("script"),
    [requestNewDoc]
  )
  const handleFocusBlock = React.useCallback(
    (blockId: string | null) => {
      setActiveBlockId(blockId)
      collabRef.current.setActiveBlockAwareness(blockId ?? undefined)
    },
    [setActiveBlockId]
  )
  const handleSetBlockType = React.useCallback(
    (type: "bubble" | "free") =>
      updateActiveBlock((block) => ({ ...block, type })),
    [updateActiveBlock]
  )
  const handleToggleBlockSkip = React.useCallback(
    (skip: boolean) => updateActiveBlock((block) => ({ ...block, skip })),
    [updateActiveBlock]
  )
  const handleRichFormat = React.useCallback((format: InlineFormat) => {
    richHandleRef.current?.applyFormat(format)
  }, [])
  const handleRichBlockType = React.useCallback((type: string) => {
    richHandleRef.current?.setBlockType(type)
  }, [])
  const handleRichInsert = React.useCallback(
    (kind: "wikilink" | "embed" | "comment") => {
      richHandleRef.current?.insert(kind)
    },
    []
  )
  const resolveAssetUrl = React.useCallback(
    (ref: string) => api.assetUrl(ref),
    [api]
  )
  const handleUploadAsset = React.useCallback(
    async (file: File) => {
      const uploaded = await api.uploadAsset(file)
      await refreshTree()
      notify("Uploaded asset", uploaded.path)
      return uploaded
    },
    [api, notify, refreshTree]
  )
  const isDocumentActive = React.useCallback(
    (path: string) => activePathRef.current === path,
    []
  )
  const handleOpenWikilink = React.useCallback(
    (target: string) => {
      const match = findMatchingDoc(treeRef.current, target)
      if (match) {
        void openDocument(match, {
          onApplied: () => {
            const mainEditor = document.getElementById("main-editor")
            const active = document.activeElement
            if (
              mainEditor &&
              active !== mainEditor &&
              (!active ||
                active === document.body ||
                !active.isConnected ||
                mainEditor.contains(active))
            ) {
              mainEditor.focus()
            }
            requestEditorFocus({})
          },
        })
      } else {
        notify("Target not found in vault", `[[${target}]]`)
      }
    },
    [openDocument, notify, requestEditorFocus]
  )

  return (
    <div className="havoc-shell flex h-dvh w-full flex-col overflow-hidden bg-[var(--havoc-pasteboard-bg)] text-[var(--ui-foreground)]">
      <a href="#main-editor" className="havoc-skip-link">
        Skip to editor
      </a>
      <input
        ref={openFileInputRef}
        type="file"
        accept=".md,.markdown,.txt,text/markdown,text/plain"
        data-testid="open-file-input"
        aria-label="Open local file"
        tabIndex={-1}
        className="hidden"
        onChange={(e) => void handleLocalFileSelected(e)}
      />
      {collabEnabled && collabMounted ? (
        cachedCollabBridge ? (
          React.createElement(cachedCollabBridge, {
            enabled: collabEnabled,
            docPath: activeDocPath,
            userName,
            awarenessStore,
            handleRef: collabRef,
            onStatusChange: setCollabStatus,
            onRemoteMarkdown: handleRemoteMarkdown,
            onExternalEditPreserved: markExternalEditConflict,
            onCompactionReset: handleCompactionReset,
          })
        ) : (
          <React.Suspense fallback={null}>
            <LazyCollabBridge
              enabled={collabEnabled}
              docPath={activeDocPath}
              userName={userName}
              awarenessStore={awarenessStore}
              handleRef={collabRef}
              onStatusChange={setCollabStatus}
              onRemoteMarkdown={handleRemoteMarkdown}
              onExternalEditPreserved={markExternalEditConflict}
              onCompactionReset={handleCompactionReset}
            />
          </React.Suspense>
        )
      ) : null}
      <CollabStatusLiveRegion
        status={collabStatus}
        awarenessStore={awarenessStore}
      />
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="mode-switch-status"
        className="sr-only"
      >
        {modeSwitchAnnouncement}
      </div>
      <TitleBar
        theme={theme}
        activeDocPath={activeDocPath}
        mode={mode}
        cursorStore={cursorStore}
        pageIndex={splitPageIndex}
        pageCount={parsedDoc.pages.length}
        activeBlockStore={activeBlockStore}
        issueCount={issues.length}
        syncStatus={collabStatus}
        awarenessStore={awarenessStore}
        notifications={notifications}
        canGoBack={historyBack.length > 0}
        canGoForward={historyForward.length > 0}
        panelLayout={panelLayout}
        onMenuAction={handleMenuAction}
        onGoBack={handleGoBack}
        onGoForward={handleGoForward}
        onOpenQuickOpen={openCommandPalette}
        onClearNotifications={clearNotifications}
      />

      {activeDocPath !== null ? (
        cachedEditorToolbar ? (
          React.createElement(cachedEditorToolbar, {
            mode,
            onModeChange: setMode,
            hasDoc: true,
            vaultOpen: leftActive === "explorer" || rightActive === "explorer",
            proofOpen: leftActive === "validator" || rightActive === "validator",
            wordWrap,
            onToggleWordWrap: setWordWrap,
            onAction: handleMenuAction,
            splitPages,
            splitPageIndex,
            onSplitPageIndexChange: setSplitPageIndex,
            splitZoom,
            onSplitZoomChange: setSplitZoom,
            activeBlockStore,
            blockById: toolbarBlockById,
            prefixItems,
            onSetBlockType: handleSetBlockType,
            onToggleBlockSkip: handleToggleBlockSkip,
            onApplyPrefix: applyPrefixToActiveBlock,
            richFormat,
            onRichFormat: handleRichFormat,
            onRichBlockType: handleRichBlockType,
            onRichInsert: handleRichInsert,
          })
        ) : (
          <React.Suspense fallback={TOOLBAR_PLACEHOLDER}>
            <LazyEditorToolbar
              mode={mode}
              onModeChange={setMode}
              hasDoc={true}
              vaultOpen={leftActive === "explorer" || rightActive === "explorer"}
              proofOpen={leftActive === "validator" || rightActive === "validator"}
              wordWrap={wordWrap}
              onToggleWordWrap={setWordWrap}
              onAction={handleMenuAction}
              splitPages={splitPages}
              splitPageIndex={splitPageIndex}
              onSplitPageIndexChange={setSplitPageIndex}
              splitZoom={splitZoom}
              onSplitZoomChange={setSplitZoom}
              activeBlockStore={activeBlockStore}
              blockById={toolbarBlockById}
              prefixItems={prefixItems}
              onSetBlockType={handleSetBlockType}
              onToggleBlockSkip={handleToggleBlockSkip}
              onApplyPrefix={applyPrefixToActiveBlock}
              richFormat={richFormat}
              onRichFormat={handleRichFormat}
              onRichBlockType={handleRichBlockType}
              onRichInsert={handleRichInsert}
            />
          </React.Suspense>
        )
      ) : (
        TOOLBAR_PLACEHOLDER
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <PanelRail
          side="left"
          order={panelLayout.order.left}
          activeId={leftActive}
          issueCount={issues.length}
          revisionCount={revisionCount}
          userName={userName}
          awarenessStore={awarenessStore}
          syncStatus={collabStatus}
          onTogglePanel={handleTogglePanel}
          onChangeUserName={setUserName}
          onOpenSettings={openSettings}
        />

        <div className="relative min-w-0 flex-1">
          <Resizable
            role="group"
            aria-label="Workbench Layout"
            controller={workbenchResize}
            className="havoc-workbench h-full w-full"
          >
            {leftDocked && leftPanel ? (
              <>
                <ResizablePanel
                  key="dock-left"
                  defaultSize={22}
                  minSize={16}
                  maxSize={38}
                  className="min-h-0"
                >
                  {leftPanel}
                </ResizablePanel>
                <ResizableHandle key="dock-left-handle" aria-label="Resize Left Panel" />
              </>
            ) : null}

            <ResizablePanel
              key="center"
              minSize={36}
              className="relative flex min-h-0 flex-col"
            >
              {leftDocked ? null : leftPanel}
              {rightDocked ? null : rightPanel}
              {activeDocPath && externalEditConflictPaths.has(activeDocPath) ? (
                <ExternalEditConflictBanner
                  docPath={activeDocPath}
                  onOpenHistory={() => handleOpenExternalEditHistory(activeDocPath)}
                  onDismiss={() => dismissExternalEditConflict(activeDocPath)}
                />
              ) : null}
              {activeDocPath && compactionDrafts[activeDocPath] !== undefined ? (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs"
                  style={{
                    borderColor: "var(--havoc-vermilion-ink, #b42318)",
                    color: "var(--havoc-vermilion-ink, #b42318)",
                    backgroundColor: "color-mix(in srgb, var(--havoc-vermilion-ink, #b42318) 10%, transparent)",
                  }}
                  data-testid="compaction-draft-banner"
                >
                  <span>
                    Document was compacted while you had unsent local edits.
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      className="rounded border px-2 py-0.5 font-medium"
                      style={{ borderColor: "var(--havoc-vermilion-ink, #b42318)" }}
                      onClick={() => {
                        const draft = compactionDrafts[activeDocPath]
                        if (draft !== undefined) {
                          void navigator.clipboard?.writeText(draft)
                          notify("Copied draft", "Unsent local draft copied to clipboard.")
                        }
                      }}
                    >
                      Copy Draft
                    </button>
                    <button
                      type="button"
                      className="rounded border px-2 py-0.5 font-medium"
                      style={{ borderColor: "var(--havoc-vermilion-ink, #b42318)" }}
                      onClick={() => {
                        const draft = compactionDrafts[activeDocPath]
                        setCompactionDrafts((prev) => {
                          const next = { ...prev }
                          delete next[activeDocPath]
                          return next
                        })
                        if (draft !== undefined) {
                          handleMarkdownChange(draft)
                        }
                      }}
                    >
                      Restore Draft
                    </button>
                    <button
                      type="button"
                      className="rounded border px-2 py-0.5 font-medium"
                      style={{ borderColor: "var(--havoc-vermilion-ink, #b42318)" }}
                      onClick={() => {
                        setCompactionDrafts((prev) => {
                          const next = { ...prev }
                          delete next[activeDocPath]
                          return next
                        })
                      }}
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ) : null}
              {activeDocPath && saveErrors[activeDocPath] ? (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs"
                  style={{
                    borderColor: "var(--havoc-vermilion-ink, #b42318)",
                    color: "var(--havoc-vermilion-ink, #b42318)",
                    backgroundColor: "color-mix(in srgb, var(--havoc-vermilion-ink, #b42318) 10%, transparent)",
                  }}
                  data-testid="save-error-banner"
                >
                  <span>{saveErrors[activeDocPath].message}</span>
                  <button
                    type="button"
                    className="rounded border px-2 py-0.5 font-medium"
                    style={{
                      borderColor: "var(--havoc-vermilion-ink, #b42318)",
                    }}
                    onClick={() => retryFailedSave(activeDocPath)}
                  >
                    Retry
                  </button>
                </div>
              ) : null}
              <EditorArea
                openDocPaths={openDocPaths}
                dirtyPaths={dirtyPaths}
                activeDocPath={activeDocPath}
                markdown={markdown}
                parsedDoc={parsedDoc}
                blockById={blockById}
                mode={mode}
                wordWrap={wordWrap}
                activeProfile={isEnabled("typer-studio") ? activeProfile : null}
                activeBlockStore={activeBlockStore}
                focusRequest={focusRequest}
                enableObsidian={isEnabled("obsidian-markdown")}
                extraActions={pluginToolbarActions}
                splitPageIndex={splitPageIndex}
                splitZoom={splitZoom}
                onSplitPageIndexChange={setSplitPageIndex}
                onSplitZoomChange={setSplitZoom}
                richHandleRef={richHandleRef}
                onRichFormatState={setRichFormat}
                onSelectDoc={handleSelectDocPath}
                onCloseDoc={handleCloseDoc}
                onChangeMarkdown={handleMarkdownChange}
                onCursorChange={handleCursorChange}
                onOpenWikilink={handleOpenWikilink}
                resolveAssetUrl={resolveAssetUrl}
                onUploadAsset={handleUploadAsset}
                isDocumentActive={isDocumentActive}
                onFocusBlock={handleFocusBlock}
                onNewScript={handleNewScriptDoc}
                onOpenCommandPalette={openCommandPalette}
                onOpenQuickOpen={openCommandPalette}
                onOpenSettings={openSettings}
              />
            </ResizablePanel>

            {rightDocked && rightPanel ? (
              <>
                <ResizableHandle key="dock-right-handle" aria-label="Resize Right Panel" />
                <ResizablePanel
                  key="dock-right"
                  defaultSize={22}
                  minSize={16}
                  maxSize={38}
                  className="min-h-0"
                >
                  {rightPanel}
                </ResizablePanel>
              </>
            ) : null}
          </Resizable>
        </div>

        <PanelRail
          side="right"
          order={panelLayout.order.right}
          activeId={rightActive}
          issueCount={issues.length}
          revisionCount={revisionCount}
          onTogglePanel={handleTogglePanel}
        />
      </div>

      {snapshotOpen || snapshotMounted ? (
        <WorkbenchDialogHost
          dialog="SnapshotDialog"
          dialogProps={{
            open: snapshotOpen,
            activeDocPath,
            onOpenChange: setSnapshotOpen,
            onCommitSnapshot: handleCommitSnapshot,
          }}
        />
      ) : null}

      {newDocOpen || newDocMounted ? (
        <WorkbenchDialogHost
          dialog="NewDocDialog"
          dialogProps={{
            open: newDocOpen,
            path: newDocPath ?? suggestedChapterPath,
            template: newDocTemplate,
            onPathChange: setNewDocPath,
            onTemplateChange: setNewDocTemplate,
            onOpenChange: setNewDocOpen,
            onCreateDoc: handleCreateDoc,
            onOpenChangeComplete: (open) => {
              if (open) return
              // If the close follows a successful create, hand focus to the
              // already-mounted editor target synchronously now that the dialog
              // is fully out of the DOM, eliminating any BODY focus gap. The
              // SDK finalFocus suppression (finalFocus="none"/target) prevents
              // the File menu trigger from stealing focus on this close.
              if (newDocCreatedRef.current) {
                newDocCreatedRef.current = false
                // Re-query the current visible editable target so we focus a
                // live, real editor control (never the hidden Select
                // form-input or a File menu trigger).
                const liveTarget = findEditableEditorTarget(
                  document.getElementById("main-editor")
                )
                if (liveTarget && liveTarget.isConnected) {
                  liveTarget.focus()
                }
                // Refine focus to the editor's exact editable sub-element and
                // cover any residual mount latency without a BODY gap.
                requestEditorFocus({})
              }
            },
            suppressTriggerFocusOnCreate: true,
            getCreateFocusTarget: () =>
              findEditableEditorTarget(document.getElementById("main-editor")),
          }}
        />
      ) : null}

      {deleteTarget !== null || deleteMounted ? (
        <WorkbenchDialogHost
          dialog="DeleteDocDialog"
          dialogProps={{
            target: deleteTarget,
            onCancel: handleCancelDelete,
            onConfirmDelete: handleConfirmDelete,
          }}
        />
      ) : null}

      {commandOpen || commandMounted ? (
        cachedCommandPalette ? (
          React.createElement(cachedCommandPalette, {
            open: commandOpen,
            onOpenChange: setCommandOpen,
            tree,
            onSelectDoc: handleSelectDocPath,
            onRunCommand: handleMenuAction,
          })
        ) : (
          <React.Suspense fallback={null}>
            <LazyCommandPalette
              open={commandOpen}
              onOpenChange={setCommandOpen}
              tree={tree}
              onSelectDoc={handleSelectDocPath}
              onRunCommand={handleMenuAction}
            />
          </React.Suspense>
        )
      ) : null}

      {settingsOpen || settingsMounted ? (
        <React.Suspense fallback={null}>
          <LazySettingsDialog
            open={settingsOpen}
            onOpenChange={setSettingsOpen}
            theme={theme}
            onChangeTheme={setTheme}
            wordWrap={wordWrap}
            onChangeWordWrap={setWordWrap}
            authorName={userName}
            onChangeAuthorName={setUserName}
          />
        </React.Suspense>
      ) : null}

      <ToastRegion toaster={toaster} data-agent-hidden="">
        {() => (
          <Toast>
            <div data-slot="stack">
              <ToastTitle />
              <ToastDescription />
            </div>
          </Toast>
        )}
      </ToastRegion>
    </div>
  )
}

export function App({
  apiClient,
  collabEnabled = true,
}: {
  apiClient?: ApiClient
  collabEnabled?: boolean
}) {
  const [api] = React.useState<ApiClient>(() => apiClient ?? createHttpApiClient())

  return (
    <PluginProvider initialPlugins={BUILTIN_PLUGINS} api={api}>
      <LoadingAnnouncementProvider>
        <HavocWorkbench api={api} collabEnabled={collabEnabled} />
      </LoadingAnnouncementProvider>
    </PluginProvider>
  )
}
