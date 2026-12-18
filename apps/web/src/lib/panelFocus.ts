import type { PanelId } from "../components/types"

export type PanelFocusAction = "pin" | "move"

export interface PendingPanelFocusHandoff {
  panelId: PanelId
  action: PanelFocusAction
  opener: HTMLElement | null
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ")

interface StoredPendingHandoff extends PendingPanelFocusHandoff {
  token: number
}

interface StoredOpenerEntry {
  opener: HTMLElement | null
  owner: object
}

let pendingHandoff: StoredPendingHandoff | null = null
let pendingHandoffSeq = 0
let pendingHandoffTimer: ReturnType<typeof setTimeout> | null = null

const panelOpeners = new Map<PanelId, StoredOpenerEntry>()

const suppressedFloatingFocus = new Map<
  PanelId,
  { token: number; timer: ReturnType<typeof setTimeout> | null }
>()
let suppressedFloatingSeq = 0

let restoringPanelFocus = false

function cancelPendingHandoffTimer(): void {
  if (pendingHandoffTimer !== null) {
    clearTimeout(pendingHandoffTimer)
    pendingHandoffTimer = null
  }
}

export function isStyleOrAttrHidden(el: HTMLElement): boolean {
  if (!el.isConnected) return true
  let current: HTMLElement | null = el
  while (current) {
    if (
      current.hasAttribute("hidden") ||
      current.hasAttribute("inert") ||
      current.getAttribute("aria-hidden") === "true"
    ) {
      return true
    }
    const style = window.getComputedStyle(current)
    if (style.display === "none" || style.visibility === "hidden") {
      return true
    }
    current = current.parentElement
  }
  return false
}

export function isElementDisabled(el: HTMLElement): boolean {
  if (el.getAttribute("aria-disabled") === "true") return true
  if ("disabled" in el && Boolean((el as HTMLButtonElement).disabled)) {
    return true
  }
  return false
}

export function isFocusableCandidate(el: HTMLElement): boolean {
  return !isStyleOrAttrHidden(el) && !isElementDisabled(el)
}

export function hasLayoutBox(el: HTMLElement): boolean {
  return el.getClientRects().length > 0
}

export function hasRealLayoutEngine(): boolean {
  return (
    document.documentElement.getClientRects().length > 0 ||
    (document.body?.getClientRects().length ?? 0) > 0
  )
}

export function findFirstFocusableInFrame(frame: HTMLElement): HTMLElement {
  const candidates = Array.from(
    frame.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
  ).filter(isFocusableCandidate)
  if (hasRealLayoutEngine()) {
    return candidates.find(hasLayoutBox) ?? frame
  }
  return candidates.find(hasLayoutBox) ?? candidates[0] ?? frame
}

export function findPanelActionControl(
  frame: HTMLElement,
  action: PanelFocusAction
): HTMLElement {
  const control = frame.querySelector<HTMLElement>(
    `[data-panel-action="${action}"]`
  )
  if (control && isFocusableCandidate(control)) {
    if (!hasRealLayoutEngine() || hasLayoutBox(control)) {
      return control
    }
  }
  return findFirstFocusableInFrame(frame)
}

export function isRestoringPanelFocus(): boolean {
  return restoringPanelFocus
}

export function focusElementWithoutOutsideDismiss(
  target: HTMLElement,
  options?: FocusOptions
): void {
  restoringPanelFocus = true
  try {
    target.focus(options)
  } finally {
    restoringPanelFocus = false
  }
}

export function setPanelOpener(
  panelId: PanelId,
  opener: HTMLElement | null,
  owner: object
): void {
  if (opener) {
    panelOpeners.set(panelId, { opener, owner })
  } else {
    clearPanelOpener(panelId, owner)
  }
}

export function getPanelOpener(panelId: PanelId): HTMLElement | null {
  return panelOpeners.get(panelId)?.opener ?? null
}

export function clearPanelOpener(panelId: PanelId, owner?: object): void {
  const existing = panelOpeners.get(panelId)
  if (!existing) return
  if (owner !== undefined && existing.owner !== owner) return
  panelOpeners.delete(panelId)
}

export function setPendingPanelFocusHandoff(
  handoff: PendingPanelFocusHandoff
): void {
  clearSuppressedFloatingFocus(handoff.panelId)
  cancelPendingHandoffTimer()
  const token = ++pendingHandoffSeq
  pendingHandoff = { ...handoff, token }
  // Auto-expire on the next macrotask so a cancelled/no-op transition cannot
  // leave a stale handoff behind.
  pendingHandoffTimer = setTimeout(() => {
    if (pendingHandoff?.token === token) {
      pendingHandoff = null
    }
    pendingHandoffTimer = null
  }, 0)
}

export function consumePendingPanelFocusHandoff(
  panelId: PanelId
): PendingPanelFocusHandoff | null {
  if (!pendingHandoff || pendingHandoff.panelId !== panelId) return null
  const consumed: PendingPanelFocusHandoff = {
    panelId: pendingHandoff.panelId,
    action: pendingHandoff.action,
    opener: pendingHandoff.opener,
  }
  pendingHandoff = null
  cancelPendingHandoffTimer()
  return consumed
}

export function clearPendingPanelFocusHandoff(panelId?: PanelId): void {
  if (!pendingHandoff) return
  if (panelId !== undefined && pendingHandoff.panelId !== panelId) return
  pendingHandoff = null
  cancelPendingHandoffTimer()
}

export function suppressNextFloatingFocus(panelId: PanelId): void {
  clearSuppressedFloatingFocus(panelId)
  const token = ++suppressedFloatingSeq
  const timer = setTimeout(() => {
    const entry = suppressedFloatingFocus.get(panelId)
    if (entry?.token === token) {
      suppressedFloatingFocus.delete(panelId)
    }
  }, 0)
  suppressedFloatingFocus.set(panelId, { token, timer })
}

export function consumeSuppressedFloatingFocus(panelId: PanelId): boolean {
  const entry = suppressedFloatingFocus.get(panelId)
  if (!entry) return false
  if (entry.timer !== null) clearTimeout(entry.timer)
  suppressedFloatingFocus.delete(panelId)
  return true
}

export function clearSuppressedFloatingFocus(panelId?: PanelId): void {
  if (panelId !== undefined) {
    const entry = suppressedFloatingFocus.get(panelId)
    if (entry) {
      if (entry.timer !== null) clearTimeout(entry.timer)
      suppressedFloatingFocus.delete(panelId)
    }
    return
  }
  for (const entry of suppressedFloatingFocus.values()) {
    if (entry.timer !== null) clearTimeout(entry.timer)
  }
  suppressedFloatingFocus.clear()
}

/**
 * Move focus to a stable owner after a panel disappears. The rail toggle is
 * hidden below 900px (`index.css`), so visibility is probed before falling back
 * to the main editor region.
 */
export function restoreFocusAfterClose(
  panelId: PanelId,
  opener?: HTMLElement | null
): void {
  const resolvedOpener =
    opener !== undefined ? opener : getPanelOpener(panelId)
  panelOpeners.delete(panelId)

  restoringPanelFocus = true
  try {
    const realLayout = hasRealLayoutEngine()
    const matchingToggles = Array.from(
      document.querySelectorAll<HTMLElement>(
        `[data-panel-toggle="${panelId}"]`
      )
    ).filter(isFocusableCandidate)
    const visibleToggle = matchingToggles.find(hasLayoutBox)

    if (resolvedOpener && isFocusableCandidate(resolvedOpener)) {
      if (hasLayoutBox(resolvedOpener) || (!realLayout && !visibleToggle)) {
        resolvedOpener.focus()
        return
      }
    }

    const targetToggle =
      visibleToggle ?? (!realLayout ? matchingToggles[0] : undefined)
    if (targetToggle) {
      targetToggle.focus()
      return
    }

    document.getElementById("main-editor")?.focus()
  } finally {
    restoringPanelFocus = false
  }
}
