import * as React from "react"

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

export interface AwarenessLike {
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

const EMPTY_PEERS: readonly CollabPeer[] = Object.freeze([])
const EMPTY_IDENTITIES: readonly CollabPeerIdentity[] = Object.freeze([])
const NOOP_UNSUBSCRIBE = () => {}
const NOOP_SUBSCRIBE = () => NOOP_UNSUBSCRIBE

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
