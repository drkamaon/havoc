// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ExternalEditConflictBanner } from "../components/ExternalEditConflictBanner"

afterEach(() => {
  cleanup()
})

describe("ExternalEditConflictBanner", () => {
  it("renders accessible warning wording and wires open history and dismiss actions", () => {
    const onOpenHistory = vi.fn()
    const onDismiss = vi.fn()

    render(
      <ExternalEditConflictBanner
        docPath="script/chapter-1.md"
        onOpenHistory={onOpenHistory}
        onDismiss={onDismiss}
      />
    )

    const banner = screen.getByRole("alert")
    expect(banner.getAttribute("data-doc-path")).toBe("script/chapter-1.md")
    expect(banner.textContent).toContain("modified outside Havoc")
    expect(banner.textContent).toContain("Your open edits were kept")
    expect(banner.textContent).toContain("Revision History")

    fireEvent.click(screen.getByRole("button", { name: /open revision history/i }))
    expect(onOpenHistory).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole("button", { name: /dismiss external edit warning/i }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
