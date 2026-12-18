import * as React from "react"

export interface FrameScheduler {
  schedule: (task: () => void) => void
  cancel: (task?: () => void) => void
  flush: () => void
  hasPending: () => boolean
}

/**
 * Coalesces multiple scroll invalidations within the same display frame into
 * at most one `requestAnimationFrame` callback. Can be shared across sibling
 * virtualized lists in the same scroll container so React batches range updates
 * for a frame into a single commit.
 */
export function createFrameScheduler(): FrameScheduler {
  let rafId: number | null = null
  const pendingTasks = new Set<() => void>()

  const runPendingTasks = () => {
    if (pendingTasks.size === 0) return
    const tasks = Array.from(pendingTasks)
    pendingTasks.clear()
    for (const task of tasks) {
      task()
    }
  }

  const cancelFrame = () => {
    if (rafId !== null) {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId)
      }
      rafId = null
    }
  }

  return {
    schedule(task) {
      pendingTasks.add(task)
      if (rafId !== null) return
      if (typeof requestAnimationFrame !== "function") {
        runPendingTasks()
        return
      }
      rafId = requestAnimationFrame(() => {
        rafId = null
        runPendingTasks()
      })
    },
    cancel(task) {
      if (task) {
        pendingTasks.delete(task)
        if (pendingTasks.size === 0) {
          cancelFrame()
        }
        return
      }
      pendingTasks.clear()
      cancelFrame()
    },
    flush() {
      cancelFrame()
      runPendingTasks()
    },
    hasPending() {
      return rafId !== null || pendingTasks.size > 0
    },
  }
}

export interface ScrollContainerSubscriber {
  onScroll: () => void
  onResize: () => void
}

export interface ScrollContainerController {
  readonly scheduler: FrameScheduler
  setScrollElement: (el: HTMLElement | null) => void
  setContentElement: (el: HTMLElement | null) => void
  subscribe: (subscriber: ScrollContainerSubscriber) => () => void
  cancel: () => void
}

/**
 * Owns a single passive `scroll` listener, a single `ResizeObserver`, and a
 * shared `FrameScheduler` for a scroll container with one or more virtualized
 * lists (e.g. orphan blocks + active-page blocks in `SplitScriptEditor`).
 */
export function createScrollContainerController(): ScrollContainerController {
  const scheduler = createFrameScheduler()
  const subscribers = new Set<ScrollContainerSubscriber>()
  let scrollEl: HTMLElement | null = null
  let contentEl: HTMLElement | null = null
  let attachedScrollEl: HTMLElement | null = null
  let resizeObserver: ResizeObserver | null = null

  const handleScroll = () => {
    for (const sub of subscribers) {
      sub.onScroll()
    }
  }

  const handleResize = () => {
    for (const sub of subscribers) {
      sub.onResize()
    }
  }

  const detach = () => {
    if (attachedScrollEl) {
      attachedScrollEl.removeEventListener("scroll", handleScroll)
      attachedScrollEl = null
    }
    if (resizeObserver) {
      resizeObserver.disconnect()
      resizeObserver = null
    }
    scheduler.cancel()
  }

  const attach = () => {
    if (!scrollEl || subscribers.size === 0) return
    if (attachedScrollEl === scrollEl) return
    detach()
    attachedScrollEl = scrollEl
    scrollEl.addEventListener("scroll", handleScroll, { passive: true })
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(handleResize)
      resizeObserver.observe(scrollEl)
      if (contentEl && contentEl !== scrollEl) {
        resizeObserver.observe(contentEl)
      }
    }
  }

  return {
    scheduler,
    setScrollElement(el) {
      if (scrollEl === el) return
      scrollEl = el
      if (!el) {
        detach()
        return
      }
      if (subscribers.size > 0) {
        attach()
        handleResize()
      }
    },
    setContentElement(el) {
      if (contentEl === el) return
      const prev = contentEl
      contentEl = el
      if (resizeObserver) {
        if (prev && prev !== scrollEl) {
          resizeObserver.unobserve(prev)
        }
        if (el && el !== scrollEl) {
          resizeObserver.observe(el)
        }
      }
    },
    subscribe(subscriber) {
      subscribers.add(subscriber)
      if (scrollEl && attachedScrollEl !== scrollEl) {
        attach()
      }
      return () => {
        subscribers.delete(subscriber)
        if (subscribers.size === 0) {
          detach()
        }
      }
    },
    cancel() {
      scheduler.cancel()
    },
  }
}

export interface UseVirtualizedScrollWindowOptions<TWindow> {
  initialWindow: TWindow | (() => TWindow)
  computeWindow: () => TWindow
  isEqual: (prev: TWindow, next: TWindow) => boolean
  resetKey?: string | number | null
  scheduler?: FrameScheduler
  onBeforeCommit?: () => void
}

export interface VirtualizedScrollWindowController<TWindow> {
  window: TWindow
  schedule: () => void
  flush: () => void
  cancel: () => void
}

/**
 * Frame-coalesced, range-gated virtual scroll window hook.
 *
 * - `schedule()` coalesces bursts of scroll events into at most one pending
 *   `requestAnimationFrame` callback per frame.
 * - React state only commits when `isEqual(prev, next)` is false, avoiding
 *   renders entirely on sub-item scroll offsets that do not change the window.
 * - `flush()` cancels any pending frame and commits synchronously for
 *   imperative jumps, resets, and layout changes.
 * - Automatically cancels pending animation frames on unmount and `resetKey`
 *   changes.
 */
export function useVirtualizedScrollWindow<TWindow>({
  initialWindow,
  computeWindow,
  isEqual,
  resetKey,
  scheduler,
  onBeforeCommit,
}: UseVirtualizedScrollWindowOptions<TWindow>): VirtualizedScrollWindowController<TWindow> {
  const [windowState, setWindowState] = React.useState<TWindow>(initialWindow)
  const windowRef = React.useRef<TWindow>(windowState)
  const computeRef = React.useRef(computeWindow)
  const isEqualRef = React.useRef(isEqual)
  const onBeforeCommitRef = React.useRef(onBeforeCommit)

  computeRef.current = computeWindow
  isEqualRef.current = isEqual
  onBeforeCommitRef.current = onBeforeCommit

  const ownSchedulerRef = React.useRef<FrameScheduler | null>(null)
  if (!scheduler && !ownSchedulerRef.current) {
    ownSchedulerRef.current = createFrameScheduler()
  }
  const activeScheduler = scheduler ?? ownSchedulerRef.current!
  const activeSchedulerRef = React.useRef(activeScheduler)
  activeSchedulerRef.current = activeScheduler

  React.useLayoutEffect(() => {
    windowRef.current = windowState
  }, [windowState])

  const commitIfChanged = React.useCallback(() => {
    onBeforeCommitRef.current?.()
    const next = computeRef.current()
    if (isEqualRef.current(windowRef.current, next)) {
      return
    }
    windowRef.current = next
    setWindowState(next)
  }, [])

  const schedule = React.useCallback(() => {
    activeSchedulerRef.current.schedule(commitIfChanged)
  }, [commitIfChanged])

  const cancel = React.useCallback(() => {
    activeSchedulerRef.current.cancel(commitIfChanged)
  }, [commitIfChanged])

  const flush = React.useCallback(() => {
    activeSchedulerRef.current.cancel(commitIfChanged)
    commitIfChanged()
  }, [commitIfChanged])

  React.useLayoutEffect(() => {
    return () => {
      cancel()
    }
  }, [resetKey, cancel])

  return React.useMemo(
    () => ({
      window: windowState,
      schedule,
      flush,
      cancel,
    }),
    [windowState, schedule, flush, cancel]
  )
}
