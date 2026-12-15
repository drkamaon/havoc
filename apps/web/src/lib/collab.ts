import { simpleDiffString } from "lib0/diff"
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
  setActiveBlockAwareness: (blockId?: string) => void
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
  onRemoteMarkdown: (markdown: string, docPath: string) => void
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
  const onRemoteRef = React.useRef(onRemoteMarkdown)
  onRemoteRef.current = onRemoteMarkdown

  React.useEffect(() => {
    if (!enabled || !docPath || typeof WebSocket === "undefined") {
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
        if (text.length > 0) {
          onRemoteRef.current(text, docPath)
        }
      }
    }

    const onTextChange = (_event: Y.YTextEvent, transaction: Y.Transaction) => {
      if (transaction.origin === "local-ui") return
      const text = yText.toString()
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
      const current = yText.toString()
      if (current === nextMarkdown) return
      const { index, remove, insert } = simpleDiffString(current, nextMarkdown)
      active.yDoc.transact(() => {
        if (remove) yText.delete(index, remove)
        if (insert) yText.insert(index, insert)
      }, origin)
    },
    []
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
    setActiveBlockAwareness,
  }
}
