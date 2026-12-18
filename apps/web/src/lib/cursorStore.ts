import * as React from "react"

export interface CursorPosition {
  readonly line: number
  readonly col: number
}

export interface CursorStore {
  getSnapshot: () => CursorPosition
  subscribe: (listener: () => void) => () => void
  set: (line: number, col: number) => void
}

const DEFAULT_CURSOR: CursorPosition = Object.freeze({ line: 1, col: 1 })
const NOOP_UNSUBSCRIBE = () => {}
const NOOP_SUBSCRIBE = () => NOOP_UNSUBSCRIBE

export function createCursorStore(
  initial: CursorPosition = DEFAULT_CURSOR
): CursorStore {
  let current: CursorPosition =
    initial.line === DEFAULT_CURSOR.line && initial.col === DEFAULT_CURSOR.col
      ? DEFAULT_CURSOR
      : { line: initial.line, col: initial.col }
  const listeners = new Set<() => void>()

  return {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set: (line, col) => {
      if (current.line === line && current.col === col) return
      current = { line, col }
      for (const listener of listeners) {
        listener()
      }
    },
  }
}

export function useCursorPosition(
  store?: CursorStore | null,
  fallbackLine?: number,
  fallbackCol?: number
): CursorPosition {
  const line = fallbackLine ?? 1
  const col = fallbackCol ?? 1
  const fallback = React.useMemo<CursorPosition>(
    () =>
      line === DEFAULT_CURSOR.line && col === DEFAULT_CURSOR.col
        ? DEFAULT_CURSOR
        : { line, col },
    [line, col]
  )
  const subscribe = store ? store.subscribe : NOOP_SUBSCRIBE
  const getSnapshot = store ? store.getSnapshot : () => fallback
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
