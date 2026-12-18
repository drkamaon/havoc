import { parseComicScript } from "@havoc/shared"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { App } from "../App"
import { MarkdownCodeView } from "../components/MarkdownCodeView"
import { PanelBody, type PanelBodyProps } from "../components/PrimarySideBar"
import type { OutlineSymbol } from "../components/types"
import {
  createMemoryApiClient,
  type DocumentPayload,
  type VaultSearchResult,
  type VaultTreeNode,
} from "../lib/api"
import { PANEL_STORAGE_KEY } from "../lib/panelLayout"

function makePanelProps(overrides: Partial<PanelBodyProps> = {}): PanelBodyProps {
  const api = createMemoryApiClient()
  const markdown = "# Test\n"
  const parsedDoc = parseComicScript(markdown)
  return {
    panelId: "outline",
    tree: [],
    openDocPaths: [],
    dirtyPaths: new Set(),
    activeDocPath: "chapters/ch01.md",
    editorMode: "split",
    markdown,
    parsedDoc,
    issues: [],
    outline: [],
    revisions: [],
    api,
    inspectorContext: {
      docPath: "chapters/ch01.md",
      markdown,
      parsedDoc,
      issues: [],
      onChangeMarkdown: vi.fn(),
      activeBlockId: null,
      activeProfile: null,
      profiles: [],
      onSelectProfile: vi.fn(),
      onImportProfile: vi.fn(),
      onApplyPrefixToActiveBlock: vi.fn(),
      onCreateDocumentFromImport: vi.fn(),
      notify: vi.fn(),
    },
    peers: [],
    syncStatus: "offline",
    activeBlockId: null,
    scriptStatus: "draft",
    onSetStatus: vi.fn(),
    onSelectDoc: vi.fn(),
    onCloseDoc: vi.fn(),
    onRequestDelete: vi.fn(),
    onOpenNewDoc: vi.fn(),
    onCommitSnapshot: vi.fn(),
    onRestoreRevision: vi.fn(),
    onJumpToOutline: vi.fn(),
    onNotify: vi.fn(),
    ...overrides,
  }
}

describe("Batch 2C-Web-2 performance optimizations", () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  test("MarkdownCodeView virtualizes a 2,000-line doc and updates on scroll", async () => {
    const markdown = Array.from({ length: 2000 }, (_, i) => `Line ${i + 1}`).join(
      "\n"
    )
    const { container } = render(
      <MarkdownCodeView
        markdown={markdown}
        wordWrap={false}
        onChange={vi.fn()}
      />
    )

    const initialGutterLines = container.querySelectorAll("[data-gutter-line]")
    expect(initialGutterLines.length).toBeGreaterThan(0)
    expect(initialGutterLines.length).toBeLessThan(80)
    expect(container.querySelector('[data-gutter-line="1"]')).toBeTruthy()
    expect(container.querySelector('[data-gutter-line="1000"]')).toBeNull()

    const textarea = screen.getByLabelText<HTMLTextAreaElement>(
      "Obsidian Markdown Source"
    )
    fireEvent.scroll(textarea, { target: { scrollTop: 24 * 500 } })
    await act(async () => {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve())
      })
    })

    const scrolledGutterLines = container.querySelectorAll("[data-gutter-line]")
    expect(scrolledGutterLines.length).toBeLessThan(80)
    expect(container.querySelector('[data-gutter-line="501"]')).toBeTruthy()
    expect(container.querySelector('[data-gutter-line="1"]')).toBeNull()
  })

  test("SearchPanel aborts previous AbortSignal on rapid second search", async () => {
    vi.useFakeTimers()
    try {
      const api = createMemoryApiClient()
      const signals: Array<AbortSignal | undefined> = []
      let rejectFirst!: (reason?: unknown) => void
      let resolveSecond!: (results: VaultSearchResult[]) => void

      const searchSpy = vi
        .spyOn(api, "searchVault")
        .mockImplementationOnce((_q, _cs, signal) => {
          signals.push(signal)
          return new Promise<VaultSearchResult[]>((_res, rej) => {
            rejectFirst = rej
          })
        })
        .mockImplementationOnce((_q, _cs, signal) => {
          signals.push(signal)
          return new Promise<VaultSearchResult[]>((res) => {
            resolveSecond = res
          })
        })

      render(<PanelBody {...makePanelProps({ panelId: "search", api })} />)
      const input = screen.getByLabelText("Search Vault")

      fireEvent.input(input, { target: { value: "alpha" } })
      await act(async () => {
        vi.advanceTimersByTime(160)
      })
      expect(searchSpy).toHaveBeenCalledTimes(1)
      expect(signals[0]).toBeInstanceOf(AbortSignal)
      expect(signals[0]?.aborted).toBe(false)

      fireEvent.input(input, { target: { value: "beta" } })
      expect(signals[0]?.aborted).toBe(true)

      await act(async () => {
        rejectFirst(new DOMException("Aborted", "AbortError"))
        vi.advanceTimersByTime(160)
      })
      expect(searchSpy).toHaveBeenCalledTimes(2)
      expect(signals[1]?.aborted).toBe(false)

      await act(async () => {
        resolveSecond([
          { path: "chapters/ch01.md", matches: [{ line: 3, text: "beta hit" }] },
        ])
      })

      expect(screen.getByRole("alert").textContent).toBe("")
      expect(screen.getByText("beta hit")).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  test("openDocument fires getDocument and listRevisions concurrently when Source Control is open", async () => {
    window.localStorage.setItem(
      PANEL_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        left: { activeId: "explorer", pinned: true },
        right: { activeId: "scm", pinned: true },
        order: {
          left: ["explorer", "search", "extensions"],
          right: ["scm", "validator", "typer", "outline", "collab", "dataset"],
        },
      })
    )
    const api = createMemoryApiClient()
    const origGetDoc = api.getDocument.bind(api)
    let resolveDoc!: (doc: DocumentPayload) => void
    const getDocSpy = vi
      .spyOn(api, "getDocument")
      .mockImplementationOnce(
        () =>
          new Promise<DocumentPayload>((resolve) => {
            resolveDoc = resolve
          })
      )
    const listRevSpy = vi.spyOn(api, "listRevisions")

    render(<App apiClient={api} collabEnabled={false} />)
    fireEvent.click(await screen.findByText("ch01.md"))

    await waitFor(() => {
      expect(getDocSpy).toHaveBeenCalledWith("chapters/ch01.md")
    })
    // listRevisions must already be in flight before getDocument resolves.
    expect(listRevSpy).toHaveBeenCalledWith("chapters/ch01.md")

    const realDoc = await origGetDoc("chapters/ch01.md")
    await act(async () => {
      resolveDoc(realDoc)
    })

    await waitFor(() => {
      expect(screen.getByLabelText("Script Status")).toBeTruthy()
    })
  })

  test("OutlinePanel virtualizes a 500-item outline and preserves aria-current and jump", async () => {
    const outline: OutlineSymbol[] = Array.from({ length: 500 }, (_, i) => ({
      id: `sym-${i + 1}`,
      label: `p01_${String(i + 1).padStart(3, "0")}`,
      line: i + 1,
      level: 3,
      blockId: `p01_${String(i + 1).padStart(3, "0")}`,
    }))
    const onJumpToOutline = vi.fn()
    const { container } = render(
      <PanelBody
        {...makePanelProps({
          panelId: "outline",
          outline,
          activeBlockId: "p01_002",
          onJumpToOutline,
        })}
      />
    )

    const initialButtons = container.querySelectorAll("button")
    expect(initialButtons.length).toBeGreaterThan(0)
    expect(initialButtons.length).toBeLessThan(80)

    const activeBtn = screen.getByRole("button", { name: /p01_002/ })
    expect(activeBtn.getAttribute("aria-current")).toBe("location")
    fireEvent.click(activeBtn)
    expect(onJumpToOutline).toHaveBeenCalledWith(outline[1])

    const scrollRegion = container.querySelector(".havoc-tree") as HTMLElement
    fireEvent.scroll(scrollRegion, { target: { scrollTop: 24 * 250 } })
    await act(async () => {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve())
      })
    })

    const scrolledButtons = container.querySelectorAll("button")
    expect(scrolledButtons.length).toBeLessThan(80)
    expect(screen.getByRole("button", { name: /p01_255/ })).toBeTruthy()
    expect(screen.queryByRole("button", { name: /p01_001/ })).toBeNull()
  })

  test("ExplorerPanel keeps closed nested folders unmounted until opened", () => {
    const tree: VaultTreeNode[] = [
      {
        name: "chapters",
        path: "chapters",
        kind: "folder",
        children: [
          {
            name: "vol01",
            path: "chapters/vol01",
            kind: "folder",
            children: [
              {
                name: "ch01.md",
                path: "chapters/vol01/ch01.md",
                kind: "doc",
                docKind: "script",
              },
            ],
          },
          {
            name: "vol02",
            path: "chapters/vol02",
            kind: "folder",
            children: [
              {
                name: "ch10.md",
                path: "chapters/vol02/ch10.md",
                kind: "doc",
                docKind: "script",
              },
            ],
          },
        ],
      },
    ]

    render(
      <PanelBody
        {...makePanelProps({
          panelId: "explorer",
          tree,
          activeDocPath: "chapters/vol01/ch01.md",
        })}
      />
    )

    expect(screen.getByLabelText("Open chapters/vol01/ch01.md")).toBeTruthy()
    expect(screen.queryByLabelText("Open chapters/vol02/ch10.md")).toBeNull()

    fireEvent.click(screen.getByRole("treeitem", { name: "vol02" }))
    expect(screen.getByLabelText("Open chapters/vol02/ch10.md")).toBeTruthy()
  })
})
