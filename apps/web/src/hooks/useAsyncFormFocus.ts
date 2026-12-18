import * as React from "react"

export interface UseAsyncFormFocusOptions {
  pending: boolean
  hasError: boolean
  isOpen?: boolean
  statusRef: React.RefObject<HTMLElement | null>
  returnFocusRef: React.RefObject<HTMLElement | null>
  errorFocusRef?: React.RefObject<HTMLElement | null>
  firstInvalidSelector?: string
}

export interface UseAsyncFormFocusResult {
  beginPendingFocus: () => void
}

function isFocusableControl(
  el: HTMLElement | null | undefined
): el is HTMLElement {
  if (!el || !el.isConnected) return false
  if (
    "disabled" in el &&
    Boolean((el as HTMLButtonElement | HTMLInputElement).disabled)
  ) {
    return false
  }
  if (
    el.hasAttribute("disabled") ||
    el.getAttribute("aria-disabled") === "true"
  ) {
    return false
  }
  return true
}

function findScopeContainer(
  statusEl: HTMLElement | null,
  returnEl: HTMLElement | null
): ParentNode | null {
  const anchor = statusEl ?? returnEl
  if (!anchor) return null
  return (
    anchor.closest("form") ??
    anchor.closest('[role="dialog"], [data-slot="dialog-content"]') ??
    anchor.parentElement
  )
}

export function useAsyncFormFocus({
  pending,
  hasError,
  isOpen = true,
  statusRef,
  returnFocusRef,
  errorFocusRef,
  firstInvalidSelector,
}: UseAsyncFormFocusOptions): UseAsyncFormFocusResult {
  const wasPendingRef = React.useRef(false)
  const [focusCycle, setFocusCycle] = React.useState(0)

  // Move focus to the live status node synchronously before React disables the trigger,
  // preventing Chromium/Edge from blurring to document.body or div[role="dialog"].
  const beginPendingFocus = React.useCallback(() => {
    wasPendingRef.current = true
    setFocusCycle((c) => c + 1)
    statusRef.current?.focus({ preventScroll: true })
  }, [statusRef])

  React.useEffect(() => {
    if (pending) {
      wasPendingRef.current = true
      return
    }
    if (!wasPendingRef.current) return
    wasPendingRef.current = false
    if (!isOpen) return

    const candidates: Array<HTMLElement | null | undefined> = []
    if (hasError) {
      if (firstInvalidSelector) {
        const scope = findScopeContainer(
          statusRef.current,
          returnFocusRef.current
        )
        if (scope) {
          for (const match of scope.querySelectorAll<HTMLElement>(
            firstInvalidSelector
          )) {
            candidates.push(match)
          }
        }
      }
      if (errorFocusRef?.current) {
        candidates.push(errorFocusRef.current)
      }
    }
    candidates.push(returnFocusRef.current)
    candidates.push(statusRef.current)

    for (const candidate of candidates) {
      if (isFocusableControl(candidate)) {
        candidate.focus({ preventScroll: true })
        return
      }
    }
  }, [
    pending,
    hasError,
    isOpen,
    focusCycle,
    statusRef,
    returnFocusRef,
    errorFocusRef,
    firstInvalidSelector,
  ])

  return { beginPendingFocus }
}
