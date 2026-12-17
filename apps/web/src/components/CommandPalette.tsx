import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandItemIcon,
  CommandList,
  CommandSeparator,
  CommandShortcut,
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
  // Walking the whole vault tree is wasted work while the palette is closed —
  // on a 200-file vault that is a full recursive pass per render.
  const docs = React.useMemo(
    () => (open ? collectDocPaths(tree) : []),
    [tree, open]
  )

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
          <Command onAction={handleAction} className="w-full">
          <div className="flex items-center gap-2 border-b border-[var(--ui-border)] px-3 py-2">
            <SearchIcon className="size-4 shrink-0 text-[var(--ui-muted-foreground)]" aria-hidden="true" />
            <CommandInput
              aria-label="Command Palette Input"
              placeholder="Search vault files or commands…"
              className="w-full border-0 bg-transparent text-sm outline-none"
            />
          </div>
          <CommandEmpty className="p-4 text-center text-xs text-[var(--ui-muted-foreground)]">
            No matching files or commands.
          </CommandEmpty>
          <CommandList className="max-h-80 overflow-y-auto p-1.5">
            {docs.length > 0 ? (
              <CommandGroup>
                <CommandGroupLabel className="px-2 py-1 text-[0.6875rem] font-semibold uppercase tracking-wide text-[var(--ui-muted-foreground)]">
                  Vault Files
                </CommandGroupLabel>
                {docs.map((doc) => (
                  <CommandItem key={doc.path} value={`file:${doc.path}`}>
                    <CommandItemIcon>
                      {doc.docKind === "script" ? (
                        <ScrollTextIcon className="size-3.5" aria-hidden="true" />
                      ) : (
                        <FileTextIcon className="size-3.5" aria-hidden="true" />
                      )}
                    </CommandItemIcon>
                    <span>{doc.path}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}

            <CommandSeparator />

            <CommandGroup>
              <CommandGroupLabel className="px-2 py-1 text-[0.6875rem] font-semibold uppercase tracking-wide text-[var(--ui-muted-foreground)]">
                Workbench Commands
              </CommandGroupLabel>
              <CommandItem value="cmd:new-script" shortcut="mod+alt+n">
                <CommandItemIcon>
                  <ScrollTextIcon className="size-3.5" aria-hidden="true" />
                </CommandItemIcon>
                <span>File: New Comic Script</span>
                <CommandShortcut />
              </CommandItem>
              <CommandItem value="cmd:new-note">
                <CommandItemIcon>
                  <FileTextIcon className="size-3.5" aria-hidden="true" />
                </CommandItemIcon>
                <span>File: New Obsidian Note</span>
              </CommandItem>
              <CommandItem value="cmd:save-snapshot" shortcut="mod+s">
                <CommandItemIcon>
                  <SaveIcon className="size-3.5" aria-hidden="true" />
                </CommandItemIcon>
                <span>Version Control: Save Snapshot</span>
                <CommandShortcut />
              </CommandItem>
              <CommandItem value="cmd:mode-split">
                <CommandItemIcon>
                  <LayoutPanelLeftIcon className="size-3.5" aria-hidden="true" />
                </CommandItemIcon>
                <span>View: Switch to Split Script Mode</span>
              </CommandItem>
              <CommandItem value="cmd:mode-rich">
                <CommandItemIcon>
                  <FileTextIcon className="size-3.5" aria-hidden="true" />
                </CommandItemIcon>
                <span>View: Switch to Rich Text (Lexical)</span>
              </CommandItem>
              <CommandItem value="cmd:mode-markdown">
                <CommandItemIcon>
                  <TerminalIcon className="size-3.5" aria-hidden="true" />
                </CommandItemIcon>
                <span>View: Switch to Markdown Source</span>
              </CommandItem>
              <CommandItem value="cmd:toggle-explorer" shortcut="mod+b">
                <CommandItemIcon>
                  <FolderOpenIcon className="size-3.5" aria-hidden="true" />
                </CommandItemIcon>
                <span>Panels: Toggle Explorer</span>
                <CommandShortcut />
              </CommandItem>
              <CommandItem value="cmd:toggle-validator" shortcut="mod+j">
                <CommandItemIcon>
                  <TerminalIcon className="size-3.5" aria-hidden="true" />
                </CommandItemIcon>
                <span>Panels: Toggle Proof Validator</span>
                <CommandShortcut />
              </CommandItem>
              <CommandItem value="cmd:panel:dataset">
                <CommandItemIcon>
                  <TerminalIcon className="size-3.5" aria-hidden="true" />
                </CommandItemIcon>
                <span>Panels: Open Dataset Export</span>
              </CommandItem>
              <CommandItem value="cmd:panel:collab">
                <CommandItemIcon>
                  <GitBranchIcon className="size-3.5" aria-hidden="true" />
                </CommandItemIcon>
                <span>Panels: Open Co-Authoring</span>
              </CommandItem>
              <CommandItem value="cmd:view-scm">
                <CommandItemIcon>
                  <GitBranchIcon className="size-3.5" aria-hidden="true" />
                </CommandItemIcon>
                <span>View: Open Version Control</span>
              </CommandItem>
              <CommandItem value="cmd:view-extensions">
                <CommandItemIcon>
                  <PuzzleIcon className="size-3.5" aria-hidden="true" />
                </CommandItemIcon>
                <span>View: Open Extensions</span>
              </CommandItem>
              <CommandItem value="cmd:theme:cutting-mat">
                <CommandItemIcon>
                  <PaletteIcon className="size-3.5" aria-hidden="true" />
                </CommandItemIcon>
                <span>Preferences: Color Theme — Cutting Mat</span>
              </CommandItem>
              <CommandItem value="cmd:theme:dark">
                <CommandItemIcon>
                  <PaletteIcon className="size-3.5" aria-hidden="true" />
                </CommandItemIcon>
                <span>Preferences: Color Theme — Studio Dark</span>
              </CommandItem>
              <CommandItem value="cmd:theme:light">
                <CommandItemIcon>
                  <PaletteIcon className="size-3.5" aria-hidden="true" />
                </CommandItemIcon>
                <span>Preferences: Color Theme — Drafting Paper</span>
              </CommandItem>
              <CommandItem value="cmd:open-settings" shortcut="mod+,">
                <CommandItemIcon>
                  <SettingsIcon className="size-3.5" aria-hidden="true" />
                </CommandItemIcon>
                <span>Preferences: Open Settings</span>
                <CommandShortcut />
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
        ) : null}
      </DialogContent>
    </Dialog>
  )
})
