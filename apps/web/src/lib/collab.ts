import {
  computeSurrogateSafeDiff,
  type TextDeltaRange,
  type TextRangePatch,
} from "@havoc/shared/script-format"
import * as decoding from "lib0/decoding"
import * as React from "react"
import { WebsocketProvider } from "y-websocket"
import * as Y from "yjs"
import {
  createAwarenessPeerStore,
  useCollabPeerCount,
  useCollabPeerIdentities,
  useCollabPeers,
  type AwarenessPeerStore,
  type CollabPeer,
  type CollabPeerIdentity,
  type SyncStatus,
} from "./collabStore"

export {
  createAwarenessPeerStore,
  useCollabPeerCount,
  useCollabPeerIdentities,
  useCollabPeers,
  type AwarenessPeerStore,
  type CollabPeer,
  type CollabPeerIdentity,
  type SyncStatus,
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

export const DEFAULT_MAX_POOLED_YDOCS = 8
export const DEFAULT_MAX_POOLED_YDOC_BYTES = 8 * 1024 * 1024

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
  const entryTracking = new WeakMap<
    PooledYDocEntry,
    { trackedBytes: number; onUpdate: (update: Uint8Array) => void }
  >()
  let totalBytes = 0

  const detachTracking = (entry: PooledYDocEntry) => {
    const state = entryTracking.get(entry)
    if (!state) return
    entryTracking.delete(entry)
    try {
      entry.yDoc.off("update", state.onUpdate)
    } catch {
      // Ignore if yDoc was already destroyed externally.
    }
  }

  const destroyEntry = (entry: PooledYDocEntry) => {
    detachTracking(entry)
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
      const state = {
        trackedBytes: 0,
        onUpdate(update: Uint8Array) {
          state.trackedBytes += update.byteLength
        },
      }
      yDoc.on("update", state.onUpdate)
      entryTracking.set(entry, state)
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
      const nextBytes =
        entryTracking.get(entry)?.trackedBytes ?? entry.estimatedBytes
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
        detachTracking(entry)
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
  awarenessStore?: AwarenessPeerStore
  poolOptions?: YDocPoolOptions
  onRemoteMarkdown: (
    markdown: string,
    docPath: string,
    deltaRange?: TextDeltaRange
  ) => void
  onExternalEditPreserved?: (docPath: string) => void
  onCompactionReset?: (docPath: string, unsentLocalMarkdown: string | null) => void
}): CollabSession {
  const {
    enabled,
    docPath,
    userName,
    awarenessStore: providedAwarenessStore,
    poolOptions,
    onRemoteMarkdown,
    onExternalEditPreserved,
    onCompactionReset,
  } = options
  const onExternalEditPreservedRef = React.useRef(onExternalEditPreserved)
  onExternalEditPreservedRef.current = onExternalEditPreserved
  const onCompactionResetRef = React.useRef(onCompactionReset)
  onCompactionResetRef.current = onCompactionReset
  const [awarenessStore] = React.useState(
    () => providedAwarenessStore ?? createAwarenessPeerStore()
  )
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
    reconnectQueued: boolean
    hasUnsentLocalEdit: boolean
    hasEverSynced: boolean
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
      { connect: true, disableBc: true }
    )

    const currentSession = {
      docPath,
      yDoc,
      provider,
      entry,
      evicted: false,
      reconnectQueued: false,
      hasUnsentLocalEdit: false,
      hasEverSynced: false,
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
              const unsent = currentSession.hasUnsentLocalEdit
                ? yText.toString() || lastSyncedTextRef.current
                : null
              currentSession.hasUnsentLocalEdit = false
              currentSession.evicted = true
              docPool.evict(docPath, docPath)
              providerInternals.disconnect?.()
              lastSyncedTextRef.current = ""
              onCompactionResetRef.current?.(docPath, unsent)
              if (!currentSession.reconnectQueued) {
                currentSession.reconnectQueued = true
                setSessionEpoch((n) => n + 1)
              }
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

    if (Array.isArray(providerInternals.messageHandlers)) {
      providerInternals.messageHandlers[4] = (
        _encoder,
        decoder
      ) => {
        try {
          const preservedPath = decoding.readVarString(decoder)
          if (preservedPath) {
            onExternalEditPreservedRef.current?.(preservedPath)
          }
        } catch {
          // Ignore malformed custom control frames.
        }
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
        currentSession.synced = false
        setStatus("connecting")
      }
    }

    const onConnectionClose = (event: { code?: number; reason?: string } | null) => {
      const reason = event?.reason ?? ""
      if (reason && /deleted|discarded/i.test(reason)) {
        currentSession.evicted = true
        docPool.evict(docPath, docPath)
        providerInternals.disconnect?.()
        return
      }
      if (
        (event?.code === 1012 && /compacted/i.test(reason)) ||
        /document compacted/i.test(reason)
      ) {
        const unsent = currentSession.hasUnsentLocalEdit
          ? yText.toString() || lastSyncedTextRef.current
          : null
        currentSession.hasUnsentLocalEdit = false
        currentSession.evicted = true
        docPool.evict(docPath, docPath)
        providerInternals.disconnect?.()
        lastSyncedTextRef.current = ""
        onCompactionResetRef.current?.(docPath, unsent)
        if (!currentSession.reconnectQueued) {
          currentSession.reconnectQueued = true
          setSessionEpoch((n) => n + 1)
        }
      }
    }

    const onSync = (synced: boolean) => {
      currentSession.synced = synced
      if (!synced) {
        setStatus("connecting")
        return
      }
      currentSession.hasEverSynced = true
      currentSession.hasUnsentLocalEdit = false
      setStatus("synced")
      const prevText = lastSyncedTextRef.current
      const text = yText.toString()
      lastSyncedTextRef.current = text
      entry.lastKnownText = text
      entry.lastSyncedStateVector = Y.decodeStateVector(
        Y.encodeStateVector(yDoc)
      )
      if (text.length > 0 || (prevText.length > 0 && text.length === 0)) {
        onRemoteRef.current(text, docPath)
      }
    }

    const onTextChange = (event: Y.YTextEvent, transaction: Y.Transaction) => {
      if (transaction.origin === "local-ui") return
      const clearedSyncedText =
        (currentSession.synced || currentSession.hasEverSynced) &&
        lastSyncedTextRef.current.length > 0 &&
        yText.length === 0
      const applied = applyYTextDelta(lastSyncedTextRef.current, event.delta)
      if (applied && applied.text.length === yText.length) {
        lastSyncedTextRef.current = applied.text
        entry.lastKnownText = applied.text
        if (currentSession.synced) {
          entry.lastSyncedStateVector = Y.decodeStateVector(
            Y.encodeStateVector(yDoc)
          )
        }
        if (applied.text.length > 0 || clearedSyncedText) {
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
      if (text.length > 0 || clearedSyncedText) {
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
      if (currentSession.evicted && currentSession.hasUnsentLocalEdit) {
        const unsent = yText.toString() || lastSyncedTextRef.current
        currentSession.hasUnsentLocalEdit = false
        onCompactionResetRef.current?.(docPath, unsent)
      }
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
      if (
        origin === "local-ui" &&
        (!active.synced || !active.provider.wsconnected || active.evicted)
      ) {
        active.hasUnsentLocalEdit = true
      }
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
        if (!active.synced || !active.provider.wsconnected || active.evicted) {
          active.hasUnsentLocalEdit = true
        }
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
      if (
        origin === "local-ui" &&
        (!active.synced || !active.provider.wsconnected || active.evicted)
      ) {
        active.hasUnsentLocalEdit = true
      }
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
        ;(active.provider as unknown as ProviderWithInternals).disconnect?.()
        if (opts?.reconnect && !active.reconnectQueued) {
          active.reconnectQueued = true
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
