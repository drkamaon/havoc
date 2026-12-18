import { Button } from "@ui-sdk/react/button"
import { Toggle } from "@ui-sdk/react/toggle"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  MinusIcon,
  PinIcon,
  PlusIcon,
  XIcon,
} from "lucide-react"
import * as React from "react"
import {
  clearPanelOpener,
  clearPendingPanelFocusHandoff,
  consumePendingPanelFocusHandoff,
  consumeSuppressedFloatingFocus,
  findFirstFocusableInFrame,
  findPanelActionControl,
  focusElementWithoutOutsideDismiss,
  isRestoringPanelFocus,
  restoreFocusAfterClose,
  setPanelOpener,
  setPendingPanelFocusHandoff,
} from "../lib/panelFocus"
import { PANEL_META } from "../lib/panelLayout"
import { LoadingStatusFallback } from "./LoadingStatusFallback"
import type { PanelId, PanelSide } from "./types"

const PORTALED_OVERLAY_SELECTOR =
  '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="menu-content"], [data-slot="popover-content"], [data-slot="select-content"], [popover]'

const ESCAPE_OVERLAY_SELECTOR =
  '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="menu-content"], [data-slot="popover-content"], [data-slot="select-content"]'

function isOverlayVisible(el: Element): boolean {
  return (
    !el.hasAttribute("hidden") &&
    el.getAttribute("aria-hidden") !== "true" &&
    el.getAttribute("data-closed") === null &&
    (el.hasAttribute("data-open") ||
      (getComputedStyle(el).display !== "none" &&
        getComputedStyle(el).visibility !== "hidden"))
  )
}

const PANEL_BODY_FALLBACK = (
  <LoadingStatusFallback
    label="Loading panel…"
    className="p-3 text-xs text-[var(--ui-muted-foreground)]"
  />
)

export const PanelFrame = React.memo(function PanelFrame({
  panelId,
  side,
  pinned,
  floating,
  hasOpenTabs = false,
  onClose,
  onTogglePin,
  onMove,
  onResizeStep,
  children,
}: {
  panelId: PanelId
  side: PanelSide
  pinned: boolean
  floating: boolean
  hasOpenTabs?: boolean
  onClose: () => void
  onTogglePin: (pinned: boolean) => void
  onMove: () => void
  onResizeStep?: (deltaPct: number) => void
  children: React.ReactNode
}) {
  const meta = PANEL_META[panelId]
  const frameRef = React.useRef<HTMLElement | null>(null)
  const frameOwnerRef = React.useRef({})
  const openerRef = React.useRef<HTMLElement | null>(null)
  const prevFloatingStateRef = React.useRef<{
    floating: boolean
    panelId: PanelId
  } | null>(null)

  // Latest-callback ref: listeners must not detach/reattach when the parent
  // hands us a fresh `onClose` on every render.
  const onCloseRef = React.useRef(onClose)
  React.useLayoutEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])
  const panelIdRef = React.useRef(panelId)
  React.useLayoutEffect(() => {
    panelIdRef.current = panelId
  }, [panelId])

  React.useLayoutEffect(() => {
    const owner = frameOwnerRef.current
    return () => {
      clearPanelOpener(panelId, owner)
    }
  }, [panelId])

  React.useLayoutEffect(() => {
    const prev = prevFloatingStateRef.current
    prevFloatingStateRef.current = { floating, panelId }

    const frame = frameRef.current
    const handoff = consumePendingPanelFocusHandoff(panelId)
    if (handoff) {
      if (handoff.opener) {
        openerRef.current = handoff.opener
        setPanelOpener(panelId, handoff.opener, frameOwnerRef.current)
      } else {
        openerRef.current = null
        clearPanelOpener(panelId, frameOwnerRef.current)
      }
      if (frame) {
        const target = findPanelActionControl(frame, handoff.action)
        focusElementWithoutOutsideDismiss(target, { preventScroll: true })
      }
      return
    }

    if (!floating) {
      openerRef.current = null
      clearPanelOpener(panelId, frameOwnerRef.current)
      return
    }

    if (!frame) return

    if (consumeSuppressedFloatingFocus(panelId)) {
      return
    }

    const isFreshFloatingMount = prev === null
    const isFloatingPanelSwitch =
      prev !== null && prev.floating && prev.panelId !== panelId
    if (!isFreshFloatingMount && !isFloatingPanelSwitch) return

    const active = document.activeElement
    if (
      active instanceof HTMLElement &&
      active.isConnected &&
      active !== document.body &&
      active !== document.documentElement &&
      !frame.contains(active)
    ) {
      openerRef.current = active
      setPanelOpener(panelId, active, frameOwnerRef.current)
    }

    if (!frame.contains(document.activeElement)) {
      const target = findFirstFocusableInFrame(frame)
      target.focus({ preventScroll: true })
    }
  }, [floating, panelId, pinned, side])

  React.useEffect(() => {
    if (!floating) return
    // Popovers/menus render in the top layer but stay inside the panel subtree,
    // so containment covers them; portaled overlays are excluded explicitly.
    const isOutsideDismissTarget = (target: EventTarget | null): boolean => {
      const frame = frameRef.current
      if (!frame || !frame.isConnected) return false
      if (!(target instanceof Element)) return false
      if (frame.contains(target)) return false
      if (target.closest("[data-panel-toggle]")) return false
      if (target.closest(PORTALED_OVERLAY_SELECTOR)) return false
      return true
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!isOutsideDismissTarget(event.target)) return
      onCloseRef.current()
    }
    const onFocusIn = (event: FocusEvent) => {
      if (isRestoringPanelFocus()) return
      if (!isOutsideDismissTarget(event.target)) return
      onCloseRef.current()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const frame = frameRef.current
      if (!frame || !frame.isConnected) return
      if (event.key !== "Escape" || event.defaultPrevented) return
      if (event.isComposing || event.keyCode === 229) return
      if (
        Array.from(document.querySelectorAll(ESCAPE_OVERLAY_SELECTOR)).some(
          isOverlayVisible
        )
      ) {
        return
      }
      const hadFocus = frame.contains(document.activeElement)
      clearPendingPanelFocusHandoff(panelIdRef.current)
      onCloseRef.current()
      if (hadFocus) {
        restoreFocusAfterClose(panelIdRef.current, openerRef.current)
      }
    }
    document.addEventListener("pointerdown", onPointerDown)
    document.addEventListener("focusin", onFocusIn)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown)
      document.removeEventListener("focusin", onFocusIn)
      document.removeEventListener("keydown", onKeyDown)
    }
    // Intentionally depends only on `floating`: see onCloseRef above.
  }, [floating])

  const handleClose = React.useCallback(() => {
    const hadFocus = frameRef.current?.contains(document.activeElement) ?? false
    clearPendingPanelFocusHandoff(panelId)
    onCloseRef.current()
    // Only reclaim focus when it would otherwise drop to <body> because the
    // focused control lived inside this panel.
    if (hadFocus) {
      restoreFocusAfterClose(panelId, openerRef.current)
    }
  }, [panelId])

  const handleTogglePin = React.useCallback(
    (nextPinned: boolean) => {
      if (frameRef.current?.contains(document.activeElement)) {
        setPendingPanelFocusHandoff({
          panelId,
          action: "pin",
          opener: openerRef.current,
        })
      }
      onTogglePin(nextPinned)
    },
    [onTogglePin, panelId]
  )

  const handleMove = React.useCallback(() => {
    if (frameRef.current?.contains(document.activeElement)) {
      setPendingPanelFocusHandoff({
        panelId,
        action: "move",
        opener: openerRef.current,
      })
    }
    onMove()
  }, [onMove, panelId])

  return (
    <section
      ref={frameRef}
      tabIndex={floating ? -1 : undefined}
      aria-label={`${meta.title} Panel`}
      data-panel-frame={panelId}
      data-mode={floating ? "floating" : "docked"}
      data-has-open-tabs={hasOpenTabs ? "true" : "false"}
      className={
        floating
          ? "havoc-panel-float absolute z-30 flex min-h-0 min-w-0 flex-col rounded-[6px] border border-[var(--ui-border)] bg-[var(--ui-popover)] shadow-[var(--havoc-panel-shadow)]"
          : "flex h-full min-h-0 min-w-0 flex-col bg-[var(--ui-card)]"
      }
      style={
        floating
          ? {
              top: hasOpenTabs
                ? "min(var(--havoc-panel-float-tabs-top, 4.25rem), 88px)"
                : "min(var(--havoc-panel-float-top, 1.25rem), 24px)",
              bottom: "8px",
              ...(side === "left" ? { left: "8px" } : { right: "8px" }),
              width:
                "var(--havoc-panel-float-width, min(clamp(16rem, 32vw, 28rem), calc(100% - 1rem)))",
            }
          : undefined
      }
    >
      <header
        className={
          floating
            ? "flex min-h-9 shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-[var(--havoc-hairline)] px-2 py-1"
            : "flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-x-2 border-b border-[var(--havoc-hairline)] px-2"
        }
      >
        <h2
          title={meta.title}
          className={
            floating
              ? "min-w-0 flex-1 truncate text-xs font-semibold"
              : "min-w-0 break-words text-xs font-semibold"
          }
        >
          {meta.title}
        </h2>
        <div
          className={
            floating
              ? "flex shrink-0 items-center gap-0.5"
              : "flex min-w-0 flex-wrap items-center gap-0.5"
          }
        >
          {!floating && onResizeStep ? (
            <>
              <Button
                className="havoc-icon-btn"
                aria-label={`Narrow ${meta.title} Panel`}
                title={`Narrow ${meta.title} Panel`}
                onClick={() => onResizeStep(-4)}
              >
                <MinusIcon className="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                className="havoc-icon-btn"
                aria-label={`Widen ${meta.title} Panel`}
                title={`Widen ${meta.title} Panel`}
                onClick={() => onResizeStep(4)}
              >
                <PlusIcon className="size-3.5" aria-hidden="true" />
              </Button>
            </>
          ) : null}
          <Button
            aria-label={`Move ${meta.title} to ${
              side === "left" ? "Right" : "Left"
            } Rail`}
            data-panel-action="move"
            className="havoc-icon-btn"
            onClick={handleMove}
          >
            {side === "left" ? (
              <ArrowRightIcon className="size-3.5" aria-hidden="true" />
            ) : (
              <ArrowLeftIcon className="size-3.5" aria-hidden="true" />
            )}
          </Button>
          <Toggle
            aria-label={pinned ? "Unpin Panel" : "Pin Panel"}
            data-panel-action="pin"
            pressed={pinned}
            onPressedChange={handleTogglePin}
            className="havoc-icon-btn"
          >
            <PinIcon className="size-3.5" aria-hidden="true" />
          </Toggle>
          <Button
            aria-label="Close Panel"
            className="havoc-icon-btn"
            onClick={handleClose}
          >
            <XIcon className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </header>

      <div
        tabIndex={0}
        role="region"
        aria-label={`${meta.title} content`}
        className="min-h-0 min-w-0 flex-1 overflow-y-auto"
      >
        <React.Suspense fallback={PANEL_BODY_FALLBACK}>
          {children}
        </React.Suspense>
      </div>
    </section>
  )
})
