import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, test } from "vitest"
import { PagedTextPreview } from "../components/PagedTextPreview"

function makeLines(count: number, prefix = "Line"): string[] {
  return Array.from({ length: count }, (_, idx) => `${prefix} ${idx + 1}`)
}

afterEach(() => {
  cleanup()
})

describe("Issue #105: PagedTextPreview", () => {
  test("hides pagination controls for single-page content, renders phrasing-only wrapped markup, and handles empty state", () => {
    const { rerender } = render(
      <PagedTextPreview
        lines={[]}
        ariaLabel="Sample preview"
        emptyText="Nothing to preview."
        lang="vi"
        lineDataAttr="data-sample-line"
      />
    )

    const preview = screen.getByRole("region", { name: "Sample preview" })
    expect(preview.tagName).toBe("PRE")
    expect(preview.tabIndex).toBe(0)
    expect(preview.getAttribute("lang")).toBeNull()
    expect(preview.textContent).toBe("Nothing to preview.")
    expect(preview.className).toContain("whitespace-pre-wrap")
    expect(preview.className).toContain("break-words")
    expect(preview.className).toContain("overflow-x-hidden")
    expect(preview.className).toContain("overflow-y-auto")
    expect(preview.querySelectorAll("div")).toHaveLength(0)
    expect(screen.queryByRole("button", { name: "Next preview page" })).toBeNull()
    expect(screen.queryByLabelText("Go to page")).toBeNull()

    const status = screen.getByRole("status")
    expect(status.getAttribute("aria-live")).toBe("polite")
    expect(status.getAttribute("aria-atomic")).toBe("true")
    expect(status.textContent).toBe("")

    rerender(
      <PagedTextPreview
        lines={makeLines(40)}
        ariaLabel="Sample preview"
        emptyText="Nothing to preview."
        lang="vi"
        lineDataAttr="data-sample-line"
      />
    )

    expect(preview.getAttribute("lang")).toBe("vi")
    const spans = preview.querySelectorAll("[data-sample-line]")
    expect(spans).toHaveLength(40)
    for (const span of spans) {
      expect(span.tagName).toBe("SPAN")
    }
    expect(preview.querySelectorAll("div")).toHaveLength(0)
    expect(screen.queryByRole("button", { name: "Next preview page" })).toBeNull()
  })

  test("supports Previous, Next, and jump-to-page navigation with clamping, scrollTop reset, and polite announcements without moving focus", () => {
    render(
      <PagedTextPreview
        lines={makeLines(95)}
        ariaLabel="Paged preview"
        pageSize={40}
        lineDataAttr="data-line"
      />
    )

    const preview = screen.getByRole("region", { name: "Paged preview" })
    const prevBtn = screen.getByRole<HTMLButtonElement>("button", {
      name: "Previous preview page",
    })
    const nextBtn = screen.getByRole<HTMLButtonElement>("button", {
      name: "Next preview page",
    })
    const jumpInput = screen.getByLabelText<HTMLInputElement>("Go to page")
    const status = screen.getByRole("status")

    expect(screen.getByText("Page 1 of 3 (Lines 1–40 of 95)")).toBeTruthy()
    expect(prevBtn.disabled).toBe(true)
    expect(nextBtn.disabled).toBe(false)
    expect(jumpInput.value).toBe("1")
    expect(status.textContent).toBe("")
    expect(preview.querySelectorAll("[data-line]")).toHaveLength(40)

    preview.scrollTop = 120
    nextBtn.focus()
    fireEvent.click(nextBtn)

    expect(preview.scrollTop).toBe(0)
    expect(screen.getByText("Page 2 of 3 (Lines 41–80 of 95)")).toBeTruthy()
    expect(prevBtn.disabled).toBe(false)
    expect(nextBtn.disabled).toBe(false)
    expect(jumpInput.value).toBe("2")
    expect(status.textContent).toBe("Page 2 of 3, lines 41 to 80 of 95")
    expect(document.activeElement).toBe(nextBtn)

    // Jump above max via Enter clamps to last page and keeps focus on input.
    preview.scrollTop = 90
    jumpInput.focus()
    fireEvent.input(jumpInput, { target: { value: "99" } })
    fireEvent.keyDown(jumpInput, { key: "Enter" })

    expect(preview.scrollTop).toBe(0)
    expect(screen.getByText("Page 3 of 3 (Lines 81–95 of 95)")).toBeTruthy()
    expect(preview.querySelectorAll("[data-line]")).toHaveLength(15)
    expect(nextBtn.disabled).toBe(true)
    expect(jumpInput.value).toBe("3")
    expect(status.textContent).toBe("Page 3 of 3, lines 81 to 95 of 95")
    expect(document.activeElement).toBe(jumpInput)

    // Invalid empty input on blur reverts to current page without changing page.
    fireEvent.input(jumpInput, { target: { value: "" } })
    fireEvent.blur(jumpInput)
    expect(jumpInput.value).toBe("3")
    expect(screen.getByText("Page 3 of 3 (Lines 81–95 of 95)")).toBeTruthy()

    // Jump below 1 via change clamps to page 1.
    fireEvent.change(jumpInput, { target: { value: "0" } })
    expect(screen.getByText("Page 1 of 3 (Lines 1–40 of 95)")).toBeTruthy()
    expect(jumpInput.value).toBe("1")
    expect(prevBtn.disabled).toBe(true)
    expect(status.textContent).toBe("Page 1 of 3, lines 1 to 40 of 95")
  })

  test("clamps page when lines shrink, resets on resetKey change, and preserves per-line phrasing lang spans", () => {
    const getLineLang = (idx: number) =>
      idx % 2 === 0 ? "ja" : "vi"

    const { rerender } = render(
      <PagedTextPreview
        lines={makeLines(120, "DocA")}
        ariaLabel="Multilingual preview"
        getLineLang={getLineLang}
        lineDataAttr="data-ml-line"
        resetKey="doc-a"
      />
    )

    const preview = screen.getByRole("region", { name: "Multilingual preview" })
    expect(preview.querySelectorAll("div")).toHaveLength(0)
    expect(preview.querySelectorAll('span[lang="ja"]')).toHaveLength(20)
    expect(preview.querySelectorAll('span[lang="vi"]')).toHaveLength(20)

    const jumpInput = screen.getByLabelText<HTMLInputElement>("Go to page")
    fireEvent.change(jumpInput, { target: { value: "3" } })
    expect(screen.getByText("Page 3 of 3 (Lines 81–120 of 120)")).toBeTruthy()

    // Shrinking lines clamps current page down to page 2 without empty slice.
    rerender(
      <PagedTextPreview
        lines={makeLines(55, "DocA")}
        ariaLabel="Multilingual preview"
        getLineLang={getLineLang}
        lineDataAttr="data-ml-line"
        resetKey="doc-a"
      />
    )
    expect(screen.getByText("Page 2 of 2 (Lines 41–55 of 55)")).toBeTruthy()
    expect(preview.querySelectorAll("[data-ml-line]")).toHaveLength(15)
    expect(jumpInput.value).toBe("2")

    // Changing resetKey resets to page 1, scrollTop 0, and clears announcement.
    preview.scrollTop = 75
    rerender(
      <PagedTextPreview
        lines={makeLines(100, "DocB")}
        ariaLabel="Multilingual preview"
        getLineLang={getLineLang}
        lineDataAttr="data-ml-line"
        resetKey="doc-b"
      />
    )
    expect(preview.scrollTop).toBe(0)
    expect(screen.getByText("Page 1 of 3 (Lines 1–40 of 100)")).toBeTruthy()
    expect(preview.textContent).toContain("DocB 1")
    expect(screen.getByRole("status").textContent).toBe("")
    expect(preview.querySelectorAll("div")).toHaveLength(0)
  })
})
