import * as React from "react"
import { useScaledRowHeight } from "./scaledRowHeight"
import {
  createFrameScheduler,
  createScrollContainerController,
  useVirtualizedScrollWindow,
  type FrameScheduler,
  type ScrollContainerController,
} from "./useVirtualizedScrollWindow"

export const DEFAULT_VIRTUAL_OVERSCAN = 6
export const DEFAULT_VIRTUAL_VIEWPORT_HEIGHT = 420

export interface VirtualItemAriaProps {
  "aria-setsize": number
  "aria-posinset": number
}

export function getVirtualItemAriaProps(
  index: number,
  count: number
): VirtualItemAriaProps {
  return {
    "aria-setsize": count,
    "aria-posinset": index + 1,
  }
}

export interface VirtualTreeItemAriaOptions {
  level: number
  setSize: number
  posInSet: number
  isExpanded?: boolean
}

export interface VirtualTreeItemAriaProps {
  role: "treeitem"
  "aria-level": number
  "aria-setsize": number
  "aria-posinset": number
  "aria-expanded"?: boolean
}

export function getVirtualTreeItemAriaProps({
  level,
  setSize,
  posInSet,
  isExpanded,
}: VirtualTreeItemAriaOptions): VirtualTreeItemAriaProps {
  return {
    role: "treeitem",
    "aria-level": level,
    "aria-setsize": setSize,
    "aria-posinset": posInSet,
    ...(isExpanded !== undefined ? { "aria-expanded": isExpanded } : {}),
  }
}

export interface VirtualRovingStore {
  getActiveIndex: () => number | null
  subscribe: (listener: () => void) => () => void
  setActiveIndex: (next: number | null) => void
}

interface InternalVirtualRovingStore extends VirtualRovingStore {
  setActiveIndexSilent: (next: number | null) => void
  hasListeners: () => boolean
}

function createVirtualRovingStore(
  initial: number | null = null
): InternalVirtualRovingStore {
  let current: number | null = initial
  const listeners = new Set<() => void>()

  return {
    getActiveIndex: () => current,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setActiveIndex: (next) => {
      if (Object.is(current, next)) return
      current = next
      for (const listener of listeners) {
        listener()
      }
    },
    setActiveIndexSilent: (next) => {
      current = next
    },
    hasListeners: () => listeners.size > 0,
  }
}

const NOOP_ROVING_SUBSCRIBE = () => () => {}

/**
 * Leaf subscription for roving `tabIndex` inside a virtualized list.
 * Only the previously active row and the newly active row re-render when
 * focus moves between already-mounted items; the list container does not.
 */
export function useVirtualItemTabIndex(
  store: VirtualRovingStore | null | undefined,
  index: number,
  fallback: 0 | -1 = 0
): 0 | -1 {
  const subscribe = store ? store.subscribe : NOOP_ROVING_SUBSCRIBE
  const getSnapshot = (): 0 | -1 => {
    if (!store) return fallback
    return store.getActiveIndex() === index ? 0 : -1
  }
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export interface VirtualFocusContainerProps {
  onFocusCapture: React.FocusEventHandler<HTMLElement>
  onBlurCapture: React.FocusEventHandler<HTMLElement>
  onKeyDown: React.KeyboardEventHandler<HTMLElement>
}

export interface UseVirtualWindowOptions {
  count: number
  rowHeight?: number
  rowHeightRem?: number
  fallbackRowHeight?: number
  gap?: number
  estimateRowHeight?: number | ((index: number) => number)
  estimateRowHeightRem?: number
  overscan?: number
  fallbackViewportHeight?: number
  resetKey?: string | number | null
  isItemFocusable?: (index: number) => boolean
  enableFocusNavigation?: boolean
}

export interface VirtualWindowRange {
  startIndex: number
  endIndex: number
}

export interface VirtualWindowResult {
  scrollRef: React.RefCallback<HTMLElement>
  scrollElementRef: React.RefObject<HTMLElement | null>
  startIndex: number
  endIndex: number
  mountedIndices: number[]
  pinnedIndex: number | null
  totalHeight: number
  offsetY: number
  rowHeight: number
  rovingStore: VirtualRovingStore
  containerProps: VirtualFocusContainerProps
  focusIndex: (index: number) => void
  measureElement: (index: number, el: HTMLElement | null) => void
  getMeasureRef: (index: number) => React.RefCallback<HTMLElement>
  scrollToIndex: (
    index: number,
    align?: "start" | "center" | "end" | "nearest"
  ) => void
  getItemOffset: (index: number) => number
  getItemSize: (index: number) => number
}

const DEFAULT_IS_ITEM_FOCUSABLE = () => true

function isValidFocusableIndex(
  index: number,
  count: number,
  isItemFocusable: (index: number) => boolean
): boolean {
  return index >= 0 && index < count && isItemFocusable(index)
}

function findFirstFocusableIndex(
  count: number,
  isItemFocusable: (index: number) => boolean,
  startFrom = 0
): number | null {
  for (let i = Math.max(0, startFrom); i < count; i++) {
    if (isItemFocusable(i)) return i
  }
  return null
}

function findLastFocusableIndex(
  count: number,
  isItemFocusable: (index: number) => boolean,
  startFrom = count - 1
): number | null {
  for (let i = Math.min(count - 1, startFrom); i >= 0; i--) {
    if (isItemFocusable(i)) return i
  }
  return null
}

function findNearestFocusableIndex(
  preferred: number,
  count: number,
  isItemFocusable: (index: number) => boolean
): number | null {
  if (count <= 0) return null
  const clamped = Math.max(0, Math.min(preferred, count - 1))
  if (isItemFocusable(clamped)) return clamped
  for (let delta = 1; delta < count; delta++) {
    if (clamped + delta < count && isItemFocusable(clamped + delta)) {
      return clamped + delta
    }
    if (clamped - delta >= 0 && isItemFocusable(clamped - delta)) {
      return clamped - delta
    }
  }
  return null
}

const FOCUSABLE_SELECTOR =
  'button, [href], input, select, textarea, [tabindex]'

function resolveFocusableTarget(
  container: HTMLElement,
  index: number
): HTMLElement | null {
  const match = container.querySelector<HTMLElement>(
    `[data-virtual-index="${index}"]`
  )
  if (!match) return null
  if (match.matches(FOCUSABLE_SELECTOR)) {
    return match
  }
  return match.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? match
}

function readVirtualIndexFromTarget(
  target: EventTarget | null,
  container: HTMLElement,
  count: number
): number | null {
  if (!(target instanceof HTMLElement)) return null
  const itemEl = target.closest<HTMLElement>("[data-virtual-index]")
  if (!itemEl || !container.contains(itemEl)) return null
  const raw = itemEl.getAttribute("data-virtual-index")
  if (raw === null) return null
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isInteger(parsed) || parsed < 0 || parsed >= count) return null
  return parsed
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  )
}

function isRangeEqual(a: VirtualWindowRange, b: VirtualWindowRange): boolean {
  return a.startIndex === b.startIndex && a.endIndex === b.endIndex
}

function findIndexAtOffset(
  offsets: Float64Array,
  count: number,
  targetOffset: number
): number {
  if (count <= 0 || targetOffset <= 0) return 0
  let lo = 0
  let hi = count - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    if (offsets[mid] <= targetOffset) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  return lo
}

export function useVirtualWindow({
  count,
  rowHeight,
  rowHeightRem,
  fallbackRowHeight,
  gap = 0,
  estimateRowHeight,
  estimateRowHeightRem,
  overscan = DEFAULT_VIRTUAL_OVERSCAN,
  fallbackViewportHeight = DEFAULT_VIRTUAL_VIEWPORT_HEIGHT,
  resetKey = null,
  isItemFocusable,
  enableFocusNavigation = false,
}: UseVirtualWindowOptions): VirtualWindowResult {
  const isVariable =
    estimateRowHeight !== undefined || estimateRowHeightRem !== undefined

  const scaledHeight = useScaledRowHeight(
    rowHeightRem ?? estimateRowHeightRem ?? 1.5,
    fallbackRowHeight ??
      rowHeight ??
      (typeof estimateRowHeight === "number" ? estimateRowHeight : 24)
  )

  const resolvedRowHeight = isVariable
    ? estimateRowHeightRem !== undefined
      ? scaledHeight
      : typeof estimateRowHeight === "number"
        ? estimateRowHeight
        : fallbackRowHeight ?? 32
    : rowHeightRem !== undefined
      ? scaledHeight
      : rowHeight ?? fallbackRowHeight ?? 24

  const estimateFnRef = React.useRef(estimateRowHeight)
  estimateFnRef.current = estimateRowHeight

  const enableFocusNavigationRef = React.useRef(enableFocusNavigation)
  enableFocusNavigationRef.current = enableFocusNavigation

  const isItemFocusableRef = React.useRef(isItemFocusable)
  isItemFocusableRef.current = isItemFocusable

  const rovingStoreRef = React.useRef<InternalVirtualRovingStore | null>(null)
  if (!rovingStoreRef.current) {
    const initialActive =
      enableFocusNavigation && count > 0
        ? findFirstFocusableIndex(
            count,
            isItemFocusable ?? DEFAULT_IS_ITEM_FOCUSABLE,
            0
          )
        : null
    rovingStoreRef.current = createVirtualRovingStore(initialActive)
  }

  const focusedIndexRef = React.useRef<number | null>(null)
  const pendingFocusIndexRef = React.useRef<number | null>(null)
  const renderedPinnedIndicesRef = React.useRef<number[]>([])
  const [pinRevision, setPinRevision] = React.useState(0)

  const measuredHeightsRef = React.useRef<Map<number, number>>(new Map())
  const observedElementsRef = React.useRef<Map<number, HTMLElement>>(new Map())
  const elementToIndexRef = React.useRef<WeakMap<HTMLElement, number>>(
    new WeakMap()
  )
  const itemResizeObserverRef = React.useRef<ResizeObserver | null>(null)
  const measureSchedulerRef = React.useRef<FrameScheduler | null>(null)
  const pendingFallbackElementsRef = React.useRef<Map<number, HTMLElement>>(
    new Map()
  )
  const fallbackRafIdRef = React.useRef<number | null>(null)
  const [measureVersion, setMeasureVersion] = React.useState(0)

  const prevResetKeyRef = React.useRef(resetKey)
  if (prevResetKeyRef.current !== resetKey) {
    prevResetKeyRef.current = resetKey
    measuredHeightsRef.current.clear()
    if (enableFocusNavigation) {
      focusedIndexRef.current = null
      pendingFocusIndexRef.current = null
    }
  }

  // If no leaf rows are currently subscribed (e.g. transitioning from empty to populated),
  // prime the initial active index synchronously so the first render mounts tabIndex={0} directly.
  if (enableFocusNavigation && !rovingStoreRef.current.hasListeners()) {
    const isFocusable = isItemFocusable ?? DEFAULT_IS_ITEM_FOCUSABLE
    if (count <= 0) {
      rovingStoreRef.current.setActiveIndexSilent(null)
    } else {
      const currentActive = rovingStoreRef.current.getActiveIndex()
      if (
        currentActive === null ||
        !isValidFocusableIndex(currentActive, count, isFocusable)
      ) {
        rovingStoreRef.current.setActiveIndexSilent(
          findFirstFocusableIndex(count, isFocusable, 0)
        )
      }
    }
  }

  const getEstimatedItemSize = React.useCallback(
    (index: number): number => {
      const est = estimateFnRef.current
      if (typeof est === "function") {
        const val = est(index)
        if (Number.isFinite(val) && val > 0) return val
      }
      return resolvedRowHeight
    },
    [resolvedRowHeight]
  )

  const variableLayout = React.useMemo(() => {
    if (!isVariable) return null
    const offsets = new Float64Array(count + 1)
    const sizes = new Float64Array(count)
    const measured = measuredHeightsRef.current
    let running = 0
    for (let i = 0; i < count; i++) {
      offsets[i] = running
      const size = measured.get(i) ?? getEstimatedItemSize(i)
      sizes[i] = size
      running += size + (i < count - 1 ? gap : 0)
    }
    offsets[count] = running
    return { offsets, sizes, totalHeight: running }
  }, [isVariable, count, gap, getEstimatedItemSize, measureVersion, resetKey])

  const fixedStride = resolvedRowHeight + gap
  const totalHeight = variableLayout
    ? variableLayout.totalHeight
    : count === 0
      ? 0
      : count * resolvedRowHeight + Math.max(0, count - 1) * gap

  const scrollElementRef = React.useRef<HTMLElement | null>(null)
  const viewportHeightRef = React.useRef<number>(fallbackViewportHeight)
  const controllerRef = React.useRef<ScrollContainerController | null>(null)
  if (!controllerRef.current) {
    controllerRef.current = createScrollContainerController()
  }

  const layoutRef = React.useRef({
    count,
    overscan,
    fixedStride,
    resolvedRowHeight,
    fallbackViewportHeight,
    variableLayout,
  })
  layoutRef.current = {
    count,
    overscan,
    fixedStride,
    resolvedRowHeight,
    fallbackViewportHeight,
    variableLayout,
  }

  const computeWindow = React.useCallback((): VirtualWindowRange => {
    const {
      count: itemCount,
      overscan: pad,
      fixedStride: stride,
      fallbackViewportHeight: fallbackHeight,
      variableLayout: layout,
    } = layoutRef.current
    if (itemCount <= 0) {
      return { startIndex: 0, endIndex: 0 }
    }
    const el = scrollElementRef.current
    const scrollTop = Math.max(0, el?.scrollTop ?? 0)
    const measuredClientHeight = el?.clientHeight ?? 0
    const viewportHeight =
      measuredClientHeight > 0
        ? measuredClientHeight
        : viewportHeightRef.current > 0
          ? viewportHeightRef.current
          : fallbackHeight

    if (layout) {
      const firstVisible = findIndexAtOffset(
        layout.offsets,
        itemCount,
        scrollTop
      )
      const lastVisible = findIndexAtOffset(
        layout.offsets,
        itemCount,
        scrollTop + viewportHeight
      )
      const startIndex = Math.max(0, firstVisible - pad)
      const endIndex = Math.min(itemCount, lastVisible + 1 + pad)
      return { startIndex, endIndex }
    }

    const maxStart = Math.max(0, itemCount - 1)
    const startIndex = Math.min(
      maxStart,
      Math.max(0, Math.floor(scrollTop / stride) - pad)
    )
    const visibleCount = Math.ceil(viewportHeight / stride) + pad * 2
    const endIndex = Math.min(itemCount, startIndex + visibleCount)
    return { startIndex, endIndex }
  }, [])

  const scrollWindow = useVirtualizedScrollWindow<VirtualWindowRange>({
    initialWindow: computeWindow,
    computeWindow,
    isEqual: isRangeEqual,
    resetKey,
    scheduler: controllerRef.current.scheduler,
  })

  const scrollWindowRef = React.useRef(scrollWindow)
  scrollWindowRef.current = scrollWindow

  const scrollRef = React.useCallback((el: HTMLElement | null) => {
    scrollElementRef.current = el
    if (el && el.clientHeight > 0) {
      viewportHeightRef.current = el.clientHeight
    }
    controllerRef.current?.setScrollElement(el)
    if (el) {
      scrollWindowRef.current.flush()
    }
  }, [])

  React.useLayoutEffect(() => {
    const controller = controllerRef.current!
    const unsubscribe = controller.subscribe({
      onScroll: () => {
        scrollWindowRef.current.schedule()
      },
      onResize: () => {
        const height = scrollElementRef.current?.clientHeight ?? 0
        if (height > 0) {
          viewportHeightRef.current = height
        }
        scrollWindowRef.current.schedule()
      },
    })
    return () => {
      unsubscribe()
      controller.cancel()
    }
  }, [])

  React.useLayoutEffect(() => {
    scrollWindowRef.current.flush()
  }, [count, fixedStride, overscan, fallbackViewportHeight, variableLayout])

  const commitMeasureVersion = React.useCallback(() => {
    setMeasureVersion((v) => v + 1)
  }, [])

  const scheduleMeasureCommit = React.useCallback(() => {
    if (!measureSchedulerRef.current) {
      measureSchedulerRef.current = createFrameScheduler()
    }
    measureSchedulerRef.current.schedule(commitMeasureVersion)
  }, [commitMeasureVersion])

  const recordMeasuredHeightSilent = React.useCallback(
    (index: number, rawHeight: number): boolean => {
      // Ignore 0px reads in jsdom or hidden containers so estimates stay intact.
      if (!Number.isFinite(rawHeight) || rawHeight <= 0) return false
      const prev = measuredHeightsRef.current.get(index)
      if (prev !== undefined && Math.abs(prev - rawHeight) < 0.5) return false
      measuredHeightsRef.current.set(index, rawHeight)
      return true
    },
    []
  )

  const recordMeasuredHeight = React.useCallback(
    (index: number, rawHeight: number) => {
      if (recordMeasuredHeightSilent(index, rawHeight)) {
        scheduleMeasureCommit()
      }
    },
    [recordMeasuredHeightSilent, scheduleMeasureCommit]
  )

  const cancelFallbackMeasurements = React.useCallback(() => {
    pendingFallbackElementsRef.current.clear()
    if (fallbackRafIdRef.current !== null) {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(fallbackRafIdRef.current)
      }
      fallbackRafIdRef.current = null
    }
  }, [])

  const scheduleFallbackMeasure = React.useCallback(
    (index: number, el: HTMLElement) => {
      pendingFallbackElementsRef.current.set(index, el)
      if (fallbackRafIdRef.current !== null) return
      if (typeof requestAnimationFrame !== "function") return
      fallbackRafIdRef.current = requestAnimationFrame(() => {
        fallbackRafIdRef.current = null
        const pending = Array.from(pendingFallbackElementsRef.current.entries())
        pendingFallbackElementsRef.current.clear()
        let changed = false
        for (const [idx, target] of pending) {
          if (observedElementsRef.current.get(idx) !== target) continue
          const measured =
            target.getBoundingClientRect().height || target.offsetHeight
          if (recordMeasuredHeightSilent(idx, measured)) {
            changed = true
          }
        }
        if (changed) {
          commitMeasureVersion()
        }
      })
    },
    [recordMeasuredHeightSilent, commitMeasureVersion]
  )

  const ensureItemResizeObserver = React.useCallback((): ResizeObserver | null => {
    if (typeof ResizeObserver === "undefined") return null
    if (!itemResizeObserverRef.current) {
      itemResizeObserverRef.current = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const target = entry.target as HTMLElement
          const index = elementToIndexRef.current.get(target)
          if (index === undefined) continue
          const borderHeight =
            entry.borderBoxSize?.[0]?.blockSize ??
            entry.contentRect?.height ??
            target.getBoundingClientRect().height
          recordMeasuredHeight(index, borderHeight)
        }
      })
    }
    return itemResizeObserverRef.current
  }, [recordMeasuredHeight])

  const measureElement = React.useCallback(
    (index: number, el: HTMLElement | null) => {
      if (!isVariable) return
      const prevEl = observedElementsRef.current.get(index)
      if (prevEl === el) return
      if (!prevEl && !el) return
      const observer = ensureItemResizeObserver()
      if (prevEl) {
        observer?.unobserve(prevEl)
        observedElementsRef.current.delete(index)
        elementToIndexRef.current.delete(prevEl)
      }
      if (pendingFallbackElementsRef.current.delete(index)) {
        if (
          pendingFallbackElementsRef.current.size === 0 &&
          fallbackRafIdRef.current !== null
        ) {
          if (typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(fallbackRafIdRef.current)
          }
          fallbackRafIdRef.current = null
        }
      }
      if (!el) return
      observedElementsRef.current.set(index, el)
      elementToIndexRef.current.set(el, index)
      if (observer) {
        observer.observe(el)
        return
      }
      scheduleFallbackMeasure(index, el)
    },
    [isVariable, ensureItemResizeObserver, scheduleFallbackMeasure]
  )

  const getMeasureRef = React.useMemo(() => {
    const cache = new Map<number, React.RefCallback<HTMLElement>>()
    return (index: number): React.RefCallback<HTMLElement> => {
      let refCallback = cache.get(index)
      if (!refCallback) {
        refCallback = (el: HTMLElement | null) => {
          measureElement(index, el)
        }
        cache.set(index, refCallback)
      }
      return refCallback
    }
  }, [measureElement, resetKey])

  React.useLayoutEffect(() => {
    return () => {
      cancelFallbackMeasurements()
      measureSchedulerRef.current?.cancel()
    }
  }, [resetKey, cancelFallbackMeasurements])

  React.useEffect(() => {
    return () => {
      itemResizeObserverRef.current?.disconnect()
      itemResizeObserverRef.current = null
      observedElementsRef.current.clear()
      cancelFallbackMeasurements()
      measureSchedulerRef.current?.cancel()
      controllerRef.current?.setScrollElement(null)
      controllerRef.current?.cancel()
    }
  }, [cancelFallbackMeasurements])

  const getItemOffset = React.useCallback(
    (index: number): number => {
      if (count <= 0) return 0
      const clamped = Math.max(0, Math.min(index, count - 1))
      if (variableLayout) {
        return variableLayout.offsets[clamped] ?? 0
      }
      return clamped * fixedStride
    },
    [count, variableLayout, fixedStride]
  )

  const getItemSize = React.useCallback(
    (index: number): number => {
      if (count <= 0) return 0
      const clamped = Math.max(0, Math.min(index, count - 1))
      if (variableLayout) {
        return variableLayout.sizes[clamped] ?? resolvedRowHeight
      }
      return resolvedRowHeight
    },
    [count, variableLayout, resolvedRowHeight]
  )

  const scrollToIndex = React.useCallback(
    (
      index: number,
      align: "start" | "center" | "end" | "nearest" = "nearest"
    ) => {
      const el = scrollElementRef.current
      if (!el || count <= 0) return
      const clamped = Math.max(0, Math.min(index, count - 1))
      const itemTop = getItemOffset(clamped)
      const itemSize = getItemSize(clamped)
      const viewportHeight =
        el.clientHeight > 0
          ? el.clientHeight
          : viewportHeightRef.current > 0
            ? viewportHeightRef.current
            : fallbackViewportHeight
      const currentTop = el.scrollTop
      let nextTop = currentTop
      if (align === "start") {
        nextTop = itemTop
      } else if (align === "center") {
        nextTop = itemTop - (viewportHeight - itemSize) / 2
      } else if (align === "end") {
        nextTop = itemTop + itemSize - viewportHeight
      } else {
        if (itemTop < currentTop) {
          nextTop = itemTop
        } else if (itemTop + itemSize > currentTop + viewportHeight) {
          nextTop = itemTop + itemSize - viewportHeight
        }
      }
      const maxTop = Math.max(0, totalHeight - viewportHeight)
      el.scrollTop = Math.max(0, Math.min(nextTop, maxTop))
      scrollWindowRef.current.flush()
    },
    [count, getItemOffset, getItemSize, fallbackViewportHeight, totalHeight]
  )

  const clampedStart =
    count <= 0 ? 0 : Math.min(scrollWindow.window.startIndex, count - 1)
  const clampedEnd =
    count <= 0 ? 0 : Math.min(count, Math.max(clampedStart, scrollWindow.window.endIndex))
  const offsetY = clampedStart > 0 ? getItemOffset(clampedStart) : 0

  const lastNormalizedResetKeyRef = React.useRef(resetKey)
  const isResetting = lastNormalizedResetKeyRef.current !== resetKey

  const pinnedBefore: number[] = []
  const pinnedAfter: number[] = []
  let pinnedIndex: number | null = null

  if (enableFocusNavigation && count > 0) {
    const addPinned = (idx: number | null) => {
      if (idx === null || idx < 0 || idx >= count) return
      if (idx >= clampedStart && idx < clampedEnd) return
      if (pinnedIndex === null) {
        pinnedIndex = idx
      }
      if (idx < clampedStart) {
        if (!pinnedBefore.includes(idx)) pinnedBefore.push(idx)
      } else if (!pinnedAfter.includes(idx)) {
        pinnedAfter.push(idx)
      }
    }
    const containerEl = scrollElementRef.current
    const domActiveIndex =
      !isResetting && containerEl && typeof document !== "undefined"
        ? readVirtualIndexFromTarget(document.activeElement, containerEl, count)
        : null
    addPinned(focusedIndexRef.current)
    addPinned(pendingFocusIndexRef.current)
    addPinned(domActiveIndex)
    if (pinnedBefore.length > 1) pinnedBefore.sort((a, b) => a - b)
    if (pinnedAfter.length > 1) pinnedAfter.sort((a, b) => a - b)
  }

  const pinnedKey =
    pinnedBefore.length === 0 && pinnedAfter.length === 0
      ? ""
      : `${pinnedBefore.join(",")}|${pinnedAfter.join(",")}`

  const mountedIndices = React.useMemo(() => {
    const result: number[] = []
    for (let i = 0; i < pinnedBefore.length; i++) {
      result.push(pinnedBefore[i])
    }
    for (let i = clampedStart; i < clampedEnd; i++) {
      result.push(i)
    }
    for (let i = 0; i < pinnedAfter.length; i++) {
      result.push(pinnedAfter[i])
    }
    return result
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clampedStart, clampedEnd, pinnedKey])

  React.useLayoutEffect(() => {
    renderedPinnedIndicesRef.current =
      pinnedBefore.length === 0 && pinnedAfter.length === 0
        ? []
        : [...pinnedBefore, ...pinnedAfter]
  })

  const hasPinned = pinnedIndex !== null
  React.useEffect(() => {
    if (!enableFocusNavigation || !hasPinned) return
    if (typeof document === "undefined") return
    const reconcileExternalFocus = () => {
      if (pendingFocusIndexRef.current !== null) return
      const container = scrollElementRef.current
      if (!container) return
      const { count: itemCount } = layoutRef.current
      const currentDomActive = readVirtualIndexFromTarget(
        document.activeElement,
        container,
        itemCount
      )
      if (currentDomActive !== null) return
      focusedIndexRef.current = null
      if (renderedPinnedIndicesRef.current.length > 0) {
        setPinRevision((v) => v + 1)
      }
    }
    document.addEventListener("focusin", reconcileExternalFocus, true)
    if (typeof window !== "undefined") {
      window.addEventListener("focus", reconcileExternalFocus)
    }
    return () => {
      document.removeEventListener("focusin", reconcileExternalFocus, true)
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", reconcileExternalFocus)
      }
    }
  }, [enableFocusNavigation, hasPinned])

  React.useLayoutEffect(() => {
    if (!enableFocusNavigation) return
    const isFocusable = isItemFocusableRef.current ?? DEFAULT_IS_ITEM_FOCUSABLE
    const store = rovingStoreRef.current!
    const didReset = lastNormalizedResetKeyRef.current !== resetKey
    lastNormalizedResetKeyRef.current = resetKey

    if (count <= 0) {
      focusedIndexRef.current = null
      pendingFocusIndexRef.current = null
      store.setActiveIndex(null)
      return
    }

    if (didReset) {
      focusedIndexRef.current = null
      pendingFocusIndexRef.current = null
      store.setActiveIndex(findFirstFocusableIndex(count, isFocusable, 0))
      return
    }

    if (
      focusedIndexRef.current !== null &&
      !isValidFocusableIndex(focusedIndexRef.current, count, isFocusable)
    ) {
      focusedIndexRef.current = null
    }

    if (
      pendingFocusIndexRef.current !== null &&
      !isValidFocusableIndex(pendingFocusIndexRef.current, count, isFocusable)
    ) {
      pendingFocusIndexRef.current = findNearestFocusableIndex(
        pendingFocusIndexRef.current,
        count,
        isFocusable
      )
    }

    const containerEl = scrollElementRef.current
    const domActiveIndex =
      containerEl && typeof document !== "undefined"
        ? readVirtualIndexFromTarget(document.activeElement, containerEl, count)
        : null

    let resolvedActive = store.getActiveIndex()
    if (
      resolvedActive === null ||
      !isValidFocusableIndex(resolvedActive, count, isFocusable)
    ) {
      resolvedActive =
        resolvedActive === null
          ? findFirstFocusableIndex(clampedEnd, isFocusable, clampedStart) ??
            findFirstFocusableIndex(count, isFocusable, 0)
          : findNearestFocusableIndex(resolvedActive, count, isFocusable)
    }

    // Keep the single roving Tab stop on a mounted focusable row whenever the
    // list is unfocused and scrolled past (or shrunk away from) the activeIndex.
    // If document.activeElement is still on a pinned virtualized row (e.g.
    // unfocused-window scroll or programmatic focus without focusin), preserve
    // or align the Tab stop on that DOM-active row instead of moving it away.
    if (
      resolvedActive !== null &&
      focusedIndexRef.current === null &&
      pendingFocusIndexRef.current === null &&
      (resolvedActive < clampedStart || resolvedActive >= clampedEnd)
    ) {
      if (
        domActiveIndex !== null &&
        isValidFocusableIndex(domActiveIndex, count, isFocusable)
      ) {
        resolvedActive = domActiveIndex
      } else if (domActiveIndex === null) {
        resolvedActive =
          findFirstFocusableIndex(clampedEnd, isFocusable, clampedStart) ??
          findNearestFocusableIndex(clampedStart, count, isFocusable)
      }
    }

    store.setActiveIndex(resolvedActive)
  }, [
    enableFocusNavigation,
    count,
    resetKey,
    clampedStart,
    clampedEnd,
    pinRevision,
    isItemFocusable,
  ])

  React.useLayoutEffect(() => {
    if (!enableFocusNavigation) return
    const pending = pendingFocusIndexRef.current
    if (pending === null) return
    if (pending < 0 || pending >= count) {
      pendingFocusIndexRef.current = null
      return
    }
    const container = scrollElementRef.current
    const targetEl = container
      ? resolveFocusableTarget(container, pending)
      : null
    if (!targetEl) return
    pendingFocusIndexRef.current = null
    focusedIndexRef.current = pending
    if (document.activeElement !== targetEl) {
      targetEl.focus({ preventScroll: true })
    }
    const hasStalePinned = renderedPinnedIndicesRef.current.some(
      (idx) => idx !== pending
    )
    if (hasStalePinned) {
      setPinRevision((v) => v + 1)
    }
  }, [enableFocusNavigation, mountedIndices, pinRevision, count])

  const focusIndex = React.useCallback(
    (index: number) => {
      const { count: itemCount } = layoutRef.current
      if (itemCount <= 0) return
      const isFocusable = isItemFocusableRef.current ?? DEFAULT_IS_ITEM_FOCUSABLE
      const targetIndex = findNearestFocusableIndex(
        index,
        itemCount,
        isFocusable
      )
      if (targetIndex === null) return

      rovingStoreRef.current!.setActiveIndex(targetIndex)
      scrollToIndex(targetIndex, "nearest")

      const container = scrollElementRef.current
      const targetEl = container
        ? resolveFocusableTarget(container, targetIndex)
        : null
      if (targetEl) {
        pendingFocusIndexRef.current = null
        focusedIndexRef.current = targetIndex
        if (document.activeElement !== targetEl) {
          targetEl.focus({ preventScroll: true })
        }
        const hasStalePinned = renderedPinnedIndicesRef.current.some(
          (idx) => idx !== targetIndex
        )
        if (hasStalePinned) {
          setPinRevision((v) => v + 1)
        }
        return
      }

      pendingFocusIndexRef.current = targetIndex
      setPinRevision((v) => v + 1)
    },
    [scrollToIndex]
  )

  const handleFocusCapture = React.useCallback<
    React.FocusEventHandler<HTMLElement>
  >((event) => {
    if (!enableFocusNavigationRef.current) return
    const { count: itemCount } = layoutRef.current
    const idx = readVirtualIndexFromTarget(
      event.target,
      event.currentTarget,
      itemCount
    )
    if (idx === null) {
      focusedIndexRef.current = null
      if (
        renderedPinnedIndicesRef.current.length > 0 &&
        pendingFocusIndexRef.current === null
      ) {
        setPinRevision((v) => v + 1)
      }
      return
    }
    focusedIndexRef.current = idx
    rovingStoreRef.current!.setActiveIndex(idx)
    const hasStalePinned = renderedPinnedIndicesRef.current.some(
      (pinnedIdx) =>
        pinnedIdx !== idx && pinnedIdx !== pendingFocusIndexRef.current
    )
    if (hasStalePinned) {
      setPinRevision((v) => v + 1)
    }
  }, [])

  const handleBlurCapture = React.useCallback<
    React.FocusEventHandler<HTMLElement>
  >((event) => {
    if (!enableFocusNavigationRef.current) return
    const nextFocus = event.relatedTarget as Node | null
    if (nextFocus && event.currentTarget.contains(nextFocus)) return
    focusedIndexRef.current = null
    if (
      renderedPinnedIndicesRef.current.length > 0 &&
      pendingFocusIndexRef.current === null
    ) {
      setPinRevision((v) => v + 1)
    }
  }, [])

  const handleKeyDown = React.useCallback<
    React.KeyboardEventHandler<HTMLElement>
  >(
    (event) => {
      if (!enableFocusNavigationRef.current) return
      if (event.defaultPrevented) return
      if (event.altKey || event.ctrlKey || event.metaKey) return
      if (isEditableTarget(event.target)) return

      const key = event.key
      if (
        key !== "ArrowDown" &&
        key !== "ArrowUp" &&
        key !== "Home" &&
        key !== "End" &&
        key !== "PageDown" &&
        key !== "PageUp"
      ) {
        return
      }

      const {
        count: itemCount,
        resolvedRowHeight: itemRowHeight,
        fallbackViewportHeight: fallbackHeight,
      } = layoutRef.current
      if (itemCount <= 0) return

      const isFocusable = isItemFocusableRef.current ?? DEFAULT_IS_ITEM_FOCUSABLE
      const currentIndex =
        readVirtualIndexFromTarget(
          event.target,
          event.currentTarget,
          itemCount
        ) ??
        focusedIndexRef.current ??
        rovingStoreRef.current!.getActiveIndex()

      let targetIndex: number | null = null
      if (key === "ArrowDown") {
        targetIndex = findFirstFocusableIndex(
          itemCount,
          isFocusable,
          currentIndex !== null ? currentIndex + 1 : 0
        )
      } else if (key === "ArrowUp") {
        targetIndex = findLastFocusableIndex(
          itemCount,
          isFocusable,
          currentIndex !== null ? currentIndex - 1 : itemCount - 1
        )
      } else if (key === "Home") {
        targetIndex = findFirstFocusableIndex(itemCount, isFocusable, 0)
      } else if (key === "End") {
        targetIndex = findLastFocusableIndex(
          itemCount,
          isFocusable,
          itemCount - 1
        )
      } else {
        const el = scrollElementRef.current
        const measuredClientHeight = el?.clientHeight ?? 0
        const viewportHeight =
          measuredClientHeight > 0
            ? measuredClientHeight
            : viewportHeightRef.current > 0
              ? viewportHeightRef.current
              : fallbackHeight
        const pageStep = Math.max(
          1,
          Math.floor(viewportHeight / Math.max(1, itemRowHeight))
        )
        if (key === "PageDown") {
          const rawTarget = Math.min(
            itemCount - 1,
            (currentIndex ?? 0) + pageStep
          )
          targetIndex =
            findFirstFocusableIndex(itemCount, isFocusable, rawTarget) ??
            findLastFocusableIndex(itemCount, isFocusable, rawTarget)
        } else {
          const rawTarget = Math.max(
            0,
            (currentIndex ?? itemCount - 1) - pageStep
          )
          targetIndex =
            findLastFocusableIndex(itemCount, isFocusable, rawTarget) ??
            findFirstFocusableIndex(itemCount, isFocusable, rawTarget)
        }
      }

      event.preventDefault()
      if (targetIndex !== null) {
        focusIndex(targetIndex)
      }
    },
    [focusIndex]
  )

  const containerProps = React.useMemo<VirtualFocusContainerProps>(
    () => ({
      onFocusCapture: handleFocusCapture,
      onBlurCapture: handleBlurCapture,
      onKeyDown: handleKeyDown,
    }),
    [handleFocusCapture, handleBlurCapture, handleKeyDown]
  )

  return {
    scrollRef,
    scrollElementRef,
    startIndex: clampedStart,
    endIndex: clampedEnd,
    mountedIndices,
    pinnedIndex,
    totalHeight,
    offsetY,
    rowHeight: resolvedRowHeight,
    rovingStore: rovingStoreRef.current,
    containerProps,
    focusIndex,
    measureElement,
    getMeasureRef,
    scrollToIndex,
    getItemOffset,
    getItemSize,
  }
}
