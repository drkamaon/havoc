import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { InlineFormError } from "../components/InlineFormError"
import { SearchPanel } from "../components/PrimarySideBar"
import { SplitScriptEditor } from "../components/SplitScriptEditor"
import type { ApiClient, VaultSearchResult } from "../lib/api"

const SCRIPT_WITH_SCAN = `---
chapter: ch01
src: ja
tgt: en
status: draft
---

## Page 01
![[page01.png]]

### p01_001 \`bubble\`
> セリフ

Dialogue line

## Page 02
![[page02.png]]

### p02_001 \`bubble\`
> 次のページ

Next page line
`

describe("Issue #19 (02509076): Pre-mounted search status and error alert live regions", () => {
  afterEach(() => {
    vi.useRealTimers()
    cleanup()
  })

  it("SearchPanel pre-mounts role=status empty, avoids premature 0-match flash, and mutates only after non-aborted resolution", async () => {
    vi.useFakeTimers()

    let resolveFirst!: (results: VaultSearchResult[]) => void
    let resolveSecond!: (results: VaultSearchResult[]) => void
    let resolveThird!: (results: VaultSearchResult[]) => void

    const searchVault = vi
      .fn<ApiClient["searchVault"]>()
      .mockImplementationOnce(
        () =>
          new Promise<VaultSearchResult[]>((res) => {
            resolveFirst = res
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<VaultSearchResult[]>((res) => {
            resolveSecond = res
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<VaultSearchResult[]>((res) => {
            resolveThird = res
          })
      )

    const api = { searchVault } as unknown as ApiClient

    render(<SearchPanel api={api} onSelectDoc={vi.fn()} />)

    // 1. Initial mount: status and alert live regions are pre-mounted, sr-only, and empty.
    const statusNode = screen.getByRole("status")
    const alertNode = screen.getByRole("alert")
    expect(statusNode.getAttribute("aria-live")).toBe("polite")
    expect(statusNode.getAttribute("aria-atomic")).toBe("true")
    expect(statusNode.className).toContain("sr-only")
    expect(statusNode.hasAttribute("hidden")).toBe(false)
    expect(statusNode.textContent).toBe("")
    expect(alertNode.className).toContain("sr-only")
    expect(alertNode.textContent).toBe("")

    const input = screen.getByLabelText("Search Vault")

    // 2. Typing a >=3 char query stays empty during 150ms debounce (no premature "0 matches in 0 files").
    fireEvent.input(input, { target: { value: "ghost" } })
    expect(screen.getByRole("status")).toBe(statusNode)
    expect(statusNode.className).toContain("sr-only")
    expect(statusNode.textContent).toBe("")

    await act(async () => {
      vi.advanceTimersByTime(100)
    })
    expect(searchVault).not.toHaveBeenCalled()
    expect(statusNode.textContent).toBe("")

    // 3. Debounce fires: request is now in-flight; status must STILL stay empty.
    await act(async () => {
      vi.advanceTimersByTime(50)
    })
    expect(searchVault).toHaveBeenCalledTimes(1)
    expect(statusNode.className).toContain("sr-only")
    expect(statusNode.textContent).toBe("")

    // 4. Resolve with 0 matches: SAME DOM node mutates from "" -> "0 matches in 0 files".
    await act(async () => {
      resolveFirst([])
    })
    expect(screen.getByRole("status")).toBe(statusNode)
    expect(statusNode.className).not.toContain("sr-only")
    expect(statusNode.textContent).toBe("0 matches in 0 files")

    // 5. Typing a new query clears status back to sr-only + "" until resolved with >=1 matches.
    fireEvent.input(input, { target: { value: "hero" } })
    expect(statusNode.className).toContain("sr-only")
    expect(statusNode.textContent).toBe("")

    await act(async () => {
      vi.advanceTimersByTime(150)
    })
    expect(searchVault).toHaveBeenCalledTimes(2)
    expect(statusNode.textContent).toBe("")

    await act(async () => {
      resolveSecond([
        {
          path: "chapters/ch01.md",
          matches: [
            { line: 4, text: "hero enters" },
            { line: 9, text: "hero speaks" },
          ],
        },
        {
          path: "chapters/ch02.md",
          matches: [{ line: 2, text: "hero exits" }],
        },
      ])
    })
    expect(screen.getByRole("status")).toBe(statusNode)
    expect(statusNode.className).not.toContain("sr-only")
    expect(statusNode.textContent).toBe("3 matches in 2 files")

    // 6. Short query (needsExplicitSubmit) resets status to empty until explicitly submitted.
    fireEvent.input(input, { target: { value: "Ke" } })
    expect(statusNode.className).toContain("sr-only")
    expect(statusNode.textContent).toBe("")
    await act(async () => {
      vi.advanceTimersByTime(200)
    })
    expect(searchVault).toHaveBeenCalledTimes(2)
    expect(statusNode.textContent).toBe("")

    // Explicit Enter runs the short search and mutates status on resolution.
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" })
    })
    expect(searchVault).toHaveBeenCalledTimes(3)
    expect(statusNode.className).toContain("sr-only")
    expect(statusNode.textContent).toBe("")

    await act(async () => {
      resolveThird([
        { path: "chapters/ch01.md", matches: [{ line: 1, text: "Ke hit" }] },
      ])
    })
    expect(screen.getByRole("status")).toBe(statusNode)
    expect(statusNode.className).not.toContain("sr-only")
    expect(statusNode.textContent).toBe("1 match in 1 file")
  })

  it("SearchPanel rapid typing ignores aborted/stale resolutions and never clears isSearching for the newer request", async () => {
    vi.useFakeTimers()

    let resolveFirst!: (results: VaultSearchResult[]) => void
    let rejectSecond!: (reason?: unknown) => void
    let resolveThird!: (results: VaultSearchResult[]) => void
    const signals: Array<AbortSignal | undefined> = []

    const searchVault = vi
      .fn<ApiClient["searchVault"]>()
      .mockImplementationOnce((_q, _cs, signal) => {
        signals.push(signal)
        return new Promise<VaultSearchResult[]>((res) => {
          resolveFirst = res
        })
      })
      .mockImplementationOnce((_q, _cs, signal) => {
        signals.push(signal)
        return new Promise<VaultSearchResult[]>((_res, rej) => {
          rejectSecond = rej
        })
      })
      .mockImplementationOnce((_q, _cs, signal) => {
        signals.push(signal)
        return new Promise<VaultSearchResult[]>((res) => {
          resolveThird = res
        })
      })

    const api = { searchVault } as unknown as ApiClient
    render(<SearchPanel api={api} onSelectDoc={vi.fn()} />)

    const statusNode = screen.getByRole("status")
    const alertNode = screen.getByRole("alert")
    const input = screen.getByLabelText("Search Vault")

    // Start request 1 ("alpha").
    fireEvent.input(input, { target: { value: "alpha" } })
    await act(async () => {
      vi.advanceTimersByTime(150)
    })
    expect(searchVault).toHaveBeenCalledTimes(1)
    expect(signals[0]?.aborted).toBe(false)

    // Rapidly type "beta" -> aborts request 1, schedules request 2.
    fireEvent.input(input, { target: { value: "beta" } })
    expect(signals[0]?.aborted).toBe(true)

    // Even if request 1 resolves late (ignoring AbortSignal), it must NOT write stale counts or clear isSearching.
    await act(async () => {
      resolveFirst([
        { path: "chapters/stale.md", matches: [{ line: 1, text: "stale alpha" }] },
      ])
    })
    expect(statusNode.className).toContain("sr-only")
    expect(statusNode.textContent).toBe("")
    expect(screen.queryByText("stale alpha")).toBeNull()

    // Let request 2 ("beta") start in-flight.
    await act(async () => {
      vi.advanceTimersByTime(150)
    })
    expect(searchVault).toHaveBeenCalledTimes(2)
    expect(signals[1]?.aborted).toBe(false)

    // Rapidly type "gamma" -> aborts request 2, schedules request 3.
    fireEvent.input(input, { target: { value: "gamma" } })
    expect(signals[1]?.aborted).toBe(true)

    // Request 2 rejects with AbortError -> must NOT set error or clear isSearching for "gamma".
    await act(async () => {
      rejectSecond(new DOMException("Aborted", "AbortError"))
    })
    expect(alertNode.textContent).toBe("")
    expect(statusNode.className).toContain("sr-only")
    expect(statusNode.textContent).toBe("")

    // Request 3 ("gamma") starts and resolves.
    await act(async () => {
      vi.advanceTimersByTime(150)
    })
    expect(searchVault).toHaveBeenCalledTimes(3)
    expect(statusNode.textContent).toBe("")

    await act(async () => {
      resolveThird([
        { path: "chapters/ch03.md", matches: [{ line: 7, text: "gamma hit" }] },
      ])
    })
    expect(screen.getByRole("status")).toBe(statusNode)
    expect(statusNode.className).not.toContain("sr-only")
    expect(statusNode.textContent).toBe("1 match in 1 file")
    expect(screen.getByText("gamma hit")).toBeTruthy()
    expect(alertNode.textContent).toBe("")
  })

  it("InlineFormError stays pre-mounted with role=alert and sr-only when empty/null, and mutates in place without remounting", () => {
    const { rerender } = render(<InlineFormError id="field-err" message="" />)

    const alertNode = screen.getByRole("alert")
    expect(alertNode.id).toBe("field-err")
    expect(alertNode.tagName).toBe("P")
    expect(alertNode.className).toBe("sr-only")
    expect(alertNode.hasAttribute("hidden")).toBe(false)
    expect(alertNode.style.display).not.toBe("none")
    expect(alertNode.textContent).toBe("")

    // Null message also keeps the same DOM node mounted and sr-only.
    rerender(<InlineFormError id="field-err" message={null} className="mb-2" />)
    expect(screen.getByRole("alert")).toBe(alertNode)
    expect(alertNode.className).toBe("sr-only")
    expect(alertNode.textContent).toBe("")

    // Non-empty message mutates text and visible classes on the SAME DOM node.
    rerender(
      <InlineFormError
        id="field-err"
        message="Enter a valid path."
        className="mb-2"
      />
    )
    expect(screen.getByRole("alert")).toBe(alertNode)
    expect(alertNode.className).toContain("text-xs")
    expect(alertNode.className).toContain("text-[var(--havoc-vermilion-ink)]")
    expect(alertNode.className).toContain("mb-2")
    expect(alertNode.className).not.toContain("sr-only")
    expect(alertNode.textContent).toBe("Enter a valid path.")

    // Clearing the message returns the SAME DOM node to sr-only with empty text.
    rerender(<InlineFormError id="field-err" message="" className="mb-2" />)
    expect(screen.getByRole("alert")).toBe(alertNode)
    expect(alertNode.className).toBe("sr-only")
    expect(alertNode.textContent).toBe("")
  })

  it("SplitScriptEditor pre-mounts the scan error alert live region and avoids duplicate role=alert on visual fallback", () => {
    render(
      <SplitScriptEditor
        markdown={SCRIPT_WITH_SCAN}
        activeProfile={null}
        activeBlockId={null}
        onChange={vi.fn()}
        onFocusBlock={vi.fn()}
        resolveAssetUrl={(ref) => `/assets/${ref}`}
        onUploadAsset={vi.fn()}
      />
    )

    const viewport = screen.getByRole("region", { name: "Page scan viewport" })
    const initialAlerts = within(viewport).getAllByRole("alert")
    expect(initialAlerts).toHaveLength(1)

    const liveAlert = initialAlerts[0]
    expect(liveAlert.getAttribute("aria-atomic")).toBe("true")
    expect(liveAlert.className).toContain("sr-only")
    expect(liveAlert.hasAttribute("hidden")).toBe(false)
    expect(liveAlert.textContent).toBe("")

    const img = within(viewport).getByRole("img", { name: /Page 01 \(page01\.png\)/ })
    fireEvent.error(img)

    // Still exactly ONE role="alert" inside the scan viewport (same pre-mounted node).
    const alertsAfterError = within(viewport).getAllByRole("alert")
    expect(alertsAfterError).toHaveLength(1)
    expect(alertsAfterError[0]).toBe(liveAlert)
    expect(liveAlert.textContent).toBe("Could not load ![[page01.png]]")

    // The visual fallback paragraph shows the same text without a duplicate role="alert".
    const matchingNodes = within(viewport).getAllByText(
      "Could not load ![[page01.png]]"
    )
    const visualFallback = matchingNodes.find((el) => el !== liveAlert)
    expect(visualFallback).toBeTruthy()
    expect(visualFallback?.tagName).toBe("P")
    expect(visualFallback?.getAttribute("role")).toBeNull()

    // Navigating to Page 02 resets imgFailed and clears the SAME pre-mounted alert live region.
    fireEvent.click(screen.getByRole("button", { name: "Next Page" }))
    expect(within(viewport).getAllByRole("alert")).toHaveLength(1)
    expect(within(viewport).getByRole("alert")).toBe(liveAlert)
    expect(liveAlert.textContent).toBe("")
  })
})
