import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import * as React from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { App } from "../App"
import { TitleBar } from "../components/TitleBar"
import { createMemoryApiClient } from "../lib/api"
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
