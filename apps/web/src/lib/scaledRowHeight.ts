import * as React from "react"

const DEFAULT_ROOT_FONT_SIZE_PX = 16

type Listener = () => void

const listeners = new Set<Listener>()
let probeEl: HTMLDivElement | null = null
let resizeObserver: ResizeObserver | null = null
let mutationObserver: MutationObserver | null = null
let resizeListener: (() => void) | null = null
let currentRootFontSizePx: number | null = null

function readComputedRootFontSize(): number | null {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return null
  }
  const computed = window
    .getComputedStyle(document.documentElement)
    .fontSize.trim()
  if (computed.endsWith("%")) {
    const pct = Number.parseFloat(computed)
    return Number.isFinite(pct) && pct > 0
      ? (DEFAULT_ROOT_FONT_SIZE_PX * pct) / 100
      : null
  }
  if (computed.endsWith("rem") || computed.endsWith("em")) {
    const mult = Number.parseFloat(computed)
    return Number.isFinite(mult) && mult > 0
      ? DEFAULT_ROOT_FONT_SIZE_PX * mult
      : null
  }
  const raw = Number.parseFloat(computed)
  return Number.isFinite(raw) && raw > 0 ? raw : null
}

function measureRootFontSize(observedHeight?: number): number | null {
  if (
    typeof observedHeight === "number" &&
    Number.isFinite(observedHeight) &&
    observedHeight > 0
  ) {
    return observedHeight
  }
  if (probeEl && probeEl.isConnected) {
    const rectHeight = probeEl.getBoundingClientRect().height
    if (Number.isFinite(rectHeight) && rectHeight > 0) {
      return rectHeight
    }
  }
  return readComputedRootFontSize()
}

function notifyIfChanged(observedHeight?: number): void {
  const next = measureRootFontSize(observedHeight)
  if (next === currentRootFontSizePx) return
  currentRootFontSizePx = next
  for (const listener of listeners) {
    listener()
  }
}

function startObserving(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return
  if (probeEl && probeEl.isConnected) return
  if (probeEl) {
    stopObserving()
  }

  const el = document.createElement("div")
  el.setAttribute("aria-hidden", "true")
  el.setAttribute("data-rem-probe", "")
  el.style.position = "fixed"
  el.style.top = "0"
  el.style.left = "0"
  el.style.width = "0"
  el.style.height = "1rem"
  el.style.visibility = "hidden"
  el.style.pointerEvents = "none"
  el.style.margin = "0"
  el.style.padding = "0"
  el.style.border = "0"
  el.style.overflow = "hidden"

  const mountTarget = document.body ?? document.documentElement
  mountTarget.appendChild(el)
  probeEl = el
  currentRootFontSizePx = measureRootFontSize()

  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const height = entry.contentRect?.height
        if (typeof height === "number" && Number.isFinite(height) && height > 0) {
          notifyIfChanged(height)
          return
        }
      }
      notifyIfChanged()
    })
    resizeObserver.observe(el)
  }

  if (typeof MutationObserver !== "undefined") {
    mutationObserver = new MutationObserver(() => {
      notifyIfChanged()
    })
    mutationObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style", "class"],
    })
  }

  resizeListener = () => {
    notifyIfChanged()
  }
  window.addEventListener("resize", resizeListener)
}

function stopObserving(): void {
  if (resizeObserver) {
    resizeObserver.disconnect()
    resizeObserver = null
  }
  if (mutationObserver) {
    mutationObserver.disconnect()
    mutationObserver = null
  }
  if (resizeListener && typeof window !== "undefined") {
    window.removeEventListener("resize", resizeListener)
    resizeListener = null
  }
  if (probeEl) {
    probeEl.remove()
    probeEl = null
  }
  currentRootFontSizePx = null
}

function subscribe(listener: Listener): () => void {
  const wasEmpty = listeners.size === 0
  listeners.add(listener)
  if (wasEmpty || !probeEl?.isConnected) {
    startObserving()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopObserving()
    }
  }
}

function getSnapshot(): number | null {
  if (listeners.size === 0) {
    currentRootFontSizePx = measureRootFontSize()
  }
  return currentRootFontSizePx
}

function getServerSnapshot(): number | null {
  return null
}

export function useScaledRowHeight(
  remUnits: number,
  fallbackPx?: number
): number {
  const rootFontSizePx = React.useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot
  )
  if (rootFontSizePx !== null) {
    const scaled = rootFontSizePx * remUnits
    if (Number.isFinite(scaled) && scaled > 0) {
      return scaled
    }
  }
  if (
    typeof fallbackPx === "number" &&
    Number.isFinite(fallbackPx) &&
    fallbackPx > 0
  ) {
    return fallbackPx
  }
  return remUnits * DEFAULT_ROOT_FONT_SIZE_PX
}
