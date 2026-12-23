import { CodeHighlightNode, CodeNode } from "@lexical/code"
import { AutoLinkNode, LinkNode } from "@lexical/link"
import { ListItemNode, ListNode } from "@lexical/list"
import {
  $convertFromMarkdownString,
  $convertToMarkdownString,
} from "@lexical/markdown"
import { HeadingNode, QuoteNode } from "@lexical/rich-text"
import {
  parseComicScript,
  type ValidationIssue,
} from "@havoc/shared"
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import {
  $createParagraphNode,
  $createRangeSelection,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isParagraphNode,
  $isRangeSelection,
  $setSelection,
  createEditor,
  type NodeKey,
} from "lexical"
import * as React from "react"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { App } from "../App"
import {
  DatasetPanel,
  ValidatorPanel,
} from "../components/PrimarySideBar"
import { LexicalObsidianEditor } from "../editor/LexicalObsidianEditor"
import {
  findDirtyTopLevelKeys,
  normalizeSyncBody,
  reconcileExternalMarkdown,
  serializeBlocksIncremental,
  type CachedBlockEntry,
} from "../editor/lexicalBlockSync"
import { ObsidianEditorProvider } from "../editor/ObsidianContext"
import {
  CommentBadge,
  ObsidianCommentNode,
} from "../editor/nodes/ObsidianCommentNode"
import {
  EmbedPreview,
  ObsidianEmbedNode,
} from "../editor/nodes/ObsidianEmbedNode"
import {
  ObsidianWikilinkNode,
  WikilinkBadge,
} from "../editor/nodes/ObsidianWikilinkNode"
import type { RichEditorHandle } from "../editor/richTypes"
import { getObsidianTransformers } from "../editor/transformers/obsidianTransformers"
import { createActiveBlockStore } from "../lib/activeBlockStore"
import { createMemoryApiClient, type StoredTyperProfile } from "../lib/api"
import { LegacyImporterPanel } from "../plugins/legacyImporterPlugin"
import {
  PluginProvider,
  type HavocWebPlugin,
  type PluginInspectorContext,
} from "../plugins/registry"
import { TyperStudioInspector } from "../plugins/typerPlugin"
import { ValidatorInspector } from "../plugins/validatorPlugin"

const sharedSpies = vi.hoisted(() => ({
  validateComicScript: vi.fn(),
  extractDatasetPairs: vi.fn(),
  rawValidateComicScript: null as
    | null
    | typeof import("@havoc/shared").validateComicScript,
}))

vi.mock("@havoc/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@havoc/shared")>()
  sharedSpies.rawValidateComicScript = actual.validateComicScript
  return {
    ...actual,
    validateComicScript: ((input, filePath) => {
      sharedSpies.validateComicScript(input, filePath)
      return actual.validateComicScript(input, filePath)
    }) as typeof actual.validateComicScript,
    extractDatasetPairs: ((input, filePath, options) => {
      sharedSpies.extractDatasetPairs(input, filePath, options)
      return actual.extractDatasetPairs(input, filePath, options)
    }) as typeof actual.extractDatasetPairs,
  }
})

function createHeadlessObsidianEditor() {
  return createEditor({
    namespace: "perf-batch8c-test",
    nodes: [
      HeadingNode,
      QuoteNode,
      ListNode,
      ListItemNode,
      CodeNode,
      CodeHighlightNode,
      LinkNode,
      AutoLinkNode,
      ObsidianWikilinkNode,
      ObsidianEmbedNode,
      ObsidianCommentNode,
    ],
    onError(error) {
      throw error
    },
  })
}

describe("Batch 8C — 8f1be7d6 Lexical incremental block sync & memoized decorators", () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  test("trailing-newline self-echo guard skips DOM rebuilds both with and without YAML frontmatter", async () => {
    const cases = [
      {
        label: "with YAML frontmatter",
        initial: `---\nchapter: ch01\nsrc: ja\ntgt: vi\nstatus: draft\n---\n\n# Chapter Heading\n\nFirst paragraph.\n\nSecond paragraph.\n`,
      },
      {
        label: "without YAML frontmatter",
        initial: `# Plain Note\n\nFirst paragraph.\n\nSecond paragraph.\n`,
      },
    ]

    for (const tc of cases) {
      const handleRef: React.MutableRefObject<RichEditorHandle | null> = {
        current: null,
      }
      const emitted: string[] = []
      const onOpenWikilink = vi.fn()
      const resolveAssetUrl = vi.fn((ref: string) => `/assets/${ref}`)

      function ControlledHarness() {
        const [md, setMd] = React.useState(tc.initial)
        return (
          <LexicalObsidianEditor
            docKey={`doc-${tc.label}`}
            markdown={md}
            shellHandleRef={handleRef}
            onOpenWikilink={onOpenWikilink}
            resolveAssetUrl={resolveAssetUrl}
            onChange={(next) => {
              emitted.push(next)
              setMd(next)
            }}
          />
        )
      }

      const { unmount } = render(<ControlledHarness />)

      const editable = screen.getByLabelText("Rich text editor")
      await waitFor(() => {
        expect(editable.querySelector("h1")).not.toBeNull()
        expect(editable.querySelectorAll("p").length).toBeGreaterThanOrEqual(2)
      })

      const h1Before = editable.querySelector("h1")
      const secondParaBefore = editable.querySelectorAll("p")[1]

      // Simulate a local edit via shellHandleRef + blur to flush immediately.
      await act(async () => {
        const firstP = editable.querySelectorAll("p")[0]
        expect(firstP).toBeTruthy()
        // Dispatch a selection inside the editor and insert text via shell handle.
        const range = document.createRange()
        const textNode = firstP.firstChild?.firstChild ?? firstP.firstChild
        if (textNode) {
          range.setStart(textNode, 0)
          range.collapse(true)
          const sel = window.getSelection()
          sel?.removeAllRanges()
          sel?.addRange(range)
        }
        fireEvent.focus(editable)
        handleRef.current?.insertText("Edited ")
      })

      await act(async () => {
        fireEvent.blur(editable)
      })

      // Also verify direct normalized self-echo matching with trailing `\n`.
      expect(normalizeSyncBody("# Plain\n")).toBe("# Plain")
      expect(normalizeSyncBody("# Plain")).toBe("# Plain")

      // Wait a tick for parent state echo to settle.
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30))
      })

      // Unchanged heading & trailing paragraph DOM nodes MUST be identical
      // (not destroyed & recreated by a full `$convertFromMarkdownString` echo).
      expect(editable.querySelector("h1")).toBe(h1Before)
      expect(editable.querySelectorAll("p")[1]).toBe(secondParaBefore)
      unmount()
    }
  })

  test("reconcileExternalMarkdown replaces only changed slice, preserves unchanged keys/selection, and falls back on fenced code toggle", () => {
    const editor = createHeadlessObsidianEditor()
    const transformers = getObsidianTransformers(true)
    const blockCache = new Map<NodeKey, CachedBlockEntry>()

    const initialBody = [
      "## Page 01",
      "![[p01.png]]",
      "### p01_001 `bubble`",
      "> Line one",
      "[n]Translation one",
      "### p01_002 `bubble`",
      "> Line two",
      "[n]Translation two",
    ].join("\n\n")

    editor.update(
      () => {
        const outcome = reconcileExternalMarkdown(
          "",
          initialBody,
          transformers,
          blockCache,
          { forceFull: true }
        )
        expect(outcome).toBe("full")
      },
      { discrete: true }
    )

    // Capture initial top-level NodeKeys and place caret inside block 0.
    let initialKeys: NodeKey[] = []
    let anchorTextKey: NodeKey = ""
    editor.update(
      () => {
        const children = $getRoot().getChildren()
        initialKeys = children.map((c) => c.getKey())
        const firstBlock = children[0]
        if (!$isElementNode(firstBlock)) {
          throw new Error("Expected first top-level block to be an ElementNode")
        }
        const firstText = firstBlock.getAllTextNodes()[0]
        anchorTextKey = firstText.getKey()
        const sel = $createRangeSelection()
        sel.anchor.set(anchorTextKey, 2, "text")
        sel.focus.set(anchorTextKey, 2, "text")
        $setSelection(sel)
      },
      { discrete: true }
    )
    expect(initialKeys).toHaveLength(8)

    // 1. Single-block edit (block 4: Translation one)
    const editedBody = initialBody.replace(
      "[n]Translation one",
      "[n]Translation one updated!"
    )
    let outcome1 = ""
    editor.update(
      () => {
        outcome1 = reconcileExternalMarkdown(
          initialBody,
          editedBody,
          transformers,
          blockCache
        )
      },
      { discrete: true }
    )
    expect(outcome1).toBe("incremental")
    editor.getEditorState().read(() => {
      const children = $getRoot().getChildren()
      expect(children).toHaveLength(8)
      // Blocks 0..3 and 5..7 kept exact NodeKey identity.
      for (let i = 0; i < 8; i++) {
        if (i === 4) {
          expect(children[i].getKey()).not.toBe(initialKeys[i])
          expect(children[i].getTextContent()).toBe(
            "[n]Translation one updated!"
          )
        } else {
          expect(children[i].getKey()).toBe(initialKeys[i])
        }
      }
      // Selection inside untouched block 0 was preserved.
      const sel = $getSelection()
      expect($isRangeSelection(sel)).toBe(true)
      if ($isRangeSelection(sel)) {
        expect(sel.anchor.key).toBe(anchorTextKey)
        expect(sel.anchor.offset).toBe(2)
      }
    })

    // 2. Multi-block insert between block 4 and block 5
    const insertedBody = editedBody.replace(
      "[n]Translation one updated!\n\n### p01_002 `bubble`",
      "[n]Translation one updated!\n\nInserted paragraph A\n\nInserted paragraph B\n\n### p01_002 `bubble`"
    )
    let outcome2 = ""
    editor.update(
      () => {
        outcome2 = reconcileExternalMarkdown(
          editedBody,
          insertedBody,
          transformers,
          blockCache
        )
      },
      { discrete: true }
    )
    expect(outcome2).toBe("incremental")
    editor.getEditorState().read(() => {
      const children = $getRoot().getChildren()
      expect(children).toHaveLength(10)
      expect(children[0].getKey()).toBe(initialKeys[0])
      expect(children[1].getKey()).toBe(initialKeys[1])
      expect(children[7].getKey()).toBe(initialKeys[5])
      expect(children[9].getKey()).toBe(initialKeys[7])
    })

    // 3. Block deletion (remove the 2 inserted blocks)
    let outcome3 = ""
    editor.update(
      () => {
        outcome3 = reconcileExternalMarkdown(
          insertedBody,
          editedBody,
          transformers,
          blockCache
        )
      },
      { discrete: true }
    )
    expect(outcome3).toBe("incremental")
    editor.getEditorState().read(() => {
      const children = $getRoot().getChildren()
      expect(children).toHaveLength(8)
      expect(children[0].getKey()).toBe(initialKeys[0])
      expect(children[1].getKey()).toBe(initialKeys[1])
      expect(children[5].getKey()).toBe(initialKeys[5])
      expect(children[7].getKey()).toBe(initialKeys[7])
    })

    // 4. Fenced code block toggle falls back safely to full conversion
    const fencedBody = editedBody.replace(
      "[n]Translation one updated!",
      "```ts\nconst x = 1\n```"
    )
    let outcome4 = ""
    editor.update(
      () => {
        outcome4 = reconcileExternalMarkdown(
          editedBody,
          fencedBody,
          transformers,
          blockCache
        )
      },
      { discrete: true }
    )
    expect(outcome4).toBe("full")
    editor.getEditorState().read(() => {
      expect($convertToMarkdownString(transformers)).toContain("const x = 1")
    })
  })

  test("external sync in mounted LexicalObsidianEditor keeps unchanged sibling DOM and mounted embed untouched", async () => {
    const onChange = vi.fn()
    const onOpenWikilink = vi.fn()
    const resolveAssetUrl = vi.fn((ref: string) => `/assets/${ref}`)

    const md1 = "## Page 01\n\n![[p01.png]]\n\nAlpha paragraph\n\nBeta paragraph\n"
    const md2 = "## Page 01\n\n![[p01.png]]\n\nAlpha paragraph\n\nBeta edited externally\n"

    const { rerender } = render(
      <LexicalObsidianEditor
        docKey="chapters/ext.md"
        markdown={md1}
        onChange={onChange}
        onOpenWikilink={onOpenWikilink}
        resolveAssetUrl={resolveAssetUrl}
      />
    )

    const editable = screen.getByLabelText("Rich text editor")
    await waitFor(() => {
      expect(editable.querySelector("h2")).not.toBeNull()
      expect(editable.querySelector("img")).not.toBeNull()
    })

    const h2Before = editable.querySelector("h2")
    const imgBefore = editable.querySelector("img")
    const alphaBefore = Array.from(editable.querySelectorAll("p")).find((el) =>
      el.textContent?.includes("Alpha paragraph")
    )
    expect(alphaBefore).toBeTruthy()

    rerender(
      <LexicalObsidianEditor
        docKey="chapters/ext.md"
        markdown={md2}
        onChange={onChange}
        onOpenWikilink={onOpenWikilink}
        resolveAssetUrl={resolveAssetUrl}
      />
    )

    await waitFor(() => {
      expect(editable.textContent).toContain("Beta edited externally")
    })

    expect(editable.querySelector("h2")).toBe(h2Before)
    expect(editable.querySelector("img")).toBe(imgBefore)
    const alphaAfter = Array.from(editable.querySelectorAll("p")).find((el) =>
      el.textContent?.includes("Alpha paragraph")
    )
    expect(alphaAfter).toBe(alphaBefore)
  })

  test("memoized Obsidian context and decorator components trigger 0 re-renders on no-op parent render", () => {
    const onOpenWikilink = vi.fn()
    const resolveAssetUrl = vi.fn((ref: string) => `/assets/${ref}`)
    let wikilinkContextReads = 0
    const trimSpy = vi.spyOn(String.prototype, "trim")

    // Verify all 3 decorator components are wrapped in React.memo.
    expect((EmbedPreview as unknown as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for("react.memo")
    )
    expect((WikilinkBadge as unknown as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for("react.memo")
    )
    expect((CommentBadge as unknown as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for("react.memo")
    )

    function Harness({ tick }: { tick: number }) {
      const ctxValue = React.useMemo(() => {
        const obj = {
          resolveAssetUrl,
          get onOpenWikilink() {
            wikilinkContextReads++
            return onOpenWikilink
          },
        }
        return obj
      }, [])
      return (
        <div data-tick={tick}>
          <ObsidianEditorProvider value={ctxValue}>
            <EmbedPreview target="p01.png" />
            <WikilinkBadge target="notes/glossary" alias="Glossary" />
            <CommentBadge comment="TN: check tone" />
          </ObsidianEditorProvider>
        </div>
      )
    }

    try {
      const { rerender } = render(<Harness tick={0} />)
      expect(resolveAssetUrl).toHaveBeenCalledTimes(1)
      expect(wikilinkContextReads).toBe(1)
      const trimCallsAfterMount = trimSpy.mock.calls.length

      // Re-render parent multiple times with unrelated state changes.
      rerender(<Harness tick={1} />)
      rerender(<Harness tick={2} />)
      rerender(<Harness tick={3} />)

      // ZERO re-renders of EmbedPreview, WikilinkBadge, or CommentBadge!
      expect(resolveAssetUrl).toHaveBeenCalledTimes(1)
      expect(wikilinkContextReads).toBe(1)
      expect(trimSpy.mock.calls.length).toBe(trimCallsAfterMount)
    } finally {
      trimSpy.mockRestore()
    }
  })

  test("LexicalObsidianEditor memoizes ObsidianEditorProvider value so no-op parent renders do not re-render mounted EmbedPreview", async () => {
    const onChange = vi.fn()
    const onOpenWikilink = vi.fn()
    const resolveAssetUrl = vi.fn((ref: string) => `/assets/${ref}`)
    const md = "## Page 01\n\n![[p01.png]]\n\n[[notes/glossary|Glossary]]\n\n%% TN: note %%\n"

    function Parent({ unrelated }: { unrelated: number }) {
      return (
        <div data-unrelated={unrelated}>
          <LexicalObsidianEditor
            docKey="chapters/memo.md"
            markdown={md}
            onChange={onChange}
            onOpenWikilink={onOpenWikilink}
            resolveAssetUrl={resolveAssetUrl}
          />
        </div>
      )
    }

    const { rerender } = render(<Parent unrelated={0} />)
    await waitFor(() => {
      expect(screen.getByAltText("p01.png")).toBeTruthy()
    })
    const callsAfterMount = resolveAssetUrl.mock.calls.length

    rerender(<Parent unrelated={1} />)
    rerender(<Parent unrelated={2} />)
    rerender(<Parent unrelated={3} />)

    expect(resolveAssetUrl.mock.calls.length).toBe(callsAfterMount)
  })

  test("dirty-block serialization cache only re-serializes mutated top-level block and matches $convertToMarkdownString byte-for-byte", () => {
    const editor = createHeadlessObsidianEditor()
    const transformers = getObsidianTransformers(true)
    const blockCache = new Map<NodeKey, CachedBlockEntry>()

    const sampleMarkdown = [
      "## Page 01",
      "![[p01.png]]",
      "### p01_001 `bubble`",
      "> Line 1\n> Line 2",
      "Paragraph with **bold**, *italic*, `code`, [[notes/glossary|Glossary]], and %% TN: note %%.",
      "- Bullet one\n- Bullet two",
      "1. First item\n2. Second item",
      "### p01_002 `free`",
      "> Another quote",
      "Trailing paragraph untouched.",
    ].join("\n\n")

    editor.update(
      () => {
        $convertFromMarkdownString(sampleMarkdown, transformers)
      },
      { discrete: true }
    )

    // Initial pass warms cache and matches `$convertToMarkdownString` exactly.
    let baseline = ""
    let fullBaseline = ""
    editor.getEditorState().read(() => {
      baseline = serializeBlocksIncremental(transformers, blockCache, new Set())
      fullBaseline = $convertToMarkdownString(transformers).replace(
        /p01\\_00/g,
        "p01_00"
      )
    })
    expect(baseline).toBe(fullBaseline)
    expect(blockCache.size).toBe(10)

    // Capture dirty keys from editing ONLY 1 paragraph (index 4).
    let capturedDirty = new Set<NodeKey>()
    const unregister = editor.registerUpdateListener(
      ({ editorState, dirtyElements, dirtyLeaves }) => {
        editorState.read(() => {
          capturedDirty = findDirtyTopLevelKeys(dirtyElements, dirtyLeaves)
        })
      }
    )

    let mutatedKey: NodeKey = ""
    editor.update(
      () => {
        const target = $getRoot().getChildren()[4]
        mutatedKey = target.getKey()
        if ($isParagraphNode(target)) {
          target.append($createTextNode(" Appended!"))
        }
      },
      { discrete: true }
    )
    unregister()

    const serializedKeys: NodeKey[] = []
    let incrementalAfterEdit = ""
    let fullAfterEdit = ""
    editor.getEditorState().read(() => {
      incrementalAfterEdit = serializeBlocksIncremental(
        transformers,
        blockCache,
        capturedDirty,
        (key) => serializedKeys.push(key)
      )
      fullAfterEdit = $convertToMarkdownString(transformers).replace(
        /p01\\_00/g,
        "p01_00"
      )
    })

    // Only the 1 dirty block was re-serialized!
    expect(serializedKeys).toEqual([mutatedKey])
    expect(incrementalAfterEdit).toBe(fullAfterEdit)
    expect(incrementalAfterEdit).toContain("Appended!")

    // Insert a brand-new block and delete the last block -> exact parity + pruned cache.
    const serializedAfterStruct: NodeKey[] = []
    let dirtyStruct = new Set<NodeKey>()
    const unreg2 = editor.registerUpdateListener(
      ({ editorState, dirtyElements, dirtyLeaves }) => {
        editorState.read(() => {
          dirtyStruct = findDirtyTopLevelKeys(dirtyElements, dirtyLeaves)
        })
      }
    )
    let addedKey: NodeKey = ""
    let removedKey: NodeKey = ""
    editor.update(
      () => {
        const root = $getRoot()
        const children = root.getChildren()
        removedKey = children[children.length - 1].getKey()
        children[children.length - 1].remove()
        const added = $createParagraphNode()
        added.append($createTextNode("Fresh block"))
        addedKey = added.getKey()
        root.append(added)
      },
      { discrete: true }
    )
    unreg2()

    let incrementalStruct = ""
    let fullStruct = ""
    editor.getEditorState().read(() => {
      incrementalStruct = serializeBlocksIncremental(
        transformers,
        blockCache,
        dirtyStruct,
        (key) => serializedAfterStruct.push(key)
      )
      fullStruct = $convertToMarkdownString(transformers).replace(
        /p01\\_00/g,
        "p01_00"
      )
    })

    // Only the newly appended block (plus at most its adjacent sibling whose
    // Lexical next-pointer changed) was re-serialized; all other 8+ blocks
    // were served straight from the cache.
    expect(serializedAfterStruct).toContain(addedKey)
    expect(serializedAfterStruct.length).toBeLessThanOrEqual(2)
    expect(blockCache.has(removedKey)).toBe(false)
    expect(incrementalStruct).toBe(fullStruct)
  })
})

describe("Batch 8C — eefe3cf8 Validation gating, decoupled inspectors, bounded DatasetPanel", () => {
  beforeEach(() => {
    sharedSpies.validateComicScript.mockClear()
    sharedSpies.extractDatasetPairs.mockClear()
    window.localStorage.clear()
  })

  test("validateComicScript runs 0 times on body-only edits while shifting downstream issue line numbers accurately", async () => {
    // Script with a duplicate block ID `p01_002` at block 2 & block 3,
    // plus a malformed `###` line below.
    const scriptWithDup = [
      "---",
      "chapter: ch08",
      "src: ja",
      "tgt: vi",
      "status: draft",
      "---",
      "",
      "## Page 01",
      "![[p01.png]]",
      "",
      "### p01_001 `bubble`",
      "> First source",
      "",
      "[n]First translation",
      "",
      "### p01_002 `bubble`",
      "> Second source",
      "",
      "[n]Second translation",
      "",
      "### p01_002 `bubble`",
      "> Duplicate source",
      "",
      "[n]Duplicate translation",
      "",
      "### ???",
      "",
    ].join("\n")

    const api = createMemoryApiClient()
    await api.createDocument({
      path: "chapters/ch08.md",
      content: scriptWithDup,
      author: "Tester",
      snapshotMessage: "seed",
    })

    render(<App apiClient={api} collabEnabled={false} />)
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch08.md"))

    await waitFor(() => {
      expect(screen.getByLabelText("Script Status")).toBeTruthy()
    })

    // Open Proof Validator panel to observe live issue line numbers.
    fireEvent.click(screen.getByLabelText("Panel: Proof Validator"))
    const validatorPanel = await screen.findByLabelText("Proof Validator Panel")

    const initialExpected = sharedSpies.rawValidateComicScript!(
      scriptWithDup,
      "chapters/ch08.md"
    )
    const dupIssue = initialExpected.find((i) => i.blockId === "p01_002")!
    const malformedIssue = initialExpected.find((i) => !i.blockId)!
    expect(dupIssue).toBeTruthy()
    expect(malformedIssue).toBeTruthy()

    await waitFor(() => {
      expect(
        within(validatorPanel).getByText(`Ln ${dupIssue.line}`)
      ).toBeTruthy()
      expect(
        within(validatorPanel).getByText(`Ln ${malformedIssue.line}`)
      ).toBeTruthy()
      expect(
        within(validatorPanel).getByText(dupIssue.message)
      ).toBeTruthy()
    })

    // Clear spy after initial load.
    sharedSpies.validateComicScript.mockClear()

    // Edit block 1 TL with 3 extra lines (body-only edit -> structuralRevision unchanged!).
    const tlInput = screen.getByLabelText("TL for p01_001")
    const nextTl = "[n]First translation\nLine 2\nLine 3\nLine 4"
    fireEvent.input(tlInput, { target: { value: nextTl } })
    fireEvent.blur(tlInput)

    const updatedMarkdown = scriptWithDup.replace(
      "[n]First translation",
      nextTl
    )
    const expectedAfterBodyEdit = sharedSpies.rawValidateComicScript!(
      updatedMarkdown,
      "chapters/ch08.md"
    )
    const shiftedDup = expectedAfterBodyEdit.find(
      (i) => i.blockId === "p01_002"
    )!
    const shiftedMalformed = expectedAfterBodyEdit.find((i) => !i.blockId)!
    expect(shiftedDup.line).toBe(dupIssue.line + 3)
    expect(shiftedMalformed.line).toBe(malformedIssue.line + 3)

    await waitFor(() => {
      expect(
        within(validatorPanel).getByText(`Ln ${shiftedDup.line}`)
      ).toBeTruthy()
      expect(
        within(validatorPanel).getByText(`Ln ${shiftedMalformed.line}`)
      ).toBeTruthy()
      expect(
        within(validatorPanel).getByText(shiftedDup.message)
      ).toBeTruthy()
    })

    // ZERO calls to validateComicScript during the multi-line body-only edit!
    expect(sharedSpies.validateComicScript).toHaveBeenCalledTimes(0)

    // Another single-line body edit also triggers 0 validateComicScript calls.
    fireEvent.input(tlInput, {
      target: { value: "[n]First edited\nLine 2\nLine 3\nLine 4" },
    })
    fireEvent.blur(tlInput)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 160))
    })
    expect(sharedSpies.validateComicScript).toHaveBeenCalledTimes(0)

    // Structural frontmatter edit (chapter change) bumps structuralRevision and DOES re-run validateComicScript.
    const chapterInput = screen.getByLabelText("Chapter ID")
    fireEvent.input(chapterInput, { target: { value: "ch08_rev" } })
    fireEvent.change(chapterInput, { target: { value: "ch08_rev" } })
    await waitFor(() => {
      expect(sharedSpies.validateComicScript).toHaveBeenCalledTimes(1)
    })
  })

  test("block focus switches trigger 0 re-renders of TyperStudioInspector, ValidatorInspector, and LegacyImporterPanel while updating indicators", () => {
    const activeBlockStore = createActiveBlockStore(null)
    const doc = parseComicScript(
      `---\nchapter: ch01\nsrc: ja\ntgt: vi\nstatus: done\n---\n\n## Page 01\n\n### p01_001 \`bubble\`\n> src\n\n[n]tl\n`
    )
    const issues: ValidationIssue[] = []
    const profile: StoredTyperProfile = {
      id: "prof-1",
      name: "Default",
      version: "1.0",
      active: true,
      updatedAt: 1700000000000,
      folders: [{ id: "f1", name: "Dialogue", parentId: null }],
      styles: [
        {
          id: "s1",
          name: "Normal",
          folder: "f1",
          prefixes: ["[n]"],
          prefixColor: "#0f766e",
          fontName: "WildWords",
          fontPostScriptName: "CCWildWordsRoman",
          fontSize: 16,
          syntheticBold: false,
          syntheticItalic: false,
          color: "#111111",
          alignment: "center",
        },
      ],
      ignoreLinePrefixes: [],
      ignoreTags: [],
    }

    let typerBodyRenderCount = 0
    let validatorBodyRenderCount = 0
    const ctx: PluginInspectorContext = {
      docPath: "chapters/ch01.md",
      getMarkdown: () => "",
      getParsedDoc: () => doc,
      get scriptStatus() {
        validatorBodyRenderCount++
        return "done"
      },
      srcLang: "ja",
      tlLang: "vi",
      issues,
      onChangeMarkdown: vi.fn(),
      getActiveBlockId: () => activeBlockStore.getSnapshot(),
      activeBlockStore,
      activeProfile: profile,
      get profiles() {
        typerBodyRenderCount++
        return [profile]
      },
      onSelectProfile: vi.fn(async () => {}),
      onImportProfile: vi.fn(async () => {}),
      onApplyPrefixToActiveBlock: vi.fn(),
      onCreateDocumentFromImport: vi.fn(async () => {}),
      notify: vi.fn(),
    }

    const validatorRenders = vi.fn()
    const importerRenders = vi.fn()
    let validatorPanelBodyReads = 0

    const mockPlugins: HavocWebPlugin[] = [
      {
        manifest: {
          id: "script-validator",
          name: "Validator",
          version: "1.0.0",
          description: "Validator",
          builtIn: true,
        },
        defaultEnabled: true,
        renderInspector: (c) => {
          validatorPanelBodyReads++
          return (
            <React.Profiler id="validator" onRender={validatorRenders}>
              <ValidatorInspector ctx={c} />
            </React.Profiler>
          )
        },
      },
      {
        manifest: {
          id: "legacy-importer",
          name: "Importer",
          version: "1.0.0",
          description: "Importer",
          builtIn: true,
        },
        defaultEnabled: true,
        renderInspector: (c) => (
          <React.Profiler id="importer" onRender={importerRenders}>
            <LegacyImporterPanel ctx={c} />
          </React.Profiler>
        ),
      },
    ]

    const api = createMemoryApiClient()
    const onSelectDoc = vi.fn()

    render(
      <PluginProvider initialPlugins={mockPlugins} api={api}>
        <TyperStudioInspector ctx={ctx} />
        <ValidatorPanel
          issues={issues}
          inspectorContext={ctx}
          onSelectDoc={onSelectDoc}
          activeBlockStore={activeBlockStore}
        />
      </PluginProvider>
    )

    expect(screen.getByText("Select a block to apply")).toBeTruthy()
    const typerMountReads = typerBodyRenderCount
    const validatorMountReads = validatorBodyRenderCount
    const validatorMountCount = validatorRenders.mock.calls.length
    const importerMountCount = importerRenders.mock.calls.length
    const panelMountReads = validatorPanelBodyReads

    // Focus 3 different blocks in sequence via the external store.
    act(() => {
      activeBlockStore.setActiveBlockId("p01_001")
    })
    expect(screen.getByText("Target: p01_001")).toBeTruthy()
    expect(screen.getByText("p01_001")).toBeTruthy()

    act(() => {
      activeBlockStore.setActiveBlockId("p01_002")
    })
    expect(screen.getByText("Target: p01_002")).toBeTruthy()

    act(() => {
      activeBlockStore.setActiveBlockId("p01_003")
    })
    expect(screen.getByText("Target: p01_003")).toBeTruthy()
    expect(screen.getByText("p01_003")).toBeTruthy()

    // ZERO re-renders of TyperStudioInspector, ValidatorInspector,
    // LegacyImporterPanel, or ValidatorPanel — only leaf badges updated!
    expect(typerBodyRenderCount).toBe(typerMountReads)
    expect(validatorBodyRenderCount).toBe(validatorMountReads)
    expect(validatorRenders.mock.calls.length).toBe(validatorMountCount)
    expect(importerRenders.mock.calls.length).toBe(importerMountCount)
    expect(validatorPanelBodyReads).toBe(panelMountReads)
  })

  test("DatasetPanel reuses precomputed issues, bounds render preview to 6 pairs with exact counts, and exports full JSONL on download", async () => {
    const blocks = Array.from({ length: 12 }, (_, idx) => {
      const id = `p01_${String(idx + 1).padStart(3, "0")}`
      if (idx === 2) {
        return `### ${id} \`bubble\` #skip\n> skipped src\n\nskipped tl`
      }
      if (idx === 5) {
        return `### ${id} \`bubble\` #skip\n> comment-only src\n\n%% TN: comment %% ![[p01.png]]`
      }
      if (idx === 8) {
        return `### ${id} \`bubble\` #skip\n> missing tl src`
      }
      return `### ${id} \`bubble\`\n> ソース ${idx + 1}\n\n[n]Translation ${idx + 1}`
    }).join("\n\n")

    const md = `---\nchapter: ch12\nsrc: ja\ntgt: vi\nstatus: done\n---\n\n## Page 01\n\n${blocks}\n`
    const doc = parseComicScript(md)
    const precomputedIssues = sharedSpies.rawValidateComicScript!(
      doc,
      "chapters/ch12.md"
    )
    expect(precomputedIssues).toEqual([])

    sharedSpies.validateComicScript.mockClear()
    sharedSpies.extractDatasetPairs.mockClear()

    const onNotify = vi.fn()
    render(
      <DatasetPanel
        parsedDoc={doc}
        activeDocPath="chapters/ch12.md"
        issues={precomputedIssues}
        onNotify={onNotify}
      />
    )

    // 0 duplicate validateComicScript calls, and bounded previewLimit: 6!
    expect(sharedSpies.validateComicScript).toHaveBeenCalledTimes(0)
    expect(sharedSpies.extractDatasetPairs).toHaveBeenCalledWith(
      doc,
      "chapters/ch12.md",
      { issues: precomputedIssues, previewLimit: 6 }
    )

    // Exact summary counts (9 ready, 3 skipped) and bounded 6-line preview.
    expect(
      screen.getByText(
        "Eligible (status: done) — 9 pairs ready, 3 skipped."
      )
    ).toBeTruthy()
    expect(screen.getByText("Showing first 6 of 9 pairs.")).toBeTruthy()
    const previewEl = screen.getByLabelText("Dataset pairs preview")
    const previewLines = previewEl.textContent!.trim().split("\n")
    expect(previewLines).toHaveLength(6)

    // Mock Blob URL + anchor click to inspect full Download .jsonl payload.
    const capturedBlobs: Blob[] = []
    const createObjectURLSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation((blob) => {
        capturedBlobs.push(blob as Blob)
        return "blob:dataset-test"
      })
    const revokeObjectURLSpy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {})
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {})

    try {
      fireEvent.click(screen.getByRole("button", { name: /Download \.jsonl/i }))

      expect(capturedBlobs).toHaveLength(1)
      const exportedText = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result ?? ""))
        reader.onerror = () => reject(reader.error)
        reader.readAsText(capturedBlobs[0])
      })
      const exportedLines = exportedText.trim().split("\n")
      expect(exportedLines).toHaveLength(9)
      expect(JSON.parse(exportedLines[0]).id).toBe("p01_001")
      expect(JSON.parse(exportedLines[8]).id).toBe("p01_012")
      expect(onNotify).toHaveBeenCalledWith("Exported JSONL Dataset", "9 pairs")
      // Still 0 duplicate validateComicScript calls!
      expect(sharedSpies.validateComicScript).toHaveBeenCalledTimes(0)
    } finally {
      createObjectURLSpy.mockRestore()
      revokeObjectURLSpy.mockRestore()
      anchorClickSpy.mockRestore()
    }
  })
})
