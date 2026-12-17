import { parseTyperExport } from "@havoc/shared"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import * as React from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const renderCounts = vi.hoisted(() => ({
  editorToolbar: 0,
  explorerPanel: 0,
  panelFrame: 0,
  scmPanel: 0,
  scmRevisionRow: 0,
  select: 0,
  switchControl: 0,
  textareaSrc: 0,
  textareaTl: 0,
}))

vi.mock("../components/EditorToolbar", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../components/EditorToolbar")
  >()
  const Real = actual.EditorToolbar
  const TrackedEditorToolbar = React.memo(function TrackedEditorToolbar(
    props: React.ComponentProps<typeof Real>
  ) {
    renderCounts.editorToolbar += 1
    return React.createElement(Real, props)
  })
  return {
    ...actual,
    EditorToolbar: TrackedEditorToolbar,
  }
})

vi.mock("../components/PanelFrame", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../components/PanelFrame")
  >()
  const Real = actual.PanelFrame
  const TrackedPanelFrame = React.memo(function TrackedPanelFrame(
    props: React.ComponentProps<typeof Real>
  ) {
    renderCounts.panelFrame += 1
    return React.createElement(Real, props)
  })
  return {
    ...actual,
    PanelFrame: TrackedPanelFrame,
  }
})

vi.mock("../components/PrimarySideBar", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../components/PrimarySideBar")
  >()
  const RealExplorer = actual.ExplorerPanel
  const TrackedExplorerPanel = React.memo(function TrackedExplorerPanel(
    props: React.ComponentProps<typeof RealExplorer>
  ) {
    renderCounts.explorerPanel += 1
    return React.createElement(RealExplorer, props)
  })
  const RealScmPanel = actual.ScmPanel
  const TrackedScmPanel = React.memo(function TrackedScmPanel(
    props: React.ComponentProps<typeof RealScmPanel>
  ) {
    renderCounts.scmPanel += 1
    return React.createElement(RealScmPanel, props)
  })
  const RealScmRevisionRow = actual.ScmRevisionRow
  const TrackedScmRevisionRow = React.memo(function TrackedScmRevisionRow(
    props: React.ComponentProps<typeof RealScmRevisionRow>
  ) {
    renderCounts.scmRevisionRow += 1
    return React.createElement(RealScmRevisionRow, props)
  })
  return {
    ...actual,
    ExplorerPanel: TrackedExplorerPanel,
    ScmPanel: TrackedScmPanel,
    ScmRevisionRow: TrackedScmRevisionRow,
  }
})

vi.mock("@ui-sdk/react/select", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ui-sdk/react/select")>()
  const RealSelect = actual.Select
  const TrackedSelect = ((props: React.ComponentProps<typeof RealSelect>) => {
    renderCounts.select += 1
    return <RealSelect {...props} />
  }) as typeof RealSelect
  return {
    ...actual,
    Select: TrackedSelect,
  }
})

vi.mock("@ui-sdk/react/switch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ui-sdk/react/switch")>()
  const RealSwitch = actual.Switch
  const TrackedSwitch: typeof RealSwitch = (props) => {
    renderCounts.switchControl += 1
    return React.createElement(RealSwitch, props)
  }
  return {
    ...actual,
    Switch: TrackedSwitch,
  }
})

vi.mock("@ui-sdk/react/textarea", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ui-sdk/react/textarea")>()
  const RealTextarea = actual.Textarea
  const TrackedTextarea: typeof RealTextarea = (props) => {
    if (props.placeholder === "> Source OCR text") {
      renderCounts.textareaSrc += 1
    } else if (props.placeholder === "[n]Translated dialogue") {
      renderCounts.textareaTl += 1
    }
    return React.createElement(RealTextarea, props)
  }
  return {
    ...actual,
    Textarea: TrackedTextarea,
  }
})

import { App } from "../App"
import {
  computeLineDiff,
  ScmPanel,
  type ScmPanelProps,
} from "../components/PrimarySideBar"
import { SplitScriptEditor } from "../components/SplitScriptEditor"
import * as a11y from "../lib/a11y"
import { createMemoryApiClient } from "../lib/api"

const SAMPLE_PROFILE = parseTyperExport({
  profileName: "PerfProfile",
  version: "3.0.1",
  folders: [{ id: "f1", name: "Dialogue", parentId: null, order: 0 }],
  styles: [
    {
      id: "s1",
      name: "[n] Normal",
      folder: "f1",
      prefixes: ["[n]"],
      prefixColor: "#FFF3B0",
      textProps: {
        layerText: {
          textStyleRange: [
            { textStyle: { fontName: "CCVictorySpeech", size: 20 } },
          ],
          paragraphStyleRange: [{ paragraphStyle: { alignment: "center" } }],
        },
      },
    },
    {
      id: "s2",
      name: "[hw] Handwriting",
      folder: "f1",
      prefixes: ["[hw]"],
      prefixColor: "#BAE6FD",
      textProps: {
        layerText: {
          textStyleRange: [
            { textStyle: { fontName: "SkippySharp", size: 24 } },
          ],
          paragraphStyleRange: [{ paragraphStyle: { alignment: "center" } }],
        },
      },
    },
  ],
})

const SAMPLE_CHAPTER = `---
chapter: ch01
src: ja
tgt: vi
status: draft
tags:
  - comic-tl
---

## Page 01
![[p01.png]]

### p01_001 \`bubble\`
> テスト

[n]Xin chào

### p01_002 \`free\`
> もう一つ

Thử nghiệm
`

function resetCounts() {
  renderCounts.editorToolbar = 0
  renderCounts.explorerPanel = 0
  renderCounts.panelFrame = 0
  renderCounts.scmPanel = 0
  renderCounts.scmRevisionRow = 0
  renderCounts.select = 0
  renderCounts.switchControl = 0
  renderCounts.textareaSrc = 0
  renderCounts.textareaTl = 0
}

describe("Batch 6C-Web-Perf optimizations", () => {
  beforeEach(() => {
    window.localStorage.clear()
    resetCounts()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test("computeLineDiff stops at 120 rows without full-document split and ScmPanel memoizes diff while typing commit message", async () => {
    const oldLines = Array.from({ length: 20_000 }, (_, i) => `old-line-${i + 1}`)
    const newLines = Array.from({ length: 20_000 }, (_, i) =>
      i % 2 === 0 ? `old-line-${i + 1}` : `new-line-${i + 1}`
    )
    const oldText = oldLines.join("\n")
    const newText = newLines.join("\n")

    const splitSpy = vi.spyOn(String.prototype, "split")
    const indexOfSpy = vi.spyOn(String.prototype, "indexOf")

    const rows = computeLineDiff(oldText, newText)
    expect(rows).toHaveLength(120)
    expect(rows[0]).toEqual({ kind: "same", text: "old-line-1" })
    expect(rows[1]).toEqual({ kind: "del", text: "old-line-2" })
    expect(rows[2]).toEqual({ kind: "add", text: "new-line-2" })
    expect(splitSpy).not.toHaveBeenCalled()
    expect(indexOfSpy.mock.calls.length).toBeLessThanOrEqual(240)

    expect(computeLineDiff("a\nb", "a\nc", 0)).toEqual([])
    expect(computeLineDiff("a\n", "a\n")).toEqual([
      { kind: "same", text: "a" },
      { kind: "same", text: "" },
    ])

    splitSpy.mockRestore()
    indexOfSpy.mockRestore()

    const revContent = Array.from(
      { length: 250 },
      (_, i) => `rev-line-${i + 1}`
    ).join("\n")
    const curContent = Array.from(
      { length: 250 },
      (_, i) => (i === 0 ? "cur-line-1" : `rev-line-${i + 1}`)
    ).join("\n")

    const api = createMemoryApiClient()
    vi.spyOn(api, "getRevision").mockResolvedValue({
      id: 1,
      doc_path: "chapters/ch01.md",
      author: "Tester",
      message: "Baseline",
      content_hash: "abc",
      created_at: 1765929600000,
      bytes: revContent.length,
      lines: 250,
      content: revContent,
    })

    const props: ScmPanelProps = {
      api,
      activeDocPath: "chapters/ch01.md",
      markdown: curContent,
      revisions: [
        {
          id: 1,
          doc_path: "chapters/ch01.md",
          author: "Tester",
          message: "Baseline",
          content_hash: "abc",
          created_at: 1765929600000,
          bytes: revContent.length,
          lines: 250,
        },
      ],
      onCommitSnapshot: vi.fn(async () => {}),
      onRestoreRevision: vi.fn(async () => {}),
    }

    const { rerender } = render(<ScmPanel {...props} />)
    fireEvent.click(
      screen.getByRole("button", { name: /^Diff, Inspect revision #1$/ })
    )
    const preview = await screen.findByRole("region", {
      name: "Revision diff preview",
    })
    expect(preview.children.length).toBe(120)
    expect(preview.textContent).toContain("- rev-line-1")
    expect(preview.textContent).toContain("+ cur-line-1")

    let diffNewlineScans = 0
    const origIndexOf = String.prototype.indexOf
    vi.spyOn(String.prototype, "indexOf").mockImplementation(function (
      this: string,
      search: string,
      pos?: number
    ) {
      if (search === "\n" && (this === revContent || this === curContent)) {
        diffNewlineScans += 1
      }
      return origIndexOf.call(this, search, pos)
    })

    const commitInput = screen.getByLabelText("Commit Message")
    for (const msg of ["F", "Fi", "Fin", "Fini", "Final pass"]) {
      fireEvent.input(commitInput, { target: { value: msg } })
    }
    expect(diffNewlineScans).toBe(0)

    // Updating markdown prop does recompute the memoized diff preview.
    const nextContent = curContent.replace("cur-line-1", "updated-line-1")
    rerender(<ScmPanel {...props} markdown={nextContent} />)
    expect(preview.textContent).toContain("+ updated-line-1")
  })

  test("EditorToolbar, PanelFrame, and open ExplorerPanel do not re-render on ordinary block edits or cursor moves", async () => {
    const api = createMemoryApiClient({
      docs: { "chapters/ch01.md": SAMPLE_CHAPTER },
    })

    render(<App apiClient={api} collabEnabled={false} />)

    // Open Explorer panel and load ch01.md.
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    const tlInput = await screen.findByLabelText<HTMLTextAreaElement>(
      "TL for p01_001"
    )
    const srcInput = screen.getByLabelText<HTMLTextAreaElement>(
      "SRC for p01_001"
    )

    // Pin Explorer so it stays open across editor focus changes.
    fireEvent.click(screen.getByLabelText("Pin Panel"))
    await waitFor(() => {
      expect(
        screen.getByLabelText("Explorer Panel").getAttribute("data-mode")
      ).toBe("docked")
    })

    // First edit transitions clean -> dirty (Explorer renders the dirty dot once).
    fireEvent.input(tlInput, { target: { value: "[n]Xin chào 1" } })
    fireEvent.blur(tlInput)
    await waitFor(() => {
      expect(screen.getByLabelText("Explorer Panel")).toBeTruthy()
    })

    resetCounts()

    // Subsequent ordinary block text edits flush markdown + parsedDoc without
    // changing splitPages, dirtyPaths, or ExplorerPanel props.
    fireEvent.input(tlInput, { target: { value: "[n]Xin chào 2" } })
    fireEvent.blur(tlInput)
    fireEvent.input(tlInput, { target: { value: "[n]Xin chào 3" } })
    fireEvent.blur(tlInput)
    fireEvent.input(srcInput, { target: { value: "テスト更新" } })
    fireEvent.blur(srcInput)

    expect(renderCounts.editorToolbar).toBe(0)
    expect(renderCounts.explorerPanel).toBe(0)
    expect(renderCounts.panelFrame).toBe(0)

    // Switch to Markdown Code mode and let the pending 400ms autosave settle
    // so dirtyPaths doesn't transition dirty -> clean mid-cursor-move.
    fireEvent.click(screen.getByText("Code"))
    const codeBox = await screen.findByLabelText<HTMLTextAreaElement>(
      "Obsidian Markdown Source"
    )
    await waitFor(
      () => {
        expect(document.title).toBe("ch01.md — Code — Havoc")
      },
      { timeout: 2000 }
    )

    resetCounts()

    codeBox.selectionStart = 20
    codeBox.selectionEnd = 20
    fireEvent.select(codeBox)
    codeBox.selectionStart = 45
    codeBox.selectionEnd = 45
    fireEvent.keyUp(codeBox)

    await waitFor(() => {
      expect(screen.getByLabelText("Cursor Readout").textContent).not.toContain(
        "Ln 1, Col 1"
      )
    })

    expect(renderCounts.editorToolbar).toBe(0)
    expect(renderCounts.explorerPanel).toBe(0)
    expect(renderCounts.panelFrame).toBe(0)
  })

  test("typing inside ScriptBlockCard TL or SRC textarea does not re-render sibling controls on every keystroke", async () => {
    vi.useFakeTimers()
    const emitted: string[] = []

    function Harness() {
      const [md, setMd] = React.useState(SAMPLE_CHAPTER)
      const handleChange = React.useCallback((next: string) => {
        emitted.push(next)
        setMd(next)
      }, [])
      return (
        <SplitScriptEditor
          embeddedInShell
          markdown={md}
          onChange={handleChange}
          activeProfile={SAMPLE_PROFILE}
          resolveAssetUrl={(ref) => `/api/assets/${ref}`}
          onUploadAsset={async (file) => ({
            path: `assets/${file.name}`,
            name: file.name,
          })}
          activeBlockId="p01_001"
          onFocusBlock={() => {}}
        />
      )
    }

    render(<Harness />)
    await act(async () => {})

    const tlInput = screen.getByLabelText<HTMLTextAreaElement>("TL for p01_001")
    const srcInput = screen.getByLabelText<HTMLTextAreaElement>(
      "SRC for p01_001"
    )

    // Typing in TL without changing the [n] prefix re-renders ONLY the TL field.
    resetCounts()
    for (const next of [
      "[n]Xin chào!",
      "[n]Xin chào!!",
      "[n]Xin chào!!!",
      "[n]Xin chào!!!!",
      "[n]Xin chào!!!!!",
    ]) {
      fireEvent.input(tlInput, { target: { value: next } })
    }
    expect(renderCounts.textareaTl).toBe(5)
    expect(renderCounts.textareaSrc).toBe(0)
    expect(renderCounts.select).toBe(0)
    expect(renderCounts.switchControl).toBe(0)
    expect(emitted).toHaveLength(0)

    // Typing in SRC re-renders ONLY the SRC field.
    resetCounts()
    for (const next of ["テスト1", "テスト12", "テスト123", "テスト1234"]) {
      fireEvent.input(srcInput, { target: { value: next } })
    }
    expect(renderCounts.textareaSrc).toBe(4)
    expect(renderCounts.textareaTl).toBe(0)
    expect(renderCounts.select).toBe(0)
    expect(renderCounts.switchControl).toBe(0)
    expect(emitted).toHaveLength(0)

    // Changing the first-line TypeR prefix updates the card badge immediately
    // while still avoiding re-rendering the untouched SRC textarea.
    resetCounts()
    fireEvent.input(tlInput, { target: { value: "[hw]Viết tay mới" } })
    expect(screen.getByText(/SkippySharp \(24px\)/)).toBeTruthy()
    expect(renderCounts.textareaSrc).toBe(0)

    // Debounce flush commits both SRC and TL drafts cleanly.
    act(() => {
      vi.advanceTimersByTime(140)
    })
    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toContain("> テスト1234")
    expect(emitted[0]).toContain("[hw]Viết tay mới")
  })

  test("ScmPanel does not re-render on live markdown edits when no diff is open, and resumes live diff when open (c54ee84f)", async () => {
    const api = createMemoryApiClient({
      docs: { "chapters/ch01.md": SAMPLE_CHAPTER },
    })

    render(<App apiClient={api} collabEnabled={false} />)

    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    const tlInput = await screen.findByLabelText<HTMLTextAreaElement>(
      "TL for p01_001"
    )

    // Open Source Control panel (no diff selected yet).
    fireEvent.click(screen.getByLabelText(/Panel: Source Control/))
    await screen.findByRole("button", { name: /^Diff, Inspect revision #1$/ })

    // First edit transitions clean -> dirty; settle then measure steady-state edits.
    fireEvent.input(tlInput, { target: { value: "[n]Warmup edit" } })
    fireEvent.blur(tlInput)
    await waitFor(() => {
      expect(tlInput.value).toBe("[n]Warmup edit")
    })

    resetCounts()

    // Live markdown edits while SCM panel is open (without a diff) must cause 0 ScmPanel renders.
    fireEvent.input(tlInput, { target: { value: "[n]Live edit 1" } })
    fireEvent.blur(tlInput)
    fireEvent.input(tlInput, { target: { value: "[n]Live edit 2" } })
    fireEvent.blur(tlInput)
    fireEvent.input(tlInput, { target: { value: "[n]Live edit 3" } })
    fireEvent.blur(tlInput)

    expect(renderCounts.scmPanel).toBe(0)

    // Opening a revision diff activates live diff updates.
    fireEvent.click(
      screen.getByRole("button", { name: /^Diff, Inspect revision #1$/ })
    )
    const preview = await screen.findByRole("region", {
      name: "Revision diff preview",
    })
    await waitFor(() => {
      expect(preview.textContent).toContain("+ [n]Live edit 3")
    })

    fireEvent.input(tlInput, { target: { value: "[n]Live edit with diff" } })
    fireEvent.blur(tlInput)
    await waitFor(() => {
      expect(preview.textContent).toContain("+ [n]Live edit with diff")
    })

    // Closing the diff preview decouples ScmPanel from live markdown edits again.
    fireEvent.click(screen.getByRole("button", { name: "Close diff preview" }))
    await waitFor(() => {
      expect(
        screen.queryByRole("region", { name: "Revision diff preview" })
      ).toBeNull()
    })

    resetCounts()
    fireEvent.input(tlInput, { target: { value: "[n]After closing diff 1" } })
    fireEvent.blur(tlInput)
    fireEvent.input(tlInput, { target: { value: "[n]After closing diff 2" } })
    fireEvent.blur(tlInput)
    expect(renderCounts.scmPanel).toBe(0)
  })

  test("ScmRevisionRow does not re-render when typing commit messages or during live diff edits (c54ee84f)", async () => {
    const revContent = "line-1\nline-2\nline-3\n"
    const curContent = "line-1\ncurrent-2\nline-3\n"
    const api = createMemoryApiClient()
    vi.spyOn(api, "getRevision").mockResolvedValue({
      id: 1,
      doc_path: "chapters/ch01.md",
      author: "Tester",
      message: "Rev 1",
      content_hash: "h1",
      created_at: 1765929600000,
      bytes: revContent.length,
      lines: 3,
      content: revContent,
    })

    const revisions = [1, 2, 3, 4, 5].map((id) => ({
      id,
      doc_path: "chapters/ch01.md",
      author: "Tester",
      message: `Rev ${id}`,
      content_hash: `h${id}`,
      created_at: 1765929600000 + id * 60_000,
      bytes: revContent.length,
      lines: 3,
    }))

    const onDiffOpenChange = vi.fn()
    const props: ScmPanelProps = {
      api,
      activeDocPath: "chapters/ch01.md",
      markdown: curContent,
      revisions,
      onCommitSnapshot: vi.fn(async () => {}),
      onRestoreRevision: vi.fn(async () => {}),
      onDiffOpenChange,
    }

    const labelSpy = vi.spyOn(a11y, "formatLabelInName")
    const countRevisionRowRenders = () =>
      labelSpy.mock.calls.filter(([visible]) => visible === "Diff").length

    const { rerender } = render(<ScmPanel {...props} />)
    expect(countRevisionRowRenders()).toBe(5)

    // Open diff on revision #1.
    fireEvent.click(
      screen.getByRole("button", { name: /^Diff, Inspect revision #1$/ })
    )
    const preview = await screen.findByRole("region", {
      name: "Revision diff preview",
    })
    expect(onDiffOpenChange).toHaveBeenCalledWith(true)
    expect(preview.textContent).toContain("+ current-2")

    // Typing commit message causes 0 ScmRevisionRow re-renders.
    labelSpy.mockClear()
    const commitInput = screen.getByLabelText("Commit Message")
    for (const msg of ["C", "Ch", "Che", "Checkpoint"]) {
      fireEvent.input(commitInput, { target: { value: msg } })
    }
    expect(countRevisionRowRenders()).toBe(0)

    // Updating markdown while diff is open updates preview with 0 ScmRevisionRow re-renders.
    rerender(
      <ScmPanel
        {...props}
        markdown={"line-1\nlive-updated-2\nline-3\n"}
      />
    )
    expect(preview.textContent).toContain("+ live-updated-2")
    expect(countRevisionRowRenders()).toBe(0)

    // Closing diff notifies parent with false.
    fireEvent.click(screen.getByRole("button", { name: "Close diff preview" }))
    expect(onDiffOpenChange).toHaveBeenLastCalledWith(false)
  })
})
