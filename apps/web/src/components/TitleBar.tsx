import { Button } from "@ui-sdk/react/button"
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuSeparator,
  MenuTrigger,
} from "@ui-sdk/react/menu"
import { Menubar } from "@ui-sdk/react/menubar"
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@ui-sdk/react/popover"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BellIcon,
  CheckCircle2Icon,
  CheckIcon,
  MenuIcon,
  RefreshCwIcon,
  SearchIcon,
  WifiOffIcon,
} from "lucide-react"
import * as React from "react"
import { formatLabelInName } from "../lib/a11y"
import {
  useActiveBlockId,
  useHasActiveBlock,
  type ActiveBlockStore,
} from "../lib/activeBlockStore"
import {
  useCollabPeerCount,
  type AwarenessPeerStore,
  type CollabPeer,
  type SyncStatus,
} from "../lib/collabStore"
import { useCursorPosition, type CursorStore } from "../lib/cursorStore"
import { useMediaQuery } from "../lib/mediaQuery"
import { PANEL_IDS, PANEL_META } from "../lib/panelLayout"
import { ResponsiveMenuSub } from "./ResponsiveMenuSub"
import { WorkbenchMenuRadioItem } from "./WorkbenchMenuRadioItem"
import type {
  EditorMode,
  NotificationEntry,
  PanelId,
  PanelLayoutState,
  WorkbenchTheme,
} from "./types"

function breadcrumb(docPath: string | null): string {
  if (!docPath) return "vault"
  const parts = docPath.split("/").filter(Boolean)
  if (parts.length <= 2) return parts.join("/")
  return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`
}

const THEME_ITEMS: Array<{ value: WorkbenchTheme; label: string }> = [
  { value: "cutting-mat", label: "Cutting Mat" },
  { value: "dark", label: "Studio Dark" },
  { value: "light", label: "Drafting Paper" },
]

function isPanelOpen(panelLayout: PanelLayoutState, id: PanelId): boolean {
  return panelLayout.left.activeId === id || panelLayout.right.activeId === id
}

export const TitleBarMenus = React.memo(function TitleBarMenus({
  compact,
  theme,
  mode,
  hasActiveDoc,
  hasActiveBlock,
  activeBlockStore,
  panelLayout,
  onMenuAction,
}: {
  compact: boolean
  theme: WorkbenchTheme
  mode: EditorMode
  hasActiveDoc: boolean
  hasActiveBlock?: boolean
  activeBlockStore?: ActiveBlockStore
  panelLayout: PanelLayoutState
  onMenuAction: (action: string) => void
}) {
  const resolvedHasActiveBlock = useHasActiveBlock(
    activeBlockStore,
    hasActiveBlock
  )
  const fileMenu = (
    <>
      <MenuItem value="new-script" shortcut="mod+alt+n">
        New Comic Script
      </MenuItem>
      <MenuItem value="open-file">Open File…</MenuItem>
      <MenuItem value="quick-open" shortcut="mod+p">
        Quick Open File
      </MenuItem>
      <MenuItem value="open-workspace">Open Folder / Workspace…</MenuItem>
      <MenuSeparator />
      <MenuItem value="save-snapshot" shortcut="mod+s" disabled={!hasActiveDoc}>
        Save Revision Snapshot
      </MenuItem>
      <MenuItem value="delete-active-doc" disabled={!hasActiveDoc}>
        Delete Active Document
      </MenuItem>
      <MenuSeparator />
      <MenuItem value="import-legacy">Import Legacy Script…</MenuItem>
      <MenuItem value="open-settings" shortcut="mod+,">
        Open Settings
      </MenuItem>
    </>
  )

  const editMenu = (
    <>
      <MenuItem value="undo" shortcut="mod+z" disabled={!hasActiveDoc}>
        Undo
      </MenuItem>
      <MenuItem value="redo" shortcut="mod+shift+z" disabled={!hasActiveDoc}>
        Redo
      </MenuItem>
      <MenuSeparator />
      <MenuItem value="copy" disabled={!hasActiveDoc}>
        Copy
      </MenuItem>
      <MenuItem value="paste" disabled={!hasActiveDoc}>
        Paste
      </MenuItem>
      <MenuSeparator />
      <MenuItem value="search-vault" shortcut="mod+shift+f">
        Find in Vault
      </MenuItem>
    </>
  )

  const scriptMenu = (
    <>
      <MenuRadioGroup
        name="editor-mode"
        value={mode}
        onValueChange={(value) => {
          if (typeof value === "string") onMenuAction(`mode:${value}`)
        }}
      >
        <WorkbenchMenuRadioItem value="split">Mode: Split</WorkbenchMenuRadioItem>
        <WorkbenchMenuRadioItem value="rich">Mode: Rich</WorkbenchMenuRadioItem>
        <WorkbenchMenuRadioItem value="markdown">Mode: Code</WorkbenchMenuRadioItem>
      </MenuRadioGroup>
      <MenuSeparator />
      <MenuItem value="add-page" disabled={!hasActiveDoc}>
        Add Page
      </MenuItem>
      <MenuItem value="add-block" disabled={!hasActiveDoc}>
        Add Block
      </MenuItem>
      <MenuItem value="toggle-skip" disabled={!resolvedHasActiveBlock}>
        Toggle #skip on Active Block
      </MenuItem>
      <MenuItem value="insert-tn" disabled={!hasActiveDoc}>
        Insert TN %% Note
      </MenuItem>
      <MenuSeparator />
      <MenuItem value="run-validate">Run Proof Validator</MenuItem>
    </>
  )

  const panelsMenu = (
    <>
      {PANEL_IDS.map((id: PanelId) => (
        <MenuCheckboxItem
          key={id}
          value={id}
          checked={isPanelOpen(panelLayout, id)}
          onCheckedChange={() => onMenuAction(`panel:${id}`)}
        >
          {PANEL_META[id].title}
          <MenuItemIndicator>
            <CheckIcon className="size-3.5" aria-hidden="true" />
          </MenuItemIndicator>
        </MenuCheckboxItem>
      ))}
      <MenuSeparator />
      <MenuItem value="panels-reset">Reset Panel Layout</MenuItem>
    </>
  )

  const viewMenu = (
    <>
      <MenuItem value="command-palette" shortcut="mod+shift+p">
        Command Palette
      </MenuItem>
      <MenuSeparator />
      <MenuItem value="prev-tab" disabled={!hasActiveDoc}>
        Previous Tab
      </MenuItem>
      <MenuItem value="next-tab" disabled={!hasActiveDoc}>
        Next Tab
      </MenuItem>
      <MenuSeparator />
      <MenuItem value="zoom-out">Zoom Out</MenuItem>
      <MenuItem value="zoom-reset">Reset Zoom</MenuItem>
      <MenuItem value="zoom-in">Zoom In</MenuItem>
      <MenuSeparator />
      <MenuRadioGroup
        name="theme"
        value={theme}
        onValueChange={(value) => {
          if (typeof value === "string") onMenuAction(`theme:${value}`)
        }}
      >
        {THEME_ITEMS.map((item) => (
          <WorkbenchMenuRadioItem key={item.value} value={item.value}>
            {item.label}
          </WorkbenchMenuRadioItem>
        ))}
      </MenuRadioGroup>
    </>
  )

  const exportMenu = (
    <>
      <MenuItem value="export-typer" disabled={!hasActiveDoc}>
        Export TypeR Script…
      </MenuItem>
      <MenuItem value="export-jsonl" disabled={!hasActiveDoc}>
        Export Dataset JSON/CSV…
      </MenuItem>
      <MenuSeparator />
      <MenuItem value="import-legacy">Open Legacy Importer</MenuItem>
    </>
  )

  const menus: Array<{ name: string; content: React.ReactNode }> = [
    { name: "File", content: fileMenu },
    { name: "Edit", content: editMenu },
    { name: "Script", content: scriptMenu },
    { name: "Panels", content: panelsMenu },
    { name: "View", content: viewMenu },
    { name: "Export", content: exportMenu },
  ]

  // Mount only one menu tree so duplicate controls stay out of the tab order.
  if (compact) {
    return (
      <div className="havoc-menubar-compact flex items-center">
        <Menu onAction={onMenuAction}>
          <MenuTrigger aria-label="Application Menus" className="havoc-icon-btn">
            <MenuIcon className="size-3.5" aria-hidden="true" />
          </MenuTrigger>
          <MenuContent
            align="start"
            collisionPadding={8}
            className="havoc-compact-menu-content"
          >
            {menus.map((menu, index) => (
              <ResponsiveMenuSub
                key={menu.name}
                compact
                label={menu.name}
                showSeparatorBefore={index > 0}
              >
                {menu.content}
              </ResponsiveMenuSub>
            ))}
          </MenuContent>
        </Menu>
      </div>
    )
  }

  return (
    <Menubar aria-label="Application Menu" className="flex items-center">
      {menus.map((menu) => (
        <Menu key={menu.name} onAction={onMenuAction}>
          <MenuTrigger>{menu.name}</MenuTrigger>
          <MenuContent>{menu.content}</MenuContent>
        </Menu>
      ))}
    </Menubar>
  )
})

export const TitleBarReadout = React.memo(function TitleBarReadout({
  hasActiveDoc,
  mode,
  pageIndex,
  pageCount,
  cursorStore,
  activeBlockStore,
  cursorLine,
  cursorCol,
  activeBlockId,
}: {
  hasActiveDoc: boolean
  mode: EditorMode
  pageIndex: number
  pageCount: number
  cursorStore?: CursorStore
  activeBlockStore?: ActiveBlockStore
  cursorLine?: number
  cursorCol?: number
  activeBlockId?: string | null
}) {
  const cursor = useCursorPosition(
    mode === "split" ? undefined : cursorStore,
    cursorLine,
    cursorCol
  )
  const resolvedActiveBlockId = useActiveBlockId(
    mode === "split" ? activeBlockStore : undefined,
    activeBlockId
  )

  if (!hasActiveDoc) return null

  const readout =
    mode === "split"
      ? `PG ${String(pageIndex + 1).padStart(2, "0")}/${String(
          Math.max(1, pageCount)
        ).padStart(2, "0")}${resolvedActiveBlockId ? ` · ${resolvedActiveBlockId}` : ""}`
      : `Ln ${cursor.line}, Col ${cursor.col}`

  return (
    <span
      data-testid="cursor-readout"
      className="havoc-stamp havoc-stamp-readout tabular-nums"
    >
      <span className="sr-only">Cursor position: </span>
      <span>{readout}</span>
    </span>
  )
})

export const TitleBar = React.memo(function TitleBar({
  theme,
  activeDocPath,
  mode,
  cursorStore,
  cursorLine,
  cursorCol,
  pageIndex,
  pageCount,
  activeBlockStore,
  activeBlockId,
  issueCount,
  syncStatus,
  awarenessStore,
  peers,
  notifications,
  canGoBack,
  canGoForward,
  panelLayout,
  onMenuAction,
  onGoBack,
  onGoForward,
  onOpenQuickOpen,
  onClearNotifications,
}: {
  theme: WorkbenchTheme
  activeDocPath: string | null
  mode: EditorMode
  cursorStore?: CursorStore
  cursorLine?: number
  cursorCol?: number
  pageIndex: number
  pageCount: number
  activeBlockStore?: ActiveBlockStore
  activeBlockId?: string | null
  issueCount: number
  syncStatus: SyncStatus
  awarenessStore?: AwarenessPeerStore
  peers?: CollabPeer[]
  notifications: NotificationEntry[]
  canGoBack: boolean
  canGoForward: boolean
  panelLayout: PanelLayoutState
  onMenuAction: (action: string) => void
  onGoBack: () => void
  onGoForward: () => void
  onOpenQuickOpen: () => void
  onClearNotifications: () => void
}) {
  const compact = useMediaQuery("(max-width: 639.98px)")
  const peerCount = useCollabPeerCount(awarenessStore, peers?.length ?? 0)
  const [notificationStatusMessage, setNotificationStatusMessage] =
    React.useState("")
  const closeNotificationsRef = React.useRef<HTMLButtonElement>(null)
  const notificationHistoryRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    if (notifications.length > 0) {
      setNotificationStatusMessage("")
    }
  }, [notifications])

  const handleNotificationsOpenChange = React.useCallback((open: boolean) => {
    if (!open) {
      setNotificationStatusMessage("")
    }
  }, [])

  const handleClearNotifications = React.useCallback(() => {
    // Transfer focus before Clear All unmounts so focus never drops to document.body.
    ;(closeNotificationsRef.current ?? notificationHistoryRef.current)?.focus()
    setNotificationStatusMessage("Notifications cleared. No new notifications.")
    onClearNotifications()
  }, [onClearNotifications])

  const syncLabel =
    syncStatus === "synced"
      ? `Synced (${peerCount})`
      : syncStatus === "connected"
        ? "Connected"
        : syncStatus === "connecting"
          ? "Connecting…"
          : "Local"

  // Visible labels lead every accessible name (WCAG 2.2 SC 2.5.3).
  const pathLabel = breadcrumb(activeDocPath)
  const flagsLabel = `${issueCount} FLAGS`
  const hasActiveDoc = Boolean(activeDocPath)
  const hasActiveBlock = activeBlockStore ? undefined : Boolean(activeBlockId)
  const validatorOpen = isPanelOpen(panelLayout, "validator")
  const collabOpen = isPanelOpen(panelLayout, "collab")

  return (
    <header
      aria-label="Application Header"
      className="havoc-menubar flex shrink-0 items-center justify-between gap-2 border-b border-[var(--havoc-hairline)] px-2 select-none"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2">
        <span className="flex shrink-0 items-center gap-1.5">
          <span className="text-[0.6875rem] font-semibold tracking-[0.06em] text-[var(--ui-foreground)]">
            HAVOC
          </span>
          <span
            aria-hidden="true"
            className="size-1.5 rounded-full bg-[var(--ui-primary)]"
          />
        </span>

        <TitleBarMenus
          compact={compact}
          theme={theme}
          mode={mode}
          hasActiveDoc={hasActiveDoc}
          hasActiveBlock={hasActiveBlock}
          activeBlockStore={activeBlockStore}
          panelLayout={panelLayout}
          onMenuAction={onMenuAction}
        />

        <Button
          aria-label="Open Command Palette"
          className="havoc-icon-btn"
          onClick={onOpenQuickOpen}
        >
          <SearchIcon className="size-3.5" aria-hidden="true" />
        </Button>
      </div>

      <div
        role="group"
        aria-label="Proof Stamps"
        className="flex max-w-full flex-wrap items-center gap-1"
      >
        <Button
          aria-label="Go Back"
          className="havoc-icon-btn"
          aria-disabled={!canGoBack}
          onClick={(e) => {
            if (!canGoBack) {
              e.preventDefault()
              return
            }
            onGoBack()
          }}
        >
          <ArrowLeftIcon className="size-3.5" aria-hidden="true" />
        </Button>
        <Button
          aria-label="Go Forward"
          className="havoc-icon-btn"
          aria-disabled={!canGoForward}
          onClick={(e) => {
            if (!canGoForward) {
              e.preventDefault()
              return
            }
            onGoForward()
          }}
        >
          <ArrowRightIcon className="size-3.5" aria-hidden="true" />
        </Button>
        <Button
          aria-label={formatLabelInName(pathLabel, "Quick Open Active Path")}
          className="havoc-stamp havoc-stamp-path min-w-0"
          title={activeDocPath ?? "No active document"}
          onClick={onOpenQuickOpen}
        >
          <span className="max-w-[26ch] truncate font-mono">
            {pathLabel}
          </span>
        </Button>
        <TitleBarReadout
          hasActiveDoc={hasActiveDoc}
          mode={mode}
          pageIndex={pageIndex}
          pageCount={pageCount}
          cursorStore={cursorStore}
          activeBlockStore={activeBlockStore}
          cursorLine={cursorLine}
          cursorCol={cursorCol}
          activeBlockId={activeBlockId}
        />
        <Button
          aria-label={formatLabelInName(flagsLabel, "open Proof Validator")}
          aria-pressed={validatorOpen}
          className="havoc-stamp tabular-nums"
          data-panel-toggle="validator"
          onClick={() => onMenuAction("panel:validator")}
        >
          <span
            className={
              issueCount > 0
                ? "text-[var(--havoc-vermilion-ink)]"
                : "text-[var(--havoc-teal)]"
            }
          >
            {flagsLabel}
          </span>
        </Button>
        <Button
          aria-label={formatLabelInName(syncLabel, "Co-authoring Status")}
          aria-pressed={collabOpen}
          className="havoc-stamp"
          data-panel-toggle="collab"
          onClick={() => onMenuAction("panel:collab")}
        >
          {syncStatus === "synced" ? (
            <CheckCircle2Icon
              aria-hidden="true"
              className="size-3 shrink-0 text-[var(--havoc-teal)]"
            />
          ) : syncStatus === "connected" ? (
            <RefreshCwIcon
              aria-hidden="true"
              className="size-3 shrink-0 text-[var(--havoc-amber)]"
            />
          ) : (
            <WifiOffIcon
              aria-hidden="true"
              className="size-3 shrink-0 text-[var(--ui-muted-foreground)]"
            />
          )}
          <span className="hidden sm:inline">{syncLabel}</span>
        </Button>

        <Popover onOpenChange={handleNotificationsOpenChange}>
          <PopoverTrigger
            aria-label={
              notifications.length > 0
                ? formatLabelInName(String(notifications.length), "Notifications")
                : "Notifications (0)"
            }
            className="havoc-stamp"
          >
            <BellIcon className="size-3.5" aria-hidden="true" />
            {notifications.length > 0 ? (
              <span className="tabular-nums text-[0.625rem] font-bold text-[var(--havoc-vermilion-ink)]">
                {notifications.length}
              </span>
            ) : null}
          </PopoverTrigger>
          <PopoverContent
            side="bottom"
            align="end"
            sideOffset={6}
            collisionPadding={8}
            className="w-[min(20rem,calc(100vw-1rem))] p-3"
          >
            <div className="flex items-center justify-between">
              <PopoverTitle>Notifications</PopoverTitle>
              {notifications.length > 0 ? (
                <Button
                  onClick={handleClearNotifications}
                  className="min-h-[24px] px-2 text-xs"
                >
                  Clear All
                </Button>
              ) : null}
            </div>
            <PopoverDescription>
              Recent workspace events and export confirmations.
            </PopoverDescription>
            <span
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className="sr-only"
            >
              {notificationStatusMessage}
            </span>
            <div
              ref={notificationHistoryRef}
              tabIndex={0}
              role="region"
              aria-label="Notification history"
              className="mt-2 max-h-48 space-y-1.5 overflow-y-auto"
            >
              {notifications.length === 0 ? (
                <p className="text-xs text-[var(--ui-muted-foreground)]">
                  No new notifications.
                </p>
              ) : (
                notifications.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded border border-[var(--ui-border)] bg-[var(--ui-secondary)] p-2 text-xs"
                  >
                    <div className="font-semibold">{entry.title}</div>
                    {entry.description ? (
                      <div className="text-[0.6875rem] text-[var(--ui-muted-foreground)]">
                        {entry.description}
                      </div>
                    ) : null}
                  </div>
                ))
              )}
            </div>
            <div className="mt-3 flex justify-end">
              <PopoverClose ref={closeNotificationsRef} data-variant="solid">
                Close Notifications
              </PopoverClose>
            </div>
          </PopoverContent>
        </Popover>
      </div>
    </header>
  )
})
