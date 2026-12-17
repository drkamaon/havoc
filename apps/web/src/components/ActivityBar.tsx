import { Avatar, AvatarFallback } from "@ui-sdk/react/avatar"
import { Button } from "@ui-sdk/react/button"
import { Field, FieldLabel } from "@ui-sdk/react/field"
import { Input } from "@ui-sdk/react/input"
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@ui-sdk/react/popover"
import { Toggle } from "@ui-sdk/react/toggle"
import { Toolbar } from "@ui-sdk/react/toolbar"
import * as React from "react"
import {
  BlocksIcon,
  DatabaseIcon,
  FilesIcon,
  GitBranchIcon,
  ListTreeIcon,
  SearchIcon,
  SettingsIcon,
  ShieldCheckIcon,
  TypeIcon,
  UsersIcon,
} from "lucide-react"
import { formatLabelInName } from "../lib/a11y"
import {
  useCollabPeerIdentities,
  type AwarenessPeerStore,
  type CollabPeer,
  type SyncStatus,
} from "../lib/collabStore"
import { PANEL_META } from "../lib/panelLayout"
import { InlineFormError } from "./InlineFormError"
import type { PanelId, PanelSide } from "./types"

const PANEL_ICONS: Record<PanelId, typeof FilesIcon> = {
  explorer: FilesIcon,
  search: SearchIcon,
  scm: GitBranchIcon,
  extensions: BlocksIcon,
  validator: ShieldCheckIcon,
  typer: TypeIcon,
  outline: ListTreeIcon,
  collab: UsersIcon,
  dataset: DatabaseIcon,
}

function initials(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() ?? "")
      .join("") || "U"
  )
}

const CollaboratorAccountPopover = React.memo(
  function CollaboratorAccountPopover({
    userName,
    awarenessStore,
    peers,
    syncStatus,
    onChangeUserName,
  }: {
    userName: string
    awarenessStore?: AwarenessPeerStore
    peers?: CollabPeer[]
    syncStatus: SyncStatus
    onChangeUserName?: (name: string) => void
  }) {
    const peerIdentities = useCollabPeerIdentities(awarenessStore, peers)
    const [authorDraft, setAuthorDraft] = React.useState(userName)
    const [authorError, setAuthorError] = React.useState("")
    const authorErrorId = React.useId()

    React.useEffect(() => {
      setAuthorDraft((prev) => (prev.trim() === userName ? prev : userName))
    }, [userName])

    const commitAuthorName = React.useCallback(
      (raw: string) => {
        const trimmed = raw.trim()
        if (!trimmed) {
          setAuthorError("Enter an author display name.")
          return false
        }
        setAuthorError("")
        onChangeUserName?.(trimmed)
        return true
      },
      [onChangeUserName]
    )

    return (
      <Popover
        onOpenChange={(open) => {
          if (!open) {
            setAuthorDraft(userName)
            setAuthorError("")
          }
        }}
      >
        <PopoverTrigger
          aria-label="Collaborator Account"
          className="havoc-rail-btn"
        >
          <Avatar
            role="img"
            aria-label={`Account ${userName}`}
            className="flex size-6 items-center justify-center rounded-full border border-[var(--ui-border)] bg-[var(--ui-secondary)] text-[0.6875rem] font-semibold text-[var(--ui-foreground)]"
          >
            <AvatarFallback aria-hidden="true">
              {initials(userName)}
            </AvatarFallback>
          </Avatar>
        </PopoverTrigger>
        <PopoverContent
          side="right"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          className="w-[min(18rem,calc(100vw-1rem))] p-3"
        >
          <PopoverTitle>Collaborator Account</PopoverTitle>
          <PopoverDescription>
            Sync: {syncStatus} · {peerIdentities.length} active peer(s)
          </PopoverDescription>
          <form
            noValidate
            className="mt-2.5 flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              commitAuthorName(authorDraft)
            }}
          >
            <Field invalid={Boolean(authorError)}>
              <FieldLabel>Author Display Name</FieldLabel>
              <Input
                value={authorDraft}
                required
                aria-invalid={Boolean(authorError)}
                aria-describedby={authorError ? authorErrorId : undefined}
                onValueChange={(val) => {
                  setAuthorDraft(val)
                  commitAuthorName(val)
                }}
                onBlur={() => {
                  if (!authorDraft.trim()) {
                    setAuthorError("Enter an author display name.")
                  }
                }}
              />
              <InlineFormError id={authorErrorId} message={authorError} />
            </Field>
            {peerIdentities.length > 0 ? (
              <ul className="space-y-1 rounded border border-[var(--ui-border)] bg-[var(--ui-secondary)] p-2 text-xs">
                {peerIdentities.map((peer) => (
                  <li key={peer.clientId} className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="size-2 rounded-full"
                      style={{ backgroundColor: peer.color }}
                    />
                    <span className="truncate">
                      {peer.name}
                      {peer.isLocal ? " (you)" : ""}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </form>
          <div className="mt-3 flex justify-end">
            <PopoverClose data-variant="solid">Close Account</PopoverClose>
          </div>
        </PopoverContent>
      </Popover>
    )
  }
)

export const PanelRail = React.memo(function PanelRail({
  side,
  order,
  activeId,
  issueCount,
  revisionCount,
  userName = "Translator",
  awarenessStore,
  peers,
  syncStatus = "offline",
  onTogglePanel,
  onChangeUserName,
  onOpenSettings,
}: {
  side: PanelSide
  order: PanelId[]
  activeId: PanelId | null
  issueCount: number
  revisionCount: number
  userName?: string
  awarenessStore?: AwarenessPeerStore
  peers?: CollabPeer[]
  syncStatus?: SyncStatus
  onTogglePanel: (id: PanelId) => void
  onChangeUserName?: (name: string) => void
  onOpenSettings?: () => void
}) {
  const railLabel = side === "left" ? "Left Panel Rail" : "Right Panel Rail"

  return (
    <aside
      aria-label={railLabel}
      data-side={side}
      className={`havoc-rail flex min-h-0 shrink-0 flex-col justify-between overflow-x-hidden overflow-y-auto py-1 select-none ${
        side === "left"
          ? "border-e border-[var(--havoc-hairline)]"
          : "border-s border-[var(--havoc-hairline)]"
      }`}
    >
      <Toolbar
        aria-label={side === "left" ? "Left Rail Actions" : "Right Rail Actions"}
        orientation="vertical"
        className="flex flex-col items-center gap-0.5"
      >
        {order.map((id) => {
          const Icon = PANEL_ICONS[id]
          const badge =
            id === "validator" && issueCount > 0
              ? issueCount
              : id === "scm" && revisionCount > 0
                ? revisionCount
                : 0
          const panelLabel = `Panel: ${PANEL_META[id].title}`
          return (
            <Toggle
              key={id}
              aria-label={
                badge > 0
                  ? formatLabelInName(String(badge), panelLabel)
                  : panelLabel
              }
              pressed={activeId === id}
              data-panel-toggle={id}
              onPressedChange={() => onTogglePanel(id)}
              className="havoc-rail-btn"
            >
              <Icon className="size-4.5" strokeWidth={1.6} aria-hidden="true" />
              {badge > 0 ? (
                <span className="havoc-rail-badge tabular-nums">{badge}</span>
              ) : null}
            </Toggle>
          )
        })}
      </Toolbar>

      {side === "left" ? (
        <div className="flex flex-col items-center gap-1 pb-1">
          <CollaboratorAccountPopover
            userName={userName}
            awarenessStore={awarenessStore}
            peers={peers}
            syncStatus={syncStatus}
            onChangeUserName={onChangeUserName}
          />

          <Button
            aria-label="Open Settings"
            onClick={onOpenSettings}
            className="havoc-rail-btn"
          >
            <SettingsIcon className="size-4.5" strokeWidth={1.6} aria-hidden="true" />
          </Button>
        </div>
      ) : (
        <span aria-hidden="true" className="h-1" />
      )}
    </aside>
  )
})
