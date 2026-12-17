import {
  applyStylePrefix,
  exportToTyperScript,
  extractComicScriptOutline,
  isComicScript,
  parseComicScript,
  patchComicScriptBlock,
  reparseComicScriptIncremental,
  serializeComicScript,
  validateComicScript,
  type ComicScriptDocument,
  type ScriptBlock,
  type TextDeltaRange,
  type ValidationIssue,
} from "@havoc/shared"
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog"
import { Button } from "@ui-sdk/react/button"
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog"
import { Field, FieldLabel } from "@ui-sdk/react/field"
import { Input } from "@ui-sdk/react/input"
import {
  createResizableController,
  Resizable,
  ResizableHandle,
  ResizablePanel,
} from "@ui-sdk/react/resizable"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select"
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
import { EditorArea } from "./components/EditorArea"
import { EditorToolbar } from "./components/EditorToolbar"
import { InlineFormError } from "./components/InlineFormError"
import { PanelFrame } from "./components/PanelFrame"
import {
  CollabPanel,
  DatasetPanel,
  ExplorerPanel,
  ExtensionsPanel,
  OutlinePanel,
  ScmPanel,
  SearchPanel,
  TyperPanel,
  ValidatorPanel,
} from "./components/PrimarySideBar"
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
import {
  createHttpApiClient,
  type ApiClient,
  type RevisionSummary,
  type StoredTyperProfile,
  type VaultTreeNode,
} from "./lib/api"
import { normalizeBcp47Lang } from "./lib/a11y"
import {
  useCollabPeerCount,
  useCollabSession,
  type AwarenessPeerStore,
  type SyncStatus,
} from "./lib/collab"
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

type CommandPaletteComponent = typeof import("./components/CommandPalette")["CommandPalette"]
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

const LazyTyperInspector = React.lazy(() =>
  import("./plugins/typerPlugin").then((m) => ({
    default: function TyperInspectorBridge({
      ctx,
    }: {
      ctx: PluginInspectorContext
    }) {
      return <>{m.typerPlugin.renderInspector?.(ctx)}</>
    },
  }))
)

const LazyValidatorInspector = React.lazy(() =>
  import("./plugins/validatorPlugin").then((m) => ({
    default: function ValidatorInspectorBridge({
      ctx,
    }: {
      ctx: PluginInspectorContext
    }) {
      return <>{m.validatorPlugin.renderInspector?.(ctx)}</>
    },
  }))
)

const LazyLegacyImporterInspector = React.lazy(() =>
  import("./plugins/legacyImporterPlugin").then((m) => ({
    default: function LegacyImporterInspectorBridge({
      ctx,
    }: {
      ctx: PluginInspectorContext
    }) {
      return <>{m.legacyImporterPlugin.renderInspector?.(ctx)}</>
    },
  }))
)

const INSPECTOR_FALLBACK = (
  <div className="p-3 text-xs text-[var(--ui-muted-foreground)]">
    Loading inspector…
  </div>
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
        exportDocument: (markdown) => exportToTyperScript(markdown),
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

const TEMPLATE_ITEMS = [
  { value: "script", label: "Comic Script (.md)" },
  { value: "note", label: "Obsidian Note (.md)" },
]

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

function useIsWide(minWidth = 900): boolean {
  const [wide, setWide] = React.useState(() =>
    typeof window === "undefined" ? true : window.innerWidth >= minWidth
  )
  React.useEffect(() => {
    const update = () => setWide(window.innerWidth >= minWidth)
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

function resolveJumpTarget(
  doc: ComicScriptDocument,
  target: { blockId?: string; line?: number; message?: string }
): Omit<EditorFocusRequest, "seq"> {
  if (target.blockId) {
    for (let pageIdx = 0; pageIdx < doc.pages.length; pageIdx++) {
      const block = doc.pages[pageIdx].blocks.find(
        (b) => b.id === target.blockId
      )
      if (block) {
        return {
          blockId: block.id,
          pageIndex: pageIdx,
          line: target.line ?? block.line,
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
    for (const block of page.blocks) {
      if (block.line <= targetLine) matchedBlock = block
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
  const [parsedDoc, setParsedDoc] = React.useState<ComicScriptDocument>(() =>
    parseComicScript("")
  )
  const [mode, setMode] = React.useState<EditorMode>("split")
  const [dirtyPaths, setDirtyPaths] = React.useState<Set<string>>(() => new Set())
  const [revisions, setRevisions] = React.useState<RevisionSummary[]>([])
  const [revisionCount, setRevisionCount] = React.useState(0)
  const [scmDiffOpen, setScmDiffOpen] = React.useState(false)
  const [profiles, setProfiles] = React.useState<StoredTyperProfile[]>([])
  const [activeBlockId, setActiveBlockId] = React.useState<string | null>(null)
  const [focusRequest, setFocusRequest] =
    React.useState<EditorFocusRequest | null>(null)
  const focusSeqRef = React.useRef(0)
  const [cursorLine, setCursorLine] = React.useState(1)
  const [cursorCol, setCursorCol] = React.useState(1)
  const [userName, setUserName] = React.useState("Translator")
  const [splitPageIndex, setSplitPageIndex] = React.useState(0)
  const [splitZoom, setSplitZoom] = React.useState(100)
  const [richFormat, setRichFormat] =
    React.useState<RichFormatState>(EMPTY_RICH_FORMAT)
  const richHandleRef = React.useRef<RichEditorHandle | null>(null)

  const [historyBack, setHistoryBack] = React.useState<string[]>([])
  const [historyForward, setHistoryForward] = React.useState<string[]>([])

  const [commandOpen, setCommandOpen] = React.useState(false)
  const [commandMounted, setCommandMounted] = React.useState(false)
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [settingsMounted, setSettingsMounted] = React.useState(false)
  const [snapshotOpen, setSnapshotOpen] = React.useState(false)
  const [snapshotMsg, setSnapshotMsg] = React.useState("")
  const [snapshotError, setSnapshotError] = React.useState("")
  const [snapshotSaving, setSnapshotSaving] = React.useState(false)
  const snapshotErrorId = React.useId()
  const [newDocOpen, setNewDocOpen] = React.useState(false)
  const [newDocPath, setNewDocPath] = React.useState("chapters/ch02.md")
  const [newDocError, setNewDocError] = React.useState("")
  const [newDocSaving, setNewDocSaving] = React.useState(false)
  const newDocErrorId = React.useId()
  const [newDocTemplate, setNewDocTemplate] = React.useState<"script" | "note">(
    "script"
  )
  const [deleteTarget, setDeleteTarget] = React.useState<string | null>(null)
  const [notifications, setNotifications] = React.useState<NotificationEntry[]>([])

  const isWide = useIsWide()
  const saveTimersRef = React.useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  )
  const activePathRef = React.useRef<string | null>(activeDocPath)
  activePathRef.current = activeDocPath
  const latestMarkdownRef = React.useRef(markdown)
  latestMarkdownRef.current = markdown
  const parsedDocRef = React.useRef(parsedDoc)
  parsedDocRef.current = parsedDoc
  const userNameRef = React.useRef(userName)
  userNameRef.current = userName
  const openDocPathsRef = React.useRef(openDocPaths)
  openDocPathsRef.current = openDocPaths
  const dirtyPathsRef = React.useRef(dirtyPaths)
  dirtyPathsRef.current = dirtyPaths
  const activeBlockIdRef = React.useRef(activeBlockId)
  activeBlockIdRef.current = activeBlockId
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
    return () => {
      toaster.dismiss()
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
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
        return
      }
      const list = await api.listRevisions(docPath).catch(() => [])
      if (
        reqId !== revisionRequestIdRef.current ||
        activePathRef.current !== docPath
      ) {
        return
      }
      revisionsDocPathRef.current = docPath
      setRevisions(list)
      setRevisionCount(list.length)
      const cached = openTabCacheRef.current.get(docPath)
      if (cached) {
        cached.revisionCount = list.length
      }
    },
    [api]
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
        onApplied?: (doc: ComicScriptDocument) => void
      }
    ) => {
      const prevPath = activePathRef.current
      if (opts?.recordHistory !== false && prevPath && prevPath !== targetPath) {
        setHistoryBack((prev) => [...prev.slice(-24), prevPath])
        setHistoryForward([])
      }
      const nextDoc = opts?.parsedDoc ?? parseComicScript(content)
      setActiveDocPath(targetPath)
      setOpenDocPaths((prev) =>
        prev.includes(targetPath) ? prev : [...prev, targetPath]
      )
      syncDocumentState(content, nextDoc)
      setActiveBlockId(null)
      setCursorLine(1)
      setCursorCol(1)
      setSplitPageIndex(0)
      setMode(
        opts?.modeOverride ?? (isComicScript(nextDoc) ? "split" : "rich")
      )
      opts?.onApplied?.(nextDoc)
    },
    [syncDocumentState]
  )

  const openDocument = React.useCallback(
    async (
      docPath: string,
      opts?: {
        recordHistory?: boolean
        modeOverride?: EditorMode
        onApplied?: (doc: ComicScriptDocument) => void
      }
    ) => {
      const requestId = ++openRequestIdRef.current
      const shouldLoadRevisions = scmOpenRef.current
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
        if (requestId !== openRequestIdRef.current) return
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
            const nextDoc = parseComicScript(doc.content)
            openTabCacheRef.current.set(doc.path, {
              markdown: doc.content,
              parsedDoc: nextDoc,
              revisionCount: nextRevCount,
            })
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
        const [doc, revs] = await Promise.all([
          api.getDocument(docPath),
          shouldLoadRevisions
            ? api.listRevisions(docPath).catch(() => [] as RevisionSummary[])
            : Promise.resolve<RevisionSummary[] | null>(null),
        ])
        if (requestId !== openRequestIdRef.current) return
        const nextDoc = parseComicScript(doc.content)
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

  const refreshTree = React.useCallback(async () => {
    const nextTree = await api.getVaultTree()
    setTree(nextTree)
  }, [api])

  React.useEffect(() => {
    void refreshTree()
    void loadProfiles()
  }, [refreshTree, loadProfiles])

  const collab = useCollabSession({
    enabled: collabEnabled,
    docPath: activeDocPath,
    userName,
    onRemoteMarkdown: React.useCallback(
      (nextMd: string, docPath: string, deltaRange?: TextDeltaRange) => {
        if (docPath !== activePathRef.current) {
          const cached = openTabCacheRef.current.get(docPath)
          if (cached && cached.markdown !== nextMd) {
            openTabCacheRef.current.set(docPath, {
              ...cached,
              markdown: nextMd,
              parsedDoc: deltaRange
                ? reparseComicScriptIncremental(
                    cached.markdown,
                    cached.parsedDoc,
                    nextMd,
                    deltaRange
                  )
                : parseComicScript(nextMd),
            })
          }
          return
        }
        if (nextMd === latestMarkdownRef.current) {
          return
        }
        const nextDoc = deltaRange
          ? reparseComicScriptIncremental(
              latestMarkdownRef.current,
              parsedDocRef.current,
              nextMd,
              deltaRange
            )
          : parseComicScript(nextMd)
        const cached = openTabCacheRef.current.get(docPath)
        if (cached) {
          openTabCacheRef.current.set(docPath, {
            ...cached,
            markdown: nextMd,
            parsedDoc: nextDoc,
          })
        }
        syncDocumentState(nextMd, nextDoc)
      },
      [syncDocumentState]
    ),
  })
  const collabRef = React.useRef(collab)
  collabRef.current = collab

  const schedulePersist = React.useCallback(
    (docPath: string, nextContent: string) => {
      const timers = saveTimersRef.current
      const pending = timers.get(docPath)
      if (pending) clearTimeout(pending)
      timers.set(
        docPath,
        setTimeout(() => {
          timers.delete(docPath)
          api
            .saveDocument(docPath, {
              content: nextContent,
              author: userNameRef.current,
            })
            .then((saved) => {
              // Only clear dirty if no newer local edit landed meanwhile.
              if (
                docPath === activePathRef.current &&
                latestMarkdownRef.current !== nextContent
              ) {
                return
              }
              const cached = openTabCacheRef.current.get(docPath)
              if (cached) {
                openTabCacheRef.current.set(docPath, {
                  ...cached,
                  markdown: nextContent,
                  revisionCount: saved.revisionCount ?? cached.revisionCount,
                })
              }
              setDirtyPaths((prev) => {
                const next = new Set(prev)
                next.delete(docPath)
                return next
              })
            })
            .catch(() => {})
        }, 400)
      )
    },
    [api]
  )

  const handleMarkdownChange = React.useCallback(
    (nextMarkdown: string, meta?: MarkdownChangeMeta) => {
      const nextDoc =
        meta?.parsedDoc ??
        (meta?.patch
          ? reparseComicScriptIncremental(
              latestMarkdownRef.current,
              parsedDocRef.current,
              nextMarkdown,
              {
                start: meta.patch.index,
                oldEnd: meta.patch.index + meta.patch.remove,
                newEnd: meta.patch.index + meta.patch.insert.length,
              }
            )
          : parseComicScript(nextMarkdown))
      syncDocumentState(nextMarkdown, nextDoc)
      const currentPath = activePathRef.current
      if (!currentPath) return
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
      if (meta?.patch) {
        collabRef.current.applyTextPatch(meta.patch, "local-ui", nextMarkdown)
      } else {
        collabRef.current.setRemoteMarkdown(nextMarkdown, "local-ui")
      }
      if (!collabEnabled || collabRef.current.status !== "synced") {
        schedulePersist(currentPath, nextMarkdown)
      }
    },
    [collabEnabled, schedulePersist, syncDocumentState]
  )

  const handlePlainMarkdownChange = React.useCallback(
    (nextMarkdown: string) => {
      handleMarkdownChange(nextMarkdown)
    },
    [handleMarkdownChange]
  )

  const handleCreateDoc = React.useCallback(
    async (path: string, template: "script" | "note") => {
      const cleanName = path.replace(/^.*\//, "").replace(/\.md$/i, "") || "ch01"
      const content =
        template === "script"
          ? `---\nchapter: ${cleanName}\nsrc: ja\ntgt: vi\nstatus: draft\ntags:\n  - comic-tl\n---\n\n## Page 01\n\n### p01_001 \`bubble\`\n> \n\n`
          : `# ${cleanName}\n\n`
      const created = await api.createDocument({
        path,
        content,
        author: userNameRef.current,
        snapshotMessage: "Created document",
      })
      openRequestIdRef.current++
      const revReqId = ++revisionRequestIdRef.current
      const parsed = parseComicScript(created.content)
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
      const [nextTree, revs] = await Promise.all([
        api.getVaultTree(),
        shouldLoadRevisions
          ? api.listRevisions(created.path).catch(() => [] as RevisionSummary[])
          : Promise.resolve<RevisionSummary[] | null>(null),
      ])
      setTree(nextTree)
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
    },
    [api, applyLoadedDocument, notify]
  )

  const handleCloseDoc = React.useCallback(
    (docPath: string) => {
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
          setActiveDocPath(null)
          syncDocumentState("", parseComicScript(""))
          setRevisions([])
          setRevisionCount(0)
          // Keep keyboard focus deterministic instead of dropping to <body>.
          document.getElementById("main-editor")?.focus()
        }
      }
    },
    [openDocument, syncDocumentState]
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
      }
    ) => {
      const resolved = resolveJumpTarget(doc, target)
      if (resolved.line) {
        setCursorLine(resolved.line)
        setCursorCol(1)
      }
      if (resolved.blockId) {
        setActiveBlockId(resolved.blockId)
      }
      if (resolved.pageIndex !== undefined && resolved.pageIndex !== null) {
        setSplitPageIndex(resolved.pageIndex)
      }
      if (target.modeOverride) {
        setMode(target.modeOverride)
      }
      requestEditorFocus(resolved)
    },
    [requestEditorFocus]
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
        onApplied: (loadedDoc) => {
          applyJumpToDoc(loadedDoc, { line })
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
          onApplied: (loadedDoc) => {
            applyJumpToDoc(loadedDoc, jumpPayload)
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
      await api.deleteDocument(docPath)
      openTabCacheRef.current.delete(docPath)
      collabRef.current.evictDoc(docPath)
      const nextTree = await api.getVaultTree()
      setTree(nextTree)
      const nextDocs = openDocPathsRef.current.filter((item) => item !== docPath)
      setOpenDocPaths(nextDocs)
      if (activePathRef.current === docPath) {
        const next = nextDocs[0] ?? findFirstDocPath(nextTree)
        if (next) {
          await openDocument(next, { recordHistory: false })
        } else {
          openRequestIdRef.current++
          revisionRequestIdRef.current++
          revisionsDocPathRef.current = null
          setActiveDocPath(null)
          syncDocumentState("", parseComicScript(""))
          setRevisions([])
          setRevisionCount(0)
          document.getElementById("main-editor")?.focus()
        }
      }
      notify("Deleted document", docPath)
    },
    [api, notify, openDocument, syncDocumentState]
  )

  const handleCommitSnapshot = React.useCallback(
    async (message: string) => {
      const currentPath = activePathRef.current
      if (!currentPath) throw new Error("Open a document before saving a snapshot.")
      const content = latestMarkdownRef.current
      const saved = await api.saveDocument(currentPath, {
        content,
        author: userNameRef.current,
        snapshotMessage: message,
      })
      const prevCached = openTabCacheRef.current.get(currentPath)
      const nextRevCount =
        saved.revisionCount ?? (prevCached?.revisionCount ?? 0) + 1
      openTabCacheRef.current.set(currentPath, {
        markdown: content,
        parsedDoc: parsedDocRef.current,
        revisionCount: nextRevCount,
      })
      setDirtyPaths((prev) => {
        const next = new Set(prev)
        next.delete(currentPath)
        return next
      })
      if (scmOpenRef.current) {
        await loadRevisions(currentPath)
      } else {
        revisionsDocPathRef.current = null
        setRevisions([])
        setRevisionCount(nextRevCount)
      }
      notify("Saved snapshot", message)
    },
    [api, loadRevisions, notify]
  )

  const handleRestoreRevision = React.useCallback(
    async (revisionId: number) => {
      const currentPath = activePathRef.current
      if (!currentPath) return
      const restored = await api.restoreRevision(
        revisionId,
        currentPath,
        userNameRef.current
      )
      const restoredDoc = parseComicScript(restored.content)
      const prevCached = openTabCacheRef.current.get(currentPath)
      const nextRevCount =
        restored.revisionCount ?? (prevCached?.revisionCount ?? 0) + 1
      openTabCacheRef.current.set(currentPath, {
        markdown: restored.content,
        parsedDoc: restoredDoc,
        revisionCount: nextRevCount,
      })
      syncDocumentState(restored.content, restoredDoc)
      collabRef.current.evictDoc(currentPath, { reconnect: true })
      if (scmOpenRef.current) {
        await loadRevisions(currentPath)
      } else {
        revisionsDocPathRef.current = null
        setRevisions([])
        setRevisionCount(nextRevCount)
      }
      notify("Restored revision", `#${revisionId}`)
    },
    [api, loadRevisions, notify, syncDocumentState]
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
    setNewDocTemplate(template)
    setNewDocPath(template === "script" ? "chapters/ch02.md" : "notes/untitled.md")
    setNewDocOpen(true)
  }, [])

  const openCommandPalette = React.useCallback(() => {
    setCommandMounted(true)
    setCommandOpen(true)
  }, [])
  const openSettings = React.useCallback(() => {
    setSettingsMounted(true)
    setSettingsOpen(true)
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
    () => setPanelLayout((prev) => togglePanel(prev, "explorer")),
    { allowInInput: true, description: "Toggle Explorer Panel" }
  )
  useShortcut(
    "mod+j",
    () => setPanelLayout((prev) => togglePanel(prev, "validator")),
    { allowInInput: true, description: "Toggle Proof Validator Panel" }
  )
  useShortcut("mod+s", () => activeDocPath && setSnapshotOpen(true), {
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
      const doc = parsedDocRef.current
      handleMarkdownChange(
        serializeComicScript({
          ...doc,
          frontmatter: { ...doc.frontmatter, status },
        })
      )
    },
    [handleMarkdownChange]
  )

  const issues = React.useMemo(
    () =>
      activeDocPath && isComicScript(deferredParsedDoc)
        ? validateComicScript(deferredParsedDoc, activeDocPath)
        : [],
    [activeDocPath, deferredParsedDoc]
  )

  const outlineActive =
    panelLayout.left.activeId === "outline" ||
    panelLayout.right.activeId === "outline"
  const outline = React.useMemo(
    () =>
      activeDocPath && outlineActive
        ? extractComicScriptOutline(deferredParsedDoc)
        : [],
    [activeDocPath, deferredParsedDoc, outlineActive]
  )

  const activeBlock = React.useMemo<ScriptBlock | null>(() => {
    if (!activeBlockId) return null
    for (const page of parsedDoc.pages) {
      for (const block of page.blocks) {
        if (block.id === activeBlockId) return block
      }
    }
    return parsedDoc.orphanBlocks.find((b) => b.id === activeBlockId) ?? null
  }, [activeBlockId, parsedDoc])

  const updateActiveBlock = React.useCallback(
    (updater: (block: ScriptBlock) => ScriptBlock) => {
      const currentBlockId = activeBlockIdRef.current
      if (!currentBlockId) {
        notify("Select a script block first", "Focus any block in Split mode")
        return
      }
      const doc = parsedDocRef.current
      const currentMd = latestMarkdownRef.current
      for (let p = 0; p < doc.pages.length; p++) {
        const bIdx = doc.pages[p].blocks.findIndex(
          (block) => block.id === currentBlockId
        )
        if (bIdx !== -1) {
          const patched = patchComicScriptBlock(currentMd, doc, p, bIdx, updater)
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
      if (changed) handleMarkdownChange(serializeComicScript(nextDoc))
    },
    [handleMarkdownChange, notify]
  )

  const applyPrefixToActiveBlock = React.useCallback(
    (prefix: string) => {
      updateActiveBlock((block) => {
        const lines = block.tl.split("\n")
        lines[0] = applyStylePrefix(lines[0] ?? "", prefix, activeProfileRef.current)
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
    if (typeof document.execCommand === "function") {
      try {
        document.execCommand(command)
      } catch {
        // Browsers may refuse without a focused editable.
      }
    }
  }, [])

  const handleCopy = React.useCallback(async () => {
    const el = document.activeElement
    let text = ""
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
      text = el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0)
    }
    if (!text) text = window.getSelection()?.toString() ?? ""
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
  }, [notify])

  const handlePaste = React.useCallback(async () => {
    let text = ""
    try {
      text = (await navigator.clipboard?.readText()) ?? ""
    } catch {
      text = ""
    }
    if (!text) {
      notify("Clipboard unavailable", "Use your browser paste shortcut")
      return
    }
    if (modeRef.current === "rich" && richHandleRef.current) {
      richHandleRef.current.insertText(text)
      return
    }
    const el = document.activeElement
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
      const start = el.selectionStart ?? el.value.length
      const end = el.selectionEnd ?? start
      el.setRangeText(text, start, end, "end")
      el.dispatchEvent(new Event("input", { bubbles: true }))
      return
    }
    notify("No paste target", "Focus the editor, then paste again")
  }, [notify])

  const handleMenuAction = React.useCallback(
    (action: string) => {
      if (action.startsWith("panel:")) {
        const id = action.slice("panel:".length) as PanelId
        setPanelLayout((prev) => togglePanel(prev, id))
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
          if (currentPath) setSnapshotOpen(true)
          break
        case "delete-active-doc":
          if (currentPath) setDeleteTarget(currentPath)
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
        case "add-block":
          if (currentPath && isComicScript(parsedDocRef.current)) {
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
            handleMarkdownChange(serializeComicScript({ ...doc, pages }))
            setActiveBlockId(newId)
            setSplitPageIndex(pages.indexOf(page))
          }
          break
        case "add-page":
          if (currentPath) {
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
            handleMarkdownChange(serializeComicScript({ ...doc, pages }))
            setSplitPageIndex(pages.length - 1)
          }
          break
        case "toggle-skip":
          updateActiveBlock((block) => ({ ...block, skip: !block.skip }))
          break
        case "run-validate":
          setPanelLayout((prev) => focusPanel(prev, "validator"))
          break
        case "panels-reset":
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
        case "open-file":
          openCommandPalette()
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
      requestNewDoc,
      runEditorCommand,
      updateActiveBlock,
    ]
  )

  const handleSelectProfile = React.useCallback(
    async (id: string) => {
      await api.activateTyperProfile(id)
      await loadProfiles()
    },
    [api, loadProfiles]
  )

  const handleImportProfile = React.useCallback(
    async (name: string, json: unknown) => {
      await api.importTyperProfile({ name, json, activate: true })
      await loadProfiles()
    },
    [api, loadProfiles]
  )

  const handleCreateDocumentFromImport = React.useCallback(
    async (path: string, content: string) => {
      const created = await api.createDocument({
        path,
        content,
        author: userNameRef.current,
        snapshotMessage: "Imported from legacy script",
      })
      openRequestIdRef.current++
      const revReqId = ++revisionRequestIdRef.current
      const parsed = parseComicScript(created.content)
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
      const [nextTree, revs] = await Promise.all([
        api.getVaultTree(),
        shouldLoadRevisions
          ? api.listRevisions(created.path).catch(() => [] as RevisionSummary[])
          : Promise.resolve<RevisionSummary[] | null>(null),
      ])
      setTree(nextTree)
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
      notify("Imported legacy script", created.path)
    },
    [api, applyLoadedDocument, notify]
  )

  const inspectorContext = React.useMemo<PluginInspectorContext>(
    () => ({
      docPath: activeDocPath,
      markdown: deferredMarkdown,
      parsedDoc: deferredParsedDoc,
      srcLang: normalizeBcp47Lang(deferredParsedDoc.frontmatter.src),
      tlLang: normalizeBcp47Lang(deferredParsedDoc.frontmatter.tgt),
      issues,
      onChangeMarkdown: handlePlainMarkdownChange,
      activeBlockId,
      activeProfile,
      profiles,
      onSelectProfile: handleSelectProfile,
      onImportProfile: handleImportProfile,
      onApplyPrefixToActiveBlock: applyPrefixToActiveBlock,
      onCreateDocumentFromImport: handleCreateDocumentFromImport,
      notify,
    }),
    [
      activeBlockId,
      activeDocPath,
      activeProfile,
      applyPrefixToActiveBlock,
      deferredMarkdown,
      deferredParsedDoc,
      handleCreateDocumentFromImport,
      handleImportProfile,
      handlePlainMarkdownChange,
      handleSelectProfile,
      issues,
      notify,
      profiles,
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
      const doc = parsedDocRef.current
      const currentMode = modeRef.current
      if (currentMode === "markdown" || currentMode === "rich") {
        applyJumpToDoc(doc, { blockId: symbol.blockId, line: symbol.line })
        return
      }
      const resolved = resolveJumpTarget(doc, {
        blockId: symbol.blockId,
        line: symbol.line,
      })
      const needsMarkdown =
        !resolved.blockId &&
        resolved.pageIndex === undefined &&
        !resolved.frontmatterField
      applyJumpToDoc(doc, {
        blockId: symbol.blockId,
        line: symbol.line,
        modeOverride: needsMarkdown ? "markdown" : undefined,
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
        <ExplorerPanel
          tree={tree}
          openDocPaths={openDocPaths}
          dirtyPaths={dirtyPaths}
          activeDocPath={activeDocPath}
          editorMode={mode}
          scriptStatus={scriptStatus}
          onSetStatus={handleSetStatus}
          onSelectDoc={handleSelectDocWithLine}
          onCloseDoc={handleCloseDoc}
          onRequestDelete={setDeleteTarget}
          onOpenNewDoc={requestNewDoc}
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
      requestNewDoc,
    ]
  )

  const searchBody = React.useMemo(
    () =>
      searchOpen ? (
        <SearchPanel api={api} onSelectDoc={handleSelectDocWithLine} />
      ) : null,
    [searchOpen, api, handleSelectDocWithLine]
  )

  const scmBody = React.useMemo(
    () =>
      scmOpen ? (
        <ScmPanel
          api={api}
          activeDocPath={activeDocPath}
          markdown={scmMarkdown}
          revisions={revisions}
          onCommitSnapshot={handleCommitSnapshot}
          onRestoreRevision={handleRestoreRevision}
          onDiffOpenChange={setScmDiffOpen}
        />
      ) : null,
    [
      scmOpen,
      api,
      activeDocPath,
      scmMarkdown,
      revisions,
      handleCommitSnapshot,
      handleRestoreRevision,
    ]
  )

  const extensionsBody = React.useMemo(
    () => (extensionsOpen ? <ExtensionsPanel /> : null),
    [extensionsOpen]
  )

  const validatorBody = React.useMemo(
    () =>
      validatorOpen ? (
        <ValidatorPanel
          issues={issues}
          inspectorContext={inspectorContext}
          onSelectDoc={handleSelectDocWithLine}
          onJumpToIssue={handleJumpToIssue}
          activeBlockId={activeBlockId}
        />
      ) : null,
    [
      validatorOpen,
      issues,
      inspectorContext,
      handleSelectDocWithLine,
      handleJumpToIssue,
      activeBlockId,
    ]
  )

  const typerBody = React.useMemo(
    () =>
      typerOpen ? (
        <TyperPanel
          parsedDoc={deferredParsedDoc}
          activeDocPath={activeDocPath}
          inspectorContext={inspectorContext}
          onNotify={notify}
        />
      ) : null,
    [typerOpen, deferredParsedDoc, activeDocPath, inspectorContext, notify]
  )

  const outlineBody = React.useMemo(
    () =>
      outlineOpen ? (
        <OutlinePanel
          outline={outline}
          onJumpToOutline={handleJumpToOutline}
          activeBlockId={activeBlockId}
        />
      ) : null,
    [outlineOpen, outline, handleJumpToOutline, activeBlockId]
  )

  const collabBody = React.useMemo(
    () =>
      collabOpen ? (
        <CollabPanel
          awarenessStore={collab.awarenessStore}
          syncStatus={collab.status}
          activeDocPath={activeDocPath}
        />
      ) : null,
    [collabOpen, collab.awarenessStore, collab.status, activeDocPath]
  )

  const datasetBody = React.useMemo(
    () =>
      datasetOpen ? (
        <DatasetPanel
          parsedDoc={deferredParsedDoc}
          activeDocPath={activeDocPath}
          issues={issues}
          onNotify={notify}
        />
      ) : null,
    [datasetOpen, deferredParsedDoc, activeDocPath, issues, notify]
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
  const handleTogglePanel = React.useCallback(
    (id: PanelId) => setPanelLayout((prev) => togglePanel(prev, id)),
    []
  )
  const handleCursorChange = React.useCallback((line: number, col: number) => {
    setCursorLine((prevLine) => (prevLine === line ? prevLine : line))
    setCursorCol((prevCol) => (prevCol === col ? prevCol : col))
  }, [])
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
  const handleFocusBlock = React.useCallback((blockId: string) => {
    setActiveBlockId(blockId)
    collabRef.current.setActiveBlockAwareness(blockId)
  }, [])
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
      const nextTree = await api.getVaultTree()
      setTree(nextTree)
      notify("Uploaded asset", uploaded.path)
      return uploaded
    },
    [api, notify]
  )
  const handleOpenWikilink = React.useCallback(
    (target: string) => {
      const match = findMatchingDoc(treeRef.current, target)
      if (match) void openDocument(match)
      else notify("Target not found in vault", `[[${target}]]`)
    },
    [openDocument, notify]
  )

  return (
    <div className="havoc-shell flex h-dvh w-full flex-col overflow-hidden bg-[var(--havoc-pasteboard-bg)] text-[var(--ui-foreground)]">
      <a href="#main-editor" className="havoc-skip-link">
        Skip to editor
      </a>
      <CollabStatusLiveRegion
        status={collab.status}
        awarenessStore={collab.awarenessStore}
      />
      <TitleBar
        theme={theme}
        activeDocPath={activeDocPath}
        mode={mode}
        cursorLine={cursorLine}
        cursorCol={cursorCol}
        pageIndex={splitPageIndex}
        pageCount={parsedDoc.pages.length}
        activeBlockId={activeBlockId}
        issueCount={issues.length}
        syncStatus={collab.status}
        awarenessStore={collab.awarenessStore}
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

      <EditorToolbar
        mode={mode}
        onModeChange={setMode}
        hasDoc={activeDocPath !== null}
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
        hasActiveBlock={activeBlock !== null}
        activeBlockType={activeBlock?.type ?? "bubble"}
        activeBlockSkip={activeBlock?.skip ?? false}
        prefixItems={prefixItems}
        onSetBlockType={handleSetBlockType}
        onToggleBlockSkip={handleToggleBlockSkip}
        onApplyPrefix={applyPrefixToActiveBlock}
        richFormat={richFormat}
        onRichFormat={handleRichFormat}
        onRichBlockType={handleRichBlockType}
        onRichInsert={handleRichInsert}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <PanelRail
          side="left"
          order={panelLayout.order.left}
          activeId={leftActive}
          issueCount={issues.length}
          revisionCount={revisionCount}
          userName={userName}
          awarenessStore={collab.awarenessStore}
          syncStatus={collab.status}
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
              <EditorArea
                openDocPaths={openDocPaths}
                dirtyPaths={dirtyPaths}
                activeDocPath={activeDocPath}
                markdown={markdown}
                parsedDoc={parsedDoc}
                mode={mode}
                wordWrap={wordWrap}
                activeProfile={isEnabled("typer-studio") ? activeProfile : null}
                activeBlockId={activeBlockId}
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

      <Dialog open={snapshotOpen} onOpenChange={(open) => {
        if (snapshotSaving) return
        setSnapshotOpen(open)
        if (!open) setSnapshotError("")
      }}>
        <DialogBackdrop />
        <DialogContent>
          <DialogTitle>Save Revision Snapshot</DialogTitle>
          <DialogDescription>
            Records an immutable checkpoint of {activeDocPath ?? "active file"} in
            version history.
          </DialogDescription>
          <form
            onSubmit={async (event) => {
              event.preventDefault()
              if (snapshotSaving) return
              setSnapshotError("")
              setSnapshotSaving(true)
              try {
                await handleCommitSnapshot(snapshotMsg.trim() || "Manual checkpoint")
                setSnapshotMsg("")
                setSnapshotOpen(false)
              } catch (err) {
                setSnapshotError(err instanceof Error ? err.message : "Could not save the snapshot. Try again.")
              } finally {
                setSnapshotSaving(false)
              }
            }}
          >
            <Field className="mt-3" invalid={Boolean(snapshotError)}>
              <FieldLabel>Snapshot Message</FieldLabel>
              <Input
                value={snapshotMsg}
                readOnly={snapshotSaving}
                onValueChange={(value) => {
                  setSnapshotMsg(value)
                  setSnapshotError("")
                }}
                placeholder="Finished Page 01 translation"
                aria-invalid={Boolean(snapshotError)}
                aria-describedby={snapshotError ? snapshotErrorId : undefined}
              />
              <InlineFormError id={snapshotErrorId} message={snapshotError} />
            </Field>
            <div className="mt-4 flex justify-end gap-2">
              <DialogClose disabled={snapshotSaving}>Cancel</DialogClose>
              <Button type="submit" data-variant="solid" disabled={snapshotSaving}>
                Commit Snapshot
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={newDocOpen}
        onOpenChange={(open) => {
          if (newDocSaving) return
          setNewDocOpen(open)
          if (!open) setNewDocError("")
        }}
      >
        <DialogBackdrop />
        <DialogContent>
          <DialogTitle>Create New Document</DialogTitle>
          <DialogDescription>
            Choose a vault path and template for the new Markdown file.
          </DialogDescription>
          <form
            noValidate
            className="mt-3 flex flex-col gap-3"
            onSubmit={async (event) => {
              event.preventDefault()
              if (newDocSaving) return
              const path = newDocPath.trim()
              const invalidPath = /^[\\/]|^[A-Za-z]:/.test(path) ||
                path.includes("\0") || path.split(/[\\/]/).some((part) => part.startsWith("."))
              if (!path || invalidPath || !/\.md$/i.test(path)) {
                setNewDocError("Enter a relative vault path such as chapters/ch02.md, without hidden folders or .. segments.")
                return
              }
              setNewDocError("")
              setNewDocSaving(true)
              try {
                await handleCreateDoc(path, newDocTemplate)
                setNewDocOpen(false)
              } catch (err) {
                setNewDocError(err instanceof Error ? err.message : "Could not create the document. Check the path and try again.")
              } finally {
                setNewDocSaving(false)
              }
            }}
          >
            <Field invalid={Boolean(newDocError)}>
              <FieldLabel>Document Path</FieldLabel>
              <Input
                value={newDocPath}
                required
                readOnly={newDocSaving}
                onValueChange={(value) => {
                  setNewDocPath(value)
                  setNewDocError("")
                }}
                placeholder="chapters/ch02.md"
                aria-invalid={Boolean(newDocError)}
                aria-describedby={newDocError ? newDocErrorId : undefined}
              />
              <InlineFormError id={newDocErrorId} message={newDocError} />
            </Field>
            <Field>
              <FieldLabel>Document Template</FieldLabel>
              <Select
                items={TEMPLATE_ITEMS}
                value={newDocTemplate}
                onValueChange={(value) => {
                  if (value === "script" || value === "note") {
                    setNewDocTemplate(value)
                  }
                }}
              >
                <SelectTrigger aria-label="Document Template">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TEMPLATE_ITEMS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <div className="mt-1 flex justify-end gap-2">
              <DialogClose disabled={newDocSaving}>Cancel</DialogClose>
              <Button type="submit" data-variant="solid" disabled={newDocSaving}>
                Create File
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>Delete this document?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently deletes <strong>{deleteTarget}</strong> and its
            revision history from the server.
          </AlertDialogDescription>
          <div className="mt-4 flex justify-end gap-2">
            <AlertDialogClose>Cancel</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              data-variant="solid"
              data-agent-confirm={`Permanently deletes ${deleteTarget} and its revision history`}
              onClick={() => {
                const target = deleteTarget
                setDeleteTarget(null)
                if (target) void handleDeleteDoc(target)
              }}
            >
              Confirm Delete
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>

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
      <HavocWorkbench api={api} collabEnabled={collabEnabled} />
    </PluginProvider>
  )
}
