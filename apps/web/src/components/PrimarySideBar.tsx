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
  SelectItem,
  SelectTrigger,
  SelectValue,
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
  Trash2Icon,
  XIcon,
  HistoryIcon as TimelineIcon,
} from "lucide-react"
import * as React from "react"
import { formatLabelInName, normalizeBcp47Lang } from "../lib/a11y"
import { InlineFormError } from "./InlineFormError"
import type {
  ApiClient,
  RevisionDetail,
  RevisionSummary,
  VaultSearchResult,
  VaultTreeNode,
} from "../lib/api"
import type { CollabPeer, SyncStatus } from "../lib/collab"
import { usePlugins, type PluginInspectorContext } from "../plugins/registry"
import type { OutlineSymbol, PanelId } from "./types"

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
  peers: CollabPeer[]
  syncStatus: SyncStatus
  activeBlockId: string | null
  scriptStatus: string
  onSetStatus: (status: string) => void
  onSelectDoc: (path: string, line?: number) => void
  onCloseDoc: (path: string) => void
  onRequestDelete: (path: string) => void
  onOpenNewDoc: (template: "script" | "note") => void
  onCommitSnapshot: (message: string) => Promise<void>
  onRestoreRevision: (id: number) => Promise<void>
  onJumpToOutline: (symbol: OutlineSymbol) => void
  onNotify: (title: string, description?: string) => void
}

const STATUS_ITEMS = [
  { value: "draft", label: "draft" },
  { value: "in-review", label: "in-review" },
  { value: "done", label: "done" },
]

function computeLineDiff(
  oldText: string,
  newText: string
): Array<{ kind: "same" | "add" | "del"; text: string }> {
  const oldLines = oldText.split("\n")
  const newLines = newText.split("\n")
  const out: Array<{ kind: "same" | "add" | "del"; text: string }> = []
  const max = Math.max(oldLines.length, newLines.length)
  for (let i = 0; i < max; i++) {
    const a = oldLines[i]
    const b = newLines[i]
    if (a === b && a !== undefined) {
      out.push({ kind: "same", text: a })
    } else {
      if (a !== undefined) out.push({ kind: "del", text: a })
      if (b !== undefined) out.push({ kind: "add", text: b })
    }
  }
  return out
}

function ExplorerTreeNode({
  node,
  depth,
  smallVault,
  activeDocPath,
  onSelectDoc,
}: {
  node: VaultTreeNode
  depth: number
  smallVault: boolean
  activeDocPath: string | null
  onSelectDoc: (path: string, line?: number) => void
}) {
  const isAncestorOfActive = Boolean(
    activeDocPath && activeDocPath.startsWith(`${node.path}/`)
  )
  const [open, setOpen] = React.useState(
    () => isAncestorOfActive || (depth === 0 && smallVault)
  )

  React.useEffect(() => {
    if (isAncestorOfActive) setOpen(true)
  }, [isAncestorOfActive])

  if (node.kind === "folder") {
    return (
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="flex w-full items-center gap-1 rounded px-1 py-1 text-xs font-medium text-[var(--ui-secondary-foreground)] hover:bg-[var(--ui-secondary)]">
          <ChevronRightIcon
            className="size-3.5 transition-transform in-data-open:rotate-90"
            aria-hidden="true"
          />
          <FolderIcon
            className="size-3.5 shrink-0 text-[var(--ui-primary)]"
            aria-hidden="true"
          />
          <span className="truncate">{node.name}</span>
        </CollapsibleTrigger>
        <CollapsiblePanel className="ms-3 flex flex-col gap-0.5 border-s border-[var(--havoc-hairline)] ps-1">
          {open
            ? (node.children ?? []).map((child) => (
                <ExplorerTreeNode
                  key={child.path}
                  node={child}
                  depth={depth + 1}
                  smallVault={smallVault}
                  activeDocPath={activeDocPath}
                  onSelectDoc={onSelectDoc}
                />
              ))
            : null}
        </CollapsiblePanel>
      </Collapsible>
    )
  }

  return (
    <Button
      aria-label={`Open ${node.path}`}
      data-active={node.path === activeDocPath ? "" : undefined}
      aria-current={node.path === activeDocPath ? "page" : undefined}
      onClick={() => onSelectDoc(node.path)}
      className={`h-6 justify-start gap-1.5 px-1 text-left text-xs font-normal ${
        node.path === activeDocPath
          ? "bg-[var(--ui-secondary)] text-[var(--ui-foreground)]"
          : "bg-transparent text-[var(--ui-secondary-foreground)] hover:bg-[var(--ui-secondary)]"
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
}

function ExplorerPanel(props: PanelBodyProps) {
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

  const smallVault = React.useMemo(() => {
    let folders = 0
    for (const n of tree) {
      if (n.kind === "folder") folders++
    }
    return folders <= 3
  }, [tree])

  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-end gap-0.5 border-b border-[var(--havoc-hairline)] px-1.5 py-1">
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
        <div className="border-b border-[var(--havoc-hairline)] p-2">
          <Field>
            <FieldLabel className="text-[11px]">Script Status</FieldLabel>
            <Select
              items={STATUS_ITEMS}
              value={scriptStatus}
              onValueChange={(value) => {
                if (typeof value === "string") onSetStatus(value)
              }}
            >
              <SelectTrigger aria-label="Script Status" className="h-7">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUS_ITEMS.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
      ) : null}

      <Collapsible defaultOpen>
        <CollapsibleTrigger className="flex w-full items-center gap-1 border-b border-[var(--havoc-hairline)] px-2 py-1.5 text-xs font-semibold text-[var(--ui-foreground)] hover:bg-[var(--ui-secondary)]">
          <ChevronRightIcon
            className="size-3.5 transition-transform in-data-open:rotate-90"
            aria-hidden="true"
          />
          <span>Havoc Vault</span>
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div aria-label="Vault Explorer" role="group" className="havoc-tree flex flex-col gap-0.5 px-1 py-1">
        {tree.map((node) => (
          <ExplorerTreeNode
            key={node.path}
            node={node}
            depth={0}
            smallVault={smallVault}
            activeDocPath={activeDocPath}
            onSelectDoc={onSelectDoc}
          />
        ))}
          </div>
        </CollapsiblePanel>
      </Collapsible>

      <Collapsible defaultOpen>
        <CollapsibleTrigger className="flex w-full items-center gap-1 border-y border-[var(--havoc-hairline)] px-2 py-1.5 text-xs font-semibold text-[var(--ui-foreground)] hover:bg-[var(--ui-secondary)]">
          <ChevronRightIcon
            className="size-3.5 transition-transform in-data-open:rotate-90"
            aria-hidden="true"
          />
          <span>Open Editors ({openDocPaths.length})</span>
        </CollapsibleTrigger>
        <CollapsiblePanel className="px-1 py-1">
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
                    className={`flex items-center justify-between gap-1 rounded px-1.5 py-0.5 text-xs ${
                      active
                        ? "bg-[var(--ui-secondary)] text-[var(--ui-foreground)]"
                        : "hover:bg-[var(--ui-secondary)]"
                    }`}
                  >
                    <Button
                      data-open-editor-focus={tabPath}
                      aria-label={`Focus open editor ${tabPath}`}
                      aria-current={active ? "page" : undefined}
                      onClick={() => onSelectDoc(tabPath)}
                      className="h-5 min-w-0 flex-1 justify-start truncate border-0 bg-transparent px-1 text-left text-xs font-normal"
                    >
                      <span className="truncate">{name}</span>
                      {isDirty ? (
                        <span
                          role="img"
                          aria-label="Unsaved changes"
                          className="ms-1 inline-block size-1.5 shrink-0 rounded-full bg-[var(--ui-primary)]"
                        />
                      ) : null}
                    </Button>
                    <Button
                      aria-label={`Close open editor ${tabPath}`}
                      className="havoc-icon-btn h-6 min-w-6 px-0"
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
}

function SearchPanel({ api, onSelectDoc }: PanelBodyProps) {
  const [searchQuery, setSearchQuery] = React.useState("")
  const [caseSensitive, setCaseSensitive] = React.useState(false)
  const [searchResults, setSearchResults] = React.useState<VaultSearchResult[]>([])
  const [searchError, setSearchError] = React.useState("")
  const searchErrorId = React.useId()

  React.useEffect(() => {
    setSearchError("")
    setSearchResults([])
    const query = searchQuery.trim()
    if (!query) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const results = await api.searchVault(
          query,
          caseSensitive,
          controller.signal
        )
        if (!controller.signal.aborted) {
          setSearchResults(results)
        }
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          return
        }
        setSearchError(
          err instanceof Error
            ? err.message
            : "Could not search the vault. Try again."
        )
      }
    }, 150)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [searchQuery, caseSensitive, api])

  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="flex items-end gap-1.5">
        <Field className="min-w-0 flex-1" invalid={Boolean(searchError)}>
          <FieldLabel className="text-xs">Search Vault</FieldLabel>
          <Input
            value={searchQuery}
            onValueChange={setSearchQuery}
            placeholder="Search dialogue, IDs, or notes…"
            aria-invalid={Boolean(searchError)}
            aria-describedby={searchError ? searchErrorId : undefined}
          />
        </Field>
        <Toggle
          aria-label="Match Case"
          pressed={caseSensitive}
          onPressedChange={setCaseSensitive}
          className="havoc-icon-btn h-8 w-8 border border-[var(--ui-border)]"
        >
          <CaseSensitiveIcon className="size-4" aria-hidden="true" />
        </Toggle>
      </div>

      <InlineFormError id={searchErrorId} message={searchError} />
      {searchError ? null : searchQuery.trim() ? (
        <div className="space-y-2">
          <div
            role="status"
            aria-live="polite"
            className="text-[11px] text-[var(--ui-muted-foreground)]"
          >
            {searchResults.reduce((sum, r) => sum + r.matches.length, 0)} matches in{" "}
            {searchResults.length} files
          </div>
          {searchResults.map((file) => (
            <div
              key={file.path}
              className="rounded border border-[var(--ui-border)] bg-[var(--ui-card)]"
            >
              <div className="border-b border-[var(--ui-border)] bg-[var(--ui-secondary)] px-2 py-1 font-mono text-[11px] font-semibold">
                {file.path}
              </div>
              <ul className="divide-y divide-[var(--ui-border)]">
                {file.matches.map((m, idx) => (
                  <li key={`${file.path}-${m.line}-${idx}`}>
                    <Button
                      onClick={() => onSelectDoc(file.path, m.line)}
                      className="h-auto w-full justify-start border-0 bg-transparent px-2 py-1.5 text-left text-xs font-normal hover:bg-[var(--ui-secondary)]"
                    >
                      <span className="me-2 font-mono text-[11px] text-[var(--havoc-vermilion-ink)]">
                        {m.line}
                      </span>
                      <span className="truncate">{m.text}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-xs text-[var(--ui-muted-foreground)]">
          Type to search across every Markdown chapter and note in the vault.
        </p>
      )}
    </div>
  )
}

function ScmPanel({
  api,
  activeDocPath,
  markdown,
  revisions,
  onCommitSnapshot,
  onRestoreRevision,
}: PanelBodyProps) {
  const [commitMessage, setCommitMessage] = React.useState("")
  const [commitError, setCommitError] = React.useState("")
  const commitErrorId = React.useId()
  const [committing, setCommitting] = React.useState(false)
  const [selectedRevision, setSelectedRevision] =
    React.useState<RevisionDetail | null>(null)

  React.useEffect(() => {
    setSelectedRevision(null)
  }, [activeDocPath])

  return (
    <div className="flex flex-col gap-3 p-3">
      <form
        className="flex flex-col gap-3"
        onSubmit={async (event) => {
          event.preventDefault()
          if (!activeDocPath || committing) return
          setCommitError("")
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
        <Field invalid={Boolean(commitError)}>
          <FieldLabel className="text-xs">Commit Message</FieldLabel>
          <Input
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
        <Button type="submit" data-variant="solid" disabled={!activeDocPath || committing}>
          <BookmarkPlusIcon className="me-1.5 size-3.5" aria-hidden="true" />
          Commit Snapshot
        </Button>
      </form>

      <div className="border-t border-[var(--ui-border)] pt-2">
        <h3 className="mb-2 text-xs font-semibold">Revisions ({revisions.length})</h3>
        <ul className="space-y-1.5">
          {revisions.map((rev) => (
            <li
              key={rev.id}
              className={`rounded border p-2 text-xs ${
                selectedRevision?.id === rev.id
                  ? "border-[var(--ui-ring-border)] bg-[var(--ui-secondary)]"
                  : "border-[var(--ui-border)] bg-[var(--ui-card)]"
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="truncate font-semibold">
                  #{rev.id} · {rev.message}
                </span>
                <Button
                  aria-label={formatLabelInName("Diff", `Inspect revision #${rev.id}`)}
                  className="h-6 px-2 text-[11px]"
                  onClick={async () => {
                    const detail = await api.getRevision(rev.id)
                    setSelectedRevision(detail)
                  }}
                >
                  Diff
                </Button>
              </div>
              <div className="mt-1 text-[11px] text-[var(--ui-muted-foreground)]">
                {rev.author} · {rev.lines} lines ·{" "}
                {new Date(rev.created_at).toLocaleString()}
              </div>
            </li>
          ))}
        </ul>
      </div>

      {selectedRevision ? (
        <div className="flex flex-col gap-2 border-t border-[var(--ui-border)] pt-2">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs font-semibold">
              Diff #{selectedRevision.id} vs Current
            </span>
            <AlertDialog>
              <AlertDialogTrigger data-variant="solid" className="h-6 px-2 text-xs">
                <RotateCcwIcon className="me-1 size-3" aria-hidden="true" />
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
                      await onRestoreRevision(selectedRevision.id)
                      setSelectedRevision(null)
                    }}
                  >
                    Confirm Restore
                  </AlertDialogClose>
                </div>
              </AlertDialogContent>
            </AlertDialog>
          </div>
          <div
            tabIndex={0}
            role="region"
            aria-label="Revision diff preview"
            className="max-h-52 overflow-auto rounded border border-[var(--ui-border)] bg-[var(--ui-secondary)] p-1.5 font-mono text-[11px]"
          >
            {computeLineDiff(selectedRevision.content, markdown)
              .slice(0, 120)
              .map((line, i) => (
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
}

function ExtensionsPanel() {
  const { plugins, isEnabled, togglePlugin } = usePlugins()
  return (
    <div className="flex flex-col gap-2.5 p-3">
      {plugins.map((plugin) => (
        <Field
          key={plugin.manifest.id}
          data-variant="card"
          className="flex items-start justify-between gap-2 rounded border border-[var(--ui-border)] bg-[var(--ui-card)] p-2.5"
        >
          <div className="min-w-0 flex-1">
            <FieldLabel className="text-xs font-semibold">
              {plugin.manifest.name}
            </FieldLabel>
            <FieldDescription className="mt-0.5 text-[11px] text-[var(--ui-muted-foreground)]">
              {plugin.manifest.description} · v{plugin.manifest.version}
            </FieldDescription>
          </div>
          <Switch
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
}

function ValidatorPanel({
  issues,
  inspectorContext,
  onSelectDoc,
  activeBlockId,
}: PanelBodyProps) {
  const { plugins, isEnabled } = usePlugins()
  const validator = plugins.find((p) => p.manifest.id === "script-validator")
  const importer = plugins.find((p) => p.manifest.id === "legacy-importer")

  return (
    <div className="flex flex-col">
      <div className="border-b border-[var(--ui-border)] p-3">
        <div role="status" aria-live="polite" className="sr-only">
          {issues.length === 0
            ? "No validation problems in the active script."
            : `${issues.length} validation ${issues.length === 1 ? "problem" : "problems"} in the active script.`}
        </div>
        {issues.length === 0 ? (
          <div className="flex items-center gap-2 text-xs text-[var(--havoc-teal)]">
            <CheckCircle2Icon className="size-4" aria-hidden="true" />
            <span>No problems detected in the active script.</span>
          </div>
        ) : (
          <ul className="space-y-1">
            {issues.map((issue, idx) => (
              <li key={`${issue.line}-${idx}`}>
                <Button
                  className="h-auto w-full justify-start gap-2 border-0 bg-transparent px-1 py-1 text-left text-xs font-normal hover:bg-[var(--ui-secondary)]"
                  onClick={() => {
                    if (issue.blockId) onSelectDoc("", issue.line)
                  }}
                >
                  <AlertTriangleIcon
                    className="size-3.5 shrink-0 text-[var(--havoc-amber)]"
                    aria-hidden="true"
                  />
                  <span className="font-mono text-[var(--havoc-vermilion-ink)]">
                    Ln {issue.line}
                  </span>
                  {issue.blockId ? (
                    <span className="rounded bg-[var(--ui-secondary)] px-1 font-mono text-[11px]">
                      {issue.blockId}
                    </span>
                  ) : null}
                  <span>{issue.message}</span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {validator?.renderInspector && isEnabled("script-validator")
        ? validator.renderInspector(inspectorContext)
        : null}
      {importer?.renderInspector && isEnabled("legacy-importer")
        ? importer.renderInspector(inspectorContext)
        : null}
      {activeBlockId ? (
        <p className="px-3 py-2 text-[11px] text-[var(--ui-muted-foreground)]">
          Active block: <span className="font-mono">{activeBlockId}</span>
        </p>
      ) : null}
    </div>
  )
}

function TyperPanel({ parsedDoc, activeDocPath, inspectorContext, onNotify }: PanelBodyProps) {
  const { plugins, isEnabled } = usePlugins()
  const typer = plugins.find((p) => p.manifest.id === "typer-studio")
  // Gated: only computed while this panel is the mounted active panel.
  const typerOutput = React.useMemo(
    () => (activeDocPath ? exportToTyperScript(parsedDoc) : ""),
    [activeDocPath, parsedDoc]
  )

  return (
    <div className="flex flex-col">
      <div className="border-b border-[var(--ui-border)] p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-[11px] text-[var(--ui-muted-foreground)]">
            TypeR preview (`Page N`, prefixes preserved, `#skip` omitted)
          </span>
          <Button
            className="shrink-0"
            onClick={async () => {
              await navigator.clipboard?.writeText(typerOutput).catch(() => {})
              onNotify("Copied TypeR script", "Ready to paste in Photoshop")
            }}
          >
            <CopyIcon className="me-1.5 size-3.5" aria-hidden="true" />
            Copy
          </Button>
        </div>
        <pre
          tabIndex={0}
          role="region"
          aria-label="TypeR export preview"
          className="max-h-64 overflow-auto rounded border border-[var(--ui-border)] bg-[var(--ui-secondary)] p-2 font-mono text-[11px] whitespace-pre-wrap"
        >
          {typerOutput || "No TypeR output for this document."}
        </pre>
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
}

const OUTLINE_ROW_HEIGHT = 24
const OUTLINE_OVERSCAN = 8
const OUTLINE_FALLBACK_HEIGHT = 480

function OutlinePanel({ outline, onJumpToOutline, activeBlockId }: PanelBodyProps) {
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = React.useState(0)
  const [viewportHeight, setViewportHeight] = React.useState(
    OUTLINE_FALLBACK_HEIGHT
  )

  React.useEffect(() => {
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === "undefined") return
    const update = (height: number) => {
      if (height > 0) setViewportHeight(height)
    }
    update(el.clientHeight)
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        update(entry.contentRect.height)
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [outline.length])

  if (outline.length === 0) {
    return (
      <p className="p-3 text-xs text-[var(--ui-muted-foreground)]">
        No headings or blocks in the active file.
      </p>
    )
  }

  const maxStart = Math.max(0, outline.length - 1)
  const startIndex = Math.min(
    maxStart,
    Math.max(0, Math.floor(scrollTop / OUTLINE_ROW_HEIGHT) - OUTLINE_OVERSCAN)
  )
  const visibleCount =
    Math.ceil(viewportHeight / OUTLINE_ROW_HEIGHT) + OUTLINE_OVERSCAN * 2
  const endIndex = Math.min(outline.length, startIndex + visibleCount)
  const visibleRows = outline.slice(startIndex, endIndex)

  return (
    <div
      ref={scrollRef}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      className="havoc-tree h-full min-h-0 overflow-y-auto p-1"
    >
      <div
        style={{
          height: outline.length * OUTLINE_ROW_HEIGHT,
          position: "relative",
        }}
      >
        <div
          className="flex flex-col"
          style={{
            transform: `translateY(${startIndex * OUTLINE_ROW_HEIGHT}px)`,
          }}
        >
          {visibleRows.map((sym) => (
            <Button
              key={sym.id}
              aria-label={formatLabelInName(
                `${sym.label} :${sym.line}`,
                "Jump to outline"
              )}
              aria-current={
                sym.blockId && sym.blockId === activeBlockId
                  ? "location"
                  : undefined
              }
              onClick={() => onJumpToOutline(sym)}
              className="h-6 w-full justify-start gap-1.5 px-1 text-left text-xs font-normal hover:bg-[var(--ui-secondary)]"
            >
              <TimelineIcon
                className="size-3 shrink-0 text-[var(--havoc-teal)]"
                aria-hidden="true"
              />
              <span className="truncate font-mono text-[11px]">
                {sym.label}
              </span>
              <span className="ms-auto text-[10px] text-[var(--ui-muted-foreground)]">
                :{sym.line}
              </span>
            </Button>
          ))}
        </div>
      </div>
    </div>
  )
}

function CollabPanel({ peers, syncStatus, activeDocPath }: PanelBodyProps) {
  return (
    <div className="p-3">
      <div className="mb-2 text-xs">
        Room: <code className="font-mono">{activeDocPath || "none"}</code> · Status:{" "}
        <strong>{syncStatus}</strong>
      </div>
      {peers.length === 0 ? (
        <p className="text-xs text-[var(--ui-muted-foreground)]">
          Working locally. Open this same document in another tab or browser when
          the server is running to see live cursors &amp; awareness.
        </p>
      ) : (
        <ul className="space-y-1 text-xs">
          {peers.map((peer) => (
            <li key={peer.clientId} className="flex items-center gap-2">
              <span
                className="size-2.5 rounded-full"
                style={{ backgroundColor: peer.color }}
                aria-hidden="true"
              />
              <span>
                {peer.name}
                {peer.isLocal ? " (you)" : ""}
              </span>
              {peer.activeBlockId ? (
                <span className="rounded bg-[var(--ui-secondary)] px-1.5 py-0.5 font-mono text-[10px]">
                  editing {peer.activeBlockId}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function DatasetPanel({
  parsedDoc,
  activeDocPath,
  issues,
  onNotify,
}: PanelBodyProps) {
  // Gated: only computed while this panel is the mounted active panel.
  const dataset = React.useMemo<DatasetExtractionResult>(
    () =>
      activeDocPath
        ? extractDatasetPairs(parsedDoc, activeDocPath)
        : { eligible: false, pairs: [], skippedCount: 0, issues: [] },
    [activeDocPath, parsedDoc]
  )

  const srcLang = normalizeBcp47Lang(parsedDoc.frontmatter.src)
  const tgtLang = normalizeBcp47Lang(parsedDoc.frontmatter.tgt)
  const downloadJsonl = () => {
    const lines = dataset.pairs.map((p) => JSON.stringify(p)).join("\n")
    const blob = new Blob([`${lines}\n`], {
      type: "application/x-ndjson;charset=utf-8",
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${(activeDocPath || "dataset").replace(/\.md$/i, "").replace(/\//g, "_")}.jsonl`
    a.click()
    URL.revokeObjectURL(url)
    onNotify("Exported JSONL Dataset", `${dataset.pairs.length} pairs`)
  }

  return (
    <div className="p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs text-[var(--ui-muted-foreground)]">
          {dataset.eligible
            ? `Eligible (status: done) — ${dataset.pairs.length} pairs ready, ${dataset.skippedCount} skipped.`
            : "Gate locked: set frontmatter status to 'done' to enable JSONL export."}
        </span>
        <Button
          disabled={!dataset.eligible || issues.length > 0}
          onClick={downloadJsonl}
        >
          <DownloadIcon className="me-1.5 size-3.5" aria-hidden="true" />
          Download .jsonl
        </Button>
      </div>
      <pre
        tabIndex={0}
        role="region"
        aria-label="Dataset pairs preview"
        className="rounded border border-[var(--ui-border)] bg-[var(--ui-secondary)] p-2 font-mono text-[11px] whitespace-pre-wrap"
      >
        {dataset.pairs.length ? dataset.pairs.slice(0, 6).map((pair, index) => (
          <React.Fragment key={pair.id}>
            {index ? "\n" : ""}{`{"id":${JSON.stringify(pair.id)},"src":`}
            <span lang={srcLang}>{JSON.stringify(pair.src)}</span>
            {',"tl":'}<span lang={tgtLang}>{JSON.stringify(pair.tl)}</span>{"}"}
          </React.Fragment>
        )) : "No exportable pairs."}
      </pre>
      {dataset.pairs.length > 6 ? (
        <p className="mt-2 text-[11px] text-[var(--ui-muted-foreground)]">
          Showing first 6 of {dataset.pairs.length} pairs.
        </p>
      ) : null}
    </div>
  )
}

export function PanelBody(props: PanelBodyProps) {
  switch (props.panelId) {
    case "explorer":
      return <ExplorerPanel {...props} />
    case "search":
      return <SearchPanel {...props} />
    case "scm":
      return <ScmPanel {...props} />
    case "extensions":
      return <ExtensionsPanel />
    case "validator":
      return <ValidatorPanel {...props} />
    case "typer":
      return <TyperPanel {...props} />
    case "outline":
      return <OutlinePanel {...props} />
    case "collab":
      return <CollabPanel {...props} />
    case "dataset":
      return <DatasetPanel {...props} />
    default:
      return null
  }
}
