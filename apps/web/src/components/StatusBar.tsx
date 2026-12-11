import { Button } from "@ui-sdk/react/button"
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
  AlertTriangleIcon,
  BellIcon,
  BracesIcon,
  ChevronsLeftRightIcon,
  XCircleIcon,
} from "lucide-react"
import type { CollabPeer, SyncStatus } from "../lib/collab"
import type { EditorMode, NotificationEntry } from "./types"

function formatStatusBreadcrumb(docPath: string | null): string {
  if (!docPath) return "vault"
  const parts = docPath.split("/").filter(Boolean)
  if (parts.length <= 2) {
    return `... / ${parts.join(" / ")}`
  }
  return `... / ${parts[parts.length - 2]} / ${parts[parts.length - 1]}`
}

export function StatusBar({
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  docPath,
  mode,
  isScript,
  cursorLine,
  cursorCol,
  activeBlockId,
  issueCount,
  syncStatus,
  peers,
  activeProfileName,
  notifications,
  onToggleProblems,
  onOpenCollab,
  onOpenQuickOpen,
  onCycleMode,
  onOpenTyper,
  onClearNotifications,
}: {
  canGoBack: boolean
  canGoForward: boolean
  onGoBack: () => void
  onGoForward: () => void
  docPath: string | null
  mode: EditorMode
  isScript: boolean
  cursorLine: number
  cursorCol: number
  activeBlockId: string | null
  issueCount: number
  syncStatus: SyncStatus
  peers: CollabPeer[]
  activeProfileName: string | null
  notifications: NotificationEntry[]
  onToggleProblems: () => void
  onOpenCollab: () => void
  onOpenQuickOpen: () => void
  onCycleMode: () => void
  onOpenTyper: () => void
  onClearNotifications: () => void
}) {
  const syncLabel =
    syncStatus === "synced"
      ? `Synced (${peers.length})`
      : syncStatus === "connected"
        ? "Connected"
        : syncStatus === "connecting"
          ? "Connecting…"
          : "Local"

  const languageLabel = isScript ? "Obsidian Script" : "Obsidian Markdown"

  return (
    <footer
      aria-label="Status Bar"
      className="flex h-6 shrink-0 items-center justify-between border-t border-[var(--ui-border)] bg-[var(--vsc-statusbar-bg)] text-xs text-[var(--vsc-statusbar-fg)] select-none"
    >
      <div className="flex min-w-0 flex-1 items-center overflow-hidden">
        <Button
          aria-label={`Co-authoring Status: ${syncLabel}`}
          onClick={onOpenCollab}
          className="flex h-6 shrink-0 items-center gap-1 rounded-none border-0 bg-[var(--vsc-remote-bg)] px-2.5 text-xs font-semibold text-[var(--vsc-remote-fg)] hover:opacity-90"
        >
          <ChevronsLeftRightIcon className="size-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">{syncLabel}</span>
        </Button>

        <Button
          aria-label={`Diagnostics: ${issueCount} issues`}
          onClick={onToggleProblems}
          className="vsc-statusbar-btn shrink-0"
        >
          <XCircleIcon className="size-3.5" aria-hidden="true" />
          <span>{issueCount}</span>
          <AlertTriangleIcon className="ml-1 size-3.5" aria-hidden="true" />
          <span>0</span>
        </Button>

        <Button
          aria-label="Go Back"
          className="vsc-statusbar-btn"
          disabled={!canGoBack}
          onClick={onGoBack}
        >
          <ArrowLeftIcon className="size-3.5" aria-hidden="true" />
        </Button>
        <Button
          aria-label="Go Forward"
          className="vsc-statusbar-btn"
          disabled={!canGoForward}
          onClick={onGoForward}
        >
          <ArrowRightIcon className="size-3.5" aria-hidden="true" />
        </Button>
        <Button
          aria-label="Quick Open Active Path"
          onClick={onOpenQuickOpen}
          className="vsc-statusbar-btn hidden min-w-0 truncate font-mono text-[11px] sm:inline-flex"
        >
          <span className="truncate">{formatStatusBreadcrumb(docPath)}</span>
        </Button>
      </div>

      <div className="flex shrink-0 items-center">
        {docPath && (
          <>
            <span className="hidden px-2 font-mono text-[11px] md:inline">
              {mode === "split" && activeBlockId
                ? `Block ${activeBlockId}`
                : `Ln ${cursorLine}, Col ${cursorCol}`}
            </span>
            <span className="hidden px-2 text-[11px] lg:inline">Spaces: 2</span>
            <span className="hidden px-2 text-[11px] md:inline">UTF-8</span>
            <span className="hidden px-2 text-[11px] lg:inline">LF</span>

            <Button
              aria-label={`Editor Language Mode: ${languageLabel}`}
              onClick={onCycleMode}
              className="vsc-statusbar-btn"
            >
              <BracesIcon className="size-3" aria-hidden="true" />
              <span className="hidden sm:inline">{languageLabel}</span>
            </Button>
          </>
        )}

        {activeProfileName ? (
          <Button
            aria-label={`Active TypeR Profile: ${activeProfileName}`}
            onClick={onOpenTyper}
            className="vsc-statusbar-btn hidden md:inline-flex"
          >
            TypeR: {activeProfileName}
          </Button>
        ) : null}

        <Popover>
          <PopoverTrigger
            aria-label={`Notifications (${notifications.length})`}
            className="vsc-statusbar-btn relative shrink-0 pr-2.5"
          >
            <BellIcon className="size-3.5" aria-hidden="true" />
            {notifications.length > 0 ? (
              <span className="ml-0.5 font-mono text-[10px] font-bold text-[var(--ui-primary)]">
                {notifications.length}
              </span>
            ) : null}
          </PopoverTrigger>
          <PopoverContent side="top" align="end" sideOffset={6} className="w-80 p-3">
            <div className="flex items-center justify-between">
              <PopoverTitle>Notifications</PopoverTitle>
              {notifications.length > 0 ? (
                <Button onClick={onClearNotifications} className="h-6 px-2 text-xs">
                  Clear All
                </Button>
              ) : null}
            </div>
            <PopoverDescription>
              Recent workspace events and export confirmations.
            </PopoverDescription>
            <div className="mt-2 max-h-48 space-y-1.5 overflow-y-auto">
              {notifications.length === 0 ? (
                <p className="text-xs text-[var(--ui-muted-foreground)]">
                  No new notifications.
                </p>
              ) : (
                notifications.map((n) => (
                  <div
                    key={n.id}
                    className="rounded border border-[var(--ui-border)] bg-[var(--ui-muted)] p-2 text-xs"
                  >
                    <div className="font-semibold">{n.title}</div>
                    {n.description ? (
                      <div className="text-[11px] text-[var(--ui-muted-foreground)]">
                        {n.description}
                      </div>
                    ) : null}
                  </div>
                ))
              )}
            </div>
            <div className="mt-3 flex justify-end">
              <PopoverClose data-variant="solid">Close Notifications</PopoverClose>
            </div>
          </PopoverContent>
        </Popover>
      </div>
    </footer>
  )
}
