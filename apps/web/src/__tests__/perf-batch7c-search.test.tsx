import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  SearchPanel,
  shouldAutoSearchVault,
} from "../components/PrimarySideBar"
import type { ApiClient } from "../lib/api"

describe("Batch 7C SearchPanel CJK-aware client guard (ceca8d65)", () => {
  afterEach(() => {
    vi.useRealTimers()
    cleanup()
  })

  it("classifies auto-search eligibility accurately for ASCII, CJK, and multi-code-point queries", () => {
    expect(shouldAutoSearchVault("")).toBe(false)
    expect(shouldAutoSearchVault("   ")).toBe(false)
    expect(shouldAutoSearchVault("K")).toBe(false)
    expect(shouldAutoSearchVault("Ke")).toBe(false)
    expect(shouldAutoSearchVault("P1")).toBe(false)
    expect(shouldAutoSearchVault("Kei")).toBe(true)
    expect(shouldAutoSearchVault("p01")).toBe(true)
    expect(shouldAutoSearchVault("ケ")).toBe(true)
    expect(shouldAutoSearchVault("ケイ")).toBe(true)
    expect(shouldAutoSearchVault("あ")).toBe(true)
    expect(shouldAutoSearchVault("漢字")).toBe(true)
    expect(shouldAutoSearchVault("한")).toBe(true)
  })

  it("defers 1-2 char non-CJK queries until explicit Enter or Submit while auto-searching >=3 char and CJK queries", async () => {
    vi.useFakeTimers()
    const searchVault = vi.fn(
      async (query: string, _caseSensitive: boolean, _signal?: AbortSignal) => [
        {
          path: "chapters/ch01.md",
          matches: [{ line: 1, text: `Matched ${query}` }],
        },
      ]
    )
    const api = {
      searchVault,
    } as unknown as ApiClient

    render(<SearchPanel api={api} onSelectDoc={vi.fn()} />)
    const input = screen.getByLabelText("Search Vault")

    // 1. Typing 2-char ASCII "Ke" must NOT auto-fire after 150ms debounce.
    fireEvent.input(input, { target: { value: "Ke" } })
    await act(async () => {
      vi.advanceTimersByTime(200)
    })
    expect(searchVault).not.toHaveBeenCalled()
    expect(
      screen.getByText(/press Enter to search short terms/i)
    ).toBeTruthy()

    // 2. Typing 3-char ASCII "Kei" auto-fires after 150ms.
    fireEvent.input(input, { target: { value: "Kei" } })
    await act(async () => {
      vi.advanceTimersByTime(150)
    })
    expect(searchVault).toHaveBeenCalledTimes(1)
    expect(searchVault).toHaveBeenLastCalledWith(
      "Kei",
      false,
      expect.any(AbortSignal)
    )

    // 3. Typing 2-char Japanese katakana "ケイ" auto-fires after 150ms.
    fireEvent.input(input, { target: { value: "ケイ" } })
    await act(async () => {
      vi.advanceTimersByTime(150)
    })
    expect(searchVault).toHaveBeenCalledTimes(2)
    expect(searchVault).toHaveBeenLastCalledWith(
      "ケイ",
      false,
      expect.any(AbortSignal)
    )

    // 4. Typing 2-char ASCII "P1" does NOT auto-fire, but pressing Enter dispatches explicitly.
    fireEvent.input(input, { target: { value: "P1" } })
    await act(async () => {
      vi.advanceTimersByTime(200)
    })
    expect(searchVault).toHaveBeenCalledTimes(2)

    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" })
    })
    expect(searchVault).toHaveBeenCalledTimes(3)
    expect(searchVault).toHaveBeenLastCalledWith(
      "P1",
      false,
      expect.any(AbortSignal)
    )

    // 5. Clicking the explicit submit button also dispatches a short query.
    fireEvent.input(input, { target: { value: "S2" } })
    await act(async () => {
      vi.advanceTimersByTime(200)
    })
    expect(searchVault).toHaveBeenCalledTimes(3)

    const submitButton = screen.getByRole("button", { name: "Run search" })
    await act(async () => {
      fireEvent.click(submitButton)
    })
    expect(searchVault).toHaveBeenCalledTimes(4)
    expect(searchVault).toHaveBeenLastCalledWith(
      "S2",
      false,
      expect.any(AbortSignal)
    )
  })
})
