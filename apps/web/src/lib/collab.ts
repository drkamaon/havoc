import {
  computeSurrogateSafeDiff,
  type TextDeltaRange,
  type TextRangePatch,
} from "@havoc/shared"
import * as React from "react"
import { WebsocketProvider } from "y-websocket"
import * as Y from "yjs"

export interface CollabPeer {
  clientId: number
  name: string
  color: string
  activeBlockId?: string
  isLocal: boolean
}

export type SyncStatus = "offline" | "connecting" | "connected" | "synced"

export interface CollabSession {
  yDoc: Y.Doc | null
  provider: WebsocketProvider | null
  status: SyncStatus
  peers: CollabPeer[]
  setRemoteMarkdown: (nextMarkdown: string, origin?: string) => void
  applyTextPatch: (
    patch: TextRangePatch,
    origin?: string,
    fallbackMarkdown?: string
  ) => void
  setActiveBlockAwareness: (blockId?: string) => void
}

function applyYTextDelta(
  prevText: string,
  delta: Y.YTextEvent["delta"]
): { text: string; deltaRange?: TextDeltaRange } | null {
  let oldPos = 0
  let newPos = 0
  let changeStart = -1
  let changeOldEnd = -1
  let changeNewEnd = -1
  const chunks: string[] = []

  for (const op of delta) {
    if (typeof op.retain === "number") {
      if (oldPos + op.retain > prevText.length) return null
      chunks.push(prevText.slice(oldPos, oldPos + op.retain))
      oldPos += op.retain
      newPos += op.retain
    } else if (typeof op.delete === "number") {
      if (oldPos + op.delete > prevText.length) return null
      if (changeStart === -1) changeStart = oldPos
      oldPos += op.delete
      changeOldEnd = oldPos
      changeNewEnd = newPos
    } else if (typeof op.insert === "string") {
      if (changeStart === -1) changeStart = oldPos
      chunks.push(op.insert)
      newPos += op.insert.length
      changeOldEnd = oldPos
      changeNewEnd = newPos
    } else {
      return null
    }
  }

  if (oldPos < prevText.length) {
    chunks.push(prevText.slice(oldPos))
  }

  const text = chunks.join("")
  const deltaRange =
    changeStart !== -1
      ? { start: changeStart, oldEnd: changeOldEnd, newEnd: changeNewEnd }
      : undefined
  return { text, deltaRange }
}

const PEER_COLORS = [
  "#2563eb",
  "#059669",
  "#d97706",
  "#dc2626",
  "#7c3aed",
  "#0891b2",
]

export function pickPeerColor(name: string): string {
  let hash = 0
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0
  }
  return PEER_COLORS[Math.abs(hash) % PEER_COLORS.length]
}

export function useCollabSession(options: {
  enabled: boolean
  docPath: string | null
  userName: string
  onRemoteMarkdown: (
    markdown: string,
    docPath: string,
    deltaRange?: TextDeltaRange
  ) => void
}): CollabSession {
  const { enabled, docPath, userName, onRemoteMarkdown } = options
  const [status, setStatus] = React.useState<SyncStatus>(
    enabled ? "connecting" : "offline"
  )
  const [peers, setPeers] = React.useState<CollabPeer[]>([])
  const sessionRef = React.useRef<{
    docPath: string
    yDoc: Y.Doc
    provider: WebsocketProvider
  } | null>(null)
  const lastSyncedTextRef = React.useRef("")
  const onRemoteRef = React.useRef(onRemoteMarkdown)
  onRemoteRef.current = onRemoteMarkdown

  React.useEffect(() => {
    if (!enabled || !docPath || typeof WebSocket === "undefined") {
      lastSyncedTextRef.current = ""
      setStatus("offline")
      setPeers([])
      return
    }

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:"
    const wsBase = `${protocol}//${window.location.host}/collab`
    const yDoc = new Y.Doc()
    const provider = new WebsocketProvider(
      wsBase,
      encodeURIComponent(docPath),
      yDoc,
      { connect: true }
    )

    sessionRef.current = { docPath, yDoc, provider }
    lastSyncedTextRef.current = ""
    setStatus("connecting")

    const color = pickPeerColor(userName)
    provider.awareness.setLocalStateField("user", {
      name: userName,
      color,
    })

    const yText = yDoc.getText("markdown")

    const refreshPeers = () => {
      const next: CollabPeer[] = []
      const localId = provider.awareness.clientID
      for (const [clientId, state] of provider.awareness.getStates().entries()) {
        const user = (state as { user?: { name?: string; color?: string; activeBlockId?: string } })
          ?.user
        if (!user?.name) continue
        next.push({
          clientId,
          name: user.name,
          color: user.color ?? "#2563eb",
          activeBlockId: user.activeBlockId,
          isLocal: clientId === localId,
        })
      }
      setPeers(next)
    }

    const onStatus = (event: { status: string }) => {
      if (event.status === "connected") {
        setStatus(provider.synced ? "synced" : "connected")
      } else {
        setStatus("connecting")
      }
    }

    const onSync = (synced: boolean) => {
      if (synced) {
        setStatus("synced")
        const text = yText.toString()
        lastSyncedTextRef.current = text
        if (text.length > 0) {
          onRemoteRef.current(text, docPath)
        }
      }
    }

    const onTextChange = (event: Y.YTextEvent, transaction: Y.Transaction) => {
      if (transaction.origin === "local-ui") return
      const applied = applyYTextDelta(lastSyncedTextRef.current, event.delta)
      if (applied && applied.text.length === yText.length) {
        lastSyncedTextRef.current = applied.text
        if (applied.text.length > 0) {
          onRemoteRef.current(applied.text, docPath, applied.deltaRange)
        }
        return
      }
      const text = yText.toString()
      lastSyncedTextRef.current = text
      if (text.length > 0) {
        onRemoteRef.current(text, docPath)
      }
    }

    provider.on("status", onStatus)
    provider.on("sync", onSync)
    provider.awareness.on("update", refreshPeers)
    yText.observe(onTextChange)
    refreshPeers()

    return () => {
      yText.unobserve(onTextChange)
      provider.awareness.off("update", refreshPeers)
      provider.off("sync", onSync)
      provider.off("status", onStatus)
      provider.destroy()
      yDoc.destroy()
      sessionRef.current = null
      lastSyncedTextRef.current = ""
    }
  }, [enabled, docPath])

  React.useEffect(() => {
    const active = sessionRef.current
    if (!active) return
    active.provider.awareness.setLocalStateField("user", {
      name: userName,
      color: pickPeerColor(userName),
    })
  }, [userName])

  const setRemoteMarkdown = React.useCallback(
    (nextMarkdown: string, origin = "local-ui") => {
      const active = sessionRef.current
      if (!active) return
      const yText = active.yDoc.getText("markdown")
      let current = lastSyncedTextRef.current
      if (current.length !== yText.length) {
        current = yText.toString()
        lastSyncedTextRef.current = current
      }
      if (current === nextMarkdown) return
      const patch = computeSurrogateSafeDiff(current, nextMarkdown)
      if (!patch) return
      if (origin === "local-ui") {
        lastSyncedTextRef.current = nextMarkdown
      }
      active.yDoc.transact(() => {
        if (patch.remove > 0) yText.delete(patch.index, patch.remove)
        if (patch.insert.length > 0) yText.insert(patch.index, patch.insert)
      }, origin)
      lastSyncedTextRef.current = nextMarkdown
    },
    []
  )

  const applyTextPatch = React.useCallback(
    (patch: TextRangePatch, origin = "local-ui", fallbackMarkdown?: string) => {
      const active = sessionRef.current
      if (!active) return
      if (patch.remove === 0 && patch.insert.length === 0) return
      const yText = active.yDoc.getText("markdown")
      let prevText = lastSyncedTextRef.current
      if (prevText.length !== yText.length) {
        prevText = yText.toString()
        lastSyncedTextRef.current = prevText
      }
      const expectedNextLength =
        prevText.length - patch.remove + patch.insert.length
      if (
        patch.index < 0 ||
        patch.remove < 0 ||
        patch.index + patch.remove > prevText.length ||
        (fallbackMarkdown !== undefined &&
          expectedNextLength !== fallbackMarkdown.length)
      ) {
        if (fallbackMarkdown !== undefined) {
          setRemoteMarkdown(fallbackMarkdown, origin)
        }
        return
      }
      const nextText =
        prevText.slice(0, patch.index) +
        patch.insert +
        prevText.slice(patch.index + patch.remove)
      if (origin === "local-ui") {
        lastSyncedTextRef.current = nextText
      }
      active.yDoc.transact(() => {
        if (patch.remove > 0) yText.delete(patch.index, patch.remove)
        if (patch.insert.length > 0) yText.insert(patch.index, patch.insert)
      }, origin)
      lastSyncedTextRef.current = nextText
    },
    [setRemoteMarkdown]
  )

  const setActiveBlockAwareness = React.useCallback(
    (blockId?: string) => {
      const active = sessionRef.current
      if (!active) return
      active.provider.awareness.setLocalStateField("user", {
        name: userName,
        color: pickPeerColor(userName),
        activeBlockId: blockId,
      })
    },
    [userName]
  )

  return {
    yDoc: sessionRef.current?.yDoc ?? null,
    provider: sessionRef.current?.provider ?? null,
    status,
    peers,
    setRemoteMarkdown,
    applyTextPatch,
    setActiveBlockAwareness,
  }
}
