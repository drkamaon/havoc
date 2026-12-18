/// <reference types="vite/client" />
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import * as React from "react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { PanelRail } from "../components/ActivityBar"
import { EditorToolbar } from "../components/EditorToolbar"
import {
  DEFAULT_LOADING_ANNOUNCEMENT_DELAY_MS,
  LoadingAnnouncementProvider,
  LoadingStatusFallback,
} from "../components/LoadingStatusFallback"
import { MarkdownCodeView } from "../components/MarkdownCodeView"
import { PanelFrame } from "../components/PanelFrame"
import {
  OutlinePanel,
  ScmPanel,
  type ScmPanelProps,
} from "../components/PrimarySideBar"
import { SplitScriptEditor } from "../components/SplitScriptEditor"
import { TitleBar } from "../components/TitleBar"
import { EMPTY_RICH_FORMAT } from "../editor/richTypes"
import { formatSelectTriggerName } from "../lib/a11y"
import { createMemoryApiClient, type StoredTyperProfile } from "../lib/api"
import { defaultPanelLayout } from "../lib/panelLayout"
import { useScaledRowHeight } from "../lib/scaledRowHeight"
import { LegacyImporterPanel } from "../plugins/legacyImporterPlugin"
import type { PluginInspectorContext } from "../plugins/registry"

function makeInspectorContext(): PluginInspectorContext {
  return {
    docPath: null,
    markdown: "",
    onChangeMarkdown: vi.fn(),
    activeBlockId: null,
    activeProfile: null,
    profiles: [],
    onSelectProfile: vi.fn(async () => {}),
    onImportProfile: vi.fn(async () => {}),
    onApplyPrefixToActiveBlock: vi.fn(),
    onCreateDocumentFromImport: vi.fn(async () => {}),
    notify: vi.fn(),
  }
}

const SAMPLE_SCRIPT = `---
chapter: ch01
src: ja
tgt: vi
status: draft
---

## Page 01
![[p01.png]]

### p01_001 \`bubble\`
> こんにちは
[n]Xin chào

### p01_002 \`free\`
> ドン
SFX Boom

## Page 02
![[p02.png]]

### p02_001 \`bubble\`
> ありがとう
[n]Cảm ơn
`

afterEach(() => {
  document.documentElement.style.fontSize = ""
  vi.useRealTimers()
})

describe("Batch 10B-Web-A11y", () => {
  describe("f2ee37fe: 200% virtualized row height scaling (SC 1.4.4)", () => {
    function RowHeightProbe({ remUnits }: { remUnits: number }) {
      const px = useScaledRowHeight(remUnits)
      return <output data-testid="row-height">{px}</output>
    }

    test("useScaledRowHeight scales with root font size, shares one aria-hidden probe, and cleans up", async () => {
      document.documentElement.style.fontSize = "16px"
      const { unmount } = render(
        <>
          <RowHeightProbe remUnits={1.5} />
          <RowHeightProbe remUnits={1.125} />
        </>
      )

      const outputs = screen.getAllByTestId("row-height")
      expect(outputs[0]?.textContent).toBe("24")
      expect(outputs[1]?.textContent).toBe("18")

      const probes = document.querySelectorAll("[data-rem-probe]")
      expect(probes).toHaveLength(1)
      expect(probes[0]?.getAttribute("aria-hidden")).toBe("true")

      await act(async () => {
        document.documentElement.style.fontSize = "32px"
      })
      await waitFor(() => {
        expect(screen.getAllByTestId("row-height")[0]?.textContent).toBe("48")
        expect(screen.getAllByTestId("row-height")[1]?.textContent).toBe("36")
      })

      await act(async () => {
        document.documentElement.style.fontSize = "200%"
      })
      await waitFor(() => {
        expect(screen.getAllByTestId("row-height")[0]?.textContent).toBe("48")
      })

      unmount()
      expect(document.querySelectorAll("[data-rem-probe]")).toHaveLength(0)
    })

    test("MarkdownCodeView scales gutter geometry at 200% root font size and reaches lines 240-242", async () => {
      document.documentElement.style.fontSize = "32px"
      const totalLines = 242
      const markdown = Array.from(
        { length: totalLines },
        (_, i) => `Line ${i + 1}`
      ).join("\n")

      const { container } = render(
        <MarkdownCodeView
          markdown={markdown}
          onChange={vi.fn()}
          wordWrap={false}
        />
      )

      const gutter = container.querySelector<HTMLElement>('[aria-hidden="true"]')
      const spacer = gutter?.firstElementChild as HTMLElement | null
      expect(spacer?.style.height).toBe(`${totalLines * 48}px`)

      const textarea = screen.getByLabelText("Obsidian Markdown Source")
      fireEvent.scroll(textarea, { target: { scrollTop: 235 * 48 } })
      await act(async () => {
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => resolve())
        })
      })

      expect(gutter?.textContent).toContain("240")
      expect(gutter?.textContent).toContain("241")
      expect(gutter?.textContent).toContain("242")
    })

    test("OutlinePanel scales virtualized row height at 200% root font size and reaches final rows", async () => {
      document.documentElement.style.fontSize = "32px"
      const outline = Array.from({ length: 242 }, (_, i) => ({
        id: `sym-${i + 1}`,
        label: `Section ${i + 1}`,
        level: 2 as const,
        line: i + 1,
      }))

      const { container } = render(
        <OutlinePanel
          outline={outline}
          activeBlockId={null}
          onJumpToOutline={vi.fn()}
        />
      )

      const scroller = container.querySelector<HTMLElement>(".havoc-tree")
      const spacer = scroller?.firstElementChild as HTMLElement | null
      expect(spacer?.style.height).toBe(`${outline.length * 48}px`)

      fireEvent.scroll(scroller!, { target: { scrollTop: 235 * 48 } })
      await act(async () => {
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => resolve())
        })
      })

      expect(
        screen.getByRole("button", { name: /^Section 240 :240/ })
      ).toBeTruthy()
      expect(
        screen.getByRole("button", { name: /^Section 242 :242/ })
      ).toBeTruthy()
    })

    test("LegacyImporterPanel uses wrapped reflow and non-collapsing preview container at 200% root font size", async () => {
      document.documentElement.style.fontSize = "32px"

      render(<LegacyImporterPanel ctx={makeInspectorContext()} />)
      fireEvent.click(
        screen.getByRole("button", { name: /Open Legacy Importer/i })
      )

      const srcTextarea = await screen.findByLabelText("Legacy Source Text")
      const rawSource = [
        "==01",
        ...Array.from({ length: 40 }, (_, i) => `セリフ ${i + 1}`),
      ].join("\n")
      fireEvent.input(srcTextarea, { target: { value: rawSource } })

      const preview = await screen.findByRole("region", {
        name: "Imported chapter preview",
      })
      expect(preview.tagName).toBe("PRE")
      expect(preview.className).toContain("whitespace-pre-wrap")
      expect(preview.className).toContain("break-words")
      expect(preview.className).toContain("min-h-24")
      expect(preview.parentElement?.className).toContain("shrink-0")
      expect(preview.querySelectorAll("div")).toHaveLength(0)

      const dialog = screen.getByRole("dialog", { name: "Import Legacy Script" })
      const jumpInput = within(dialog).getByLabelText<HTMLInputElement>("Go to page")
      fireEvent.change(jumpInput, { target: { value: "999" } })
      expect(preview.textContent).toContain("セリフ 40")
    })
  })

  describe("c794d788: Combobox Label-in-Name (SC 2.5.3)", () => {
    test("formatSelectTriggerName preserves visible value or placeholder prefix", () => {
      expect(formatSelectTriggerName("Heading 1", "Block Format")).toBe(
        "Heading 1, Block Format"
      )
      expect(
        formatSelectTriggerName("", "Active Script Page", "No pages")
      ).toBe("No pages, Active Script Page")
      expect(formatSelectTriggerName("", "Active Script Page")).toBe(
        "Active Script Page"
      )
      expect(
        formatSelectTriggerName("", "TypeR Prefix", "TypeR prefix")
      ).toBe("TypeR prefix")
    })

    test("EditorToolbar Block Format and Active Script Page triggers lead with visible text", () => {
      const baseProps = {
        onModeChange: vi.fn(),
        hasDoc: true,
        wordWrap: false,
        onToggleWordWrap: vi.fn(),
        onAction: vi.fn(),
        splitPages: [
          { value: "0", label: "Page 01" },
          { value: "1", label: "Page 02" },
        ],
        splitPageIndex: 1,
        onSplitPageIndexChange: vi.fn(),
        splitZoom: 100,
        onSplitZoomChange: vi.fn(),
        hasActiveBlock: true,
        activeBlockType: "bubble" as const,
        activeBlockSkip: false,
        prefixItems: [],
        onSetBlockType: vi.fn(),
        onToggleBlockSkip: vi.fn(),
        onApplyPrefix: vi.fn(),
        richFormat: { ...EMPTY_RICH_FORMAT, blockType: "h2" as const },
        onRichFormat: vi.fn(),
        onRichBlockType: vi.fn(),
        onRichInsert: vi.fn(),
      }

      const { rerender } = render(
        <EditorToolbar {...baseProps} mode="rich" />
      )
      expect(
        screen.getByRole("combobox", { name: "H2, Block Format" })
      ).toBeTruthy()

      rerender(<EditorToolbar {...baseProps} mode="split" />)
      expect(
        screen.getByRole("combobox", { name: "Page 02, Active Script Page" })
      ).toBeTruthy()

      rerender(
        <EditorToolbar
          {...baseProps}
          mode="split"
          splitPages={[]}
          splitPageIndex={0}
        />
      )
      expect(
        screen.getByRole("combobox", { name: "No pages, Active Script Page" })
      ).toBeTruthy()
    })

    test("SplitScriptEditor Region type, TypeR prefix, and Active Script Page triggers lead with visible text", async () => {
      const api = createMemoryApiClient()
      const baseProfiles = await api.listTyperProfiles()
      const base = baseProfiles[0]
      expect(base).toBeTruthy()

      const profile: StoredTyperProfile = {
        ...base,
        styles: [
          {
            ...base.styles[0],
            id: "speech",
            name: "Speech",
            prefixes: ["[n]"],
          },
        ],
      }

      render(
        <SplitScriptEditor
          markdown={SAMPLE_SCRIPT}
          onChange={vi.fn()}
          activeProfile={profile}
          resolveAssetUrl={(ref) => `/assets/${ref}`}
          onUploadAsset={vi.fn(async () => ({
            path: "assets/p01.png",
            name: "p01.png",
          }))}
          activeBlockId="p01_001"
          onFocusBlock={vi.fn()}
          embeddedInShell={false}
        />
      )

      expect(
        screen.getByRole("combobox", { name: "Page 01, Active Script Page" })
      ).toBeTruthy()
      expect(
        screen.getByRole("combobox", { name: "bubble, Region type p01_001" })
      ).toBeTruthy()
      expect(
        screen.getByRole("combobox", { name: "free, Region type p01_002" })
      ).toBeTruthy()
      expect(
        screen.getByRole("combobox", {
          name: "[n] — Speech, TypeR prefix p01_001",
        })
      ).toBeTruthy()
      expect(
        screen.getByRole("combobox", {
          name: "TypeR style…, TypeR prefix p01_002",
        })
      ).toBeTruthy()
    })
  })

  describe("c12b6efc: ScmPanel diff ARIA, focus management, Escape, and errors", () => {
    function makeRevisions(ids: number[]) {
      return ids.map((id) => ({
        id,
        doc_path: "chapters/ch01.md",
        author: "Tester",
        message: `Snapshot ${id}`,
        content_hash: `h${id}`,
        created_at: 1765929600000 + id * 60_000,
        bytes: 16,
        lines: 2,
      }))
    }

    function makeProps(overrides: Partial<ScmPanelProps> = {}): ScmPanelProps {
      const api = createMemoryApiClient()
      vi.spyOn(api, "getRevision").mockImplementation(async (id: number) => ({
        id,
        doc_path: "chapters/ch01.md",
        author: "Tester",
        message: `Snapshot ${id}`,
        content_hash: `h${id}`,
        created_at: 1765929600000 + id * 60_000,
        bytes: 16,
        lines: 2,
        content: `rev-${id} line 1\nrev-${id} line 2\n`,
      }))

      return {
        api,
        activeDocPath: "chapters/ch01.md",
        markdown: "current line 1\ncurrent line 2\n",
        revisions: makeRevisions([1, 2]),
        onCommitSnapshot: vi.fn(async () => {}),
        onRestoreRevision: vi.fn(async () => {}),
        onDiffOpenChange: vi.fn(),
        ...overrides,
      }
    }

    test("links Diff button via aria-expanded/aria-controls and restores focus on Close and Escape", async () => {
      const props = makeProps()
      const outerKeyDown = vi.fn()
      render(
        <div onKeyDown={outerKeyDown}>
          <ScmPanel {...props} />
        </div>
      )

      const diffBtn1 = screen.getByRole("button", {
        name: /^Diff, Inspect revision #1$/,
      })
      expect(diffBtn1.getAttribute("aria-expanded")).toBe("false")
      expect(diffBtn1.getAttribute("aria-controls")).toBeNull()

      fireEvent.click(diffBtn1)
      const previewRegion = await screen.findByRole("region", {
        name: "Revision diff preview",
      })
      const previewId = diffBtn1.getAttribute("aria-controls")
      expect(diffBtn1.getAttribute("aria-expanded")).toBe("true")
      expect(previewId).toBeTruthy()
      const previewContainer = document.getElementById(previewId!)
      expect(previewContainer).toBeTruthy()
      expect(previewContainer?.contains(previewRegion)).toBe(true)

      // Close via Close button restores focus to triggering Diff button.
      const closeBtn = screen.getByRole("button", {
        name: "Close diff preview",
      })
      closeBtn.focus()
      fireEvent.click(closeBtn)

      await waitFor(() => {
        expect(
          screen.queryByRole("region", { name: "Revision diff preview" })
        ).toBeNull()
        expect(document.activeElement).toBe(diffBtn1)
      })
      expect(diffBtn1.getAttribute("aria-expanded")).toBe("false")
      expect(diffBtn1.getAttribute("aria-controls")).toBeNull()

      // Re-open and close via Escape inside diff preview without bubbling out.
      fireEvent.click(diffBtn1)
      const reopenedRegion = await screen.findByRole("region", {
        name: "Revision diff preview",
      })
      reopenedRegion.focus()
      outerKeyDown.mockClear()
      fireEvent.keyDown(reopenedRegion, { key: "Escape" })

      await waitFor(() => {
        expect(
          screen.queryByRole("region", { name: "Revision diff preview" })
        ).toBeNull()
        expect(document.activeElement).toBe(diffBtn1)
      })
      expect(outerKeyDown).not.toHaveBeenCalled()
    })

    test("restores focus after Confirm Restore and falls back to Revisions heading if row disappears", async () => {
      const onRestoreRevision = vi.fn(async () => {})
      const props = makeProps({ onRestoreRevision })
      const { rerender } = render(<ScmPanel {...props} />)

      const diffBtn2 = screen.getByRole("button", {
        name: /^Diff, Inspect revision #2$/,
      })
      fireEvent.click(diffBtn2)
      await screen.findByRole("region", { name: "Revision diff preview" })

      fireEvent.click(
        screen.getByRole("button", { name: /Restore Revision/i })
      )
      const confirmBtn = await screen.findByRole("button", {
        name: "Confirm Restore",
      })
      fireEvent.click(confirmBtn)

      await waitFor(() => {
        expect(onRestoreRevision).toHaveBeenCalledWith(2)
        expect(
          screen.queryByRole("region", { name: "Revision diff preview" })
        ).toBeNull()
        expect(document.activeElement).toBe(diffBtn2)
      })

      // Open revision #2, drop row #2 from revisions, and close -> focus falls back to Revisions heading.
      fireEvent.click(diffBtn2)
      await screen.findByRole("region", { name: "Revision diff preview" })
      rerender(<ScmPanel {...props} revisions={makeRevisions([1])} />)
      fireEvent.click(
        screen.getByRole("button", { name: "Close diff preview" })
      )

      const heading = screen.getByRole("heading", { name: /Revisions \(1\)/ })
      expect(heading.getAttribute("tabindex")).toBe("-1")
      await waitFor(() => {
        expect(document.activeElement).toBe(heading)
      })
    })

    test("announces api.getRevision failure via role=alert and clears on retry", async () => {
      const api = createMemoryApiClient()
      const getRevisionSpy = vi
        .spyOn(api, "getRevision")
        .mockRejectedValueOnce(new Error("Revision #1 unavailable"))
        .mockResolvedValueOnce({
          id: 1,
          doc_path: "chapters/ch01.md",
          author: "Tester",
          message: "Snapshot 1",
          content_hash: "h1",
          created_at: 1765929600000,
          bytes: 12,
          lines: 1,
          content: "restored\n",
        })

      render(<ScmPanel {...makeProps({ api })} />)
      const diffBtn1 = screen.getByRole("button", {
        name: /^Diff, Inspect revision #1$/,
      })

      fireEvent.click(diffBtn1)
      await waitFor(() => {
        const activeAlerts = screen
          .getAllByRole("alert")
          .filter((el) => (el.textContent ?? "").trim().length > 0)
        expect(activeAlerts).toHaveLength(1)
        expect(activeAlerts[0].textContent).toContain("Revision #1 unavailable")
      })

      // Retry succeeds and clears the error.
      fireEvent.click(diffBtn1)
      await screen.findByRole("region", { name: "Revision diff preview" })
      expect(getRevisionSpy).toHaveBeenCalledTimes(2)
      const alertsAfterRetry = screen.getAllByRole("alert")
      expect(alertsAfterRetry.length).toBeGreaterThan(0)
      for (const alert of alertsAfterRetry) {
        expect(alert.textContent).toBe("")
      }
    })
  })

  describe("2dcc2a47: 320px reflow clamps for popovers and Legacy Importer dialog (SC 1.4.10)", () => {
    test("global stylesheet clamps [data-slot='popover-content'] max-width to viewport", async () => {
      const fsModuleName = "node:fs"
      const fsMod = (await import(/* @vite-ignore */ fsModuleName)) as {
        readFileSync: (filePath: string, encoding: "utf8") => string
      }
      const indexCssRaw = fsMod.readFileSync("src/index.css", "utf8")
      expect(indexCssRaw).toMatch(
        /\[data-slot="popover-content"\]\s*\{[^}]*max-width:\s*calc\(100vw\s*-\s*1rem\)/
      )
    })

    test("TitleBar Notifications popover and PanelRail Account popover clamp width to viewport", async () => {
      render(
        <TitleBar
          activeDocPath="chapters/ch01.md"
          activeBlockId={null}
          mode="split"
          theme="cutting-mat"
          pageIndex={0}
          pageCount={2}
          cursorLine={1}
          cursorCol={1}
          issueCount={0}
          syncStatus="offline"
          notifications={[]}
          canGoBack={false}
          canGoForward={false}
          panelLayout={defaultPanelLayout()}
          onMenuAction={vi.fn()}
          onGoBack={vi.fn()}
          onGoForward={vi.fn()}
          onOpenQuickOpen={vi.fn()}
          onClearNotifications={vi.fn()}
        />
      )

      fireEvent.click(screen.getByRole("button", { name: /Notifications/i }))
      const notificationsTitle = await screen.findByText("Notifications")
      const notifPopover = notificationsTitle.closest<HTMLElement>(
        '[data-slot="popover-content"]'
      )
      expect(notifPopover?.className).toContain("w-[min(20rem,calc(100vw-1rem))]")

      render(
        <PanelRail
          side="left"
          order={["explorer", "search"]}
          activeId="explorer"
          issueCount={0}
          revisionCount={0}
          userName="Translator"
          syncStatus="offline"
          onTogglePanel={vi.fn()}
          onChangeUserName={vi.fn()}
        />
      )

      fireEvent.click(
        screen.getByRole("button", { name: /Collaborator Account/i })
      )
      const accountTitle = await screen.findByText("Collaborator Account")
      const accountPopover = accountTitle.closest<HTMLElement>(
        '[data-slot="popover-content"]'
      )
      expect(accountPopover?.className).toContain(
        "w-[min(18rem,calc(100vw-1rem))]"
      )
    })

    test("LegacyImporterPanel dialog clamps width/height and collapses multi-column grids on narrow viewports", async () => {
      render(<LegacyImporterPanel ctx={makeInspectorContext()} />)
      fireEvent.click(
        screen.getByRole("button", { name: /Open Legacy Importer/i })
      )

      const dialogTitle = await screen.findByText("Import Legacy Script")
      const dialog = dialogTitle.closest<HTMLElement>(
        '[data-slot="dialog-content"]'
      )
      expect(dialog?.className).toContain("w-[min(42rem,calc(100vw-1rem))]")
      expect(dialog?.className).toContain("max-w-[calc(100vw-1rem)]")
      expect(dialog?.className).toContain("max-h-[calc(100dvh-2rem)]")
      expect(dialog?.className).toContain("overflow-y-auto")

      const metadataGrid = within(dialog!)
        .getByLabelText("Import Chapter ID")
        .closest(".grid")
      expect(metadataGrid?.className).toContain("grid-cols-1")
      expect(metadataGrid?.className).toContain("sm:grid-cols-3")

      const textareaGrid = within(dialog!)
        .getByLabelText("Legacy Source Text")
        .closest(".grid")
      expect(textareaGrid?.className).toContain("grid-cols-1")
      expect(textareaGrid?.className).toContain("sm:grid-cols-2")
    })
  })

  describe("caee2eba: Suspense live status announcements (SC 4.1.3)", () => {
    test("LoadingAnnouncementProvider debounces, announces, and clears Suspense fallback labels", () => {
      vi.useFakeTimers()

      const { rerender } = render(
        <LoadingAnnouncementProvider>
          <LoadingStatusFallback label="Loading editor…" />
        </LoadingAnnouncementProvider>
      )

      const liveRegion = document.querySelector<HTMLElement>(
        "[data-loading-announcement]"
      )
      expect(liveRegion).toBeTruthy()
      expect(liveRegion?.getAttribute("role")).toBe("status")
      expect(liveRegion?.getAttribute("aria-live")).toBe("polite")
      expect(liveRegion?.getAttribute("aria-atomic")).toBe("true")
      expect(liveRegion?.textContent).toBe("")

      const visibleFallback = screen.getByText("Loading editor…")
      expect(visibleFallback.getAttribute("aria-hidden")).toBe("true")

      act(() => {
        vi.advanceTimersByTime(DEFAULT_LOADING_ANNOUNCEMENT_DELAY_MS - 10)
      })
      expect(liveRegion?.textContent).toBe("")

      act(() => {
        vi.advanceTimersByTime(20)
      })
      expect(liveRegion?.textContent).toBe("Loading editor…")

      // Unmounting the fallback clears the live region.
      rerender(
        <LoadingAnnouncementProvider>
          <div>Loaded</div>
        </LoadingAnnouncementProvider>
      )
      expect(liveRegion?.textContent).toBe("")
    })

    test("quick unmount before debounce never populates live status region", () => {
      vi.useFakeTimers()
      const { rerender } = render(
        <LoadingAnnouncementProvider>
          <LoadingStatusFallback label="Loading inspector…" />
        </LoadingAnnouncementProvider>
      )

      const liveRegion = document.querySelector<HTMLElement>(
        "[data-loading-announcement]"
      )
      act(() => {
        vi.advanceTimersByTime(50)
      })
      rerender(
        <LoadingAnnouncementProvider>
          <div>Ready</div>
        </LoadingAnnouncementProvider>
      )
      act(() => {
        vi.advanceTimersByTime(250)
      })
      expect(liveRegion?.textContent).toBe("")
    })

    test("PanelFrame Suspense fallback announces via LoadingAnnouncementProvider", () => {
      vi.useFakeTimers()
      const pending = new Promise<{ default: React.ComponentType }>(() => {})
      const NeverResolves = React.lazy(() => pending)

      render(
        <LoadingAnnouncementProvider>
          <PanelFrame
            panelId="explorer"
            side="left"
            pinned={true}
            floating={false}
            onClose={vi.fn()}
            onTogglePin={vi.fn()}
            onMove={vi.fn()}
          >
            <NeverResolves />
          </PanelFrame>
        </LoadingAnnouncementProvider>
      )

      const liveRegion = document.querySelector<HTMLElement>(
        "[data-loading-announcement]"
      )
      act(() => {
        vi.advanceTimersByTime(DEFAULT_LOADING_ANNOUNCEMENT_DELAY_MS + 10)
      })
      expect(liveRegion?.textContent).toBe("Loading panel…")
    })

    test("standalone LoadingStatusFallback outside provider still exposes a polite status region", () => {
      vi.useFakeTimers()
      render(<LoadingStatusFallback label="Loading panel…" />)

      const status = screen.getByRole("status")
      expect(status.getAttribute("aria-live")).toBe("polite")
      expect(status.getAttribute("aria-atomic")).toBe("true")
      expect(status.textContent).toBe("")

      act(() => {
        vi.advanceTimersByTime(DEFAULT_LOADING_ANNOUNCEMENT_DELAY_MS + 10)
      })
      expect(status.textContent).toBe("Loading panel…")
    })
  })
})
