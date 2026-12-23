import * as shared from "@havoc/shared"
import { importLegacyScript, parseComicScript } from "@havoc/shared/script-format"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import * as React from "react"
import { describe, expect, test, vi } from "vitest"
import appSource from "../App.tsx?raw"
import {
  ExplorerPanel,
  ExplorerTreeNode,
  ExplorerVaultTree,
} from "../components/PrimarySideBar"
import collabStoreSource from "../lib/collabStore.ts?raw"
import type { VaultTreeNode } from "../lib/httpApi"
import httpApiSource from "../lib/httpApi.ts?raw"
import {
  LegacyImporterPanel,
  legacyImporterPlugin,
} from "../plugins/legacyImporterPlugin"
import type { PluginInspectorContext } from "../plugins/registry"

const distHtmlModules = import.meta.glob<string>("../../dist/index.html", {
  query: "?raw",
  import: "default",
  eager: true,
})

function buildVaultTree(): VaultTreeNode[] {
  return [
    {
      name: "chapters",
      path: "chapters",
      kind: "folder",
      children: Array.from({ length: 12 }, (_, idx) => {
        const num = String(idx + 1).padStart(2, "0")
        return {
          name: `ch${num}.md`,
          path: `chapters/ch${num}.md`,
          kind: "doc" as const,
          docKind: "script" as const,
        }
      }),
    },
    {
      name: "notes",
      path: "notes",
      kind: "folder",
      children: Array.from({ length: 8 }, (_, idx) => ({
        name: `note${idx + 1}.md`,
        path: `notes/note${idx + 1}.md`,
        kind: "doc" as const,
        docKind: "note" as const,
      })),
    },
  ]
}

function buildLargeLegacyPayload(blockCount: number): {
  srcText: string
  tlText: string
} {
  const srcLines: string[] = ["==01"]
  const tlLines: string[] = ["==01"]
  for (let i = 1; i <= blockCount; i++) {
    srcLines.push(`セリフ番号${i}`)
    srcLines.push("")
    tlLines.push(`[n]Dòng dịch ${i}`)
    tlLines.push("")
  }
  return {
    srcText: srcLines.join("\n"),
    tlText: tlLines.join("\n"),
  }
}

describe("Batch 7E-Web-Perf-2 regressions", () => {
  test("[9163fc83] ExplorerVaultTree and ExplorerTreeNode skip unrelated re-renders on dirtyPaths and activeDocPath updates", () => {
    const tree = buildVaultTree()
    const onSelectDoc = vi.fn()
    const onSetStatus = vi.fn()
    const onCloseDoc = vi.fn()
    const onRequestDelete = vi.fn()
    const onOpenNewDoc = vi.fn()

    const vaultSpy = vi.spyOn(
      ExplorerVaultTree as unknown as { type: (...args: unknown[]) => React.ReactNode },
      "type"
    )
    const nodeSpy = vi.spyOn(
      ExplorerTreeNode as unknown as { type: (...args: unknown[]) => React.ReactNode },
      "type"
    )

    try {
      const cleanDirty = new Set<string>()
      const markedDirty = new Set<string>(["chapters/ch01.md"])
      const openDocPaths = ["chapters/ch01.md"]

      const { rerender, container } = render(
        <ExplorerPanel
          tree={tree}
          openDocPaths={openDocPaths}
          dirtyPaths={cleanDirty}
          activeDocPath="chapters/ch01.md"
          editorMode="markdown"
          scriptStatus="draft"
          onSetStatus={onSetStatus}
          onSelectDoc={onSelectDoc}
          onCloseDoc={onCloseDoc}
          onRequestDelete={onRequestDelete}
          onOpenNewDoc={onOpenNewDoc}
        />
      )
      expect(vaultSpy).toHaveBeenCalledTimes(1)
      const initialNodeCalls = nodeSpy.mock.calls.length
      expect(initialNodeCalls).toBeGreaterThan(2)

      const ch05ButtonBefore = within(container).getByRole("treeitem", {
        name: "Open chapters/ch05.md",
      })
      expect(
        within(container).getByRole("button", {
          name: "Focus open editor chapters/ch01.md",
        })
      ).toBeTruthy()

      // Toggling dirtyPaths, openDocPaths, editorMode, and scriptStatus must NOT re-render ExplorerVaultTree or any ExplorerTreeNode.
      vaultSpy.mockClear()
      nodeSpy.mockClear()
      rerender(
        <ExplorerPanel
          tree={tree}
          openDocPaths={[...openDocPaths, "chapters/ch02.md"]}
          dirtyPaths={markedDirty}
          activeDocPath="chapters/ch01.md"
          editorMode="markdown"
          scriptStatus="review"
          onSetStatus={onSetStatus}
          onSelectDoc={onSelectDoc}
          onCloseDoc={onCloseDoc}
          onRequestDelete={onRequestDelete}
          onOpenNewDoc={onOpenNewDoc}
        />
      )
      expect(
        within(container).getByRole("button", {
          name: "Focus open editor chapters/ch01.md, unsaved changes",
        })
      ).toBeTruthy()
      expect(vaultSpy).toHaveBeenCalledTimes(0)
      expect(nodeSpy).toHaveBeenCalledTimes(0)
      expect(
        within(container).getByRole("treeitem", { name: "Open chapters/ch05.md" })
      ).toBe(ch05ButtonBefore)

      // Switching activeDocPath from chapters/ch01.md -> chapters/ch02.md re-renders ONLY chapters/, ch01, and ch02 (skipping notes/ and unrelated sibling files).
      vaultSpy.mockClear()
      nodeSpy.mockClear()
      rerender(
        <ExplorerPanel
          tree={tree}
          openDocPaths={[...openDocPaths, "chapters/ch02.md"]}
          dirtyPaths={markedDirty}
          activeDocPath="chapters/ch02.md"
          editorMode="markdown"
          scriptStatus="review"
          onSetStatus={onSetStatus}
          onSelectDoc={onSelectDoc}
          onCloseDoc={onCloseDoc}
          onRequestDelete={onRequestDelete}
          onOpenNewDoc={onOpenNewDoc}
        />
      )
      expect(vaultSpy).toHaveBeenCalledTimes(1)
      const renderedPaths = nodeSpy.mock.calls.map(
        (call) => (call[0] as { node: VaultTreeNode }).node.path
      )
      expect(renderedPaths).toEqual([
        "chapters",
        "chapters/ch01.md",
        "chapters/ch02.md",
      ])
    } finally {
      vaultSpy.mockRestore()
      nodeSpy.mockRestore()
    }
  })

  test("[d2f4e2ed] LegacyImporterPanel does zero parseComicScript calls, bounds large previews via pagination, preserves phrasing lang spans, and ignores unrelated ctx updates", async () => {
    const parseSpy = vi.spyOn(shared, "parseComicScript")
    const importerSpy = vi.spyOn(
      LegacyImporterPanel as unknown as { type: (...args: unknown[]) => React.ReactNode },
      "type"
    )
    const onCreateDocumentFromImport = vi.fn().mockResolvedValue(undefined)
    const initialDoc = parseComicScript("## Page 01\n\n### p01_001 `bubble`\n> hi\n")
    parseSpy.mockClear()

    const makeCtx = (markdown: string, activeBlockId: string | null): PluginInspectorContext => ({
      docPath: "chapters/ch01.md",
      suggestedChapterPath: "chapters/ch02.md",
      markdown,
      parsedDoc: initialDoc,
      issues: [],
      onChangeMarkdown: vi.fn(),
      activeBlockId,
      activeProfile: null,
      profiles: [],
      onSelectProfile: vi.fn(),
      onImportProfile: vi.fn(),
      onApplyPrefixToActiveBlock: vi.fn(),
      onCreateDocumentFromImport,
      notify: vi.fn(),
    })

    try {
      const { rerender } = render(
        <LegacyImporterPanel ctx={makeCtx("initial", null)} />
      )
      expect(importerSpy).toHaveBeenCalledTimes(1)

      // Unrelated parent context changes (markdown / activeBlockId) must not re-render LegacyImporterPanel.
      rerender(
        <LegacyImporterPanel ctx={makeCtx("edited markdown", "p01_001")} />
      )
      expect(importerSpy).toHaveBeenCalledTimes(1)

      fireEvent.click(screen.getByRole("button", { name: "Open Legacy Importer" }))
      const dialog = screen.getByRole("dialog", { name: "Import Legacy Script" })
      const srcArea = within(dialog).getByLabelText("Legacy Source Text")
      const tlArea = within(dialog).getByLabelText("Legacy Translation Text (optional)")

      const { srcText, tlText } = buildLargeLegacyPayload(1000)
      fireEvent.input(srcArea, { target: { value: srcText } })
      fireEvent.input(tlArea, { target: { value: tlText } })

      const preview = await within(dialog).findByRole("region", {
        name: "Imported chapter preview",
      })
      expect(preview.tagName).toBe("PRE")
      expect(preview.getAttribute("tabindex")).toBe("0")
      expect(preview.querySelectorAll("div")).toHaveLength(0)

      // Zero YAML/script re-parses during live preview.
      expect(parseSpy).not.toHaveBeenCalled()

      // Bounded DOM line count (<= 40) despite 6,000+ total lines.
      const initialRows = preview.querySelectorAll<HTMLElement>("[data-preview-line]")
      expect(initialRows.length).toBeGreaterThan(0)
      expect(initialRows.length).toBeLessThanOrEqual(40)
      for (const row of initialRows) {
        expect(row.tagName).toBe("SPAN")
      }

      // Visible source and translation lines preserve phrasing-only BCP-47 lang spans.
      expect(preview.querySelector('span[lang="ja"]')?.textContent).toContain("セリフ番号1")
      expect(preview.querySelector('span[lang="vi"]')?.textContent).toContain("Dòng dịch 1")

      const pairingTable = within(dialog).getByRole("table", {
        name: "Source and translation pairing preview",
      })
      expect(pairingTable.querySelectorAll("tbody tr")).toHaveLength(40)
      fireEvent.click(within(dialog).getByRole("button", { name: "Next pairs" }))
      expect(pairingTable.querySelector("tbody tr")?.textContent).toContain("p01_041")

      // Paginating advances the line window while staying strictly <= 40 phrasing lines.
      fireEvent.click(within(dialog).getByRole("button", { name: "Next preview page" }))
      const page2Rows = preview.querySelectorAll<HTMLElement>("[data-preview-line]")
      expect(page2Rows.length).toBeGreaterThan(0)
      expect(page2Rows.length).toBeLessThanOrEqual(40)
      expect(Number(page2Rows[0].dataset.previewLine)).toBe(40)
      expect(preview.querySelectorAll("div")).toHaveLength(0)
      expect(preview.querySelector('span[lang="ja"]')).toBeTruthy()
      expect(preview.querySelector('span[lang="vi"]')).toBeTruthy()

      const jumpInput = within(dialog).getByLabelText<HTMLInputElement>("Go to page")
      fireEvent.change(jumpInput, { target: { value: "25" } })
      const jumpedRows = preview.querySelectorAll<HTMLElement>("[data-preview-line]")
      expect(jumpedRows.length).toBeGreaterThan(0)
      expect(jumpedRows.length).toBeLessThanOrEqual(40)
      expect(Number(jumpedRows[0].dataset.previewLine)).toBe(24 * 40)

      // Clicking Create Chapter File submits fresh live Markdown matching importLegacyScript.
      const expectedMarkdown = importLegacyScript({
        chapter: "ch02",
        srcLang: "ja",
        tgtLang: "vi",
        srcText,
        tlText,
        imageExt: "jpg",
      })
      fireEvent.click(within(dialog).getByRole("button", { name: "Create Chapter File" }))
      await waitFor(() => {
        expect(onCreateDocumentFromImport).toHaveBeenCalledWith(
          "chapters/ch02.md",
          expectedMarkdown
        )
      })
      expect(parseSpy).not.toHaveBeenCalled()
      expect(legacyImporterPlugin.manifest.id).toBe("legacy-importer")
    } finally {
      parseSpy.mockRestore()
      importerSpy.mockRestore()
    }
  })

  test("[00d184f9] eager entry shell excludes yjs and script-engine/yaml from static graph and dist/index.html", () => {
    // Static value imports must not pull PrimarySideBar, EditorToolbar, collab/yjs, memoryApi, or @havoc/shared runtime into App.tsx.
    expect(appSource).not.toMatch(/^import\s+(?!type\b)[^;]+from\s+"\.\/components\/PrimarySideBar"/m)
    expect(appSource).not.toMatch(/^import\s+(?!type\b)[^;]+from\s+"\.\/components\/EditorToolbar"/m)
    expect(appSource).not.toMatch(/^import\s+(?!type\b)[^;]+from\s+"\.\/components\/WorkbenchDialogs"/m)
    expect(appSource).not.toMatch(/^import\s+(?!type\b)[^;]+from\s+"\.\/lib\/collab"/m)
    expect(appSource).not.toMatch(/^import\s+(?!type\b)[^;]+from\s+"\.\/lib\/api"/m)
    expect(appSource).not.toMatch(/^import\s+(?!type\b)[^;]+from\s+"@havoc\/shared"/m)
    expect(httpApiSource).not.toMatch(/^import\s+(?!type\b)[^;]+from\s+"@havoc\/shared/m)
    expect(collabStoreSource).not.toMatch(/^import\s+[^;]+from\s+"yjs"/m)

    // When dist/index.html is built on disk, verify eager chunks exclude yjs and script-engine/yaml.
    const distHtml = Object.values(distHtmlModules)[0]
    if (distHtml) {
      const eagerRefs = Array.from(
        distHtml.matchAll(/\/assets\/([^"]+\.js)/g),
        (match: RegExpExecArray) => match[1]
      )
      expect(eagerRefs.length).toBeGreaterThan(0)
      for (const ref of eagerRefs) {
        expect(ref).not.toMatch(
          /^(?:yjs|script-engine|lexical|PrimarySideBar|EditorToolbar|CollabBridge|WorkbenchDialogs|documentEngine)-/
        )
      }
    }
  })
})
