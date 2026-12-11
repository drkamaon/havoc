import { Button } from "@ui-sdk/react/button"
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from "@ui-sdk/react/menu"
import { Menubar } from "@ui-sdk/react/menubar"
import { Toggle } from "@ui-sdk/react/toggle"
import {
  ChevronRightIcon,
  PanelBottomIcon,
  PanelLeftIcon,
  PanelRightIcon,
  SearchIcon,
  Settings2Icon,
} from "lucide-react"
import type { WorkbenchTheme } from "./types"

export function TitleBar({
  theme,
  primarySidebarOpen,
  bottomPanelOpen,
  secondarySidebarOpen,
  onOpenCommandPalette,
  onTogglePrimarySidebar,
  onToggleBottomPanel,
  onToggleSecondarySidebar,
  onOpenSettings,
  onMenuAction,
}: {
  theme: WorkbenchTheme
  primarySidebarOpen: boolean
  bottomPanelOpen: boolean
  secondarySidebarOpen: boolean
  onOpenCommandPalette: (initialQuery?: string) => void
  onTogglePrimarySidebar: () => void
  onToggleBottomPanel: () => void
  onToggleSecondarySidebar: () => void
  onOpenSettings: () => void
  onMenuAction: (action: string) => void
}) {

  return (
    <header className="vsc-titlebar flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--vsc-titlebar-bg)] px-2 select-none">
      <div className="flex min-w-0 items-center gap-1.5">
        <div
          aria-hidden="true"
          className="flex size-6 shrink-0 items-center justify-center rounded border border-[var(--ui-border)] bg-[var(--ui-muted)] font-mono text-xs font-bold text-[var(--ui-primary)]"
          title="Havoc Studio"
        >
          H
        </div>

        <Menubar aria-label="Application Menu" className="hidden items-center sm:flex">
          <Menu onAction={onMenuAction}>
            <MenuTrigger>File</MenuTrigger>
            <MenuContent>
              <MenuItem value="new-script" shortcut="mod+alt+n">
                New Comic Script…
              </MenuItem>
              <MenuItem value="new-note">New Obsidian Note…</MenuItem>
              <MenuItem value="new-untitled" shortcut="mod+n">
                New Untitled Tab
              </MenuItem>
              <MenuSeparator />
              <MenuItem value="save-snapshot" shortcut="mod+s">
                Save Snapshot…
              </MenuItem>
              <MenuItem value="import-legacy">Import Legacy Script…</MenuItem>
              <MenuSeparator />
              <MenuSub>
                <MenuSubTrigger>
                  Export
                  <ChevronRightIcon aria-hidden="true" />
                </MenuSubTrigger>
                <MenuSubContent>
                  <MenuItem value="export-md">Obsidian Markdown (.md)</MenuItem>
                  <MenuItem value="export-typer">TypeR Script (.txt)</MenuItem>
                  <MenuItem value="export-jsonl">Dataset (.jsonl)</MenuItem>
                </MenuSubContent>
              </MenuSub>
              <MenuSeparator />
              <MenuItem value="close-tab" shortcut="mod+w">
                Close Editor
              </MenuItem>
            </MenuContent>
          </Menu>

          <Menu onAction={onMenuAction}>
            <MenuTrigger>Edit</MenuTrigger>
            <MenuContent>
              <MenuItem value="search-vault" shortcut="mod+shift+f">
                Find in Vault
              </MenuItem>
              <MenuSeparator />
              <MenuItem value="insert-tn">Insert Translator Note (%%)</MenuItem>
              <MenuItem value="add-block">Add Script Block</MenuItem>
              <MenuItem value="add-page">Add Script Page</MenuItem>
            </MenuContent>
          </Menu>

          <Menu onAction={onMenuAction}>
            <MenuTrigger>Selection</MenuTrigger>
            <MenuContent>
              <MenuItem value="mode-split">Switch to Split Script</MenuItem>
              <MenuItem value="mode-rich">Switch to Rich Text</MenuItem>
              <MenuItem value="mode-markdown">Switch to Markdown</MenuItem>
            </MenuContent>
          </Menu>

          <Menu onAction={onMenuAction}>
            <MenuTrigger>View</MenuTrigger>
            <MenuContent>
              <MenuItem value="command-palette" shortcut="mod+shift+p">
                Command Palette…
              </MenuItem>
              <MenuSeparator />
              <MenuItem value="view-explorer">Explorer</MenuItem>
              <MenuItem value="view-search">Search</MenuItem>
              <MenuItem value="view-scm">Version Control</MenuItem>
              <MenuItem value="view-typer">TypeR Studio</MenuItem>
              <MenuItem value="view-extensions">Extensions</MenuItem>
              <MenuItem value="view-validator">Validator</MenuItem>
              <MenuSeparator />
              <MenuItem value="toggle-primary-sidebar" shortcut="mod+b">
                Toggle Primary Side Bar
              </MenuItem>
              <MenuItem value="toggle-bottom-panel" shortcut="mod+j">
                Toggle Bottom Panel
              </MenuItem>
              <MenuItem value="toggle-secondary-sidebar">
                Toggle Secondary Side Bar
              </MenuItem>
              <MenuSeparator />
              <MenuSub>
                <MenuSubTrigger>
                  Color Theme ({theme})
                  <ChevronRightIcon aria-hidden="true" />
                </MenuSubTrigger>
                <MenuSubContent>
                  <MenuItem value="theme-espresso">Warm Espresso</MenuItem>
                  <MenuItem value="theme-dark">Dark Modern</MenuItem>
                  <MenuItem value="theme-light">Light Modern</MenuItem>
                </MenuSubContent>
              </MenuSub>
            </MenuContent>
          </Menu>

          <Menu onAction={onMenuAction}>
            <MenuTrigger>Go</MenuTrigger>
            <MenuContent>
              <MenuItem value="quick-open" shortcut="mod+p">
                Go to File…
              </MenuItem>
              <MenuItem value="go-back">Back</MenuItem>
              <MenuItem value="go-forward">Forward</MenuItem>
            </MenuContent>
          </Menu>

          <Menu onAction={onMenuAction}>
            <MenuTrigger>Run</MenuTrigger>
            <MenuContent>
              <MenuItem value="run-validate">Validate Script Format</MenuItem>
              <MenuItem value="export-typer">Export to TypeR (.txt)</MenuItem>
              <MenuItem value="export-jsonl">Export Dataset (.jsonl)</MenuItem>
            </MenuContent>
          </Menu>

          <Menu onAction={onMenuAction}>
            <MenuTrigger>Help</MenuTrigger>
            <MenuContent>
              <MenuItem value="open-welcome">Welcome View</MenuItem>
              <MenuItem value="open-settings">Settings</MenuItem>
            </MenuContent>
          </Menu>
        </Menubar>
      </div>

      <div className="flex min-w-0 flex-1 items-center justify-center gap-1">
        <Button
          aria-label="Open Command Palette"
          onClick={() => onOpenCommandPalette("")}
          className="flex h-6 w-full max-w-md items-center justify-center gap-2 rounded border border-[var(--ui-border)] bg-[var(--vsc-search-bg)] px-2.5 text-xs text-[var(--ui-muted-foreground)] hover:border-[var(--ui-input)] hover:text-[var(--ui-foreground)]"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <SearchIcon className="size-3 shrink-0" aria-hidden="true" />
            <span className="truncate">havoc</span>
          </span>
        </Button>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        <Toggle
          aria-label="Toggle Primary Side Bar"
          className="vsc-icon-btn"
          pressed={primarySidebarOpen}
          onPressedChange={onTogglePrimarySidebar}
        >
          <PanelLeftIcon className="size-3.5" aria-hidden="true" />
        </Toggle>
        <Toggle
          aria-label="Toggle Bottom Panel"
          className="vsc-icon-btn"
          pressed={bottomPanelOpen}
          onPressedChange={onToggleBottomPanel}
        >
          <PanelBottomIcon className="size-3.5" aria-hidden="true" />
        </Toggle>
        <Toggle
          aria-label="Toggle Secondary Side Bar"
          className="vsc-icon-btn"
          pressed={secondarySidebarOpen}
          onPressedChange={onToggleSecondarySidebar}
        >
          <PanelRightIcon className="size-3.5" aria-hidden="true" />
        </Toggle>
        <Button
          aria-label="Open Layout Settings"
          className="vsc-icon-btn"
          onClick={onOpenSettings}
        >
          <Settings2Icon className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
    </header>
  )
}
