import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@ui-sdk/react/alert-dialog"
import { Button } from "@ui-sdk/react/button"
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@ui-sdk/react/collapsible"
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog"
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field"
import { Input } from "@ui-sdk/react/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select"
import { Switch, SwitchThumb } from "@ui-sdk/react/switch"
import { Toggle } from "@ui-sdk/react/toggle"
import {
  Tree,
  TreeGroup,
  TreeItem,
  TreeItemIndicator,
  TreeItemLabel,
} from "@ui-sdk/react/tree"
import {
  BookmarkPlusIcon,
  CaseSensitiveIcon,
  ChevronRightIcon,
  FileCode2Icon,
  FilePlus2Icon,
  FileTextIcon,
  FolderIcon,
  HistoryIcon,
  ImageIcon,
  RotateCcwIcon,
  ScrollTextIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"
import * as React from "react"
import type {
  ApiClient,
  RevisionDetail,
  RevisionSummary,
  VaultSearchResult,
  VaultTreeNode,
} from "../lib/api"
import { usePlugins, type PluginInspectorContext } from "../plugins/registry"
import type { ActivityView, OutlineSymbol } from "./types"

const TEMPLATE_ITEMS = [
  { value: "script", label: "Comic Script (.md)" },
  { value: "note", label: "Obsidian Note (.md)" },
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

function TreeNodes({ items }: { items: VaultTreeNode[] }) {
  return (
    <>
      {items.map((item) => (
        <TreeItem key={item.path} value={item.path}>
          <TreeItemLabel className="flex items-center gap-1.5">
            {item.kind === "folder" ? (
              <>
                <TreeItemIndicator>
                  <ChevronRightIcon className="size-3.5" aria-hidden="true" />
                </TreeItemIndicator>
                <FolderIcon className="size-3.5 shrink-0 text-[var(--ui-primary)]" aria-hidden="true" />
              </>
            ) : item.kind === "asset" ? (
              <ImageIcon className="size-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
            ) : item.docKind === "script" ? (
              <ScrollTextIcon className="size-3.5 shrink-0 text-[var(--ui-primary)]" aria-hidden="true" />
            ) : (
              <FileTextIcon className="size-3.5 shrink-0 text-sky-400" aria-hidden="true" />
            )}
            <span className="truncate">{item.name}</span>
          </TreeItemLabel>
          {item.children && item.children.length > 0 ? (
            <TreeGroup>
              <TreeNodes items={item.children} />
            </TreeGroup>
          ) : null}
        </TreeItem>
      ))}
    </>
  )
}

export function PrimarySideBar({
  activeView,
  tree,
  openTabs,
  dirtyPaths,
  activePath,
  markdown,
  outline,
  revisions,
  api,
  inspectorContext,
  newDocDialogOpen,
  newDocDefaultTemplate,
  onNewDocDialogOpenChange,
  onSelectDoc,
  onCloseTab,
  onCreateDoc,
  onDeleteDoc,
  onCommitSnapshot,
  onRestoreRevision,
  onJumpToOutline,
}: {
  activeView: ActivityView
  tree: VaultTreeNode[]
  openTabs: string[]
  dirtyPaths: ReadonlySet<string>
  activePath: string | null
  markdown: string
  outline: OutlineSymbol[]
  revisions: RevisionSummary[]
  api: ApiClient
  inspectorContext: PluginInspectorContext
  newDocDialogOpen: boolean
  newDocDefaultTemplate: "script" | "note"
  onNewDocDialogOpenChange: (open: boolean) => void
  onSelectDoc: (path: string, line?: number) => void
  onCloseTab: (path: string) => void
  onCreateDoc: (path: string, template: "script" | "note") => Promise<void>
  onDeleteDoc: (path: string) => Promise<void>
  onCommitSnapshot: (message: string) => Promise<void>
  onRestoreRevision: (revisionId: number) => Promise<void>
  onJumpToOutline: (symbol: OutlineSymbol) => void
}) {
  const { plugins, isEnabled, togglePlugin } = usePlugins()
  const [newPath, setNewPath] = React.useState("chapters/ch02.md")
  const [template, setTemplate] = React.useState<"script" | "note">(
    newDocDefaultTemplate
  )
  const [searchQuery, setSearchQuery] = React.useState("")
  const [caseSensitive, setCaseSensitive] = React.useState(false)
  const [searchResults, setSearchResults] = React.useState<VaultSearchResult[]>(
    []
  )
  const [commitMessage, setCommitMessage] = React.useState("")
  const [selectedRevision, setSelectedRevision] =
    React.useState<RevisionDetail | null>(null)

  React.useEffect(() => {
    setTemplate(newDocDefaultTemplate)
    setNewPath(
      newDocDefaultTemplate === "script"
        ? "chapters/ch02.md"
        : "notes/untitled.md"
    )
  }, [newDocDefaultTemplate, newDocDialogOpen])

  React.useEffect(() => {
    if (activeView !== "search") return
    const timer = setTimeout(() => {
      if (!searchQuery.trim()) {
        setSearchResults([])
        return
      }
      void api
        .searchVault(searchQuery, caseSensitive)
        .then(setSearchResults)
        .catch(() => {})
    }, 150)
    return () => clearTimeout(timer)
  }, [activeView, searchQuery, caseSensitive, api])

  React.useEffect(() => {
    setSelectedRevision(null)
  }, [activePath])

  const docPathSet = React.useMemo(() => {
    const set = new Set<string>()
    const walk = (nodes: VaultTreeNode[]) => {
      for (const n of nodes) {
        if (n.kind === "doc") set.add(n.path)
        if (n.children) walk(n.children)
      }
    }
    walk(tree)
    return set
  }, [tree])

  const defaultExpanded = React.useMemo(
    () => tree.filter((n) => n.kind === "folder").map((n) => n.path),
    [tree]
  )

  const handleCreate = async () => {
    if (!newPath.trim()) return
    await onCreateDoc(newPath.trim(), template)
    onNewDocDialogOpenChange(false)
  }

  const headerTitle =
    activeView === "explorer"
      ? "EXPLORER"
      : activeView === "search"
        ? "SEARCH"
        : activeView === "scm"
          ? "VERSION CONTROL"
          : activeView === "typer"
            ? "TYPER STUDIO"
            : activeView === "extensions"
              ? "EXTENSIONS"
              : "VALIDATOR & IMPORT"

  const typerPlugin = plugins.find((p) => p.manifest.id === "typer-studio")
  const validatorPlugin = plugins.find((p) => p.manifest.id === "script-validator")
  const importerPlugin = plugins.find((p) => p.manifest.id === "legacy-importer")

  return (
    <aside
      aria-label="Primary Side Bar"
      className="flex h-full min-h-0 flex-col bg-[var(--vsc-sidebar-bg)] text-[var(--ui-foreground)]"
    >
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-[var(--ui-border)] px-3">
        <span className="text-[11px] font-semibold tracking-wider text-[var(--ui-muted-foreground)]">
          {headerTitle}
        </span>

        {activeView === "explorer" ? (
          <div className="flex items-center gap-0.5">
            <Button
              aria-label="New Comic Script"
              className="vsc-icon-btn"
              onClick={() => {
                setTemplate("script")
                onNewDocDialogOpenChange(true)
              }}
            >
              <FilePlus2Icon className="size-3.5" aria-hidden="true" />
            </Button>
            <Button
              aria-label="New Obsidian Note"
              className="vsc-icon-btn"
              onClick={() => {
                setTemplate("note")
                onNewDocDialogOpenChange(true)
              }}
            >
              <FileCode2Icon className="size-3.5" aria-hidden="true" />
            </Button>
            {activePath ? (
              <AlertDialog>
                <AlertDialogTrigger
                  aria-label="Delete Document"
                  className="vsc-icon-btn"
                >
                  <Trash2Icon className="size-3.5" aria-hidden="true" />
                </AlertDialogTrigger>
                <AlertDialogBackdrop />
                <AlertDialogContent>
                  <AlertDialogTitle>Delete this document?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This permanently deletes <strong>{activePath}</strong> and its revision history from the server.
                  </AlertDialogDescription>
                  <div className="mt-4 flex justify-end gap-2">
                    <AlertDialogClose>Cancel</AlertDialogClose>
                    <AlertDialogClose
                      value="confirm"
                      data-variant="solid"
                      data-agent-confirm={`Permanently deletes ${activePath} and its revision history`}
                      onClick={() => void onDeleteDoc(activePath)}
                    >
                      Confirm Delete
                    </AlertDialogClose>
                  </div>
                </AlertDialogContent>
              </AlertDialog>
            ) : null}
          </div>
        ) : null}
      </div>

      <Dialog open={newDocDialogOpen} onOpenChange={onNewDocDialogOpenChange}>
        <DialogBackdrop />
        <DialogContent>
          <DialogTitle>Create New Document</DialogTitle>
          <DialogDescription>
            Choose a vault path and template for the new Markdown file.
          </DialogDescription>
          <div className="mt-3 flex flex-col gap-3">
            <Field>
              <FieldLabel>Document Path</FieldLabel>
              <Input
                value={newPath}
                onValueChange={setNewPath}
                placeholder="chapters/ch02.md"
              />
            </Field>
            <Field>
              <FieldLabel>Document Template</FieldLabel>
              <Select
                items={TEMPLATE_ITEMS}
                value={template}
                onValueChange={(v) => {
                  if (v === "script" || v === "note") setTemplate(v)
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
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <DialogClose>Cancel</DialogClose>
            <Button data-variant="solid" onClick={() => void handleCreate()}>
              Create File
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {activeView === "explorer" ? (
          <div className="flex flex-col">
            <Collapsible defaultOpen>
              <CollapsibleTrigger className="flex w-full items-center gap-1 border-b border-[var(--ui-border)] px-2 py-1 text-[11px] font-bold uppercase tracking-wide text-[var(--ui-foreground)] hover:bg-[var(--vsc-hover-bg)]">
                <ChevronRightIcon className="size-3.5 transition-transform in-data-open:rotate-90" aria-hidden="true" />
                <span>Havoc Vault</span>
              </CollapsibleTrigger>
              <CollapsiblePanel className="vsc-tree px-1 py-1">
                <Tree
                  aria-label="Vault Explorer"
                  defaultExpanded={defaultExpanded}
                  value={activePath}
                  onValueChange={(val) => {
                    if (typeof val === "string" && docPathSet.has(val)) {
                      onSelectDoc(val)
                    }
                  }}
                >
                  <TreeNodes items={tree} />
                </Tree>
              </CollapsiblePanel>
            </Collapsible>

            <Collapsible defaultOpen>
              <CollapsibleTrigger className="flex w-full items-center gap-1 border-y border-[var(--ui-border)] px-2 py-1 text-[11px] font-bold uppercase tracking-wide text-[var(--ui-foreground)] hover:bg-[var(--vsc-hover-bg)]">
                <ChevronRightIcon className="size-3.5 transition-transform in-data-open:rotate-90" aria-hidden="true" />
                <span>Open Editors ({openTabs.length})</span>
              </CollapsibleTrigger>
              <CollapsiblePanel className="px-1 py-1">
                {openTabs.length === 0 ? (
                  <p className="px-2 py-1 text-xs text-[var(--ui-muted-foreground)]">
                    No open tabs
                  </p>
                ) : (
                  <ul className="space-y-0.5">
                    {openTabs.map((tabPath) => {
                      const active = tabPath === activePath
                      const isDirty = dirtyPaths.has(tabPath)
                      const name = tabPath.split("/").pop() ?? tabPath
                      return (
                        <li
                          key={tabPath}
                          className={`flex items-center justify-between gap-1 rounded px-1.5 py-0.5 text-xs ${
                            active
                              ? "bg-[var(--vsc-selection-bg)] text-[var(--ui-foreground)]"
                              : "hover:bg-[var(--vsc-hover-bg)]"
                          }`}
                        >
                          <Button
                            aria-label={`Close open editor ${tabPath}`}
                            className="vsc-icon-btn h-5 min-w-5 px-0"
                            onClick={() => onCloseTab(tabPath)}
                          >
                            <XIcon className="size-3" aria-hidden="true" />
                          </Button>
                          <Button
                            aria-label={`Focus open editor ${tabPath}`}
                            onClick={() => onSelectDoc(tabPath)}
                            className="h-5 min-w-0 flex-1 justify-start truncate border-0 bg-transparent px-1 text-left text-xs font-normal"
                          >
                            <span className="truncate">{name}</span>
                            {isDirty ? (
                              <span className="ml-1 text-[var(--ui-primary)]">●</span>
                            ) : null}
                          </Button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </CollapsiblePanel>
            </Collapsible>

            <Collapsible defaultOpen={false}>
              <CollapsibleTrigger className="flex w-full items-center gap-1 border-y border-[var(--ui-border)] px-2 py-1 text-[11px] font-bold uppercase tracking-wide text-[var(--ui-foreground)] hover:bg-[var(--vsc-hover-bg)]">
                <ChevronRightIcon className="size-3.5 transition-transform in-data-open:rotate-90" aria-hidden="true" />
                <span>Outline ({outline.length})</span>
              </CollapsibleTrigger>
              <CollapsiblePanel className="px-1 py-1">
                {outline.length === 0 ? (
                  <p className="px-2 py-1 text-xs text-[var(--ui-muted-foreground)]">
                    No headings or blocks in active file
                  </p>
                ) : (
                  <ul className="space-y-0.5">
                    {outline.map((sym) => (
                      <li key={sym.id}>
                        <Button
                          onClick={() => onJumpToOutline(sym)}
                          className="h-6 w-full justify-start border-0 bg-transparent px-2 text-left text-xs font-normal hover:bg-[var(--vsc-hover-bg)]"
                          style={{ paddingLeft: `${sym.level * 10}px` }}
                        >
                          <span className="truncate font-mono text-[11px]">
                            {sym.label}
                          </span>
                          <span className="ms-auto text-[10px] text-[var(--ui-muted-foreground)]">
                            :{sym.line}
                          </span>
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </CollapsiblePanel>
            </Collapsible>

            <Collapsible defaultOpen={false}>
              <CollapsibleTrigger className="flex w-full items-center gap-1 border-y border-[var(--ui-border)] px-2 py-1 text-[11px] font-bold uppercase tracking-wide text-[var(--ui-foreground)] hover:bg-[var(--vsc-hover-bg)]">
                <ChevronRightIcon className="size-3.5 transition-transform in-data-open:rotate-90" aria-hidden="true" />
                <span>Timeline ({revisions.length})</span>
              </CollapsibleTrigger>
              <CollapsiblePanel className="px-2 py-1.5">
                {revisions.length === 0 ? (
                  <p className="text-xs text-[var(--ui-muted-foreground)]">
                    No snapshots recorded yet.
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {revisions.slice(0, 12).map((rev) => (
                      <li
                        key={rev.id}
                        className="flex items-center gap-1.5 rounded px-1.5 py-1 text-xs hover:bg-[var(--vsc-hover-bg)]"
                      >
                        <HistoryIcon className="size-3 shrink-0 text-[var(--ui-primary)]" aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">
                            {rev.message}
                          </div>
                          <div className="text-[10px] text-[var(--ui-muted-foreground)]">
                            {rev.author} · {new Date(rev.created_at).toLocaleTimeString()}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </CollapsiblePanel>
            </Collapsible>
          </div>
        ) : null}

        {activeView === "search" ? (
          <div className="flex flex-col gap-3 p-3">
            <div className="flex items-end gap-1.5">
              <Field className="min-w-0 flex-1">
                <FieldLabel className="text-xs">Search Vault</FieldLabel>
                <Input
                  value={searchQuery}
                  onValueChange={setSearchQuery}
                  placeholder="Search dialogue, IDs, or notes…"
                />
              </Field>
              <Toggle
                aria-label="Match Case"
                pressed={caseSensitive}
                onPressedChange={setCaseSensitive}
                className="vsc-icon-btn h-8 w-8 border border-[var(--ui-border)]"
              >
                <CaseSensitiveIcon className="size-4" aria-hidden="true" />
              </Toggle>
            </div>

            {searchQuery.trim() ? (
              <div className="space-y-2">
                <div className="text-[11px] text-[var(--ui-muted-foreground)]">
                  {searchResults.reduce((sum, r) => sum + r.matches.length, 0)} matches in {searchResults.length} files
                </div>
                {searchResults.map((file) => (
                  <div
                    key={file.path}
                    className="rounded border border-[var(--ui-border)] bg-[var(--ui-background)]"
                  >
                    <div className="border-b border-[var(--ui-border)] bg-[var(--ui-muted)] px-2 py-1 font-mono text-[11px] font-semibold">
                      {file.path}
                    </div>
                    <ul className="divide-y divide-[var(--ui-border)]">
                      {file.matches.map((m, idx) => (
                        <li key={`${file.path}-${m.line}-${idx}`}>
                          <Button
                            onClick={() => onSelectDoc(file.path, m.line)}
                            className="h-auto w-full justify-start border-0 bg-transparent px-2 py-1.5 text-left text-xs font-normal hover:bg-[var(--vsc-hover-bg)]"
                          >
                            <span className="mr-2 font-mono text-[11px] text-[var(--ui-primary)]">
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
        ) : null}

        {activeView === "scm" ? (
          <div className="flex flex-col gap-3 p-3">
            <Field>
              <FieldLabel className="text-xs">Commit Message</FieldLabel>
              <Input
                value={commitMessage}
                onValueChange={setCommitMessage}
                placeholder="Finished Page 01 translation"
              />
            </Field>
            <Button
              data-variant="solid"
              disabled={!activePath}
              onClick={async () => {
                const msg = commitMessage.trim() || "Manual checkpoint"
                await onCommitSnapshot(msg)
                setCommitMessage("")
              }}
            >
              <BookmarkPlusIcon className="mr-1.5 size-3.5" aria-hidden="true" />
              Commit Snapshot
            </Button>

            <div className="border-t border-[var(--ui-border)] pt-2">
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--ui-muted-foreground)]">
                Revisions ({revisions.length})
              </div>
              <ul className="space-y-1.5">
                {revisions.map((rev) => (
                  <li
                    key={rev.id}
                    className={`rounded border p-2 text-xs ${
                      selectedRevision?.id === rev.id
                        ? "border-[var(--ui-ring-border)] bg-[var(--vsc-selection-bg)]"
                        : "border-[var(--ui-border)] bg-[var(--ui-background)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate font-semibold">
                        #{rev.id} · {rev.message}
                      </span>
                      <Button
                        aria-label={`Inspect revision #${rev.id}`}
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
                      {rev.author} · {rev.lines} lines · {new Date(rev.created_at).toLocaleString()}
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
                      <RotateCcwIcon className="mr-1 size-3" aria-hidden="true" />
                      Restore Revision
                    </AlertDialogTrigger>
                    <AlertDialogBackdrop />
                    <AlertDialogContent>
                      <AlertDialogTitle>Restore selected revision?</AlertDialogTitle>
                      <AlertDialogDescription>
                        Replaces {activePath} with revision #{selectedRevision.id} ({selectedRevision.message}).
                      </AlertDialogDescription>
                      <div className="mt-4 flex justify-end gap-2">
                        <AlertDialogClose>Cancel</AlertDialogClose>
                        <AlertDialogClose
                          value="confirm"
                          data-variant="solid"
                          data-agent-confirm={`Replaces ${activePath} with revision #${selectedRevision.id}`}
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
                <div className="max-h-52 overflow-auto rounded border border-[var(--ui-border)] bg-[var(--ui-muted)] p-1.5 font-mono text-[11px]">
                  {computeLineDiff(selectedRevision.content, markdown)
                    .slice(0, 120)
                    .map((line, i) => (
                      <div
                        key={i}
                        className={
                          line.kind === "add"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : line.kind === "del"
                              ? "bg-red-500/15 text-red-300"
                              : "opacity-75"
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
        ) : null}

        {activeView === "typer" && typerPlugin?.renderInspector ? (
          isEnabled("typer-studio") ? (
            typerPlugin.renderInspector(inspectorContext)
          ) : (
            <p className="p-3 text-xs text-[var(--ui-muted-foreground)]">
              TypeR Studio extension is disabled. Enable it in Extensions.
            </p>
          )
        ) : null}

        {activeView === "validator" ? (
          <div className="flex flex-col divide-y divide-[var(--ui-border)]">
            {validatorPlugin?.renderInspector && isEnabled("script-validator") ? (
              validatorPlugin.renderInspector(inspectorContext)
            ) : null}
            {importerPlugin?.renderInspector && isEnabled("legacy-importer") ? (
              importerPlugin.renderInspector(inspectorContext)
            ) : null}
          </div>
        ) : null}

        {activeView === "extensions" ? (
          <div className="flex flex-col gap-2.5 p-3">
            {plugins.map((plugin) => (
              <Field
                key={plugin.manifest.id}
                data-variant="card"
                className="flex items-start justify-between gap-2 rounded border border-[var(--ui-border)] bg-[var(--ui-background)] p-2.5"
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
        ) : null}
      </div>
    </aside>
  )
}
