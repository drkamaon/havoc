import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
  CommandStatus,
} from "@ui-sdk/react/command"
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogTitle,
} from "@ui-sdk/react/dialog"
import {
  FileTextIcon,
  FolderOpenIcon,
  GitBranchIcon,
  LayoutPanelLeftIcon,
  PaletteIcon,
  PuzzleIcon,
  SaveIcon,
  ScrollTextIcon,
  SearchIcon,
  SettingsIcon,
  TerminalIcon,
} from "lucide-react"
import * as React from "react"
import type { VaultTreeNode } from "../lib/api"

export const MAX_VISIBLE_VAULT_FILES = 50

interface WorkbenchCommandDef {
  value: string
  label: string
  shortcut?: string
  icon: React.ComponentType<{
    className?: string
    "aria-hidden"?: React.AriaAttributes["aria-hidden"]
  }>
}

const WORKBENCH_COMMANDS: readonly WorkbenchCommandDef[] = [
  {
    value: "cmd:new-script",
    label: "File: New Comic Script",
    shortcut: "mod+alt+n",
    icon: ScrollTextIcon,
  },
  {
    value: "cmd:new-note",
    label: "File: New Obsidian Note",
    icon: FileTextIcon,
  },
  {
    value: "cmd:save-snapshot",
    label: "Version Control: Save Snapshot",
    shortcut: "mod+s",
    icon: SaveIcon,
  },
  {
    value: "cmd:mode-split",
    label: "View: Switch to Split Script Mode",
    icon: LayoutPanelLeftIcon,
  },
  {
    value: "cmd:mode-rich",
    label: "View: Switch to Rich Text (Lexical)",
    icon: FileTextIcon,
  },
  {
    value: "cmd:mode-markdown",
    label: "View: Switch to Markdown Source",
    icon: TerminalIcon,
  },
  {
    value: "cmd:toggle-explorer",
    label: "Panels: Toggle Explorer",
    shortcut: "mod+b",
    icon: FolderOpenIcon,
  },
  {
    value: "cmd:toggle-validator",
    label: "Panels: Toggle Proof Validator",
    shortcut: "mod+j",
    icon: TerminalIcon,
  },
  {
    value: "cmd:panel:dataset",
    label: "Panels: Open Dataset Export",
    icon: TerminalIcon,
  },
  {
    value: "cmd:panel:collab",
    label: "Panels: Open Co-Authoring",
    icon: GitBranchIcon,
  },
  {
    value: "cmd:view-scm",
    label: "View: Open Version Control",
    icon: GitBranchIcon,
  },
  {
    value: "cmd:view-extensions",
    label: "View: Open Extensions",
    icon: PuzzleIcon,
  },
  {
    value: "cmd:theme:cutting-mat",
    label: "Preferences: Color Theme — Cutting Mat",
    icon: PaletteIcon,
  },
  {
    value: "cmd:theme:dark",
    label: "Preferences: Color Theme — Studio Dark",
    icon: PaletteIcon,
  },
  {
    value: "cmd:theme:light",
    label: "Preferences: Color Theme — Drafting Paper",
    icon: PaletteIcon,
  },
  {
    value: "cmd:open-settings",
    label: "Preferences: Open Settings",
    shortcut: "mod+,",
    icon: SettingsIcon,
  },
]

// Single-path glyphs keep 50 file rows + 16 commands well below 400 DOM nodes.
function VaultScriptGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5"
      aria-hidden="true"
    >
      <path d="M8 21h12a2 2 0 0 0 2-2v-2H10v2a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v3h4m13-1V5a2 2 0 0 0-2-2H4m4 7h8m-8 4h6" />
    </svg>
  )
}

function VaultNoteGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5"
      aria-hidden="true"
    >
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Zm0 0v5h5M8 13h8m-8 4h6" />
    </svg>
  )
}

function collectDocPaths(nodes: VaultTreeNode[]): VaultTreeNode[] {
  const docs: VaultTreeNode[] = []
  const walk = (list: VaultTreeNode[]) => {
    for (const item of list) {
      if (item.kind === "doc") docs.push(item)
      if (item.children) walk(item.children)
    }
  }
  walk(nodes)
  return docs
}

function isWordBoundary(text: string, idx: number): boolean {
  if (idx <= 0) return true
  const prev = text.charCodeAt(idx - 1)
  return (
    prev === 47 || // /
    prev === 32 || // space
    prev === 45 || // -
    prev === 95 || // _
    prev === 58 || // :
    prev === 46 // .
  )
}

function scorePaletteMatch(text: string, lowerQuery: string): number {
  if (!lowerQuery) return 1
  const lowerText = text.toLowerCase()
  if (lowerText === lowerQuery) return 1000

  const lastSlash = lowerText.lastIndexOf("/")
  const baseName = lastSlash >= 0 ? lowerText.slice(lastSlash + 1) : lowerText
  if (baseName === lowerQuery) return 960
  if (baseName.startsWith(lowerQuery)) {
    return 900 - Math.min(baseName.length - lowerQuery.length, 100)
  }
  if (lowerText.startsWith(lowerQuery)) {
    return 820 - Math.min(lowerText.length - lowerQuery.length, 100)
  }

  const subIdx = lowerText.indexOf(lowerQuery)
  if (subIdx !== -1) {
    const boundaryBonus = isWordBoundary(lowerText, subIdx) ? 80 : 0
    return 620 + boundaryBonus - Math.min(subIdx, 180)
  }

  if (lowerQuery.includes(" ")) {
    const tokens = lowerQuery.split(/\s+/).filter(Boolean)
    if (tokens.length > 1 && tokens.every((tok) => lowerText.includes(tok))) {
      return 500 - Math.min(lowerText.length, 100)
    }
  }

  let qi = 0
  let consecutive = 0
  let score = 0
  for (let ti = 0; ti < lowerText.length && qi < lowerQuery.length; ti++) {
    if (lowerText.charCodeAt(ti) === lowerQuery.charCodeAt(qi)) {
      consecutive += 1
      score += 10 + consecutive * 4 + (isWordBoundary(lowerText, ti) ? 12 : 0)
      qi += 1
    } else {
      consecutive = 0
    }
  }
  if (qi < lowerQuery.length) return 0
  return Math.max(1, 100 + score - Math.min(lowerText.length, 80))
}

export const CommandPalette = React.memo(function CommandPalette({
  open,
  onOpenChange,
  tree,
  onSelectDoc,
  onRunCommand,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  tree: VaultTreeNode[]
  onSelectDoc: (docPath: string) => void
  onRunCommand: (commandId: string) => void
}) {
  const [query, setQuery] = React.useState("")
  const truncationNoticeId = React.useId()

  React.useEffect(() => {
    if (!open) setQuery("")
  }, [open])

  // Walking the whole vault tree is wasted work while the palette is closed.
  const docs = React.useMemo(
    () => (open ? collectDocPaths(tree) : []),
    [tree, open]
  )

  const trimmedQuery = query.trim().toLowerCase()

  const { matchedDocCount, visibleDocs, matchedCommands } = React.useMemo(() => {
    if (!open) {
      return {
        matchedDocCount: 0,
        visibleDocs: [] as VaultTreeNode[],
        matchedCommands: [] as readonly WorkbenchCommandDef[],
      }
    }

    if (!trimmedQuery) {
      return {
        matchedDocCount: docs.length,
        visibleDocs: docs.slice(0, MAX_VISIBLE_VAULT_FILES),
        matchedCommands: WORKBENCH_COMMANDS,
      }
    }

    const scoredDocs: Array<{ doc: VaultTreeNode; score: number }> = []
    for (const doc of docs) {
      const score = scorePaletteMatch(doc.path, trimmedQuery)
      if (score > 0) {
        scoredDocs.push({ doc, score })
      }
    }
    scoredDocs.sort(
      (a, b) => b.score - a.score || a.doc.path.localeCompare(b.doc.path)
    )

    const scoredCommands: Array<{ cmd: WorkbenchCommandDef; score: number }> = []
    for (const cmd of WORKBENCH_COMMANDS) {
      const labelScore = scorePaletteMatch(cmd.label, trimmedQuery)
      const valueScore = scorePaletteMatch(cmd.value, trimmedQuery)
      const best = Math.max(labelScore, valueScore)
      if (best > 0) {
        scoredCommands.push({ cmd, score: best })
      }
    }
    scoredCommands.sort((a, b) => b.score - a.score)

    return {
      matchedDocCount: scoredDocs.length,
      visibleDocs: scoredDocs
        .slice(0, MAX_VISIBLE_VAULT_FILES)
        .map((entry) => entry.doc),
      matchedCommands: scoredCommands.map((entry) => entry.cmd),
    }
  }, [open, docs, trimmedQuery])

  const isTruncated = matchedDocCount > MAX_VISIBLE_VAULT_FILES
  const totalMatches = matchedDocCount + matchedCommands.length
  const statusText =
    trimmedQuery.length === 0 || totalMatches === 0
      ? ""
      : isTruncated
        ? matchedCommands.length > 0
          ? `Showing ${visibleDocs.length} of ${matchedDocCount.toLocaleString()} matching files, plus ${matchedCommands.length} ${matchedCommands.length === 1 ? "command" : "commands"}. Type to narrow.`
          : `Showing ${visibleDocs.length} of ${matchedDocCount.toLocaleString()} matching files. Type to narrow.`
        : `${totalMatches} ${totalMatches === 1 ? "result" : "results"}`

  const handleAction = React.useCallback(
    (value: string) => {
      if (value.startsWith("file:")) {
        onSelectDoc(value.slice("file:".length))
      } else if (value.startsWith("cmd:")) {
        onRunCommand(value.slice("cmd:".length))
      }
      onOpenChange(false)
    },
    [onOpenChange, onRunCommand, onSelectDoc]
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogBackdrop />
      <DialogContent className="max-w-xl overflow-hidden p-0">
        <DialogTitle className="sr-only">Command Palette</DialogTitle>
        {open ? (
          <Command
            query={query}
            onQueryChange={setQuery}
            filter={false}
            onAction={handleAction}
            className="w-full"
          >
            <div className="flex items-center gap-2 border-b border-[var(--ui-border)] px-3 py-2">
              <SearchIcon
                className="size-4 shrink-0 text-[var(--ui-muted-foreground)]"
                aria-hidden="true"
              />
              <CommandInput
                aria-label="Command Palette Input"
                aria-describedby={isTruncated ? truncationNoticeId : undefined}
                placeholder="Search vault files or commands…"
                className="w-full border-0 bg-transparent text-sm outline-none"
              />
            </div>
            <CommandStatus
              aria-live="polite"
              aria-atomic="true"
              className="sr-only"
            >
              {statusText}
            </CommandStatus>
            {isTruncated ? (
              <div
                id={truncationNoticeId}
                className="border-b border-[var(--ui-border)] px-3 py-1 text-[0.6875rem] text-[var(--ui-muted-foreground)]"
              >
                Showing {visibleDocs.length} of{" "}
                {matchedDocCount.toLocaleString()} files — type to narrow
              </div>
            ) : null}
            <CommandEmpty className="p-4 text-center text-xs text-[var(--ui-muted-foreground)]">
              No matching files or commands.
            </CommandEmpty>
            <CommandList data-has-icons="" className="max-h-80 overflow-y-auto p-1.5">
              {visibleDocs.length > 0 ? (
                <CommandGroup>
                  <CommandGroupLabel className="px-2 py-1 text-[0.6875rem] font-semibold uppercase tracking-wide text-[var(--ui-muted-foreground)]">
                    Vault Files
                  </CommandGroupLabel>
                  {visibleDocs.map((doc) => (
                    <CommandItem
                      key={doc.path}
                      value={`file:${doc.path}`}
                      label={doc.path}
                      data-has-icon=""
                    >
                      <span
                        aria-hidden="true"
                        data-slot="command-item-icon"
                      >
                        {doc.docKind === "script" ? (
                          <VaultScriptGlyph />
                        ) : (
                          <VaultNoteGlyph />
                        )}
                      </span>
                      {doc.path}
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null}

              {visibleDocs.length > 0 && matchedCommands.length > 0 ? (
                <CommandSeparator />
              ) : null}

              {matchedCommands.length > 0 ? (
                <CommandGroup>
                  <CommandGroupLabel className="px-2 py-1 text-[0.6875rem] font-semibold uppercase tracking-wide text-[var(--ui-muted-foreground)]">
                    Workbench Commands
                  </CommandGroupLabel>
                  {matchedCommands.map((cmd) => {
                    const Icon = cmd.icon
                    return (
                      <CommandItem
                        key={cmd.value}
                        value={cmd.value}
                        label={cmd.label}
                        shortcut={cmd.shortcut}
                        data-has-icon=""
                      >
                        <span
                          aria-hidden="true"
                          data-slot="command-item-icon"
                        >
                          <Icon className="size-3.5" aria-hidden="true" />
                        </span>
                        <span>{cmd.label}</span>
                        {cmd.shortcut ? <CommandShortcut /> : null}
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              ) : null}
            </CommandList>
          </Command>
        ) : null}
      </DialogContent>
    </Dialog>
  )
})
