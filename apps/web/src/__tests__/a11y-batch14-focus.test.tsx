import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import * as React from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { parseComicScript } from "@havoc/shared/script-format"
import { App, canRenderJumpTargetInSplit, resolveJumpTarget } from "../App"
import { MarkdownCodeView } from "../components/MarkdownCodeView"
import { SplitScriptEditor } from "../components/SplitScriptEditor"
import { TitleBar } from "../components/TitleBar"
import { LexicalObsidianEditor } from "../editor/LexicalObsidianEditor"
import { createMemoryApiClient } from "../lib/api"
import { getBlockByIdMap } from "../lib/blockIndex"
import { documentEngine } from "../lib/documentEngine"
import {
  clearPendingPanelFocusHandoff,
  clearSuppressedFloatingFocus,
} from "../lib/panelFocus"
import { defaultPanelLayout } from "../lib/panelLayout"

const SAMPLE_CHAPTER = `---
chapter: ch01
src: ja
tgt: vi
status: draft
tags:
  - comic-tl
---

## Page 01

### p01_001 \`bubble\`
> テスト

[n]Xin chào
`

const INDEX_NOTE = `# Vault Index

Open chapter [[chapters/ch01|Chapter 1]] or read [[notes/second|Second Note]] or try [[notes/missing|Missing Target]].
`

const SECOND_NOTE = `# Second Note

Follow-up note body in rich mode.
`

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

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  })
}

describe("Issue #13 (e76c61c4): Preserve focus with aria-disabled history buttons and wikilink editor handoff", () => {
  beforeEach(() => {
    window.localStorage.clear()
    clearPendingPanelFocusHandoff()
    clearSuppressedFloatingFocus()
    setViewportWidth(1280)
  })

  afterEach(() => {
    clearPendingPanelFocusHandoff()
    clearSuppressedFloatingFocus()
    setViewportWidth(1280)
    vi.restoreAllMocks()
  })

  test("1. Wikilink activation transitioning Rich -> Split hands focus to #main-editor and SplitScriptEditor without dropping to document.body", async () => {
    const api = createMemoryApiClient({
      docs: {
        "notes/index.md": INDEX_NOTE,
        "chapters/ch01.md": SAMPLE_CHAPTER,
      },
    })

    render(<App apiClient={api} collabEnabled={false} />)

    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("index.md", undefined, { timeout: 5000 }))

    const chapterLink = await screen.findByTitle(
      "Open [[chapters/ch01]]",
      undefined,
      { timeout: 5000 }
    )
    act(() => {
      chapterLink.focus()
    })
    expect(document.activeElement).toBe(chapterLink)

    const mainEditor = document.getElementById("main-editor")!
    const focusTargets: (Element | null)[] = []
    const onFocusIn = (e: FocusEvent) => {
      focusTargets.push(e.target as Element | null)
    }
    const lostFocusEvents: FocusEvent[] = []
    const onFocusOut = (e: FocusEvent) => {
      if (e.relatedTarget === null) lostFocusEvents.push(e)
    }
    document.addEventListener("focusin", onFocusIn)
    document.addEventListener("focusout", onFocusOut)

    try {
      act(() => {
        fireEvent.click(chapterLink)
      })

      const tlInput = await screen.findByLabelText<HTMLTextAreaElement>(
        "TL for p01_001",
        undefined,
        { timeout: 5000 }
      )
      expect(mainEditor.contains(tlInput)).toBe(true)

      await waitFor(
        () => {
          expect(document.activeElement).toBe(tlInput)
        },
        { timeout: 5000 }
      )
      expect(document.activeElement).not.toBe(document.body)
      expect(focusTargets).toContain(mainEditor)
      expect(focusTargets).toContain(tlInput)
      expect(focusTargets).not.toContain(document.body)
      expect(lostFocusEvents).toHaveLength(0)
    } finally {
      document.removeEventListener("focusin", onFocusIn)
      document.removeEventListener("focusout", onFocusOut)
    }
  })

  test("2. Wikilink activation transitioning Rich -> Rich hands focus to the new rich editor, and unmatched wikilinks keep focus on the wikilink button", async () => {
    const api = createMemoryApiClient({
      docs: {
        "notes/index.md": INDEX_NOTE,
        "notes/second.md": SECOND_NOTE,
      },
    })

    render(<App apiClient={api} collabEnabled={false} />)

    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("index.md", undefined, { timeout: 5000 }))

    // Missing target: do not call openDocument, keep focus on the wikilink button.
    const missingLink = await screen.findByTitle(
      "Open [[notes/missing]]",
      undefined,
      { timeout: 5000 }
    )
    act(() => {
      missingLink.focus()
      fireEvent.click(missingLink)
    })
    expect(document.activeElement).toBe(missingLink)
    expect(document.activeElement).not.toBe(document.body)
    expect(screen.getByTitle("notes/index.md")).toBeTruthy()

    // Valid plain-note target: Rich -> Rich remount hands focus to #main-editor -> Rich text editor.
    const secondLink = screen.getByTitle("Open [[notes/second]]")
    act(() => {
      secondLink.focus()
      fireEvent.click(secondLink)
    })

    await waitFor(
      () => {
        expect(screen.getByTitle("notes/second.md")).toBeTruthy()
      },
      { timeout: 5000 }
    )

    const mainEditor = document.getElementById("main-editor")!
    await waitFor(
      () => {
        const richEditor = screen.getByLabelText("Rich text editor")
        expect(mainEditor.contains(richEditor)).toBe(true)
        expect(document.activeElement).toBe(richEditor)
      },
      { timeout: 5000 }
    )
    expect(document.activeElement).not.toBe(document.body)
  })

  test("3. Go Back and Go Forward retain focus with aria-disabled='true' when reaching history boundaries and ignore repeat activations", async () => {
    const api = createMemoryApiClient({
      docs: {
        "chapters/ch01.md": SAMPLE_CHAPTER,
        "notes/second.md": SECOND_NOTE,
      },
    })

    render(<App apiClient={api} collabEnabled={false} />)

    const goBackBtn = screen.getByLabelText<HTMLButtonElement>("Go Back")
    const goForwardBtn = screen.getByLabelText<HTMLButtonElement>("Go Forward")

    // Initially at both boundaries: aria-disabled="true", no native disabled attribute.
    expect(goBackBtn.getAttribute("aria-disabled")).toBe("true")
    expect(goBackBtn.hasAttribute("disabled")).toBe(false)
    expect(goForwardBtn.getAttribute("aria-disabled")).toBe("true")
    expect(goForwardBtn.hasAttribute("disabled")).toBe(false)

    // Open ch01.md then second.md to populate back history.
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(
      await screen.findByText("ch01.md", undefined, { timeout: 5000 })
    )
    await waitFor(
      () => {
        expect(screen.getByTitle("chapters/ch01.md")).toBeTruthy()
      },
      { timeout: 5000 }
    )

    if (!screen.queryByLabelText("Explorer Panel")) {
      fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    }
    fireEvent.click(
      await screen.findByText("second.md", undefined, { timeout: 5000 })
    )
    await waitFor(
      () => {
        expect(screen.getByTitle("notes/second.md")).toBeTruthy()
      },
      { timeout: 5000 }
    )

    expect(goBackBtn.getAttribute("aria-disabled")).toBe("false")
    expect(goBackBtn.hasAttribute("disabled")).toBe(false)

    // Activate Go Back at the last back entry (canGoBack: true -> false).
    act(() => {
      goBackBtn.focus()
      fireEvent.click(goBackBtn)
    })

    await waitFor(() => {
      expect(screen.getByTitle("chapters/ch01.md")).toBeTruthy()
    })
    expect(goBackBtn.getAttribute("aria-disabled")).toBe("true")
    expect(goBackBtn.hasAttribute("disabled")).toBe(false)
    expect(document.activeElement).toBe(goBackBtn)
    expect(document.activeElement).not.toBe(document.body)

    // Further clicks and Enter/Space activations while aria-disabled="true" are no-ops.
    const user = userEvent.setup()
    await user.click(goBackBtn)
    await user.keyboard("{Enter}")
    await user.keyboard(" ")
    expect(screen.getByTitle("chapters/ch01.md")).toBeTruthy()
    expect(document.activeElement).toBe(goBackBtn)

    // Go Forward is now enabled; activating it reaches forward boundary (canGoForward: true -> false).
    expect(goForwardBtn.getAttribute("aria-disabled")).toBe("false")
    expect(goForwardBtn.hasAttribute("disabled")).toBe(false)

    act(() => {
      goForwardBtn.focus()
    })
    await user.keyboard("{Enter}")

    await waitFor(() => {
      expect(screen.getByTitle("notes/second.md")).toBeTruthy()
    })
    expect(goForwardBtn.getAttribute("aria-disabled")).toBe("true")
    expect(goForwardBtn.hasAttribute("disabled")).toBe(false)
    expect(document.activeElement).toBe(goForwardBtn)
    expect(document.activeElement).not.toBe(document.body)

    // Further activations on Go Forward while aria-disabled="true" are no-ops.
    await user.click(goForwardBtn)
    await user.keyboard("{Enter}")
    await user.keyboard(" ")
    expect(screen.getByTitle("notes/second.md")).toBeTruthy()
    expect(document.activeElement).toBe(goForwardBtn)
  })

  test("4. TitleBar guards onGoBack and onGoForward callbacks on click, Enter, and Space when aria-disabled='true'", async () => {
    const user = userEvent.setup()
    const onGoBack = vi.fn()
    const onGoForward = vi.fn()

    const baseProps: React.ComponentProps<typeof TitleBar> = {
      theme: "cutting-mat",
      activeDocPath: "chapters/ch01.md",
      mode: "split",
      cursorLine: 1,
      cursorCol: 1,
      pageIndex: 0,
      pageCount: 1,
      activeBlockId: null,
      issueCount: 0,
      syncStatus: "offline",
      peers: [],
      notifications: [],
      canGoBack: false,
      canGoForward: false,
      panelLayout: defaultPanelLayout(),
      onMenuAction: () => {},
      onGoBack,
      onGoForward,
      onOpenQuickOpen: () => {},
      onClearNotifications: () => {},
    }

    const { rerender } = render(<TitleBar {...baseProps} />)

    const goBackBtn = screen.getByLabelText<HTMLButtonElement>("Go Back")
    const goForwardBtn = screen.getByLabelText<HTMLButtonElement>("Go Forward")

    expect(goBackBtn.getAttribute("aria-disabled")).toBe("true")
    expect(goBackBtn.hasAttribute("disabled")).toBe(false)
    expect(goForwardBtn.getAttribute("aria-disabled")).toBe("true")
    expect(goForwardBtn.hasAttribute("disabled")).toBe(false)

    // Focusable and click/keyboard-guarded while disabled.
    act(() => {
      goBackBtn.focus()
    })
    await user.click(goBackBtn)
    await user.keyboard("{Enter}")
    await user.keyboard(" ")

    act(() => {
      goForwardBtn.focus()
    })
    await user.click(goForwardBtn)
    await user.keyboard("{Enter}")
    await user.keyboard(" ")

    expect(document.activeElement).toBe(goForwardBtn)
    expect(onGoBack).not.toHaveBeenCalled()
    expect(onGoForward).not.toHaveBeenCalled()

    // Enabled state dispatches callbacks and preserves focus across canGoBack true -> false.
    rerender(<TitleBar {...baseProps} canGoBack={true} canGoForward={true} />)
    expect(goBackBtn.getAttribute("aria-disabled")).toBe("false")
    expect(goForwardBtn.getAttribute("aria-disabled")).toBe("false")

    act(() => {
      goBackBtn.focus()
    })
    await user.keyboard("{Enter}")
    expect(onGoBack).toHaveBeenCalledTimes(1)

    rerender(<TitleBar {...baseProps} canGoBack={false} canGoForward={true} />)
    expect(goBackBtn.getAttribute("aria-disabled")).toBe("true")
    expect(goBackBtn.hasAttribute("disabled")).toBe(false)
    expect(document.activeElement).toBe(goBackBtn)
    expect(document.activeElement).not.toBe(document.body)

    await user.click(goBackBtn)
    await user.keyboard("{Enter}")
    await user.keyboard(" ")
    expect(onGoBack).toHaveBeenCalledTimes(1)
  })

  test("5. CSS styles aria-disabled .havoc-icon-btn in both base stylesheet and @media (forced-colors: active)", async () => {
    const css = await readIndexCss()
    const forcedColorsBlock = extractMediaBlock(
      css,
      "@media (forced-colors: active)"
    )

    // Base styles suppress hover on disabled/aria-disabled icon buttons and apply disabled visuals
    expect(css).toMatch(
      /\.havoc-icon-btn:hover:not\(:disabled,\s*\[aria-disabled="true"\]\)\s*\{/
    )
    expect(css).toMatch(
      /\.havoc-icon-btn:is\(:disabled,\s*\[aria-disabled="true"\]\)\s*\{[^}]*background:\s*transparent;[^}]*color:\s*var\(--ui-muted-foreground\);[^}]*cursor:\s*not-allowed;[^}]*opacity:\s*1;/s
    )

    // Forced-colors layer maps disabled/aria-disabled icon buttons to GrayText at opacity 1
    expect(forcedColorsBlock).toMatch(
      /\.havoc-icon-btn:is\(:disabled,\s*\[aria-disabled="true"\]\)\s*\{[^}]*color:\s*GrayText;[^}]*opacity:\s*1;/s
    )
  })
})

const SCRIPT_WITH_MALFORMED_HEADINGS = [
  "---",
  "chapter: ch01",
  "src: ja",
  "tgt: vi",
  "status: draft",
  "---",
  "",
  "### bad before page",
  "",
  "## Page 01",
  "",
  "### bad before blocks",
  "",
  "### p01_001 `bubble`",
  "> テスト",
  "",
  "[n]Xin chào",
  "",
  "### bad after block",
  "",
  "## Notes",
  "Raw unrendered note line",
  "",
].join("\n")

const SECOND_SCRIPT_WITH_MALFORMED = [
  "---",
  "chapter: ch02",
  "src: ja",
  "tgt: vi",
  "status: draft",
  "---",
  "",
  "### crossfile_malformed_token ???",
  "",
  "## Page 01",
  "",
  "### p01_001 `bubble`",
  "> 次",
  "",
  "[n]Trang sau",
  "",
].join("\n")

const SCRIPT_WITH_BROKEN_FRONTMATTER = [
  "---",
  "chapter: [unclosed",
  "src: ja",
  "tgt: vi",
  "status: draft",
  "---",
  "",
  "## Page 01",
  "",
  "### p01_001 `bubble`",
  "> テスト",
  "",
  "[n]Xin chào",
  "",
].join("\n")

const SCRIPT_MISSING_CHAPTER = [
  "---",
  "src: ja",
  "tgt: vi",
  "status: draft",
  "---",
  "",
  "## Page 01",
  "",
  "### p01_001 `bubble`",
  "> テスト",
  "",
  "[n]Xin chào hợp lệ",
  "",
].join("\n")

const EMPTY_PAGES_SCRIPT = [
  "---",
  "chapter: ch01",
  "src: ja",
  "tgt: vi",
  "status: draft",
  "---",
  "",
].join("\n")

describe("Issue #91 (4d14a979): Switch Split mode jumps to Code mode for unrendered lines and announce mode switch", () => {
  beforeEach(() => {
    window.localStorage.clear()
    clearPendingPanelFocusHandoff()
    clearSuppressedFloatingFocus()
    setViewportWidth(1280)
  })

  afterEach(() => {
    clearPendingPanelFocusHandoff()
    clearSuppressedFloatingFocus()
    setViewportWidth(1280)
    vi.restoreAllMocks()
  })

  test("1. canRenderJumpTargetInSplit distinguishes rendered Split controls from unrendered/malformed lines without flattening bodyLines", () => {
    const doc = parseComicScript(SCRIPT_WITH_MALFORMED_HEADINGS)
    const map = getBlockByIdMap(doc)
    // Verify canRenderJumpTargetInSplit never touches or flattens doc.bodyLines
    let bodyLinesAccessed = false
    Object.defineProperty(doc, "bodyLines", {
      configurable: true,
      get() {
        bodyLinesAccessed = true
        return undefined
      },
    })

    // Valid lines inside rendered block p01_001 (heading, source, TL) stay in Split
    for (const line of [14, 15, 17]) {
      const target = { line }
      const resolved = resolveJumpTarget(doc, target, map, documentEngine)
      expect(
        canRenderJumpTargetInSplit(
          doc,
          resolved,
          target,
          SCRIPT_WITH_MALFORMED_HEADINGS,
          map,
          documentEngine
        )
      ).toBe(true)
    }

    // Valid frontmatter line without frontmatterError stays in Split
    const fmTarget = { line: 2 }
    const fmResolved = resolveJumpTarget(doc, fmTarget, map, documentEngine)
    expect(
      canRenderJumpTargetInSplit(
        doc,
        fmResolved,
        fmTarget,
        SCRIPT_WITH_MALFORMED_HEADINGS,
        map,
        documentEngine
      )
    ).toBe(true)

    // Unrendered lines must return false: malformed ### before Page 01 (8),
    // ## Page 01 heading (10), malformed ### inside Page 01 before blocks (12),
    // malformed ### inside Page 01 after valid block (19), ## Notes (21), raw note line (22)
    for (const line of [8, 10, 12, 19, 21, 22]) {
      const target = { line }
      const resolved = resolveJumpTarget(doc, target, map, documentEngine)
      expect(
        canRenderJumpTargetInSplit(
          doc,
          resolved,
          target,
          SCRIPT_WITH_MALFORMED_HEADINGS,
          map,
          documentEngine
        )
      ).toBe(false)
    }

    // Broken frontmatter (doc.frontmatterError) cannot be rendered in Split
    const brokenDoc = parseComicScript(SCRIPT_WITH_BROKEN_FRONTMATTER)
    const brokenMap = getBlockByIdMap(brokenDoc)
    const brokenTarget = { line: 1, message: brokenDoc.frontmatterError }
    const brokenResolved = resolveJumpTarget(
      brokenDoc,
      brokenTarget,
      brokenMap,
      documentEngine
    )
    expect(brokenDoc.frontmatterError).toBeTruthy()
    expect(
      canRenderJumpTargetInSplit(
        brokenDoc,
        brokenResolved,
        brokenTarget,
        SCRIPT_WITH_BROKEN_FRONTMATTER,
        brokenMap,
        documentEngine
      )
    ).toBe(false)
    expect(bodyLinesAccessed).toBe(false)
  })

  test("2. Validator jumps to malformed ### headings (before Page 01, inside Page 01 before blocks, and inside Page 01 after a valid block) switch Split -> Code, focus exact lines, and announce via polite role=status", async () => {
    const api = createMemoryApiClient({
      docs: {
        "chapters/ch01.md": SCRIPT_WITH_MALFORMED_HEADINGS,
      },
    })

    render(<App apiClient={api} collabEnabled={false} />)

    const modeStatus = screen.getByTestId("mode-switch-status")
    expect(modeStatus.getAttribute("role")).toBe("status")
    expect(modeStatus.getAttribute("aria-live")).toBe("polite")
    expect(modeStatus.getAttribute("aria-atomic")).toBe("true")
    expect(modeStatus.className).toContain("sr-only")
    expect(modeStatus.textContent).toBe("")

    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    await screen.findByLabelText("TL for p01_001")

    const assertValidatorSwitchToLine = async (
      headingSnippet: string,
      expectedLine: number
    ) => {
      fireEvent.click(screen.getByLabelText(/Panel: Proof Validator/))
      const validatorPanel = await screen.findByLabelText(
        "Proof Validator Panel"
      )
      const issueBtn = await within(validatorPanel).findByRole("button", {
        name: new RegExp(headingSnippet, "i"),
      })
      fireEvent.click(issueBtn)

      const sourceBox = await screen.findByLabelText<HTMLTextAreaElement>(
        "Obsidian Markdown Source"
      )
      await waitFor(() => {
        expect(document.activeElement).toBe(sourceBox)
        expect(
          sourceBox.value
            .slice(sourceBox.selectionStart, sourceBox.selectionStart + 30)
            .startsWith(headingSnippet)
        ).toBe(true)
        expect(modeStatus.textContent).toBe(
          `Switched to Code mode at line ${expectedLine}`
        )
      })
    }

    // A. Malformed ### heading before Page 01 (Ln 8)
    await assertValidatorSwitchToLine("### bad before page", 8)

    // Switch back to Split -> announcement resets, and jumping to Ln 8 again re-announces
    fireEvent.click(screen.getByRole("button", { name: "Split" }))
    await screen.findByLabelText("TL for p01_001")
    await waitFor(() => {
      expect(modeStatus.textContent).toBe("")
    })
    await assertValidatorSwitchToLine("### bad before page", 8)

    // B. Malformed ### heading inside Page 01 before any block (Ln 12)
    fireEvent.click(screen.getByRole("button", { name: "Split" }))
    await screen.findByLabelText("TL for p01_001")
    await assertValidatorSwitchToLine("### bad before blocks", 12)

    // C. Malformed ### heading inside Page 01 after a valid block (Ln 19)
    fireEvent.click(screen.getByRole("button", { name: "Split" }))
    await screen.findByLabelText("TL for p01_001")
    await assertValidatorSwitchToLine("### bad after block", 19)
  })

  test("3. Search jumps to malformed/unrendered lines (same-file and cross-file) switch Split -> Code and focus Markdown textarea at the exact line", async () => {
    const api = createMemoryApiClient({
      docs: {
        "chapters/ch01.md": SCRIPT_WITH_MALFORMED_HEADINGS,
        "chapters/ch02.md": SECOND_SCRIPT_WITH_MALFORMED,
      },
    })

    render(<App apiClient={api} collabEnabled={false} />)
    const modeStatus = screen.getByTestId("mode-switch-status")

    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    await screen.findByLabelText("TL for p01_001")

    // Same-file search hit on unrendered raw note line (Ln 22)
    fireEvent.click(screen.getByLabelText("Panel: Search"))
    const searchInput = await screen.findByLabelText("Search Vault")
    fireEvent.input(searchInput, {
      target: { value: "Raw unrendered note line" },
    })
    const sameFileHit = await screen.findByRole("button", {
      name: /Raw unrendered note line/,
    })
    fireEvent.click(sameFileHit)

    const sourceBox1 = await screen.findByLabelText<HTMLTextAreaElement>(
      "Obsidian Markdown Source"
    )
    await waitFor(() => {
      expect(document.activeElement).toBe(sourceBox1)
      expect(
        sourceBox1.value
          .slice(sourceBox1.selectionStart, sourceBox1.selectionStart + 24)
          .startsWith("Raw unrendered note line")
      ).toBe(true)
      expect(modeStatus.textContent).toBe("Switched to Code mode at line 22")
    })

    // Return to Split on ch01.md, then cross-file search jump to malformed line in ch02.md (Ln 8)
    fireEvent.click(screen.getByRole("button", { name: "Split" }))
    await screen.findByLabelText("TL for p01_001")

    fireEvent.click(screen.getByLabelText("Panel: Search"))
    const searchInput2 = await screen.findByLabelText("Search Vault")
    fireEvent.input(searchInput2, {
      target: { value: "crossfile_malformed_token" },
    })
    const crossFileHit = await screen.findByRole("button", {
      name: /crossfile_malformed_token/,
    })
    fireEvent.click(crossFileHit)

    const sourceBox2 = await screen.findByLabelText<HTMLTextAreaElement>(
      "Obsidian Markdown Source"
    )
    await waitFor(() => {
      expect(screen.getByTitle("chapters/ch02.md")).toBeTruthy()
      expect(document.activeElement).toBe(sourceBox2)
      expect(
        sourceBox2.value
          .slice(sourceBox2.selectionStart, sourceBox2.selectionStart + 35)
          .startsWith("### crossfile_malformed_token ???")
      ).toBe(true)
      expect(modeStatus.textContent).toBe("Switched to Code mode at line 8")
    })
  })

  test("4. Valid block and valid frontmatter jumps stay in Split mode without announcing a Code mode switch, while broken frontmatter switches to Code mode", async () => {
    const api = createMemoryApiClient({
      docs: {
        "chapters/ch01.md": SCRIPT_MISSING_CHAPTER,
        "chapters/broken-fm.md": SCRIPT_WITH_BROKEN_FRONTMATTER,
      },
    })

    render(<App apiClient={api} collabEnabled={false} />)
    const modeStatus = screen.getByTestId("mode-switch-status")

    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    await screen.findByLabelText("TL for p01_001")

    // Valid frontmatter issue (!doc.frontmatterError) stays in Split and focuses Chapter ID
    fireEvent.click(screen.getByLabelText(/Panel: Proof Validator/))
    const validatorPanel = await screen.findByLabelText("Proof Validator Panel")
    const fmIssueBtn = await within(validatorPanel).findByRole("button", {
      name: /frontmatter key 'chapter'/i,
    })
    fireEvent.click(fmIssueBtn)

    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText("Chapter ID"))
    })
    expect(screen.queryByLabelText("Obsidian Markdown Source")).toBeNull()
    expect(modeStatus.textContent).toBe("")

    // Valid block search jump stays in Split and focuses TL for p01_001
    fireEvent.click(screen.getByLabelText("Panel: Search"))
    const searchInput = await screen.findByLabelText("Search Vault")
    fireEvent.input(searchInput, { target: { value: "Xin chào hợp lệ" } })
    const validHit = await screen.findByRole("button", {
      name: /Xin chào hợp lệ/,
    })
    fireEvent.click(validHit)

    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByLabelText("TL for p01_001")
      )
    })
    expect(screen.queryByLabelText("Obsidian Markdown Source")).toBeNull()
    expect(modeStatus.textContent).toBe("")

    // Broken frontmatter (doc.frontmatterError) switches Split -> Code at Ln 1
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("broken-fm.md"))
    await screen.findByLabelText("TL for p01_001")

    fireEvent.click(screen.getByLabelText(/Panel: Proof Validator/))
    const brokenValidatorPanel = await screen.findByLabelText(
      "Proof Validator Panel"
    )
    const brokenFmBtn = await within(brokenValidatorPanel).findByRole(
      "button",
      { name: /Malformed YAML frontmatter/i }
    )
    fireEvent.click(brokenFmBtn)

    const sourceBox = await screen.findByLabelText<HTMLTextAreaElement>(
      "Obsidian Markdown Source"
    )
    await waitFor(() => {
      expect(document.activeElement).toBe(sourceBox)
      expect(sourceBox.selectionStart).toBe(0)
      expect(modeStatus.textContent).toBe("Switched to Code mode at line 1")
    })
  })

  test("5. SplitScriptEditor focusTarget without frontmatterField never focuses frontmatter inputs or buttons", async () => {
    const emptyDoc = parseComicScript(EMPTY_PAGES_SCRIPT)
    const focusReq = { seq: 1, line: 8, consumed: false }

    render(
      <main id="main-editor" tabIndex={-1}>
        <SplitScriptEditor
          parsedDoc={emptyDoc}
          markdown={EMPTY_PAGES_SCRIPT}
          activeBlockId={null}
          activeProfile={null}
          focusRequest={focusReq}
          pageIndex={0}
          zoom={100}
          onPageIndexChange={() => {}}
          onZoomChange={() => {}}
          resolveAssetUrl={(ref) => ref}
          onUploadAsset={async () => ({ path: "", name: "" })}
          onChange={() => {}}
          onFocusBlock={() => {}}
        />
      </main>
    )

    const mainEditor = document.getElementById("main-editor")!
    await waitFor(() => {
      expect(focusReq.consumed).toBe(true)
      expect(document.activeElement).toBe(mainEditor)
    })

    const activeEl = document.activeElement as HTMLElement | null
    expect(activeEl?.getAttribute("data-frontmatter-field")).toBeNull()
    expect(activeEl?.tagName).not.toBe("INPUT")
    expect(activeEl?.tagName).not.toBe("BUTTON")
  })

  test("6. MarkdownCodeView and Split -> Code jumps focus the exact target line under React.StrictMode despite rAF cancellation", async () => {
    const rafFlush = () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve())
        })
      })

    const strictModeDoc = [
      "---",
      "chapter: ch01",
      "src: ja",
      "tgt: vi",
      "status: draft",
      "---",
      "### malformed heading on line 7",
      "",
      "## Page 01",
      "",
      "### p01_001 `bubble`",
      "> テスト",
      "",
      "[n]Xin chào",
      "",
    ].join("\n")

    // A. Direct MarkdownCodeView mount under <React.StrictMode>
    const focusReq = { seq: 1, line: 7, consumed: false }
    const onCursorChange = vi.fn()
    const { unmount } = render(
      <React.StrictMode>
        <MarkdownCodeView
          docKey="chapters/strict-direct.md"
          markdown={strictModeDoc}
          wordWrap={false}
          focusRequest={focusReq}
          onChange={() => {}}
          onCursorChange={onCursorChange}
        />
      </React.StrictMode>
    )

    const directTextarea = screen.getByLabelText<HTMLTextAreaElement>(
      "Obsidian Markdown Source"
    )
    await act(async () => {
      await rafFlush()
    })

    const expectedLine7Offset = strictModeDoc.indexOf(
      "### malformed heading on line 7"
    )
    expect(expectedLine7Offset).toBeGreaterThan(0)
    expect(focusReq.consumed).toBe(true)
    expect(document.activeElement).toBe(directTextarea)
    expect(directTextarea.selectionStart).toBe(expectedLine7Offset)
    expect(directTextarea.selectionEnd).toBe(expectedLine7Offset)
    expect(onCursorChange).toHaveBeenCalledWith(7, 1)
    unmount()

    // B. Full Split -> Code Proof Validator jump under <React.StrictMode>
    const api = createMemoryApiClient({
      docs: {
        "chapters/ch01.md": strictModeDoc,
      },
    })
    render(
      <React.StrictMode>
        <App apiClient={api} collabEnabled={false} />
      </React.StrictMode>
    )

    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    await screen.findByLabelText("TL for p01_001")

    fireEvent.click(screen.getByLabelText(/Panel: Proof Validator/))
    const validatorPanel = await screen.findByLabelText("Proof Validator Panel")
    const issueBtn = await within(validatorPanel).findByRole("button", {
      name: /### malformed heading on line 7/i,
    })
    fireEvent.click(issueBtn)

    const codeTextarea = await screen.findByLabelText<HTMLTextAreaElement>(
      "Obsidian Markdown Source"
    )
    await act(async () => {
      await rafFlush()
    })

    await waitFor(() => {
      expect(document.activeElement).toBe(codeTextarea)
      expect(codeTextarea.selectionStart).toBe(expectedLine7Offset)
      expect(
        codeTextarea.value
          .slice(codeTextarea.selectionStart, codeTextarea.selectionStart + 31)
      ).toBe("### malformed heading on line 7")
      expect(screen.getByTestId("mode-switch-status").textContent).toBe(
        "Switched to Code mode at line 7"
      )
    })
  })

  test("7. LexicalObsidianEditor consumes focusRequest and focuses root under React.StrictMode despite rAF cancellation", async () => {
    const rafFlush = () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve())
        })
      })

    const focusReq = { seq: 1, consumed: false }
    render(
      <React.StrictMode>
        <LexicalObsidianEditor
          docKey="notes/strict-rich.md"
          markdown={SECOND_NOTE}
          focusRequest={focusReq}
          onChange={() => {}}
          onOpenWikilink={() => {}}
          resolveAssetUrl={(ref) => ref}
        />
      </React.StrictMode>
    )

    const richEditor = await screen.findByLabelText("Rich text editor")
    await act(async () => {
      await rafFlush()
    })

    expect(focusReq.consumed).toBe(true)
    expect(document.activeElement).toBe(richEditor)
  })
})
