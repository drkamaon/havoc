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
}

export interface VirtualWindowRange {
  startIndex: number
  endIndex: number
}

export interface VirtualWindowResult {
  scrollRef: React.RefCallback<HTMLDivElement>
  scrollElementRef: React.RefObject<HTMLDivElement | null>
  startIndex: number
  endIndex: number
  totalHeight: number
  offsetY: number
  rowHeight: number
  measureElement: (index: number, el: HTMLElement | null) => void
  getMeasureRef: (index: number) => React.RefCallback<HTMLElement>
  scrollToIndex: (
    index: number,
    align?: "start" | "center" | "end" | "nearest"
  ) => void
  getItemOffset: (index: number) => number
  getItemSize: (index: number) => number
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

  const scrollElementRef = React.useRef<HTMLDivElement | null>(null)
  const viewportHeightRef = React.useRef<number>(fallbackViewportHeight)
  const controllerRef = React.useRef<ScrollContainerController | null>(null)
  if (!controllerRef.current) {
    controllerRef.current = createScrollContainerController()
  }

  const layoutRef = React.useRef({
    count,
    overscan,
    fixedStride,
    fallbackViewportHeight,
    variableLayout,
  })
  layoutRef.current = {
    count,
    overscan,
    fixedStride,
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

  const scrollRef = React.useCallback((el: HTMLDivElement | null) => {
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

  return {
    scrollRef,
    scrollElementRef,
    startIndex: clampedStart,
    endIndex: clampedEnd,
    totalHeight,
    offsetY,
    rowHeight: resolvedRowHeight,
    measureElement,
    getMeasureRef,
    scrollToIndex,
    getItemOffset,
    getItemSize,
  }
}
