import * as React from "react"
import { AlertTriangle, History, X } from "lucide-react"

export interface ExternalEditConflictBannerProps {
  docPath: string
  onOpenHistory: () => void
  onDismiss: () => void
}

export function ExternalEditConflictBanner({
  docPath,
  onOpenHistory,
  onDismiss,
}: ExternalEditConflictBannerProps) {
  return (
    <div
      role="alert"
      aria-live="polite"
      data-testid="external-edit-conflict-banner"
      data-doc-path={docPath}
      className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-950 dark:text-amber-100"
    >
      <div className="flex min-w-0 items-center gap-2">
        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <span className="truncate">
          This file was modified outside Havoc. Your open edits were kept, and
          the outside version was saved in Revision History.
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenHistory}
          className="inline-flex items-center gap-1 rounded border border-amber-600/30 bg-amber-500/20 px-2 py-1 text-xs font-medium hover:bg-amber-500/30"
        >
          <History className="h-3.5 w-3.5" />
          Open Revision History
        </button>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss external edit warning"
          className="inline-flex items-center rounded p-1 hover:bg-amber-500/20"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
}
