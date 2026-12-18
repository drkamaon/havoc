import * as React from "react"

export interface ActiveBlockStore {
  getSnapshot: () => string | null
  subscribe: (listener: () => void) => () => void
  setActiveBlockId: (next: string | null) => void
}

/**
 * Tiny zero-dependency external store for the focused script block ID.
 * Lets leaf indicators subscribe via `useSyncExternalStore` without forcing
 * parent inspector panels (TypeR, Validator, Legacy Importer) to re-render
 * on every block focus change.
 */
export function createActiveBlockStore(
  initial: string | null = null
): ActiveBlockStore {
  let current: string | null = initial
  const listeners = new Set<() => void>()

  return {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setActiveBlockId: (next) => {
      if (Object.is(current, next)) return
      current = next
      for (const listener of listeners) {
        listener()
      }
    },
  }
}

const NOOP_SUBSCRIBE = () => () => {}

/**
 * Subscribes to `store` when provided, or falls back to a static prop value
 * for callers/tests that pass `activeBlockId` directly.
 */
export function useActiveBlockId(
  store?: ActiveBlockStore | null,
  fallback?: string | null
): string | null {
  return React.useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    () => (store ? store.getSnapshot() : (fallback ?? null)),
    () => (store ? store.getSnapshot() : (fallback ?? null))
  )
}

export function useHasActiveBlock(
  store?: ActiveBlockStore | null,
  fallback?: boolean
): boolean {
  return React.useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    () => (store ? store.getSnapshot() !== null : Boolean(fallback)),
    () => (store ? store.getSnapshot() !== null : Boolean(fallback))
  )
}

export function useIsBlockActive(
  store: ActiveBlockStore | null | undefined,
  blockId: string | null | undefined,
  fallback?: boolean
): boolean {
  const subscribe = store && blockId ? store.subscribe : NOOP_SUBSCRIBE
  const getSnapshot = () =>
    store ? Boolean(blockId) && store.getSnapshot() === blockId : Boolean(fallback)
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
