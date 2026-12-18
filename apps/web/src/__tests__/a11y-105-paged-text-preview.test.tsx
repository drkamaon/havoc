import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, test } from "vitest"
import { PagedTextPreview } from "../components/PagedTextPreview"

async function readIndexCss(): Promise<string> {
  const fsModuleName = "node:fs"
  const fsMod = (await import(/* @vite-ignore */ fsModuleName)) as {
    readFileSync: (filePath: string, encoding: "utf8") => string
  }
  return fsMod.readFileSync("src/index.css", "utf8")
}

function extractMediaBlock(css: string, header: string): string {
  const start = css.indexOf(header)
  if (start === -1) return ""
  const openBrace = css.indexOf("{", start)
  if (openBrace === -1) return ""
  let depth = 0
  for (let i = openBrace; i < css.length; i++) {
    if (css[i] === "{") depth++
    else if (css[i] === "}") {
      depth--
      if (depth === 0) {
        return css.slice(openBrace + 1, i)
      }
    }
  }
  return ""
}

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
    expect(prevBtn.hasAttribute("disabled")).toBe(false)
    expect(prevBtn.getAttribute("aria-disabled")).toBe("true")
    expect(prevBtn.getAttribute("data-disabled")).toBe("")
    expect(nextBtn.hasAttribute("disabled")).toBe(false)
    expect(nextBtn.getAttribute("aria-disabled")).toBeNull()
    expect(jumpInput.value).toBe("1")
    expect(status.textContent).toBe("")
    expect(preview.querySelectorAll("[data-line]")).toHaveLength(40)

    preview.scrollTop = 120
    nextBtn.focus()
    fireEvent.click(nextBtn)

    expect(preview.scrollTop).toBe(0)
    expect(screen.getByText("Page 2 of 3 (Lines 41–80 of 95)")).toBeTruthy()
    expect(prevBtn.hasAttribute("disabled")).toBe(false)
    expect(prevBtn.getAttribute("aria-disabled")).toBeNull()
    expect(nextBtn.hasAttribute("disabled")).toBe(false)
    expect(nextBtn.getAttribute("aria-disabled")).toBeNull()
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
    expect(nextBtn.hasAttribute("disabled")).toBe(false)
    expect(nextBtn.getAttribute("aria-disabled")).toBe("true")
    expect(nextBtn.getAttribute("data-disabled")).toBe("")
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
    expect(prevBtn.hasAttribute("disabled")).toBe(false)
    expect(prevBtn.getAttribute("aria-disabled")).toBe("true")
    expect(prevBtn.getAttribute("data-disabled")).toBe("")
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

describe("Issue #111 (2cb10e0e): Keep boundary pagination buttons focusable with aria-disabled", () => {
  test("activating Next on page totalPages - 1 keeps focus on Next with aria-disabled and blocks repeated activation", async () => {
    const user = userEvent.setup()
    render(
      <PagedTextPreview
        lines={makeLines(95)}
        ariaLabel="Boundary preview"
        pageSize={40}
        lineDataAttr="data-line"
      />
    )

    const nextBtn = screen.getByRole<HTMLButtonElement>("button", {
      name: "Next preview page",
    })
    const prevBtn = screen.getByRole<HTMLButtonElement>("button", {
      name: "Previous preview page",
    })
    const status = screen.getByRole("status")

    // Advance from page 1 to page 2 (totalPages - 1).
    nextBtn.focus()
    await user.keyboard("{Enter}")
    expect(screen.getByText("Page 2 of 3 (Lines 41–80 of 95)")).toBeTruthy()
    expect(document.activeElement).toBe(nextBtn)

    // Activate Next on page totalPages - 1 -> lands on page 3, retains focus on Next.
    await user.keyboard("{Enter}")
    expect(screen.getByText("Page 3 of 3 (Lines 81–95 of 95)")).toBeTruthy()
    expect(document.activeElement).toBe(nextBtn)
    expect(nextBtn.hasAttribute("disabled")).toBe(false)
    expect(nextBtn.getAttribute("aria-disabled")).toBe("true")
    expect(nextBtn.getAttribute("data-disabled")).toBe("")
    expect(prevBtn.getAttribute("aria-disabled")).toBeNull()
    expect(status.textContent).toBe("Page 3 of 3, lines 81 to 95 of 95")

    // Pressing Enter, pressing Space, or clicking the aria-disabled Next button produces no page change or duplicate live-region update.
    const statusMutations: MutationRecord[] = []
    const observer = new MutationObserver((records) => {
      statusMutations.push(...records)
    })
    observer.observe(status, {
      childList: true,
      characterData: true,
      subtree: true,
    })

    await user.keyboard("{Enter}")
    await user.keyboard(" ")
    await user.click(nextBtn)
    observer.disconnect()

    expect(screen.getByText("Page 3 of 3 (Lines 81–95 of 95)")).toBeTruthy()
    expect(document.activeElement).toBe(nextBtn)
    expect(status.textContent).toBe("Page 3 of 3, lines 81 to 95 of 95")
    expect(statusMutations).toHaveLength(0)
  })

  test("activating Previous on page 2 keeps focus on Previous with aria-disabled and blocks repeated activation", async () => {
    const user = userEvent.setup()
    render(
      <PagedTextPreview
        lines={makeLines(95)}
        ariaLabel="Boundary preview"
        pageSize={40}
        lineDataAttr="data-line"
      />
    )

    const prevBtn = screen.getByRole<HTMLButtonElement>("button", {
      name: "Previous preview page",
    })
    const nextBtn = screen.getByRole<HTMLButtonElement>("button", {
      name: "Next preview page",
    })
    const status = screen.getByRole("status")

    // Move to page 2 first.
    await user.click(nextBtn)
    expect(screen.getByText("Page 2 of 3 (Lines 41–80 of 95)")).toBeTruthy()

    // Focus Previous and activate via Space -> lands on page 1, retains focus on Previous.
    prevBtn.focus()
    expect(document.activeElement).toBe(prevBtn)
    await user.keyboard(" ")

    expect(screen.getByText("Page 1 of 3 (Lines 1–40 of 95)")).toBeTruthy()
    expect(document.activeElement).toBe(prevBtn)
    expect(prevBtn.hasAttribute("disabled")).toBe(false)
    expect(prevBtn.getAttribute("aria-disabled")).toBe("true")
    expect(prevBtn.getAttribute("data-disabled")).toBe("")
    expect(nextBtn.getAttribute("aria-disabled")).toBeNull()
    expect(status.textContent).toBe("Page 1 of 3, lines 1 to 40 of 95")

    // Repeated Enter, Space, and click on aria-disabled Previous do not change page or mutate status.
    const statusMutations: MutationRecord[] = []
    const observer = new MutationObserver((records) => {
      statusMutations.push(...records)
    })
    observer.observe(status, {
      childList: true,
      characterData: true,
      subtree: true,
    })

    await user.keyboard("{Enter}")
    await user.keyboard(" ")
    await user.click(prevBtn)
    observer.disconnect()

    expect(screen.getByText("Page 1 of 3 (Lines 1–40 of 95)")).toBeTruthy()
    expect(document.activeElement).toBe(prevBtn)
    expect(status.textContent).toBe("Page 1 of 3, lines 1 to 40 of 95")
    expect(statusMutations).toHaveLength(0)
  })

  test("moves focus to the preview region when pagination unmounts while focused, without stealing external focus", () => {
    const { rerender } = render(
      <>
        <button type="button">Outside control</button>
        <PagedTextPreview
          lines={makeLines(95)}
          ariaLabel="Shrinking preview"
          pageSize={40}
        />
      </>
    )

    const preview = screen.getByRole("region", { name: "Shrinking preview" })
    const nextBtn = screen.getByRole<HTMLButtonElement>("button", {
      name: "Next preview page",
    })
    nextBtn.focus()
    expect(document.activeElement).toBe(nextBtn)

    // Shrinking content to 1 page unmounts pagination bar; focus transfers cleanly to <pre>.
    rerender(
      <>
        <button type="button">Outside control</button>
        <PagedTextPreview
          lines={makeLines(12)}
          ariaLabel="Shrinking preview"
          pageSize={40}
        />
      </>
    )

    expect(screen.queryByRole("button", { name: "Next preview page" })).toBeNull()
    expect(document.activeElement).toBe(preview)

    // Re-expand to 2 pages, focus outside control, then shrink again -> external focus is preserved.
    rerender(
      <>
        <button type="button">Outside control</button>
        <PagedTextPreview
          lines={makeLines(95)}
          ariaLabel="Shrinking preview"
          pageSize={40}
        />
      </>
    )
    const outsideBtn = screen.getByRole("button", { name: "Outside control" })
    outsideBtn.focus()
    expect(document.activeElement).toBe(outsideBtn)

    rerender(
      <>
        <button type="button">Outside control</button>
        <PagedTextPreview
          lines={makeLines(12)}
          ariaLabel="Shrinking preview"
          pageSize={40}
        />
      </>
    )

    expect(document.activeElement).toBe(outsideBtn)
  })

  test("index.css keeps disabled buttons at full opacity with muted tokens and GrayText in forced-colors", async () => {
    const css = await readIndexCss()
    const disabledRuleMatch = css.match(
      /\[data-slot="button"\]:is\(\[data-disabled\],\s*\[aria-disabled="true"\]\)\s*\{([^}]*)\}/
    )
    expect(disabledRuleMatch).not.toBeNull()
    const disabledRuleBody = disabledRuleMatch![1]
    expect(disabledRuleBody).toContain("opacity: 1")
    expect(disabledRuleBody).toContain("cursor: not-allowed")
    expect(disabledRuleBody).toContain("var(--ui-muted-foreground)")
    expect(disabledRuleBody).toMatch(/border-color:\s*var\(--/)

    const forcedColorsBlock = extractMediaBlock(
      css,
      "@media (forced-colors: active)"
    )
    const forcedDisabledMatch = forcedColorsBlock.match(
      /\[data-slot="button"\]:is\(:disabled,\s*\[data-disabled\],\s*\[aria-disabled="true"\]\)\s*\{([^}]*)\}/
    )
    expect(forcedDisabledMatch).not.toBeNull()
    const forcedDisabledBody = forcedDisabledMatch![1]
    expect(forcedDisabledBody).toContain("color: GrayText")
    expect(forcedDisabledBody).toContain("border-color: GrayText")
    expect(forcedDisabledBody).toContain("opacity: 1")
  })
})
