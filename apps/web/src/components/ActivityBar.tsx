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
import {
  BlocksIcon,
  FilesIcon,
  GitBranchIcon,
  SearchIcon,
  SettingsIcon,
  ShieldCheckIcon,
  TypeIcon,
} from "lucide-react"
import type { CollabPeer, SyncStatus } from "../lib/collab"
import type { ActivityView } from "./types"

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

const ACTIVITY_ITEMS: Array<{
  id: ActivityView
  label: string
  icon: typeof FilesIcon
}> = [
  { id: "explorer", label: "Activity: Explorer", icon: FilesIcon },
  { id: "search", label: "Activity: Search", icon: SearchIcon },
  { id: "scm", label: "Activity: Version Control", icon: GitBranchIcon },
  { id: "typer", label: "Activity: TypeR Studio", icon: TypeIcon },
  { id: "extensions", label: "Activity: Extensions", icon: BlocksIcon },
  { id: "validator", label: "Activity: Validator", icon: ShieldCheckIcon },
]

export function ActivityBar({
  activeView,
  sidebarOpen,
  issueCount,
  revisionCount,
  userName,
  peers,
  syncStatus,
  onSelectActivity,
  onChangeUserName,
  onOpenSettings,
}: {
  activeView: ActivityView
  sidebarOpen: boolean
  issueCount: number
  revisionCount: number
  userName: string
  peers: CollabPeer[]
  syncStatus: SyncStatus
  onSelectActivity: (view: ActivityView) => void
  onChangeUserName: (name: string) => void
  onOpenSettings: () => void
}) {
  return (
    <aside
      aria-label="Workbench Activity"
      className="flex w-12 shrink-0 flex-col items-stretch justify-between border-r border-[var(--ui-border)] bg-[var(--vsc-activitybar-bg)] py-1 select-none"
    >
      <Toolbar
        aria-label="Activity Bar"
        orientation="vertical"
        className="flex flex-col items-center gap-0.5 rounded-none border-0 bg-transparent p-0"
      >
        {ACTIVITY_ITEMS.map(({ id, label, icon: Icon }) => {
          const isPressed = sidebarOpen && activeView === id
          const badge =
            id === "validator" && issueCount > 0
              ? issueCount
              : id === "scm" && revisionCount > 0
                ? revisionCount
                : 0
          return (
            <Toggle
              key={id}
              aria-label={label}
              pressed={isPressed}
              onPressedChange={() => onSelectActivity(id)}
              className="vsc-activity-btn"
            >
              <Icon className="size-5" strokeWidth={1.6} aria-hidden="true" />
              {badge > 0 ? (
                <span className="absolute right-1.5 bottom-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--ui-primary)] px-1 font-mono text-[10px] font-bold text-[var(--ui-primary-foreground)]">
                  {badge}
                </span>
              ) : null}
            </Toggle>
          )
        })}
      </Toolbar>

      <div className="flex flex-col items-center gap-1 pb-1">
        <Popover>
          <PopoverTrigger
            aria-label="Collaborator Account"
            className="vsc-activity-btn"
          >
            <Avatar
              role="img"
              aria-label={`Account ${userName}`}
              className="flex size-6 items-center justify-center rounded-full border border-[var(--ui-border)] bg-[var(--vsc-selection-bg)] text-[11px] font-semibold text-[var(--ui-foreground)]"
            >
              <AvatarFallback aria-hidden="true">
                {initials(userName)}
              </AvatarFallback>
            </Avatar>
          </PopoverTrigger>
          <PopoverContent side="right" align="end" sideOffset={8} className="w-72 p-3">
            <PopoverTitle>Collaborator Account</PopoverTitle>
            <PopoverDescription>
              Sync: {syncStatus} · {peers.length} active peer(s)
            </PopoverDescription>
            <div className="mt-2.5 flex flex-col gap-2">
              <Field>
                <FieldLabel>Author Display Name</FieldLabel>
                <Input
                  value={userName}
                  onValueChange={(val) => onChangeUserName(val || "Translator")}
                />
              </Field>
              {peers.length > 0 ? (
                <div className="rounded border border-[var(--ui-border)] bg-[var(--ui-muted)] p-2">
                  <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--ui-muted-foreground)]">
                    Active Collaborators
                  </div>
                  <ul className="space-y-1 text-xs">
                    {peers.map((peer) => (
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
                        {peer.activeBlockId ? (
                          <span className="ms-auto font-mono text-[10px] text-[var(--ui-muted-foreground)]">
                            {peer.activeBlockId}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
            <div className="mt-3 flex justify-end">
              <PopoverClose data-variant="solid">Close Account</PopoverClose>
            </div>
          </PopoverContent>
        </Popover>

        <Button
          aria-label="Open Settings"
          onClick={onOpenSettings}
          className="vsc-activity-btn"
        >
          <SettingsIcon className="size-5" strokeWidth={1.6} aria-hidden="true" />
        </Button>
      </div>
    </aside>
  )
}
