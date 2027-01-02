import {
  exportToTyperScript,
  extractDatasetPairs,
  type ComicScriptDocument,
  type DatasetExtractionResult,
  type ValidationIssue,
} from "@havoc/shared"
import { Button } from "@ui-sdk/react/button"
import { AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger } from "@ui-sdk/react/alert-dialog"
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@ui-sdk/react/collapsible"
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field"
import { Input } from "@ui-sdk/react/input"
import { Switch, SwitchThumb } from "@ui-sdk/react/switch"
import {
  Select,
  SelectContent,
} from "@ui-sdk/react/select"
import { Toggle } from "@ui-sdk/react/toggle"
import {
  AlertTriangleIcon,
  BookmarkPlusIcon,
  CaseSensitiveIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  FileCode2Icon,
  FilePlus2Icon,
  FileTextIcon,
  FolderIcon,
  ImageIcon,
  RotateCcwIcon,
  ScrollTextIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
  HistoryIcon as TimelineIcon,
} from "lucide-react"
import * as React from "react"
import { formatLabelInName, normalizeBcp47Lang } from "../lib/a11y"
import {
  getVirtualItemAriaProps,
  getVirtualTreeItemAriaProps,
  useVirtualItemTabIndex,
  useVirtualWindow,
  type VirtualRovingStore,
} from "../lib/useVirtualWindow"
import {
  useActiveBlockId,
  useIsBlockActive,
  type ActiveBlockStore,
} from "../lib/activeBlockStore"
import { InlineFormError } from "./InlineFormError"
import { LabeledSelectTrigger } from "./LabeledSelectTrigger"
import { PagedTextPreview } from "./PagedTextPreview"
import { WorkbenchSelectItem } from "./WorkbenchSelectItem"
import { useAsyncFormFocus } from "../hooks/useAsyncFormFocus"
import type {
  ApiClient,
  RevisionDetail,
  RevisionSummary,
  VaultSearchResult,
  VaultTreeNode,
} from "../lib/api"
import {
  useCollabPeers,
  type AwarenessPeerStore,
  type CollabPeer,
  type SyncStatus,
} from "../lib/collabStore"
import { usePlugins, type PluginInspectorContext } from "../plugins/registry"
import type { OutlineSymbol, PanelId } from "./types"

export interface ExplorerPanelProps {
  tree: VaultTreeNode[]
  openDocPaths: string[]
  dirtyPaths: ReadonlySet<string>
  activeDocPath: string | null
  editorMode?: "split" | "rich" | "markdown"
  scriptStatus: string
  onSetStatus: (status: string) => void
  onSelectDoc: (path: string, line?: number) => void
  onCloseDoc: (path: string) => void
  onRequestDelete: (path: string) => void
  onOpenNewDoc: (template: "script" | "note") => void
}

export interface SearchPanelProps {
  api: ApiClient
  onSelectDoc: (path: string, line?: number) => void
}

export interface ScmPanelProps {
  api: ApiClient
  activeDocPath: string | null
  markdown: string
  revisions: RevisionSummary[]
  revisionsError?: string | null
  revisionsLoading?: boolean
  onCommitSnapshot: (message: string) => Promise<void>
  onRestoreRevision: (id: number) => Promise<void>
  onRetryRevisions?: () => void
  onDiffOpenChange?: (open: boolean) => void
}

export interface ValidatorPanelProps {
  issues: ValidationIssue[]
  inspectorContext: PluginInspectorContext
  onSelectDoc: (path: string, line?: number) => void
  onJumpToIssue?: (issue: ValidationIssue) => void
  activeBlockId?: string | null
  activeBlockStore?: ActiveBlockStore
}

export interface TyperPanelProps {
  parsedDoc: ComicScriptDocument
  activeDocPath: string | null
  inspectorContext: PluginInspectorContext
  onNotify: (title: string, description?: string) => void
}

export interface OutlinePanelProps {
  outline: OutlineSymbol[]
  onJumpToOutline: (symbol: OutlineSymbol) => void
  activeBlockId?: string | null
  activeBlockStore?: ActiveBlockStore
}

export interface CollabPanelProps {
  awarenessStore?: AwarenessPeerStore
  peers?: CollabPeer[]
  syncStatus: SyncStatus
  activeDocPath: string | null
}

export interface DatasetPanelProps {
  parsedDoc: ComicScriptDocument
  getParsedDoc?: () => ComicScriptDocument
  activeDocPath: string | null
  issues: ValidationIssue[]
  onNotify: (title: string, description?: string) => void
}

export interface PanelBodyProps {
  panelId: PanelId
  tree: VaultTreeNode[]
  openDocPaths: string[]
  dirtyPaths: ReadonlySet<string>
  activeDocPath: string | null
  editorMode?: "split" | "rich" | "markdown"
  markdown: string
  parsedDoc: ComicScriptDocument
  issues: ValidationIssue[]
  outline: OutlineSymbol[]
  revisions: RevisionSummary[]
  api: ApiClient
  inspectorContext: PluginInspectorContext
  awarenessStore?: AwarenessPeerStore
  peers?: CollabPeer[]
  syncStatus: SyncStatus
  activeBlockId?: string | null
  activeBlockStore?: ActiveBlockStore
  scriptStatus: string
  onSetStatus: (status: string) => void
  onSelectDoc: (path: string, line?: number) => void
  onCloseDoc: (path: string) => void
  onRequestDelete: (path: string) => void
  onOpenNewDoc: (template: "script" | "note") => void
  onCommitSnapshot: (message: string) => Promise<void>
  onRestoreRevision: (id: number) => Promise<void>
  onDiffOpenChange?: (open: boolean) => void
  onJumpToOutline: (symbol: OutlineSymbol) => void
  onJumpToIssue?: (issue: ValidationIssue) => void
  onNotify: (title: string, description?: string) => void
}

const REVISION_DATE_FORMAT =
  typeof Intl !== "undefined" && typeof Intl.DateTimeFormat === "function"
    ? new Intl.DateTimeFormat(undefined, {
        dateStyle: "short",
        timeStyle: "medium",
      })
    : null

function formatRevisionTimestamp(createdAt: number | string): string {
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) return ""
  if (REVISION_DATE_FORMAT) {
    try {
      return REVISION_DATE_FORMAT.format(date)
    } catch {
      // Fall back to Date#toLocaleString if Intl formatting fails.
    }
  }
  return date.toLocaleString()
}

const STATUS_ITEMS = [
  { value: "draft", label: "draft" },
  { value: "in-review", label: "in-review" },
  { value: "done", label: "done" },
]

export function computeLineDiff(
  oldText: string,
  newText: string,
  maxRows = 120
): Array<{ kind: "same" | "add" | "del"; text: string }> {
  const out: Array<{ kind: "same" | "add" | "del"; text: string }> = []
  if (maxRows <= 0) return out
  let oldPos = 0
  let newPos = 0
  let oldDone = false
  let newDone = false

  while ((!oldDone || !newDone) && out.length < maxRows) {
    let a: string | undefined
    if (!oldDone) {
      const nl = oldText.indexOf("\n", oldPos)
      if (nl === -1) {
        a = oldText.slice(oldPos)
        oldDone = true
      } else {
        a = oldText.slice(oldPos, nl)
        oldPos = nl + 1
      }
    }

    let b: string | undefined
    if (!newDone) {
      const nl = newText.indexOf("\n", newPos)
      if (nl === -1) {
        b = newText.slice(newPos)
        newDone = true
      } else {
        b = newText.slice(newPos, nl)
        newPos = nl + 1
      }
    }

    if (a === b && a !== undefined) {
      out.push({ kind: "same", text: a })
    } else {
      if (a !== undefined && out.length < maxRows) {
        out.push({ kind: "del", text: a })
      }
      if (b !== undefined && out.length < maxRows) {
        out.push({ kind: "add", text: b })
      }
    }
  }

  return out
}

const EXPLORER_SMALL_VAULT_MAX_DOCS = 100
const EXPLORER_ROW_HEIGHT_REM = 1.5
const EXPLORER_FALLBACK_ROW_HEIGHT = 24
const EXPLORER_ROW_GAP = 2
const EXPLORER_OVERSCAN = 6

function countVaultDocs(nodes: VaultTreeNode[]): number {
  let count = 0
  const stack = [...nodes]
  while (stack.length > 0) {
    const node = stack.pop()!
    if (node.kind === "doc") {
      count += 1
    } else if (node.children) {
      for (const child of node.children) {
        stack.push(child)
      }
    }
  }
  return count
}

function collectAncestorFolderPaths(activeDocPath: string | null): string[] {
  if (!activeDocPath) return []
  const ancestors: string[] = []
  let slash = activeDocPath.indexOf("/")
  while (slash !== -1) {
    ancestors.push(activeDocPath.slice(0, slash))
    slash = activeDocPath.indexOf("/", slash + 1)
  }
  return ancestors
}

function buildInitialExpandedPaths(
  tree: VaultTreeNode[],
  activeDocPath: string | null,
  smallVault: boolean
): Set<string> {
  const expanded = new Set<string>(collectAncestorFolderPaths(activeDocPath))
  if (smallVault) {
    for (const node of tree) {
      if (node.kind === "folder") {
        expanded.add(node.path)
      }
    }
  }
  return expanded
}

interface FlatVaultRow {
  kind: "folder" | "doc"
  node: VaultTreeNode
  path: string
  depth: number
  level: number
  setSize: number
  posInSet: number
  parentPath: string | null
  isExpanded: boolean
}

function flattenVisibleVaultTree(
  nodes: VaultTreeNode[],
  expandedPaths: ReadonlySet<string>
): FlatVaultRow[] {
  const rows: FlatVaultRow[] = []
  const walk = (
    list: VaultTreeNode[],
    depth: number,
    parentPath: string | null
  ) => {
    const setSize = list.length
    const level = depth + 1
    for (let siblingIdx = 0; siblingIdx < list.length; siblingIdx++) {
      const node = list[siblingIdx]
      const posInSet = siblingIdx + 1
      if (node.kind === "folder") {
        const isExpanded = expandedPaths.has(node.path)
        rows.push({
          kind: "folder",
          node,
          path: node.path,
          depth,
          level,
          setSize,
          posInSet,
          parentPath,
          isExpanded,
        })
        if (isExpanded && node.children && node.children.length > 0) {
          walk(node.children, depth + 1, node.path)
        }
      } else {
        rows.push({
          kind: "doc",
          node,
          path: node.path,
          depth,
          level,
          setSize,
          posInSet,
          parentPath,
          isExpanded: false,
        })
      }
    }
  }
  walk(nodes, 0, null)
  return rows
}

function isVaultDescendantPath(
  candidatePath: string,
  folderPath: string
): boolean {
  return candidatePath.startsWith(`${folderPath}/`)
}

function readTreeVirtualIndex(
  target: EventTarget | null,
  container: HTMLElement | null,
  rowCount: number
): number | null {
  if (!(target instanceof HTMLElement) || !container) return null
  const itemEl = target.closest<HTMLElement>("[data-virtual-index]")
  if (!itemEl || !container.contains(itemEl)) return null
  const raw = itemEl.getAttribute("data-virtual-index")
  if (raw === null) return null
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isInteger(parsed) || parsed < 0 || parsed >= rowCount) {
    return null
  }
  return parsed
}

export interface ExplorerTreeNodeProps {
  node: VaultTreeNode
  depth: number
  level?: number
  setSize?: number
  posInSet?: number
  isExpanded?: boolean
  smallVault?: boolean
  activeDocPath: string | null
  onToggleFolder?: (path: string) => void
  onSelectDoc: (path: string, line?: number) => void
  virtualIndex?: number
  rovingStore?: VirtualRovingStore
}

function areExplorerTreeNodePropsEqual(
  prev: ExplorerTreeNodeProps,
  next: ExplorerTreeNodeProps
): boolean {
  if (
    prev.node !== next.node ||
    prev.depth !== next.depth ||
    prev.level !== next.level ||
    prev.setSize !== next.setSize ||
    prev.posInSet !== next.posInSet ||
    prev.isExpanded !== next.isExpanded ||
    prev.smallVault !== next.smallVault ||
    prev.onToggleFolder !== next.onToggleFolder ||
    prev.onSelectDoc !== next.onSelectDoc ||
    prev.virtualIndex !== next.virtualIndex ||
    prev.rovingStore !== next.rovingStore
  ) {
    return false
  }
  if (prev.activeDocPath === next.activeDocPath) return true
  if (next.node.kind === "folder") {
    const prefix = `${next.node.path}/`
    const prevInside = Boolean(prev.activeDocPath?.startsWith(prefix))
    const nextInside = Boolean(next.activeDocPath?.startsWith(prefix))
    return !prevInside && !nextInside
  }
  return (
    prev.activeDocPath !== next.node.path &&
    next.activeDocPath !== next.node.path
  )
}

export const ExplorerTreeNode = React.memo(function ExplorerTreeNodeInner({
  node,
  depth,
  level,
  setSize,
  posInSet,
  isExpanded = false,
  activeDocPath,
  onToggleFolder,
  onSelectDoc,
  virtualIndex,
  rovingStore,
}: ExplorerTreeNodeProps) {
  const tabIndex = useVirtualItemTabIndex(
    rovingStore,
    virtualIndex ?? -1,
    0
  )
  const resolvedLevel = level ?? depth + 1
  const resolvedSetSize = setSize ?? 1
  const resolvedPosInSet = posInSet ?? 1
  const indentStyle =
    depth > 0
      ? { paddingInlineStart: `calc(${depth} * 0.875rem + 0.5rem)` }
      : undefined

  if (node.kind === "folder") {
    const treeItemAriaProps = getVirtualTreeItemAriaProps({
      level: resolvedLevel,
      setSize: resolvedSetSize,
      posInSet: resolvedPosInSet,
      isExpanded,
    })
    return (
      <Button
        type="button"
        tabIndex={tabIndex}
        data-virtual-index={virtualIndex}
        {...treeItemAriaProps}
        data-open={isExpanded ? "" : undefined}
        onClick={() => onToggleFolder?.(node.path)}
        style={indentStyle}
        className="flex min-h-6 h-6 w-full min-w-0 items-center justify-start gap-1 rounded border-0 bg-transparent px-1 py-1 text-left text-xs font-medium text-[var(--ui-secondary-foreground)] hover:bg-[var(--ui-secondary)]"
      >
        <ChevronRightIcon
          className="size-3.5 shrink-0 transition-transform motion-reduce:transition-none in-data-open:rotate-90"
          aria-hidden="true"
        />
        <FolderIcon
          className="size-3.5 shrink-0 text-[var(--ui-primary)]"
          aria-hidden="true"
        />
        <span className="truncate">{node.name}</span>
      </Button>
    )
  }

  const isActive = node.path === activeDocPath
  const treeItemAriaProps = getVirtualTreeItemAriaProps({
    level: resolvedLevel,
    setSize: resolvedSetSize,
    posInSet: resolvedPosInSet,
  })

  return (
    <Button
      tabIndex={tabIndex}
      data-virtual-index={virtualIndex}
      {...treeItemAriaProps}
      aria-label={`Open ${node.path}`}
      data-active={isActive ? "" : undefined}
      aria-current={isActive ? "page" : undefined}
      onClick={() => onSelectDoc(node.path)}
      style={indentStyle}
      className={`havoc-sidebar-row min-h-6 h-6 w-full min-w-0 justify-start gap-1.5 ps-2 pe-1 text-left text-xs ${
        isActive
          ? "bg-[var(--ui-secondary)] font-semibold text-[var(--ui-foreground)]"
          : "bg-transparent font-normal text-[var(--ui-secondary-foreground)] hover:bg-[var(--ui-secondary)]"
      }`}
    >
      {node.docKind === "script" ? (
        <ScrollTextIcon
          className="size-3.5 shrink-0 text-[var(--ui-primary)]"
          aria-hidden="true"
        />
      ) : (
        <FileTextIcon
          className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]"
          aria-hidden="true"
        />
      )}
      <span className="truncate">{node.name}</span>
    </Button>
  )
}, areExplorerTreeNodePropsEqual)
ExplorerTreeNode.displayName = "ExplorerTreeNode"

export interface ExplorerVaultTreeProps {
  tree: VaultTreeNode[]
  activeDocPath: string | null
  onSelectDoc: (path: string, line?: number) => void
}

export const ExplorerVaultTree = React.memo(function ExplorerVaultTree({
  tree,
  activeDocPath,
  onSelectDoc,
}: ExplorerVaultTreeProps) {
  const smallVault = React.useMemo(
    () => countVaultDocs(tree) <= EXPLORER_SMALL_VAULT_MAX_DOCS,
    [tree]
  )

  const [expandedPaths, setExpandedPaths] = React.useState<Set<string>>(() =>
    buildInitialExpandedPaths(tree, activeDocPath, smallVault)
  )
  const initializedNonEmptyTreeRef = React.useRef(tree.length > 0)
  const prevActiveDocPathRef = React.useRef(activeDocPath)

  React.useEffect(() => {
    if (!initializedNonEmptyTreeRef.current && tree.length > 0) {
      initializedNonEmptyTreeRef.current = true
      if (smallVault) {
        setExpandedPaths((prev) => {
          let changed = false
          const next = new Set(prev)
          for (const node of tree) {
            if (node.kind === "folder" && !next.has(node.path)) {
              next.add(node.path)
              changed = true
            }
          }
          return changed ? next : prev
        })
      }
    }
  }, [tree, smallVault])

  React.useEffect(() => {
    if (prevActiveDocPathRef.current === activeDocPath) return
    prevActiveDocPathRef.current = activeDocPath
    const ancestors = collectAncestorFolderPaths(activeDocPath)
    if (ancestors.length === 0) return
    setExpandedPaths((prev) => {
      let missing = false
      for (const ancestor of ancestors) {
        if (!prev.has(ancestor)) {
          missing = true
          break
        }
      }
      if (!missing) return prev
      const next = new Set(prev)
      for (const ancestor of ancestors) {
        next.add(ancestor)
      }
      return next
    })
  }, [activeDocPath])

  const flatRows = React.useMemo(
    () => flattenVisibleVaultTree(tree, expandedPaths),
    [tree, expandedPaths]
  )

  const {
    scrollRef,
    scrollElementRef,
    mountedIndices,
    totalHeight,
    getItemOffset,
    rovingStore,
    containerProps,
    focusIndex,
  } = useVirtualWindow({
    count: flatRows.length,
    rowHeightRem: EXPLORER_ROW_HEIGHT_REM,
    fallbackRowHeight: EXPLORER_FALLBACK_ROW_HEIGHT,
    gap: EXPLORER_ROW_GAP,
    overscan: EXPLORER_OVERSCAN,
    enableFocusNavigation: true,
  })

  const flatRowsRef = React.useRef(flatRows)
  flatRowsRef.current = flatRows

  const expandedPathsRef = React.useRef(expandedPaths)
  expandedPathsRef.current = expandedPaths

  const focusIndexRef = React.useRef(focusIndex)
  focusIndexRef.current = focusIndex

  const expandFolder = React.useCallback((folderPath: string) => {
    setExpandedPaths((prev) => {
      if (prev.has(folderPath)) return prev
      const next = new Set(prev)
      next.add(folderPath)
      return next
    })
  }, [])

  const collapseFolderSafely = React.useCallback(
    (folderPath: string) => {
      const rows = flatRowsRef.current
      const folderIndex = rows.findIndex(
        (candidate) =>
          candidate.kind === "folder" && candidate.path === folderPath
      )
      if (folderIndex !== -1) {
        const domActiveIndex =
          typeof document !== "undefined"
            ? readTreeVirtualIndex(
                document.activeElement,
                scrollElementRef.current,
                rows.length
              )
            : null
        const rovingIndex = rovingStore.getActiveIndex()
        const domRow = domActiveIndex !== null ? rows[domActiveIndex] : null
        const rovingRow = rovingIndex !== null ? rows[rovingIndex] : null
        const activeIsDescendant =
          (domRow !== null && isVaultDescendantPath(domRow.path, folderPath)) ||
          (rovingRow !== null &&
            isVaultDescendantPath(rovingRow.path, folderPath))
        if (activeIsDescendant) {
          focusIndexRef.current(folderIndex)
        }
      }
      setExpandedPaths((prev) => {
        if (!prev.has(folderPath)) return prev
        const next = new Set(prev)
        next.delete(folderPath)
        return next
      })
    },
    [rovingStore, scrollElementRef]
  )

  const handleToggleFolder = React.useCallback(
    (folderPath: string) => {
      if (expandedPathsRef.current.has(folderPath)) {
        collapseFolderSafely(folderPath)
      } else {
        expandFolder(folderPath)
      }
    },
    [collapseFolderSafely, expandFolder]
  )

  const handleTreeKeyDown = React.useCallback<
    React.KeyboardEventHandler<HTMLElement>
  >(
    (event) => {
      if (
        !event.defaultPrevented &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        const key = event.key
        if (key === "ArrowRight" || key === "ArrowLeft") {
          const rows = flatRowsRef.current
          const idx =
            readTreeVirtualIndex(
              event.target,
              event.currentTarget,
              rows.length
            ) ?? rovingStore.getActiveIndex()
          if (idx !== null && idx >= 0 && idx < rows.length) {
            const row = rows[idx]
            event.preventDefault()
            if (key === "ArrowRight") {
              if (row.kind === "folder") {
                if (!row.isExpanded) {
                  expandFolder(row.path)
                } else {
                  const nextRow = rows[idx + 1]
                  if (nextRow && nextRow.parentPath === row.path) {
                    focusIndexRef.current(idx + 1)
                  }
                }
              }
              return
            }
            if (row.kind === "folder" && row.isExpanded) {
              collapseFolderSafely(row.path)
              return
            }
            if (row.parentPath !== null) {
              const parentIdx = rows.findIndex(
                (candidate) =>
                  candidate.kind === "folder" &&
                  candidate.path === row.parentPath
              )
              if (parentIdx !== -1) {
                focusIndexRef.current(parentIdx)
              }
            }
            return
          }
        }
      }
      containerProps.onKeyDown(event)
    },
    [collapseFolderSafely, containerProps, expandFolder, rovingStore]
  )

  return (
    <Collapsible defaultOpen className="flex min-h-0 flex-1 flex-col">
      <CollapsibleTrigger className="flex w-full shrink-0 items-center gap-1 border-b border-[var(--havoc-hairline)] px-2 py-1.5 text-xs font-semibold text-[var(--ui-foreground)] hover:bg-[var(--ui-secondary)]">
        <ChevronRightIcon
          className="size-3.5 transition-transform motion-reduce:transition-none in-data-open:rotate-90"
          aria-hidden="true"
        />
        <span>Havoc Vault</span>
      </CollapsibleTrigger>
      <CollapsiblePanel className="flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          aria-label="Vault Explorer"
          role="tree"
          className="havoc-tree min-h-0 flex-1 overflow-y-auto px-1 py-1"
          {...containerProps}
          onKeyDown={handleTreeKeyDown}
        >
          <div role="none" style={{ height: totalHeight, position: "relative" }}>
            {mountedIndices.map((idx) => {
              const row = flatRows[idx]
              if (!row) return null
              return (
                <div
                  key={row.path}
                  role="none"
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    transform: `translateY(${getItemOffset(idx)}px)`,
                  }}
                >
                  <ExplorerTreeNode
                    node={row.node}
                    depth={row.depth}
                    level={row.level}
                    setSize={row.setSize}
                    posInSet={row.posInSet}
                    isExpanded={row.isExpanded}
                    smallVault={smallVault}
                    activeDocPath={activeDocPath}
                    onToggleFolder={handleToggleFolder}
                    onSelectDoc={onSelectDoc}
                    virtualIndex={idx}
                    rovingStore={rovingStore}
                  />
                </div>
              )
            })}
          </div>
        </div>
      </CollapsiblePanel>
    </Collapsible>
  )
})

export const ExplorerPanel = React.memo(function ExplorerPanel(
  props: ExplorerPanelProps
) {
  const {
    tree,
    openDocPaths,
    dirtyPaths,
    activeDocPath,
    editorMode = "split",
    scriptStatus,
    onSetStatus,
    onSelectDoc,
    onCloseDoc,
    onRequestDelete,
    onOpenNewDoc,
  } = props

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-0.5 border-b border-[var(--havoc-hairline)] px-1.5 py-1">
        <Button
          aria-label="New Comic Script"
          className="havoc-icon-btn"
          onClick={() => onOpenNewDoc("script")}
        >
          <FilePlus2Icon className="size-3.5" aria-hidden="true" />
        </Button>
        <Button
          aria-label="New Obsidian Note"
          className="havoc-icon-btn"
          onClick={() => onOpenNewDoc("note")}
        >
          <FileCode2Icon className="size-3.5" aria-hidden="true" />
        </Button>
        {activeDocPath ? (
          <Button
            aria-label="Delete Document"
            className="havoc-icon-btn"
            onClick={() => onRequestDelete(activeDocPath)}
          >
            <Trash2Icon className="size-3.5" aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      {activeDocPath && editorMode !== "split" ? (
        <div className="shrink-0 border-b border-[var(--havoc-hairline)] p-2">
          <Field className="min-w-0">
            <FieldLabel className="text-[0.6875rem]">Script Status</FieldLabel>
            <Select
              items={STATUS_ITEMS}
              value={scriptStatus}
              onValueChange={(value) => {
                if (typeof value === "string") onSetStatus(value)
              }}
            >
              <LabeledSelectTrigger
                label="Script Status"
                items={STATUS_ITEMS}
                value={scriptStatus}
                className="h-7 w-full max-w-full min-w-0"
              />
              <SelectContent>
                {STATUS_ITEMS.map((item) => (
                  <WorkbenchSelectItem key={item.value} value={item.value}>
                    {item.label}
                  </WorkbenchSelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
      ) : null}

      <ExplorerVaultTree
        tree={tree}
        activeDocPath={activeDocPath}
        onSelectDoc={onSelectDoc}
      />

      <Collapsible defaultOpen className="shrink-0">
        <CollapsibleTrigger className="flex w-full items-center gap-1 border-y border-[var(--havoc-hairline)] px-2 py-1.5 text-xs font-semibold text-[var(--ui-foreground)] hover:bg-[var(--ui-secondary)]">
          <ChevronRightIcon
            className="size-3.5 transition-transform motion-reduce:transition-none in-data-open:rotate-90"
            aria-hidden="true"
          />
          <span>Open Editors ({openDocPaths.length})</span>
        </CollapsibleTrigger>
        <CollapsiblePanel className="max-h-40 overflow-y-auto px-1 py-1">
          {openDocPaths.length === 0 ? (
            <p className="px-2 py-1 text-xs text-[var(--ui-muted-foreground)]">
              No open tabs
            </p>
          ) : (
            <ul className="space-y-0.5">
              {openDocPaths.map((tabPath, idx) => {
                const active = tabPath === activeDocPath
                const isDirty = dirtyPaths.has(tabPath)
                const name = tabPath.split("/").pop() ?? tabPath
                return (
                  <li
                    key={tabPath}
                    data-open-editor-row=""
                    data-active={active ? "" : undefined}
                    className={`havoc-sidebar-row flex min-h-6 items-center justify-between gap-1 rounded ps-2 pe-1.5 py-0.5 text-xs ${
                      active
                        ? "bg-[var(--ui-secondary)] font-semibold text-[var(--ui-foreground)]"
                        : "hover:bg-[var(--ui-secondary)]"
                    }`}
                  >
                    <Button
                      data-open-editor-focus={tabPath}
                      aria-label={`Focus open editor ${tabPath}${isDirty ? ", unsaved changes" : ""}`}
                      aria-current={active ? "page" : undefined}
                      onClick={() => onSelectDoc(tabPath)}
                      className={`min-h-6 h-6 min-w-0 flex-1 justify-start truncate border-0 bg-transparent px-1 text-left text-xs ${
                        active
                          ? "font-semibold text-[var(--ui-foreground)]"
                          : "font-normal"
                      }`}
                    >
                      <span className="truncate">{name}</span>
                      {isDirty ? (
                        <span
                          aria-hidden="true"
                          className="havoc-unsaved-dot ms-1 inline-block size-1.5 shrink-0 rounded-full bg-[var(--ui-primary)]"
                        />
                      ) : null}
                    </Button>
                    <Button
                      aria-label={`Close open editor ${tabPath}`}
                      className="havoc-icon-btn min-h-6 h-6 min-w-6 px-0"
                      onClick={() => {
                        const remaining = openDocPaths.filter((_, i) => i !== idx)
                        const nextPath = remaining[idx] ?? remaining[idx - 1] ?? null
                        onCloseDoc(tabPath)
                        if (nextPath) {
                          const target = Array.from(
                            document.querySelectorAll<HTMLElement>("[data-open-editor-focus]")
                          ).find(
                            (el) => el.getAttribute("data-open-editor-focus") === nextPath
                          )
                          target?.focus()
                        } else {
                          document.getElementById("main-editor")?.focus()
                        }
                      }}
                    >
                      <XIcon className="size-3" aria-hidden="true" />
                    </Button>
                  </li>
                )
              })}
            </ul>
          )}
        </CollapsiblePanel>
      </Collapsible>
    </div>
  )
})

const CJK_KANA_HANGUL_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

export function shouldAutoSearchVault(query: string): boolean {
  const trimmed = query.trim()
  if (!trimmed) return false
  if (CJK_KANA_HANGUL_RE.test(trimmed)) return true
  return Array.from(trimmed).length >= 3
}

type SearchFlatRow =
  | { kind: "file"; key: string; path: string; isFirstFile: boolean }
  | {
      kind: "match"
      key: string
      path: string
      line: number
      text: string
      isLastInFile: boolean
    }

const SEARCH_FILE_ROW_ESTIMATE = 30
const SEARCH_MATCH_ROW_ESTIMATE = 32
const SEARCH_OVERSCAN = 6

const SearchMatchButton = React.memo(function SearchMatchButton({
  rowIndex,
  rovingStore,
  path,
  line,
  text,
  onSelectDoc,
}: {
  rowIndex: number
  rovingStore: VirtualRovingStore
  path: string
  line: number
  text: string
  onSelectDoc: (path: string, line?: number) => void
}) {
  const tabIndex = useVirtualItemTabIndex(rovingStore, rowIndex)
  return (
    <Button
      tabIndex={tabIndex}
      data-virtual-index={rowIndex}
      onClick={() => onSelectDoc(path, line)}
      className="h-auto w-full min-w-0 items-start justify-start whitespace-normal break-words border-0 bg-transparent px-2 py-1.5 text-left text-xs font-normal hover:bg-[var(--ui-secondary)]"
    >
      <span className="me-2 shrink-0 font-mono text-[0.6875rem] text-[var(--havoc-vermilion-ink)]">
        {line}
      </span>
      {" "}
      <span className="min-w-0 flex-1 break-words">{text}</span>
      <span className="sr-only"> — in {path}</span>
    </Button>
  )
})

export const SearchPanel = React.memo(function SearchPanel({
  api,
  onSelectDoc,
}: SearchPanelProps) {
  const [searchQuery, setSearchQuery] = React.useState("")
  const [caseSensitive, setCaseSensitive] = React.useState(false)
  const [searchResults, setSearchResults] = React.useState<VaultSearchResult[]>([])
  const [searchResultVersion, setSearchResultVersion] = React.useState(0)
  const [searchError, setSearchError] = React.useState("")
  const [hasSearchedQuery, setHasSearchedQuery] = React.useState(false)
  const [isSearching, setIsSearching] = React.useState(false)
  const searchErrorId = React.useId()
  const activeControllerRef = React.useRef<AbortController | null>(null)
  const debounceTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  )

  const cancelPendingSearch = React.useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    if (activeControllerRef.current) {
      activeControllerRef.current.abort()
      activeControllerRef.current = null
    }
  }, [])

  const executeSearch = React.useCallback(
    async (query: string, matchCase: boolean) => {
      cancelPendingSearch()
      setSearchError("")
      setHasSearchedQuery(false)
      setIsSearching(true)
      const controller = new AbortController()
      activeControllerRef.current = controller
      try {
        const results = await api.searchVault(
          query,
          matchCase,
          controller.signal
        )
        if (
          activeControllerRef.current === controller &&
          !controller.signal.aborted
        ) {
          setSearchResults(results)
          setSearchResultVersion((v) => v + 1)
          setHasSearchedQuery(true)
          setIsSearching(false)
        }
      } catch (err) {
        if (
          activeControllerRef.current !== controller ||
          controller.signal.aborted ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          return
        }
        setSearchResults([])
        setSearchResultVersion((v) => v + 1)
        setHasSearchedQuery(false)
        setIsSearching(false)
        setSearchError(
          err instanceof Error
            ? err.message
            : "Could not search the vault. Try again."
        )
      } finally {
        if (activeControllerRef.current === controller) {
          activeControllerRef.current = null
        }
      }
    },
    [api, cancelPendingSearch]
  )

  React.useEffect(() => {
    cancelPendingSearch()
    setSearchError("")
    setSearchResults([])
    setHasSearchedQuery(false)
    const query = searchQuery.trim()
    if (!query || !shouldAutoSearchVault(query)) {
      setIsSearching(false)
      return
    }
    setIsSearching(true)
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null
      void executeSearch(query, caseSensitive)
    }, 150)
    return () => {
      cancelPendingSearch()
    }
  }, [searchQuery, caseSensitive, api, cancelPendingSearch, executeSearch])

  const handleQueryChange = React.useCallback((nextValue: string) => {
    setSearchQuery(nextValue)
    setSearchError("")
    setHasSearchedQuery(false)
    const query = nextValue.trim()
    setIsSearching(Boolean(query) && shouldAutoSearchVault(query))
  }, [])

  const handleCaseSensitiveChange = React.useCallback(
    (nextCaseSensitive: boolean) => {
      setCaseSensitive(nextCaseSensitive)
      setSearchError("")
      setHasSearchedQuery(false)
      const query = searchQuery.trim()
      setIsSearching(Boolean(query) && shouldAutoSearchVault(query))
    },
    [searchQuery]
  )

  const handleExplicitSearch = React.useCallback(() => {
    const query = searchQuery.trim()
    if (!query) return
    void executeSearch(query, caseSensitive)
  }, [searchQuery, caseSensitive, executeSearch])

  const trimmedQuery = searchQuery.trim()
  const needsExplicitSubmit =
    Boolean(trimmedQuery) && !shouldAutoSearchVault(trimmedQuery)
  const showSearchStatus =
    Boolean(trimmedQuery) &&
    hasSearchedQuery &&
    !isSearching &&
    !searchError
  const totalMatchCount = React.useMemo(
    () => searchResults.reduce((sum, r) => sum + r.matches.length, 0),
    [searchResults]
  )
  const searchStatusText = `${totalMatchCount} ${totalMatchCount === 1 ? "match" : "matches"} in ${searchResults.length} ${searchResults.length === 1 ? "file" : "files"}`

  const flatRows = React.useMemo<SearchFlatRow[]>(() => {
    const rows: SearchFlatRow[] = []
    for (let fileIdx = 0; fileIdx < searchResults.length; fileIdx++) {
      const file = searchResults[fileIdx]
      rows.push({
        kind: "file",
        key: `file:${file.path}`,
        path: file.path,
        isFirstFile: fileIdx === 0,
      })
      const lastMatchIdx = file.matches.length - 1
      for (let matchIdx = 0; matchIdx < file.matches.length; matchIdx++) {
        const match = file.matches[matchIdx]
        rows.push({
          kind: "match",
          key: `match:${file.path}:${match.line}:${matchIdx}`,
          path: file.path,
          line: match.line,
          text: match.text,
          isLastInFile: matchIdx === lastMatchIdx,
        })
      }
    }
    return rows
  }, [searchResults])

  const estimateRowHeight = React.useCallback(
    (index: number) =>
      flatRows[index]?.kind === "file"
        ? SEARCH_FILE_ROW_ESTIMATE
        : SEARCH_MATCH_ROW_ESTIMATE,
    [flatRows]
  )

  const isSearchRowFocusable = React.useCallback(
    (index: number) => flatRows[index]?.kind === "match",
    [flatRows]
  )

  const {
    scrollRef,
    mountedIndices,
    totalHeight,
    getMeasureRef,
    getItemOffset,
    rovingStore,
    containerProps,
  } = useVirtualWindow({
    count: flatRows.length,
    estimateRowHeight,
    overscan: SEARCH_OVERSCAN,
    resetKey: searchResultVersion,
    isItemFocusable: isSearchRowFocusable,
    enableFocusNavigation: true,
  })

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-3 p-3">
      <form
        className="flex shrink-0 flex-wrap items-end gap-1.5"
        onSubmit={(event) => {
          event.preventDefault()
          handleExplicitSearch()
        }}
      >
        <Field className="min-w-0 flex-1" invalid={Boolean(searchError)}>
          <FieldLabel className="text-xs">Search Vault</FieldLabel>
          <Input
            value={searchQuery}
            onValueChange={handleQueryChange}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault()
                handleExplicitSearch()
              }
            }}
            placeholder="Search dialogue, IDs, or notes…"
            aria-invalid={Boolean(searchError)}
            aria-describedby={searchError ? searchErrorId : undefined}
          />
        </Field>
        <Button
          type="submit"
          aria-label="Run search"
          disabled={!trimmedQuery}
          className="havoc-icon-btn h-8 w-8 shrink-0 border border-[var(--ui-border)]"
        >
          <SearchIcon className="size-4" aria-hidden="true" />
        </Button>
        <Toggle
          aria-label="Match Case"
          pressed={caseSensitive}
          onPressedChange={handleCaseSensitiveChange}
          className="havoc-icon-btn h-8 w-8 shrink-0 border border-[var(--ui-border)]"
        >
          <CaseSensitiveIcon className="size-4" aria-hidden="true" />
        </Toggle>
      </form>

      <InlineFormError id={searchErrorId} message={searchError} />
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={
          showSearchStatus
            ? "shrink-0 text-[0.6875rem] text-[var(--ui-muted-foreground)]"
            : "sr-only"
        }
      >
        {showSearchStatus ? searchStatusText : ""}
      </div>
      {searchError ? null : showSearchStatus ? (
        flatRows.length > 0 ? (
          <div
            ref={scrollRef}
            className="min-h-0 flex-1 overflow-y-auto"
            {...containerProps}
          >
            <div
              role="list"
              aria-label="Search results"
              style={{ height: totalHeight, position: "relative" }}
            >
              {mountedIndices.map((rowIndex) => {
                const row = flatRows[rowIndex]
                if (!row) return null
                const rowStyle: React.CSSProperties = {
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: 0,
                  transform: `translateY(${getItemOffset(rowIndex)}px)`,
                }
                if (row.kind === "file") {
                  return (
                    <div
                      key={row.key}
                      ref={getMeasureRef(rowIndex)}
                      role="listitem"
                      {...getVirtualItemAriaProps(rowIndex, flatRows.length)}
                      style={rowStyle}
                      className={row.isFirstFile ? "" : "pt-2"}
                    >
                      <div className="break-words rounded-t border border-[var(--ui-border)] bg-[var(--ui-secondary)] px-2 py-1 font-mono text-[0.6875rem] font-semibold">
                        {row.path}
                      </div>
                    </div>
                  )
                }
                return (
                  <div
                    key={row.key}
                    ref={getMeasureRef(rowIndex)}
                    role="listitem"
                    {...getVirtualItemAriaProps(rowIndex, flatRows.length)}
                    style={rowStyle}
                    className={`border-x border-b border-[var(--ui-border)] bg-[var(--ui-card)] ${
                      row.isLastInFile ? "rounded-b" : ""
                    }`}
                  >
                    <SearchMatchButton
                      rowIndex={rowIndex}
                      rovingStore={rovingStore}
                      path={row.path}
                      line={row.line}
                      text={row.text}
                      onSelectDoc={onSelectDoc}
                    />
                  </div>
                )
              })}
            </div>
          </div>
        ) : null
      ) : isSearching ? null : needsExplicitSubmit ? (
        <p className="text-xs text-[var(--ui-muted-foreground)]">
          Type at least 3 characters (or any Japanese/CJK character), or press Enter to search short terms.
        </p>
      ) : (
        <p className="text-xs text-[var(--ui-muted-foreground)]">
          Type to search across every Markdown chapter and note in the vault.
        </p>
      )}
    </div>
  )
})

export interface ScmRevisionRowProps {
  revision: RevisionSummary
  selected: boolean
  diffPreviewId: string
  onInspect: (id: number) => void
  onRegisterDiffButton: (id: number, node: HTMLButtonElement | null) => void
}

export const ScmRevisionRow = React.memo(function ScmRevisionRow({
  revision,
  selected,
  diffPreviewId,
  onInspect,
  onRegisterDiffButton,
}: ScmRevisionRowProps) {
  const formattedDate = React.useMemo(
    () => formatRevisionTimestamp(revision.created_at),
    [revision.created_at]
  )
  const handleButtonRef = React.useCallback(
    (node: HTMLButtonElement | null) => {
      onRegisterDiffButton(revision.id, node)
    },
    [onRegisterDiffButton, revision.id]
  )

  return (
    <li
      className={`rounded border p-2 text-xs ${
        selected
          ? "border-[var(--ui-ring-border)] bg-[var(--ui-secondary)]"
          : "border-[var(--ui-border)] bg-[var(--ui-card)]"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="min-w-0 flex-1 truncate font-semibold">
          #{revision.id} · {revision.message}
        </span>
        <Button
          ref={handleButtonRef}
          aria-label={formatLabelInName("Diff", `Inspect revision #${revision.id}`)}
          aria-expanded={selected}
          aria-controls={selected ? diffPreviewId : undefined}
          className="h-6 shrink-0 px-2 text-[0.6875rem]"
          onClick={() => onInspect(revision.id)}
        >
          Diff
        </Button>
      </div>
      <div className="mt-1 text-[0.6875rem] text-[var(--ui-muted-foreground)]">
        {revision.author} · {revision.lines} lines
        {formattedDate ? ` · ${formattedDate}` : ""}
      </div>
    </li>
  )
})

export const ScmRevisionList = React.memo(function ScmRevisionList({
  revisions,
  selectedRevisionId,
  diffPreviewId,
  onInspect,
  onRegisterDiffButton,
}: {
  revisions: RevisionSummary[]
  selectedRevisionId: number | null
  diffPreviewId: string
  onInspect: (id: number) => void
  onRegisterDiffButton: (id: number, node: HTMLButtonElement | null) => void
}) {
  return (
    <ul className="space-y-1.5">
      {revisions.map((rev) => (
        <ScmRevisionRow
          key={rev.id}
          revision={rev}
          selected={selectedRevisionId === rev.id}
          diffPreviewId={diffPreviewId}
          onInspect={onInspect}
          onRegisterDiffButton={onRegisterDiffButton}
        />
      ))}
    </ul>
  )
})

export const ScmPanel = React.memo(function ScmPanel({
  api,
  activeDocPath,
  markdown,
  revisions,
  revisionsError,
  revisionsLoading,
  onCommitSnapshot,
  onRestoreRevision,
  onRetryRevisions,
  onDiffOpenChange,
}: ScmPanelProps) {
  const [commitMessage, setCommitMessage] = React.useState("")
  const [commitError, setCommitError] = React.useState("")
  const commitErrorId = React.useId()
  const [diffError, setDiffError] = React.useState("")
  const diffErrorId = React.useId()
  const diffPreviewId = React.useId()
  const [committing, setCommitting] = React.useState(false)
  const [selectedRevision, setSelectedRevision] =
    React.useState<RevisionDetail | null>(null)
  const onDiffOpenChangeRef = React.useRef(onDiffOpenChange)
  onDiffOpenChangeRef.current = onDiffOpenChange
  const inspectRequestIdRef = React.useRef(0)
  const selectedRevisionRef = React.useRef<RevisionDetail | null>(null)
  selectedRevisionRef.current = selectedRevision
  const diffButtonRefs = React.useRef<Map<number, HTMLButtonElement>>(new Map())
  const revisionsHeadingRef = React.useRef<HTMLHeadingElement>(null)
  const pendingFocusReturnRef = React.useRef<number | null>(null)
  const commitInputRef = React.useRef<HTMLInputElement | null>(null)
  const commitButtonRef = React.useRef<HTMLButtonElement | null>(null)
  const commitStatusRef = React.useRef<HTMLParagraphElement | null>(null)

  const { beginPendingFocus: beginCommitPendingFocus } = useAsyncFormFocus({
    pending: committing,
    hasError: Boolean(commitError),
    statusRef: commitStatusRef,
    returnFocusRef: commitButtonRef,
    errorFocusRef: commitInputRef,
    firstInvalidSelector: '[aria-invalid="true"]',
  })

  const registerDiffButtonRef = React.useCallback(
    (id: number, node: HTMLButtonElement | null) => {
      if (node) {
        diffButtonRefs.current.set(id, node)
      } else {
        diffButtonRefs.current.delete(id)
      }
    },
    []
  )

  React.useEffect(() => {
    inspectRequestIdRef.current += 1
    pendingFocusReturnRef.current = null
    setDiffError("")
    setSelectedRevision(null)
    onDiffOpenChangeRef.current?.(false)
  }, [activeDocPath])

  React.useEffect(() => {
    return () => {
      inspectRequestIdRef.current += 1
      onDiffOpenChangeRef.current?.(false)
    }
  }, [])

  React.useLayoutEffect(() => {
    if (selectedRevision !== null) return
    const returnToId = pendingFocusReturnRef.current
    if (returnToId === null) return
    pendingFocusReturnRef.current = null
    const restoreFocus = () => {
      const btn = diffButtonRefs.current.get(returnToId)
      if (btn && btn.isConnected) {
        btn.focus()
        return
      }
      revisionsHeadingRef.current?.focus()
    }
    restoreFocus()
    // Guard against AlertDialog unmount focus cleanup dropping focus to document.body.
    const frame = requestAnimationFrame(() => {
      if (
        !document.activeElement ||
        document.activeElement === document.body ||
        document.activeElement === document.documentElement
      ) {
        restoreFocus()
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [selectedRevision])

  const handleInspectRevision = React.useCallback(
    async (id: number) => {
      const requestId = ++inspectRequestIdRef.current
      setDiffError("")
      onDiffOpenChangeRef.current?.(true)
      try {
        const detail = await api.getRevision(id)
        if (requestId !== inspectRequestIdRef.current) return
        setSelectedRevision(detail)
      } catch (err) {
        if (requestId !== inspectRequestIdRef.current) return
        setDiffError(
          err instanceof Error && err.message.trim()
            ? err.message
            : `Could not load revision #${id}. Try again.`
        )
        if (!selectedRevisionRef.current) {
          onDiffOpenChangeRef.current?.(false)
        }
      }
    },
    [api]
  )

  const handleCloseDiff = React.useCallback(() => {
    inspectRequestIdRef.current += 1
    const closingId = selectedRevisionRef.current?.id ?? null
    if (closingId !== null) {
      pendingFocusReturnRef.current = closingId
    }
    setDiffError("")
    setSelectedRevision(null)
    onDiffOpenChangeRef.current?.(false)
  }, [])

  const diffRows = React.useMemo(
    () =>
      selectedRevision
        ? computeLineDiff(selectedRevision.content, markdown)
        : [],
    [selectedRevision?.id, selectedRevision?.content, markdown]
  )

  return (
    <div className="flex min-w-0 flex-col gap-3 p-3">
      <form
        className="flex min-w-0 flex-col gap-3"
        onSubmit={async (event) => {
          event.preventDefault()
          if (!activeDocPath || committing) return
          setCommitError("")
          beginCommitPendingFocus()
          setCommitting(true)
          try {
            await onCommitSnapshot(commitMessage.trim() || "Manual checkpoint")
            setCommitMessage("")
          } catch (err) {
            setCommitError(err instanceof Error ? err.message : "Could not save the snapshot. Try again.")
          } finally {
            setCommitting(false)
          }
        }}
      >
        <Field className="min-w-0" invalid={Boolean(commitError)}>
          <FieldLabel className="text-xs">Commit Message</FieldLabel>
          <Input
            ref={commitInputRef}
            value={commitMessage}
            readOnly={committing}
            onValueChange={(value) => {
              setCommitMessage(value)
              setCommitError("")
            }}
            placeholder="Finished Page 01 translation"
            aria-invalid={Boolean(commitError)}
            aria-describedby={commitError ? commitErrorId : undefined}
          />
          <InlineFormError id={commitErrorId} message={commitError} />
        </Field>
        <Button
          ref={commitButtonRef}
          type="submit"
          data-variant="solid"
          className="h-auto min-h-8 max-w-full whitespace-normal"
          disabled={!activeDocPath || committing}
        >
          <BookmarkPlusIcon className="me-1.5 size-3.5 shrink-0" aria-hidden="true" />
          Commit Snapshot
        </Button>
        <p
          ref={commitStatusRef}
          tabIndex={-1}
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className={
            committing
              ? "text-xs text-[var(--ui-muted-foreground)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--ui-ring)]"
              : "sr-only outline-none"
          }
        >
          {committing ? "Committing snapshot…" : ""}
        </p>
      </form>

      <div className="border-t border-[var(--ui-border)] pt-2">
        <h3
          ref={revisionsHeadingRef}
          tabIndex={-1}
          className="mb-2 text-xs font-semibold outline-none focus-visible:ring-1 focus-visible:ring-[var(--ui-ring)]"
        >
          Revisions ({revisions.length})
        </h3>
        <InlineFormError
          id={diffErrorId}
          message={diffError}
          className="mb-2"
        />
        {revisionsError ? (
          <div
            role="alert"
            className="mb-2 flex flex-col gap-1.5 rounded border border-[var(--ui-border)] bg-[var(--ui-secondary)] p-2"
          >
            <p className="text-xs text-[var(--havoc-vermilion-ink)]">
              Couldn&apos;t load revisions.
            </p>
            <p className="text-[0.6875rem] text-[var(--ui-muted-foreground)]">
              {revisionsError}
            </p>
            <Button
              className="h-auto min-h-6 self-start px-2 text-[0.6875rem]"
              disabled={revisionsLoading}
              onClick={() => onRetryRevisions?.()}
            >
              {revisionsLoading ? "Retrying…" : "Retry"}
            </Button>
          </div>
        ) : null}
        <ScmRevisionList
          revisions={revisions}
          selectedRevisionId={selectedRevision?.id ?? null}
          diffPreviewId={diffPreviewId}
          onInspect={handleInspectRevision}
          onRegisterDiffButton={registerDiffButtonRef}
        />
      </div>

      {selectedRevision ? (
        <div
          id={diffPreviewId}
          className="flex min-w-0 flex-col gap-2 border-t border-[var(--ui-border)] pt-2"
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.defaultPrevented) return
            const target = event.target as HTMLElement | null
            if (target?.closest('[data-slot="alert-dialog-content"]')) return
            event.preventDefault()
            event.stopPropagation()
            handleCloseDiff()
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="min-w-0 flex-1 truncate font-mono text-xs font-semibold">
              Diff #{selectedRevision.id} vs Current
            </span>
            <div className="flex flex-wrap shrink-0 items-center gap-1">
              <AlertDialog>
                <AlertDialogTrigger
                  data-variant="solid"
                  className="h-auto min-h-6 max-w-full whitespace-normal px-2 text-xs"
                >
                  <RotateCcwIcon className="me-1 size-3 shrink-0" aria-hidden="true" />
                  Restore Revision
                </AlertDialogTrigger>
                <AlertDialogBackdrop />
                <AlertDialogContent>
                  <AlertDialogTitle>Restore selected revision?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Replaces {activeDocPath} with revision #{selectedRevision.id} (
                    {selectedRevision.message}).
                  </AlertDialogDescription>
                  <div className="mt-4 flex justify-end gap-2">
                    <AlertDialogClose>Cancel</AlertDialogClose>
                    <AlertDialogClose
                      value="confirm"
                      data-variant="solid"
                      data-agent-confirm={`Replaces ${activeDocPath} with revision #${selectedRevision.id}`}
                      onClick={async () => {
                        const restoredId = selectedRevision.id
                        const requestId = inspectRequestIdRef.current
                        try {
                          await onRestoreRevision(restoredId)
                        } catch (err) {
                          setDiffError(
                            err instanceof Error ? err.message : String(err ?? "Restore failed")
                          )
                          return
                        }
                        if (requestId !== inspectRequestIdRef.current) return
                        inspectRequestIdRef.current += 1
                        pendingFocusReturnRef.current = restoredId
                        setDiffError("")
                        setSelectedRevision(null)
                        onDiffOpenChangeRef.current?.(false)
                      }}
                    >
                      Confirm Restore
                    </AlertDialogClose>
                  </div>
                </AlertDialogContent>
              </AlertDialog>
              <Button
                aria-label="Close diff preview"
                className="havoc-icon-btn h-6 w-6 px-0"
                onClick={handleCloseDiff}
              >
                <XIcon className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
          <div
            tabIndex={0}
            role="region"
            aria-label="Revision diff preview"
            className="max-h-52 overflow-auto rounded border border-[var(--ui-border)] bg-[var(--ui-secondary)] p-1.5 font-mono text-[0.6875rem]"
          >
            {diffRows.map((line, i) => (
                <div
                  key={i}
                  className={
                    line.kind === "add"
                      ? "text-[var(--havoc-teal)]"
                      : line.kind === "del"
                        ? "text-[var(--havoc-vermilion-ink)]"
                        : "text-[var(--ui-muted-foreground)]"
                  }
                >
                  {line.kind === "add" ? "+ " : line.kind === "del" ? "- " : "  "}
                  {line.text}
                </div>
              ))}
          </div>
        </div>
      ) : null}
    </div>
  )
})

export const ExtensionsPanel = React.memo(function ExtensionsPanel() {
  const { plugins, isEnabled, togglePlugin } = usePlugins()
  return (
    <div className="flex min-w-0 flex-col gap-2.5 p-3">
      {plugins.map((plugin) => (
        <Field
          key={plugin.manifest.id}
          data-variant="card"
          className="flex flex-wrap items-start justify-between gap-2 rounded border border-[var(--ui-border)] bg-[var(--ui-card)] p-2.5"
        >
          <div className="min-w-0 flex-1">
            <FieldLabel className="text-xs font-semibold">
              {plugin.manifest.name}
            </FieldLabel>
            <FieldDescription className="mt-0.5 break-words text-[0.6875rem] text-[var(--ui-muted-foreground)]">
              {plugin.manifest.description} · v{plugin.manifest.version}
            </FieldDescription>
          </div>
          <Switch
            className="shrink-0"
            checked={isEnabled(plugin.manifest.id)}
            onCheckedChange={(checked) => {
              void togglePlugin(plugin.manifest.id, checked)
            }}
          >
            <SwitchThumb />
          </Switch>
        </Field>
      ))}
    </div>
  )
})

const ValidatorActiveBlockBadge = React.memo(function ValidatorActiveBlockBadge({
  activeBlockStore,
  fallbackBlockId,
}: {
  activeBlockStore?: ActiveBlockStore
  fallbackBlockId?: string | null
}) {
  const activeBlockId = useActiveBlockId(activeBlockStore, fallbackBlockId)
  if (!activeBlockId) return null
  return (
    <p className="px-3 py-2 text-[0.6875rem] text-[var(--ui-muted-foreground)]">
      Active block: <span className="font-mono">{activeBlockId}</span>
    </p>
  )
})

const VALIDATOR_ROW_ESTIMATE_REM = 2.25
const VALIDATOR_FALLBACK_ROW_HEIGHT = 36
const VALIDATOR_ROW_GAP = 4
const VALIDATOR_OVERSCAN = 6

const ValidatorIssueButton = React.memo(function ValidatorIssueButton({
  issue,
  rowIndex,
  rovingStore,
  onJumpToIssue,
  onSelectDoc,
}: {
  issue: ValidationIssue
  rowIndex: number
  rovingStore: VirtualRovingStore
  onJumpToIssue?: (issue: ValidationIssue) => void
  onSelectDoc: (path: string, line?: number) => void
}) {
  const tabIndex = useVirtualItemTabIndex(rovingStore, rowIndex)
  return (
    <Button
      tabIndex={tabIndex}
      data-virtual-index={rowIndex}
      className="h-auto w-full min-w-0 items-start justify-start gap-2 whitespace-normal break-words border-0 bg-transparent px-1 py-1 text-left text-xs font-normal hover:bg-[var(--ui-secondary)]"
      onClick={() => {
        if (onJumpToIssue) {
          onJumpToIssue(issue)
        } else {
          onSelectDoc(issue.filePath ?? "", issue.line)
        }
      }}
    >
      <AlertTriangleIcon
        className="size-3.5 shrink-0 text-[var(--havoc-amber)]"
        aria-hidden="true"
      />
      <span className="shrink-0 font-mono text-[var(--havoc-vermilion-ink)]">
        Ln {issue.line}
      </span>
      {issue.blockId ? (
        <span className="shrink-0 rounded bg-[var(--ui-secondary)] px-1 font-mono text-[0.6875rem]">
          {issue.blockId}
        </span>
      ) : null}
      <span className="min-w-0 flex-1 break-words">{issue.message}</span>
    </Button>
  )
})

export const ValidatorPanel = React.memo(function ValidatorPanel({
  issues,
  inspectorContext,
  onSelectDoc,
  onJumpToIssue,
  activeBlockId,
  activeBlockStore,
}: ValidatorPanelProps) {
  const { plugins, isEnabled } = usePlugins()
  const validator = plugins.find((p) => p.manifest.id === "script-validator")
  const importer = plugins.find((p) => p.manifest.id === "legacy-importer")

  const issuesVersionRef = React.useRef(0)
  const prevIssuesRef = React.useRef(issues)
  if (prevIssuesRef.current !== issues) {
    prevIssuesRef.current = issues
    issuesVersionRef.current += 1
  }

  const {
    scrollRef,
    mountedIndices,
    totalHeight,
    getMeasureRef,
    getItemOffset,
    rovingStore,
    containerProps,
  } = useVirtualWindow({
    count: issues.length,
    estimateRowHeightRem: VALIDATOR_ROW_ESTIMATE_REM,
    fallbackRowHeight: VALIDATOR_FALLBACK_ROW_HEIGHT,
    gap: VALIDATOR_ROW_GAP,
    overscan: VALIDATOR_OVERSCAN,
    resetKey: issuesVersionRef.current,
    enableFocusNavigation: true,
  })

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div
        className={
          issues.length > 0
            ? "flex min-h-0 flex-1 flex-col border-b border-[var(--ui-border)] p-3"
            : "shrink-0 border-b border-[var(--ui-border)] p-3"
        }
      >
        <div role="status" aria-live="polite" className="sr-only">
          {issues.length === 0
            ? "No validation problems in the active script."
            : `${issues.length} validation ${issues.length === 1 ? "problem" : "problems"} in the active script.`}
        </div>
        {issues.length === 0 ? (
          <div className="flex items-center gap-2 text-xs text-[var(--havoc-teal)]">
            <CheckCircle2Icon className="size-4 shrink-0" aria-hidden="true" />
            <span>No problems detected in the active script.</span>
          </div>
        ) : (
          <div
            ref={scrollRef}
            className="min-h-0 flex-1 overflow-y-auto"
            {...containerProps}
          >
            <ul
              aria-label="Validation problems"
              style={{ height: totalHeight, position: "relative" }}
            >
              {mountedIndices.map((idx) => {
                const issue = issues[idx]
                if (!issue) return null
                return (
                  <li
                    key={`${issue.line}-${idx}`}
                    ref={getMeasureRef(idx)}
                    {...getVirtualItemAriaProps(idx, issues.length)}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      right: 0,
                      transform: `translateY(${getItemOffset(idx)}px)`,
                    }}
                  >
                    <ValidatorIssueButton
                      issue={issue}
                      rowIndex={idx}
                      rovingStore={rovingStore}
                      onJumpToIssue={onJumpToIssue}
                      onSelectDoc={onSelectDoc}
                    />
                  </li>
                )
              })}
            </ul>
          </div>
        )}
      </div>

      <div className="shrink-0">
        {validator?.renderInspector && isEnabled("script-validator")
          ? validator.renderInspector(inspectorContext)
          : null}
        {importer?.renderInspector && isEnabled("legacy-importer")
          ? importer.renderInspector(inspectorContext)
          : null}
        <ValidatorActiveBlockBadge
          activeBlockStore={activeBlockStore ?? inspectorContext.activeBlockStore}
          fallbackBlockId={activeBlockId}
        />
      </div>
    </div>
  )
})

export const TyperPanel = React.memo(function TyperPanel({
  parsedDoc,
  activeDocPath,
  inspectorContext,
  onNotify,
}: TyperPanelProps) {
  const { plugins, isEnabled } = usePlugins()
  const typer = plugins.find((p) => p.manifest.id === "typer-studio")
  // Gated: only computed while this panel is the mounted active panel.
  const typerOutput = React.useMemo(
    () => (activeDocPath ? exportToTyperScript(parsedDoc) : ""),
    [activeDocPath, parsedDoc]
  )
  const typerLines = React.useMemo(() => {
    if (!typerOutput) return []
    const trimmedTrailingNewline = typerOutput.endsWith("\n")
      ? typerOutput.slice(0, -1)
      : typerOutput
    return trimmedTrailingNewline.split("\n")
  }, [typerOutput])

  const typerLang = React.useMemo(
    () =>
      normalizeBcp47Lang(
        inspectorContext.tlLang ??
          parsedDoc.frontmatter.tgt ??
          inspectorContext.srcLang ??
          parsedDoc.frontmatter.src
      ),
    [
      inspectorContext.tlLang,
      inspectorContext.srcLang,
      parsedDoc.frontmatter.tgt,
      parsedDoc.frontmatter.src,
    ]
  )

  return (
    <div className="flex min-w-0 flex-col">
      <div className="border-b border-[var(--ui-border)] p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 flex-1 break-words text-[0.6875rem] text-[var(--ui-muted-foreground)]">
            TypeR preview (`Page N`, prefixes preserved, `#skip` omitted)
          </span>
          <Button
            className="h-auto min-h-8 max-w-full shrink-0 whitespace-normal"
            onClick={async () => {
              await navigator.clipboard?.writeText(typerOutput).catch(() => {})
              onNotify("Copied TypeR script", "Ready to paste in Photoshop")
            }}
          >
            <CopyIcon className="me-1.5 size-3.5 shrink-0" aria-hidden="true" />
            Copy
          </Button>
        </div>
        <PagedTextPreview
          lines={typerLines}
          ariaLabel="TypeR export preview"
          emptyText="No TypeR output for this document."
          lang={typerLang}
          resetKey={activeDocPath ?? ""}
          lineDataAttr="data-typer-line"
          preClassName="max-h-64 rounded border border-[var(--ui-border)] bg-[var(--ui-secondary)] p-2 font-mono text-[0.6875rem] leading-[1.125rem]"
        />
      </div>

      {typer?.renderInspector && isEnabled("typer-studio") ? (
        typer.renderInspector(inspectorContext)
      ) : (
        <p className="p-3 text-xs text-[var(--ui-muted-foreground)]">
          TypeR Studio extension is disabled. Enable it in Extensions.
        </p>
      )}
    </div>
  )
})

const OUTLINE_ROW_HEIGHT_REM = 1.5
const OUTLINE_FALLBACK_ROW_HEIGHT = 24
const OUTLINE_OVERSCAN = 8
const OUTLINE_FALLBACK_HEIGHT = 480

const OutlineRow = React.memo(function OutlineRow({
  sym,
  virtualIndex,
  rovingStore,
  activeBlockStore,
  fallbackActiveBlockId,
  onJumpToOutline,
}: {
  sym: OutlineSymbol
  virtualIndex: number
  rovingStore: VirtualRovingStore
  activeBlockStore?: ActiveBlockStore
  fallbackActiveBlockId?: string | null
  onJumpToOutline: (symbol: OutlineSymbol) => void
}) {
  const tabIndex = useVirtualItemTabIndex(rovingStore, virtualIndex)
  const isActive = useIsBlockActive(
    activeBlockStore,
    sym.blockId ?? null,
    Boolean(sym.blockId && sym.blockId === fallbackActiveBlockId)
  )

  return (
    <Button
      tabIndex={tabIndex}
      data-virtual-index={virtualIndex}
      aria-label={formatLabelInName(
        `${sym.label} :${sym.line}`,
        "Jump to outline"
      )}
      data-active={isActive ? "" : undefined}
      aria-current={isActive ? "location" : undefined}
      onClick={() => onJumpToOutline(sym)}
      className={`havoc-sidebar-row min-h-6 h-6 w-full min-w-0 justify-start gap-1.5 ps-2 pe-1 text-left text-xs ${
        isActive
          ? "bg-[var(--ui-secondary)] font-semibold text-[var(--ui-foreground)]"
          : "bg-transparent font-normal text-[var(--ui-secondary-foreground)] hover:bg-[var(--ui-secondary)]"
      }`}
    >
      <TimelineIcon
        className="size-3 shrink-0 text-[var(--havoc-teal)]"
        aria-hidden="true"
      />
      <span className="truncate font-mono text-[0.6875rem]">
        {sym.label}
      </span>
      <span className="ms-auto shrink-0 text-[0.625rem] text-[var(--ui-muted-foreground)]">
        :{sym.line}
      </span>
    </Button>
  )
})

export const OutlinePanel = React.memo(function OutlinePanel({
  outline,
  onJumpToOutline,
  activeBlockId,
  activeBlockStore,
}: OutlinePanelProps) {
  const {
    scrollRef,
    mountedIndices,
    totalHeight,
    getItemOffset,
    rovingStore,
    containerProps,
  } = useVirtualWindow({
    count: outline.length,
    rowHeightRem: OUTLINE_ROW_HEIGHT_REM,
    fallbackRowHeight: OUTLINE_FALLBACK_ROW_HEIGHT,
    overscan: OUTLINE_OVERSCAN,
    fallbackViewportHeight: OUTLINE_FALLBACK_HEIGHT,
    enableFocusNavigation: true,
  })

  if (outline.length === 0) {
    return (
      <p className="p-3 text-xs text-[var(--ui-muted-foreground)]">
        No headings or blocks in the active file.
      </p>
    )
  }

  return (
    <div
      ref={scrollRef}
      className="havoc-tree h-full min-h-0 overflow-y-auto p-1"
      {...containerProps}
    >
      <div
        role="list"
        aria-label="Document outline"
        style={{
          height: totalHeight,
          position: "relative",
        }}
      >
        {mountedIndices.map((idx) => {
          const sym = outline[idx]
          if (!sym) return null
          return (
            <div
              key={sym.id}
              role="listitem"
              {...getVirtualItemAriaProps(idx, outline.length)}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                transform: `translateY(${getItemOffset(idx)}px)`,
              }}
            >
              <OutlineRow
                sym={sym}
                virtualIndex={idx}
                rovingStore={rovingStore}
                activeBlockStore={activeBlockStore}
                fallbackActiveBlockId={activeBlockId}
                onJumpToOutline={onJumpToOutline}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
})

export const CollabPanel = React.memo(function CollabPanel({
  awarenessStore,
  peers,
  syncStatus,
  activeDocPath,
}: CollabPanelProps) {
  const resolvedPeers = useCollabPeers(awarenessStore, peers)

  return (
    <div className="min-w-0 p-3">
      <div className="mb-2 break-words text-xs">
        Room: <code className="font-mono">{activeDocPath || "none"}</code> · Status:{" "}
        <strong>{syncStatus}</strong>
      </div>
      {resolvedPeers.length === 0 ? (
        <p className="text-xs text-[var(--ui-muted-foreground)]">
          Working locally. Open this same document in another tab or browser when
          the server is running to see live cursors &amp; awareness.
        </p>
      ) : (
        <ul className="space-y-1 text-xs">
          {resolvedPeers.map((peer) => (
            <li key={peer.clientId} className="flex flex-wrap items-center gap-2">
              <span
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: peer.color }}
                aria-hidden="true"
              />
              <span>
                {peer.name}
                {peer.isLocal ? " (you)" : ""}
              </span>
              {peer.activeBlockId ? (
                <span className="rounded bg-[var(--ui-secondary)] px-1.5 py-0.5 font-mono text-[0.625rem]">
                  editing {peer.activeBlockId}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
})

const DATASET_PREVIEW_LIMIT = 6

export const DatasetPanel = React.memo(function DatasetPanel({
  parsedDoc,
  getParsedDoc,
  activeDocPath,
  issues,
  onNotify,
}: DatasetPanelProps) {
  // Gated: only computed while this panel is the mounted active panel.
  // Passes precomputed `issues` (avoiding duplicate validation) and bounds
  // allocated preview pairs to `DATASET_PREVIEW_LIMIT`.
  const dataset = React.useMemo<DatasetExtractionResult>(
    () =>
      activeDocPath
        ? extractDatasetPairs(parsedDoc, activeDocPath, {
            issues,
            previewLimit: DATASET_PREVIEW_LIMIT,
          })
        : {
            eligible: false,
            pairs: [],
            pairCount: 0,
            skippedCount: 0,
            issues: [],
          },
    [activeDocPath, parsedDoc, issues]
  )

  const totalPairCount = dataset.pairCount ?? dataset.pairs.length
  const previewPairs = dataset.pairs.slice(0, DATASET_PREVIEW_LIMIT)
  const srcLang = normalizeBcp47Lang(parsedDoc.frontmatter.src)
  const tgtLang = normalizeBcp47Lang(parsedDoc.frontmatter.tgt)
  const downloadJsonl = () => {
    if (!activeDocPath || !dataset.eligible || issues.length > 0) return
    const currentDoc = getParsedDoc?.() ?? parsedDoc
    const fullDataset =
      currentDoc !== parsedDoc
        ? extractDatasetPairs(currentDoc, activeDocPath)
        : dataset.pairs.length >= totalPairCount
          ? dataset
          : extractDatasetPairs(parsedDoc, activeDocPath, { issues })
    if (!fullDataset.eligible || fullDataset.issues.length > 0) return
    const lines = fullDataset.pairs.map((p) => JSON.stringify(p)).join("\n")
    const blob = new Blob([`${lines}\n`], {
      type: "application/x-ndjson;charset=utf-8",
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${(activeDocPath || "dataset").replace(/\.md$/i, "").replace(/\//g, "_")}.jsonl`
    a.click()
    URL.revokeObjectURL(url)
    onNotify("Exported JSONL Dataset", `${fullDataset.pairs.length} pairs`)
  }

  return (
    <div className="min-w-0 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 flex-1 break-words text-xs text-[var(--ui-muted-foreground)]">
          {issues.length > 0
            ? "Resolve Proof Validator flags before exporting."
            : dataset.eligible
              ? `Eligible (status: done) — ${totalPairCount} pairs ready, ${dataset.skippedCount} skipped.`
              : "Gate locked: set frontmatter status to 'done' to enable JSONL export."}
        </span>
        <Button
          className="h-auto min-h-8 max-w-full whitespace-normal"
          disabled={!dataset.eligible || issues.length > 0}
          onClick={downloadJsonl}
        >
          <DownloadIcon className="me-1.5 size-3.5 shrink-0" aria-hidden="true" />
          Download .jsonl
        </Button>
      </div>
      <pre
        tabIndex={0}
        role="region"
        aria-label="Dataset pairs preview"
        className="overflow-x-auto break-words rounded border border-[var(--ui-border)] bg-[var(--ui-secondary)] p-2 font-mono text-[0.6875rem] whitespace-pre-wrap"
      >
        {previewPairs.length ? previewPairs.map((pair, index) => (
          <React.Fragment key={pair.id}>
            {index ? "\n" : ""}{`{"id":${JSON.stringify(pair.id)},"src":`}
            <span lang={srcLang}>{JSON.stringify(pair.src)}</span>
            {',"tl":'}<span lang={tgtLang}>{JSON.stringify(pair.tl)}</span>{"}"}
          </React.Fragment>
        )) : "No exportable pairs."}
      </pre>
      {totalPairCount > DATASET_PREVIEW_LIMIT ? (
        <p className="mt-2 text-[0.6875rem] text-[var(--ui-muted-foreground)]">
          Showing first {DATASET_PREVIEW_LIMIT} of {totalPairCount} pairs.
        </p>
      ) : null}
    </div>
  )
})

export const PanelBody = React.memo(function PanelBody(props: PanelBodyProps) {
  switch (props.panelId) {
    case "explorer":
      return (
        <ExplorerPanel
          tree={props.tree}
          openDocPaths={props.openDocPaths}
          dirtyPaths={props.dirtyPaths}
          activeDocPath={props.activeDocPath}
          editorMode={props.editorMode}
          scriptStatus={props.scriptStatus}
          onSetStatus={props.onSetStatus}
          onSelectDoc={props.onSelectDoc}
          onCloseDoc={props.onCloseDoc}
          onRequestDelete={props.onRequestDelete}
          onOpenNewDoc={props.onOpenNewDoc}
        />
      )
    case "search":
      return <SearchPanel api={props.api} onSelectDoc={props.onSelectDoc} />
    case "scm":
      return (
        <ScmPanel
          api={props.api}
          activeDocPath={props.activeDocPath}
          markdown={props.markdown}
          revisions={props.revisions}
          onCommitSnapshot={props.onCommitSnapshot}
          onRestoreRevision={props.onRestoreRevision}
          onDiffOpenChange={props.onDiffOpenChange}
        />
      )
    case "extensions":
      return <ExtensionsPanel />
    case "validator":
      return (
        <ValidatorPanel
          issues={props.issues}
          inspectorContext={props.inspectorContext}
          onSelectDoc={props.onSelectDoc}
          onJumpToIssue={props.onJumpToIssue}
          activeBlockId={props.activeBlockId}
          activeBlockStore={props.activeBlockStore}
        />
      )
    case "typer":
      return (
        <TyperPanel
          parsedDoc={props.parsedDoc}
          activeDocPath={props.activeDocPath}
          inspectorContext={props.inspectorContext}
          onNotify={props.onNotify}
        />
      )
    case "outline":
      return (
        <OutlinePanel
          outline={props.outline}
          onJumpToOutline={props.onJumpToOutline}
          activeBlockId={props.activeBlockId}
          activeBlockStore={props.activeBlockStore}
        />
      )
    case "collab":
      return (
        <CollabPanel
          awarenessStore={props.awarenessStore}
          peers={props.peers}
          syncStatus={props.syncStatus}
          activeDocPath={props.activeDocPath}
        />
      )
    case "dataset":
      return (
        <DatasetPanel
          parsedDoc={props.parsedDoc}
          activeDocPath={props.activeDocPath}
          issues={props.issues}
          onNotify={props.onNotify}
        />
      )
    default:
      return null
  }
})
