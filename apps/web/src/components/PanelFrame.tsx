import { Button } from "@ui-sdk/react/button"
import { Toggle } from "@ui-sdk/react/toggle"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  PinIcon,
  XIcon,
} from "lucide-react"
import * as React from "react"
import { PANEL_META } from "../lib/panelLayout"
import type { PanelId, PanelSide } from "./types"

export function PanelFrame({
  panelId,
  side,
  pinned,
  floating,
  onClose,
  onTogglePin,
  onMove,
  children,
}: {
  panelId: PanelId
  side: PanelSide
  pinned: boolean
  floating: boolean
  onClose: () => void
  onTogglePin: (pinned: boolean) => void
  onMove: () => void
  children: React.ReactNode
}) {
  const meta = PANEL_META[panelId]
  const frameRef = React.useRef<HTMLElement | null>(null)

  React.useEffect(() => {
    if (!floating) return
    // Popovers/menus render in the top layer but stay inside the panel subtree,
    // so containment covers them; portaled overlays are excluded explicitly.
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (frameRef.current?.contains(target)) return
      if (target.closest("[data-panel-toggle]")) return
      if (
        target.closest(
          '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [popover]'
        )
      ) {
        return
      }
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return
      if (event.isComposing || event.keyCode === 229) return
      if (
        document.querySelector(
          '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="menu-content"], [data-slot="popover-content"], [data-slot="select-content"]'
        )
      ) {
        return
      }
      onClose()
    }
    document.addEventListener("pointerdown", onPointerDown)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [floating, meta.title, onClose])

  return (
    <section
      ref={frameRef}
      aria-label={`${meta.title} Panel`}
      data-panel-frame={panelId}
      data-mode={floating ? "floating" : "docked"}
      className={
        floating
          ? "havoc-panel-float absolute z-30 flex min-h-0 flex-col rounded-[6px] border border-[var(--ui-border)] bg-[var(--ui-popover)] shadow-[var(--havoc-panel-shadow)]"
          : "flex h-full min-h-0 flex-col bg-[var(--ui-card)]"
      }
      style={
        floating
          ? {
              top: "20px",
              bottom: "8px",
              ...(side === "left" ? { left: "8px" } : { right: "8px" }),
              width: "min(clamp(228px, 18vw, 248px), calc(100% - 16px))",
            }
          : undefined
      }
    >
      <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--havoc-hairline)] px-2">
        <h2 className="min-w-0 truncate text-xs font-semibold">{meta.title}</h2>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            aria-label={`Move ${meta.title} to ${
              side === "left" ? "Right" : "Left"
            } Rail`}
            className="havoc-icon-btn"
            onClick={onMove}
          >
            {side === "left" ? (
              <ArrowRightIcon className="size-3.5" aria-hidden="true" />
            ) : (
              <ArrowLeftIcon className="size-3.5" aria-hidden="true" />
            )}
          </Button>
          <Toggle
            aria-label={pinned ? "Unpin Panel" : "Pin Panel"}
            pressed={pinned}
            onPressedChange={onTogglePin}
            className="havoc-icon-btn"
          >
            <PinIcon className="size-3.5" aria-hidden="true" />
          </Toggle>
          <Button
            aria-label="Close Panel"
            className="havoc-icon-btn"
            onClick={onClose}
          >
            <XIcon className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </section>
  )
}
