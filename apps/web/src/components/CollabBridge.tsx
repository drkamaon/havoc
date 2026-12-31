import type { TextDeltaRange, TextRangePatch } from "@havoc/shared/script-format"
import * as React from "react"
import { useCollabSession } from "../lib/collab"
import type { AwarenessPeerStore, SyncStatus } from "../lib/collabStore"

export interface CollabBridgeHandle {
  status: SyncStatus
  setRemoteMarkdown: (nextMarkdown: string, origin?: string) => void
  applyTextPatch: (
    patch: TextRangePatch,
    origin?: string,
    fallbackMarkdown?: string
  ) => void
  setActiveBlockAwareness: (blockId?: string) => void
  evictDoc: (docPath: string, opts?: { reconnect?: boolean }) => void
  clearDocPool: () => void
}

export interface CollabBridgeProps {
  enabled: boolean
  docPath: string | null
  userName: string
  awarenessStore: AwarenessPeerStore
  handleRef: React.MutableRefObject<CollabBridgeHandle>
  onStatusChange: (status: SyncStatus) => void
  onRemoteMarkdown: (
    markdown: string,
    docPath: string,
    deltaRange?: TextDeltaRange
  ) => void
  onExternalEditPreserved?: (docPath: string) => void
  onCompactionReset?: (docPath: string, unsentLocalMarkdown: string | null) => void
}

export const CollabBridge = React.memo(function CollabBridge({
  enabled,
  docPath,
  userName,
  awarenessStore,
  handleRef,
  onStatusChange,
  onRemoteMarkdown,
  onExternalEditPreserved,
  onCompactionReset,
}: CollabBridgeProps) {
  const session = useCollabSession({
    enabled,
    docPath,
    userName,
    awarenessStore,
    onRemoteMarkdown,
    onExternalEditPreserved,
    onCompactionReset,
  })

  handleRef.current = {
    status: session.status,
    setRemoteMarkdown: session.setRemoteMarkdown,
    applyTextPatch: session.applyTextPatch,
    setActiveBlockAwareness: session.setActiveBlockAwareness,
    evictDoc: session.evictDoc,
    clearDocPool: session.clearDocPool,
  }

  React.useEffect(() => {
    onStatusChange(session.status)
  }, [onStatusChange, session.status])

  return null
})
