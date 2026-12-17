import {
  computeSurrogateSafeDiff,
  type TextDeltaRange,
  type TextRangePatch,
} from "@havoc/shared"
import * as decoding from "lib0/decoding"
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

export interface CollabPeerIdentity {
  clientId: number
  name: string
  color: string
  isLocal: boolean
}

export type SyncStatus = "offline" | "connecting" | "connected" | "synced"

interface AwarenessLike {
  clientID?: number
  getStates(): Map<number, Record<string, unknown>>
  setLocalStateField(field: string, value: unknown): void
  on(event: string, listener: (...args: unknown[]) => void): void
  off(event: string, listener: (...args: unknown[]) => void): void
}

export interface AwarenessPeerStore {
  subscribe: (listener: () => void) => () => void
  getPeersSnapshot: () => readonly CollabPeer[]
  getPeerIdentitiesSnapshot: () => readonly CollabPeerIdentity[]
  getPeerCountSnapshot: () => number
  syncFromAwareness: (awareness: AwarenessLike) => boolean
  reset: () => boolean
}

export interface YDocPoolOptions {
  maxEntries?: number
  maxTotalBytes?: number
}

export interface PooledYDocEntry {
  docPath: string
  yDoc: Y.Doc
  estimatedBytes: number
  lastKnownText: string
  lastSyncedStateVector: Map<number, number> | null
}

export interface YDocPool {
  acquire: (docPath: string) => { entry: PooledYDocEntry; reused: boolean }
  release: (
    docPath: string,
    opts?: { activeDocPath?: string | null; destroy?: boolean }
  ) => void
  evict: (docPath: string, activeDocPath?: string | null) => boolean
  clear: (activeDocPath?: string | null) => void
  has: (docPath: string) => boolean
  size: () => number
  totalBytes: () => number
}

export interface CollabSession {
  yDoc: Y.Doc | null
  provider: WebsocketProvider | null
  status: SyncStatus
  awarenessStore: AwarenessPeerStore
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

const EMPTY_PEERS: readonly CollabPeer[] = Object.freeze([])
const EMPTY_IDENTITIES: readonly CollabPeerIdentity[] = Object.freeze([])
const NOOP_UNSUBSCRIBE = () => {}
const NOOP_SUBSCRIBE = () => NOOP_UNSUBSCRIBE

export const DEFAULT_MAX_POOLED_YDOCS = 8
export const DEFAULT_MAX_POOLED_YDOC_BYTES = 8 * 1024 * 1024

function arePeersEqual(
  a: readonly CollabPeer[],
  b: readonly CollabPeer[]
): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const left = a[i]
    const right = b[i]
    if (
      left.clientId !== right.clientId ||
      left.name !== right.name ||
      left.color !== right.color ||
      left.activeBlockId !== right.activeBlockId ||
      left.isLocal !== right.isLocal
    ) {
      return false
    }
  }
  return true
}

function areIdentitiesEqual(
  a: readonly CollabPeerIdentity[],
  b: readonly CollabPeerIdentity[]
): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const left = a[i]
    const right = b[i]
    if (
      left.clientId !== right.clientId ||
      left.name !== right.name ||
      left.color !== right.color ||
      left.isLocal !== right.isLocal
    ) {
      return false
    }
  }
  return true
}

export function createAwarenessPeerStore(): AwarenessPeerStore {
  const listeners = new Set<() => void>()
  let peersSnapshot: readonly CollabPeer[] = EMPTY_PEERS
  let identitiesSnapshot: readonly CollabPeerIdentity[] = EMPTY_IDENTITIES
  let peerCount = 0

  const notify = () => {
    for (const listener of listeners) {
      listener()
    }
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getPeersSnapshot() {
      return peersSnapshot
    },
    getPeerIdentitiesSnapshot() {
      return identitiesSnapshot
    },
    getPeerCountSnapshot() {
      return peerCount
    },
    syncFromAwareness(awareness) {
      const nextPeers: CollabPeer[] = []
      const localId = awareness.clientID
      for (const [clientId, state] of awareness.getStates().entries()) {
        const user = (
          state as {
            user?: { name?: string; color?: string; activeBlockId?: string }
          }
        )?.user
        if (!user?.name) continue
        nextPeers.push({
          clientId,
          name: user.name,
          color: user.color ?? "#2563eb",
          activeBlockId: user.activeBlockId,
          isLocal: clientId === localId,
        })
      }

      if (arePeersEqual(peersSnapshot, nextPeers)) {
        return false
      }

      peersSnapshot = nextPeers.length === 0 ? EMPTY_PEERS : nextPeers
      peerCount = peersSnapshot.length

      const nextIdentities: CollabPeerIdentity[] =
        nextPeers.length === 0
          ? []
          : nextPeers.map(({ clientId, name, color, isLocal }) => ({
              clientId,
              name,
              color,
              isLocal,
            }))
      if (!areIdentitiesEqual(identitiesSnapshot, nextIdentities)) {
        identitiesSnapshot =
          nextIdentities.length === 0 ? EMPTY_IDENTITIES : nextIdentities
      }

      notify()
      return true
    },
    reset() {
      if (peersSnapshot.length === 0) return false
      peersSnapshot = EMPTY_PEERS
      identitiesSnapshot = EMPTY_IDENTITIES
      peerCount = 0
      notify()
      return true
    },
  }
}

export function useCollabPeerCount(
  store?: AwarenessPeerStore | null,
  fallbackCount = 0
): number {
  const subscribe = store ? store.subscribe : NOOP_SUBSCRIBE
  const getSnapshot = store ? store.getPeerCountSnapshot : () => fallbackCount
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useCollabPeerIdentities(
  store?: AwarenessPeerStore | null,
  fallbackPeers?: readonly CollabPeerIdentity[]
): readonly CollabPeerIdentity[] {
  const subscribe = store ? store.subscribe : NOOP_SUBSCRIBE
  const fallback = fallbackPeers ?? EMPTY_IDENTITIES
  const getSnapshot = store ? store.getPeerIdentitiesSnapshot : () => fallback
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useCollabPeers(
  store?: AwarenessPeerStore | null,
  fallbackPeers?: readonly CollabPeer[]
): readonly CollabPeer[] {
  const subscribe = store ? store.subscribe : NOOP_SUBSCRIBE
  const fallback = fallbackPeers ?? EMPTY_PEERS
  const getSnapshot = store ? store.getPeersSnapshot : () => fallback
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function isServerStateVectorRegressed(
  knownServerSv: ReadonlyMap<number, number>,
  incomingServerSv: ReadonlyMap<number, number>
): boolean {
  for (const [clientId, knownClock] of knownServerSv.entries()) {
    if (knownClock <= 0) continue
    const incomingClock = incomingServerSv.get(clientId) ?? 0
    if (incomingClock < knownClock) {
      return true
    }
  }
  return false
}

function measureYDocBytes(yDoc: Y.Doc): number {
  try {
    return Y.encodeStateAsUpdate(yDoc).byteLength
  } catch {
    return 0
  }
}

export function createYDocPool(options?: YDocPoolOptions): YDocPool {
  const maxEntries = Math.max(
    1,
    options?.maxEntries ?? DEFAULT_MAX_POOLED_YDOCS
  )
  const maxTotalBytes = Math.max(
    1,
    options?.maxTotalBytes ?? DEFAULT_MAX_POOLED_YDOC_BYTES
  )
  const entries = new Map<string, PooledYDocEntry>()
  let totalBytes = 0

  const destroyEntry = (entry: PooledYDocEntry) => {
    totalBytes = Math.max(0, totalBytes - entry.estimatedBytes)
    try {
      entry.yDoc.destroy()
    } catch {
      // Ignore double-destroy during shutdown.
    }
  }

  const touch = (entry: PooledYDocEntry) => {
    entries.delete(entry.docPath)
    entries.set(entry.docPath, entry)
  }

  const enforceBounds = (protectedDocPath?: string | null) => {
    if (entries.size <= maxEntries && totalBytes <= maxTotalBytes) return
    for (const [key, entry] of Array.from(entries.entries())) {
      if (entries.size <= maxEntries && totalBytes <= maxTotalBytes) break
      if (key === protectedDocPath) continue
      entries.delete(key)
      destroyEntry(entry)
    }
  }

  return {
    acquire(docPath) {
      const existing = entries.get(docPath)
      if (existing) {
        touch(existing)
        return { entry: existing, reused: true }
      }
      const yDoc = new Y.Doc()
      yDoc.getText("markdown")
      const entry: PooledYDocEntry = {
        docPath,
        yDoc,
        estimatedBytes: 0,
        lastKnownText: "",
        lastSyncedStateVector: null,
      }
      entries.set(docPath, entry)
      enforceBounds(docPath)
      return { entry, reused: false }
    },
    release(docPath, opts) {
      const entry = entries.get(docPath)
      if (!entry) return
      if (opts?.destroy) {
        entries.delete(docPath)
        destroyEntry(entry)
        return
      }
      const nextBytes = measureYDocBytes(entry.yDoc)
      totalBytes = Math.max(0, totalBytes - entry.estimatedBytes) + nextBytes
      entry.estimatedBytes = nextBytes
      touch(entry)
      enforceBounds(opts?.activeDocPath ?? null)
    },
    evict(docPath, activeDocPath) {
      const entry = entries.get(docPath)
      if (!entry) return false
      entries.delete(docPath)
      if (docPath === activeDocPath) {
        totalBytes = Math.max(0, totalBytes - entry.estimatedBytes)
      } else {
        destroyEntry(entry)
      }
      return true
    },
    clear(activeDocPath) {
      for (const [key, entry] of Array.from(entries.entries())) {
        if (key === activeDocPath) continue
        entries.delete(key)
        destroyEntry(entry)
      }
    },
    has(docPath) {
      return entries.has(docPath)
    },
    size() {
      return entries.size
    },
    totalBytes() {
      return totalBytes
    },
  }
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

interface ProviderWithInternals {
  messageHandlers?: Array<
    (
      encoder: unknown,
      decoder: decoding.Decoder,
      provider: WebsocketProvider,
      emitSynced: boolean,
      messageType: number
    ) => void
  >
  disconnect?: () => void
}

export function useCollabSession(options: {
  enabled: boolean
  docPath: string | null
  userName: string
  poolOptions?: YDocPoolOptions
  onRemoteMarkdown: (
    markdown: string,
    docPath: string,
    deltaRange?: TextDeltaRange
  ) => void
}): CollabSession {
  const { enabled, docPath, userName, poolOptions, onRemoteMarkdown } = options
  const [awarenessStore] = React.useState(() => createAwarenessPeerStore())
  const [docPool] = React.useState(() => createYDocPool(poolOptions))
  const [status, setStatus] = React.useState<SyncStatus>(
    enabled && docPath ? "connecting" : "offline"
  )
  const [activeHandles, setActiveHandles] = React.useState<{
    yDoc: Y.Doc
    provider: WebsocketProvider
  } | null>(null)
  const [sessionEpoch, setSessionEpoch] = React.useState(0)

  const sessionRef = React.useRef<{
    docPath: string
    yDoc: Y.Doc
    provider: WebsocketProvider
    entry: PooledYDocEntry
    evicted: boolean
    synced: boolean
  } | null>(null)
  const lastSyncedTextRef = React.useRef("")
  const lastLocalAwarenessRef = React.useRef<{
    docPath: string
    name: string
    color: string
    activeBlockId?: string
  } | null>(null)
  const userNameRef = React.useRef(userName)
  userNameRef.current = userName
  const onRemoteRef = React.useRef(onRemoteMarkdown)
  onRemoteRef.current = onRemoteMarkdown

  React.useEffect(() => {
    return () => {
      docPool.clear()
      awarenessStore.reset()
    }
  }, [awarenessStore, docPool])

  React.useEffect(() => {
    if (!enabled || !docPath || typeof WebSocket === "undefined") {
      if (!enabled) {
        docPool.clear()
      }
      lastSyncedTextRef.current = ""
      lastLocalAwarenessRef.current = null
      setActiveHandles(null)
      setStatus("offline")
      awarenessStore.reset()
      return
    }

    const { entry, reused } = docPool.acquire(docPath)
    const yDoc = entry.yDoc
    const yText = yDoc.getText("markdown")

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:"
    const wsBase = `${protocol}//${window.location.host}/collab`
    const provider = new WebsocketProvider(
      wsBase,
      encodeURIComponent(docPath),
      yDoc,
      { connect: true }
    )

    const currentSession = {
      docPath,
      yDoc,
      provider,
      entry,
      evicted: false,
      synced: false,
    }
    sessionRef.current = currentSession
    setActiveHandles({ yDoc, provider })

    const initialText = reused
      ? entry.lastKnownText.length === yText.length
        ? entry.lastKnownText
        : yText.toString()
      : ""
    entry.lastKnownText = initialText
    lastSyncedTextRef.current = initialText
    setStatus("connecting")

    // Intercept server SyncStep1 before WebsocketProvider replies with SyncStep2:
    // if the server state vector regressed below clocks we previously synced with
    // the server, the room was reset/recreated externally — drop the stale pooled
    // Y.Doc and reconnect with a clean Y.Doc instead of merging duplicate text.
    const providerInternals = provider as unknown as ProviderWithInternals
    if (
      reused &&
      entry.lastSyncedStateVector &&
      entry.lastSyncedStateVector.size > 0 &&
      Array.isArray(providerInternals.messageHandlers) &&
      typeof providerInternals.messageHandlers[0] === "function"
    ) {
      const origSyncHandler = providerInternals.messageHandlers[0]
      providerInternals.messageHandlers[0] = (
        encoder,
        decoder,
        prov,
        emitSynced,
        messageType
      ) => {
        const savedPos = decoder.pos
        try {
          const syncType = decoding.readVarUint(decoder)
          if (
            syncType === 0 &&
            !currentSession.synced &&
            entry.lastSyncedStateVector &&
            entry.lastSyncedStateVector.size > 0
          ) {
            const serverSvBytes = decoding.readVarUint8Array(decoder)
            const serverSv = Y.decodeStateVector(serverSvBytes)
            if (
              isServerStateVectorRegressed(entry.lastSyncedStateVector, serverSv)
            ) {
              currentSession.evicted = true
              docPool.evict(docPath, docPath)
              setSessionEpoch((n) => n + 1)
              return
            }
          }
        } catch {
          // Fall through to standard y-websocket sync handler on malformed frames.
        }
        decoder.pos = savedPos
        origSyncHandler(encoder, decoder, prov, emitSynced, messageType)
      }
    }

    const currentUserName = userNameRef.current
    const color = pickPeerColor(currentUserName)
    lastLocalAwarenessRef.current = {
      docPath,
      name: currentUserName,
      color,
      activeBlockId: undefined,
    }
    provider.awareness.setLocalStateField("user", {
      name: currentUserName,
      color,
    })

    const refreshPeers = () => {
      awarenessStore.syncFromAwareness(provider.awareness)
    }

    const onStatus = (event: { status: string }) => {
      if (event.status === "connected") {
        setStatus(provider.synced ? "synced" : "connected")
      } else {
        setStatus("connecting")
      }
    }

    const onConnectionClose = (event: { code?: number; reason?: string } | null) => {
      if (event?.reason && /deleted|discarded/i.test(event.reason)) {
        currentSession.evicted = true
        docPool.evict(docPath, docPath)
      }
    }

    const onSync = (synced: boolean) => {
      if (!synced) return
      currentSession.synced = true
      setStatus("synced")
      let text = lastSyncedTextRef.current
      if (text.length !== yText.length) {
        text = yText.toString()
        lastSyncedTextRef.current = text
      }
      entry.lastKnownText = text
      entry.lastSyncedStateVector = Y.decodeStateVector(
        Y.encodeStateVector(yDoc)
      )
      if (text.length > 0) {
        onRemoteRef.current(text, docPath)
      }
    }

    const onTextChange = (event: Y.YTextEvent, transaction: Y.Transaction) => {
      if (transaction.origin === "local-ui") return
      const applied = applyYTextDelta(lastSyncedTextRef.current, event.delta)
      if (applied && applied.text.length === yText.length) {
        lastSyncedTextRef.current = applied.text
        entry.lastKnownText = applied.text
        if (currentSession.synced) {
          entry.lastSyncedStateVector = Y.decodeStateVector(
            Y.encodeStateVector(yDoc)
          )
        }
        if (applied.text.length > 0) {
          onRemoteRef.current(applied.text, docPath, applied.deltaRange)
        }
        return
      }
      const text = yText.toString()
      lastSyncedTextRef.current = text
      entry.lastKnownText = text
      if (currentSession.synced) {
        entry.lastSyncedStateVector = Y.decodeStateVector(
          Y.encodeStateVector(yDoc)
        )
      }
      if (text.length > 0) {
        onRemoteRef.current(text, docPath)
      }
    }

    provider.on("status", onStatus)
    provider.on("sync", onSync)
    provider.on("connection-close", onConnectionClose)
    provider.awareness.on("change", refreshPeers)
    yText.observe(onTextChange)
    refreshPeers()

    return () => {
      yText.unobserve(onTextChange)
      provider.awareness.off("change", refreshPeers)
      provider.off("connection-close", onConnectionClose)
      provider.off("sync", onSync)
      provider.off("status", onStatus)
      providerInternals.disconnect?.()
      provider.destroy()

      entry.lastKnownText = lastSyncedTextRef.current
      const shouldDestroy = currentSession.evicted || !docPool.has(docPath)
      if (shouldDestroy) {
        docPool.release(docPath, { destroy: true })
        try {
          yDoc.destroy()
        } catch {
          // Already destroyed by pool.
        }
      } else {
        docPool.release(docPath, { activeDocPath: null, destroy: false })
      }

      if (sessionRef.current === currentSession) {
        sessionRef.current = null
      }
      lastSyncedTextRef.current = ""
      lastLocalAwarenessRef.current = null
      awarenessStore.reset()
    }
  }, [awarenessStore, docPath, docPool, enabled, sessionEpoch])

  React.useEffect(() => {
    const active = sessionRef.current
    if (!active) return
    const color = pickPeerColor(userName)
    const prev = lastLocalAwarenessRef.current
    if (
      prev &&
      prev.docPath === active.docPath &&
      prev.name === userName &&
      prev.color === color
    ) {
      return
    }
    const activeBlockId = prev?.docPath === active.docPath ? prev.activeBlockId : undefined
    lastLocalAwarenessRef.current = {
      docPath: active.docPath,
      name: userName,
      color,
      activeBlockId,
    }
    active.provider.awareness.setLocalStateField("user", {
      name: userName,
      color,
      ...(activeBlockId !== undefined ? { activeBlockId } : {}),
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
        active.entry.lastKnownText = nextMarkdown
      }
      active.yDoc.transact(() => {
        if (patch.remove > 0) yText.delete(patch.index, patch.remove)
        if (patch.insert.length > 0) yText.insert(patch.index, patch.insert)
      }, origin)
      lastSyncedTextRef.current = nextMarkdown
      active.entry.lastKnownText = nextMarkdown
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
        active.entry.lastKnownText = nextText
      }
      active.yDoc.transact(() => {
        if (patch.remove > 0) yText.delete(patch.index, patch.remove)
        if (patch.insert.length > 0) yText.insert(patch.index, patch.insert)
      }, origin)
      lastSyncedTextRef.current = nextText
      active.entry.lastKnownText = nextText
    },
    [setRemoteMarkdown]
  )

  const setActiveBlockAwareness = React.useCallback(
    (blockId?: string) => {
      const active = sessionRef.current
      if (!active) return
      const nextBlockId = blockId || undefined
      const color = pickPeerColor(userName)
      const prev = lastLocalAwarenessRef.current
      if (
        prev &&
        prev.docPath === active.docPath &&
        prev.name === userName &&
        prev.color === color &&
        prev.activeBlockId === nextBlockId
      ) {
        return
      }
      lastLocalAwarenessRef.current = {
        docPath: active.docPath,
        name: userName,
        color,
        activeBlockId: nextBlockId,
      }
      active.provider.awareness.setLocalStateField("user", {
        name: userName,
        color,
        activeBlockId: nextBlockId,
      })
    },
    [userName]
  )

  const evictDoc = React.useCallback(
    (targetPath: string, opts?: { reconnect?: boolean }) => {
      const active = sessionRef.current
      if (active && active.docPath === targetPath) {
        active.evicted = true
        docPool.evict(targetPath, targetPath)
        if (opts?.reconnect) {
          setSessionEpoch((n) => n + 1)
        }
        return
      }
      docPool.evict(targetPath, active?.docPath ?? null)
    },
    [docPool]
  )

  const clearDocPool = React.useCallback(() => {
    const active = sessionRef.current
    if (active) {
      active.evicted = true
    }
    docPool.clear(active?.docPath ?? null)
  }, [docPool])

  return React.useMemo(
    () => ({
      yDoc: activeHandles?.yDoc ?? null,
      provider: activeHandles?.provider ?? null,
      status,
      awarenessStore,
      setRemoteMarkdown,
      applyTextPatch,
      setActiveBlockAwareness,
      evictDoc,
      clearDocPool,
    }),
    [
      activeHandles,
      applyTextPatch,
      awarenessStore,
      clearDocPool,
      evictDoc,
      setActiveBlockAwareness,
      setRemoteMarkdown,
      status,
    ]
  )
}
