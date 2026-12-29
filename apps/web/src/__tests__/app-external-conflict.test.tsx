// @vitest-environment jsdom
import * as React from "react"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ExternalEditConflictBanner } from "../components/ExternalEditConflictBanner"

afterEach(() => {
  cleanup()
})

function ConflictBannerHarness({
  onOpenHistory,
}: {
  onOpenHistory: (docPath: string) => void
}) {
  const [activeDocPath, setActiveDocPath] = React.useState("scripts/a.md")
  const [conflictPaths, setConflictPaths] = React.useState<ReadonlySet<string>>(
    () => new Set()
  )

  const markConflict = (docPath: string) => {
    setConflictPaths((prev) => {
      const next = new Set(prev)
      next.add(docPath)
      return next
    })
  }
  const dismissConflict = (docPath: string) => {
    setConflictPaths((prev) => {
      const next = new Set(prev)
      next.delete(docPath)
      return next
    })
  }

  return (
    <div>
      <button type="button" onClick={() => setActiveDocPath("scripts/a.md")}>
        Tab A
      </button>
      <button type="button" onClick={() => setActiveDocPath("scripts/b.md")}>
        Tab B
      </button>
      <button type="button" onClick={() => markConflict("scripts/a.md")}>
        Collab Conflict A
      </button>
      <button type="button" onClick={() => markConflict("scripts/b.md")}>
        HTTP Conflict B
      </button>
      {conflictPaths.has(activeDocPath) ? (
        <ExternalEditConflictBanner
          docPath={activeDocPath}
          onOpenHistory={() => onOpenHistory(activeDocPath)}
          onDismiss={() => dismissConflict(activeDocPath)}
        />
      ) : null}
    </div>
  )
}

describe("ExternalEditConflictBanner integration lifecycle", () => {
  it("scopes banner per document path across tab switches, opens history, dismisses, and re-triggers", () => {
    const onOpenHistory = vi.fn()
    render(<ConflictBannerHarness onOpenHistory={onOpenHistory} />)

    expect(screen.queryByRole("alert")).toBeNull()

    // Collab conflict on doc A renders banner.
    fireEvent.click(screen.getByRole("button", { name: "Collab Conflict A" }))
    expect(screen.getByRole("alert").getAttribute("data-doc-path")).toBe(
      "scripts/a.md"
    )

    // Switching to tab B hides doc A's banner.
    fireEvent.click(screen.getByRole("button", { name: "Tab B" }))
    expect(screen.queryByRole("alert")).toBeNull()

    // HTTP conflict on doc B renders doc B's banner.
    fireEvent.click(screen.getByRole("button", { name: "HTTP Conflict B" }))
    expect(screen.getByRole("alert").getAttribute("data-doc-path")).toBe(
      "scripts/b.md"
    )

    // Open Revision History receives doc B.
    fireEvent.click(
      screen.getByRole("button", { name: /open revision history/i })
    )
    expect(onOpenHistory).toHaveBeenCalledWith("scripts/b.md")

    // Dismiss hides doc B's banner, but doc A's banner is still present on Tab A.
    fireEvent.click(
      screen.getByRole("button", { name: /dismiss external edit warning/i })
    )
    expect(screen.queryByRole("alert")).toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "Tab A" }))
    expect(screen.getByRole("alert").getAttribute("data-doc-path")).toBe(
      "scripts/a.md"
    )

    // Dismiss doc A and verify a subsequent conflict re-triggers it.
    fireEvent.click(
      screen.getByRole("button", { name: /dismiss external edit warning/i })
    )
    expect(screen.queryByRole("alert")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Collab Conflict A" }))
    expect(screen.getByRole("alert").getAttribute("data-doc-path")).toBe(
      "scripts/a.md"
    )
  })
})
