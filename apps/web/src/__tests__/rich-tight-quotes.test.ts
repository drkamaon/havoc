import { parseComicScript } from "@havoc/shared"
import { CodeHighlightNode, CodeNode } from "@lexical/code"
import { AutoLinkNode, LinkNode } from "@lexical/link"
import { ListItemNode, ListNode } from "@lexical/list"
import { HeadingNode, QuoteNode } from "@lexical/rich-text"
import {
  $getRoot,
  $isTextNode,
  createEditor,
  type LexicalNode,
  type NodeKey,
} from "lexical"
import { expect, test } from "vitest"
import {
  type CachedBlockEntry,
  findDirtyTopLevelKeys,
  reconcileExternalMarkdown,
  serializeBlocksIncremental,
  splitTopLevelMarkdownBlocks,
} from "../editor/lexicalBlockSync"
import { ObsidianCommentNode } from "../editor/nodes/ObsidianCommentNode"
import { ObsidianEmbedNode } from "../editor/nodes/ObsidianEmbedNode"
import { ObsidianWikilinkNode } from "../editor/nodes/ObsidianWikilinkNode"
import { getObsidianTransformers } from "../editor/transformers/obsidianTransformers"

function createTestEditor() {
  return createEditor({
    namespace: "tight-quotes",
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
    onError(e) {
      throw e
    },
  })
}

function editWord(
  source: string,
  find: string,
  replacement: string,
  mode: "full" | "incremental" = "full"
): { output: string; outcome: string } {
  const transformers = getObsidianTransformers(true)
  const editor = createTestEditor()
  const cache = new Map<NodeKey, CachedBlockEntry>()
  let outcome = ""

  if (mode === "full") {
    editor.update(
      () => {
        outcome = reconcileExternalMarkdown("", source, transformers, cache, {
          forceFull: true,
        })
      },
      { discrete: true }
    )
  } else {
    // Seed with a tiny prefix edit so the changed block imports incrementally.
    const seed = source.replace(find, `${find}_seed`)
    editor.update(
      () => {
        reconcileExternalMarkdown("", seed, transformers, cache, {
          forceFull: true,
        })
      },
      { discrete: true }
    )
    editor.update(
      () => {
        outcome = reconcileExternalMarkdown(seed, source, transformers, cache)
      },
      { discrete: true }
    )
  }

  let dirty = new Set<NodeKey>()
  const off = editor.registerUpdateListener(
    ({ editorState, dirtyElements, dirtyLeaves }) => {
      editorState.read(() => {
        dirty = findDirtyTopLevelKeys(dirtyElements, dirtyLeaves)
      })
    }
  )

  editor.update(
    () => {
      const visit = (node: LexicalNode) => {
        if ($isTextNode(node) && node.getTextContent().includes(find)) {
          node.setTextContent(node.getTextContent().replace(find, replacement))
        }
        const kids = (node as unknown as { getChildren?: () => LexicalNode[] })
          .getChildren?.()
        kids?.forEach(visit)
      }
      $getRoot().getChildren().forEach(visit)
    },
    { discrete: true }
  )
  off()

  expect(dirty.size).toBeGreaterThan(0)

  let output = ""
  editor.getEditorState().read(() => {
    output = serializeBlocksIncremental(transformers, cache, dirty)
  })
  return { output, outcome }
}

function getFirstBlock(markdown: string) {
  const parsed = parseComicScript(markdown)
  const block = parsed.pages[0]?.blocks[0] ?? parsed.orphanBlocks[0]
  expect(block).toBeDefined()
  return block!
}

for (const mode of ["full", "incremental"] as const) {
  test(`tight source (> src\\ntl) preserves translation field (${mode})`, () => {
    const src = [
      "## Page 1",
      "### p01_001 `bubble`",
      "> こんにちは",
      "Hello world!",
      "### p01_002 `bubble`",
      "> untouched",
      "keep me",
    ].join("\n")

    const split = splitTopLevelMarkdownBlocks(src)
    expect(split.blocks).toContain("> こんにちは")
    expect(split.blocks).toContain("Hello world!")

    const { output, outcome } = editWord(src, "world", "everyone", mode)
    expect(outcome).toBe(mode)
    expect(output).toBe(src.replace("world", "everyone"))

    const block = getFirstBlock(output)
    expect(block.src).toBe("こんにちは")
    expect(block.tl).toBe("Hello everyone!")

    const parsed = parseComicScript(output)
    expect(parsed.pages[0].blocks[1].src).toBe("untouched")
    expect(parsed.pages[0].blocks[1].tl).toBe("keep me")
  })

  test(`spaced source (> src\\n\\ntl) preserves blank line and fields (${mode})`, () => {
    const src = [
      "## Page 1",
      "### p01_001 `bubble`",
      "> ありがとう",
      "",
      "Thank you!",
      "### p01_002 `bubble`",
      "> untouched",
      "",
      "still here",
    ].join("\n")

    const { output, outcome } = editWord(src, "Thank", "Thanks", mode)
    expect(outcome).toBe(mode)
    expect(output).toBe(src.replace("Thank", "Thanks"))

    const block = getFirstBlock(output)
    expect(block.src).toBe("ありがとう")
    expect(block.tl).toBe("Thanks you!")
  })

  test(`multiline source (> line1\\n> line2\\ntl) keeps both quote lines separate from tl (${mode})`, () => {
    const src = [
      "## Page 1",
      "### p01_001 `bubble`",
      "> line one",
      "> line two",
      "Translated line?",
      "### p01_002 `bubble`",
      "> untouched",
      "keep",
    ].join("\n")

    const { output, outcome } = editWord(src, "Translated", "Edited", mode)
    expect(outcome).toBe(mode)
    expect(output).toBe(src.replace("Translated", "Edited"))

    const block = getFirstBlock(output)
    expect(block.src).toBe("line one\nline two")
    expect(block.tl).toBe("Edited line?")
  })

  test(`empty translation keeps src intact (${mode})`, () => {
    const src = [
      "## Page 1",
      "### p01_001 `bubble`",
      "> source only",
      "### p01_002 `bubble`",
      "> untouched",
      "next tl",
    ].join("\n")

    const { output, outcome } = editWord(src, "only", "text", mode)
    expect(outcome).toBe(mode)
    expect(output).toBe(src.replace("only", "text"))

    const block = getFirstBlock(output)
    expect(block.src).toBe("source text")
    expect(block.tl).toBe("")
  })

  test(`bare > between source lines stays inside src quote (${mode})`, () => {
    const src = [
      "## Page 1",
      "### p01_001 `bubble`",
      "> line 1",
      ">",
      "> line 2",
      "Translated line",
      "### p01_002 `bubble`",
      "> untouched",
      "keep",
    ].join("\n")

    const split = splitTopLevelMarkdownBlocks(src)
    expect(split.blocks).toContain("> line 1\n>\n> line 2")
    expect(split.blocks).toContain("Translated line")

    const { output, outcome } = editWord(src, "Translated", "Edited", mode)
    expect(outcome).toBe(mode)
    expect(output).toBe(src.replace("Translated", "Edited"))

    const block = getFirstBlock(output)
    expect(block.src).toBe("line 1\n\nline 2")
    expect(block.tl).toBe("Edited line")
  })

  test(`bare > source followed by tight translation stays separate (${mode})`, () => {
    const src = [
      "## Page 1",
      "### p01_001 `bubble`",
      ">",
      "Tight translation",
      "### p01_002 `bubble`",
      "> untouched",
      "keep",
    ].join("\n")

    const split = splitTopLevelMarkdownBlocks(src)
    expect(split.blocks).toContain(">")
    expect(split.blocks).toContain("Tight translation")

    const { output, outcome } = editWord(src, "Tight", "Edited", mode)
    expect(outcome).toBe(mode)
    expect(output).toBe(src.replace("Tight", "Edited"))

    const block = getFirstBlock(output)
    expect(block.src).toBe("")
    expect(block.tl).toBe("Edited translation")
  })

  test(`>text source without space keeps translation separate (${mode})`, () => {
    const src = [
      "## Page 1",
      "### p01_001 `bubble`",
      ">こんにちは",
      "Hello",
      "### p01_002 `bubble`",
      "> untouched",
      "keep",
    ].join("\n")

    const split = splitTopLevelMarkdownBlocks(src)
    expect(split.blocks).toContain(">こんにちは")
    expect(split.blocks).toContain("Hello")

    const { output, outcome } = editWord(src, "Hello", "Hi", mode)
    expect(outcome).toBe(mode)
    expect(output).toBe(src.replace("Hello", "Hi"))

    const block = getFirstBlock(output)
    expect(block.src).toBe("こんにちは")
    expect(block.tl).toBe("Hi")
  })

  test(`editing > src text keeps single newline before untouched tl (${mode})`, () => {
    const src = [
      "## Page 1",
      "### p01_001 `bubble`",
      "> old source",
      "Untouched translation!",
      "### p01_002 `bubble`",
      "> untouched",
      "keep",
    ].join("\n")

    const { output, outcome } = editWord(src, "old", "new", mode)
    expect(outcome).toBe(mode)
    expect(output).toBe(src.replace("old", "new"))

    const block = getFirstBlock(output)
    expect(block.src).toBe("new source")
    expect(block.tl).toBe("Untouched translation!")
  })
}

test("quote with lazy continuation inside translation keeps merging after > src", () => {
  const src = [
    "## Page 1",
    "### p01_001 `bubble`",
    "> 原文",
    "He read:",
    "> Keep out",
    "and turned back.",
    "### p01_002 `bubble`",
    "> untouched",
    "keep",
  ].join("\n")

  const split = splitTopLevelMarkdownBlocks(src)
  expect(split.blocks).toContain("> 原文")
  expect(split.blocks).toContain("He read:")
  expect(split.blocks).toContain("> Keep out\nand turned back.")
})

test("quote with lazy continuation in block with no source keeps merging", () => {
  const src = [
    "## Page 1",
    "### p01_001 `bubble`",
    "Intro",
    "> Keep out",
    "and turned back.",
    "### p01_002 `bubble`",
    "> untouched",
    "keep",
  ].join("\n")

  const split = splitTopLevelMarkdownBlocks(src)
  expect(split.blocks).toContain("Intro")
  expect(split.blocks).toContain("> Keep out\nand turned back.")
})

test(">5 items plus lazy line outside script block and inside translation exports verbatim", () => {
  const prose = [
    "## Notes",
    ">5 items",
    "lazy continuation",
    "",
    "EDIT ME",
  ].join("\n")
  const proseOut = editWord(prose, "EDIT ME", "EDITED", "full").output
  expect(proseOut).toBe(prose.replace("EDIT ME", "EDITED"))

  const inTl = [
    "## Page 1",
    "### p01_001 `bubble`",
    "> 原文",
    "EDIT ME",
    ">5 items",
    "lazy continuation",
  ].join("\n")
  const tlOut = editWord(inTl, "EDIT ME", "EDITED", "full").output
  expect(tlOut).toBe(inTl.replace("EDIT ME", "EDITED"))
})

test("unclosed code fence later preserves tight newlines and original >text source", () => {
  const src = [
    "## Page 1",
    "### p01_001 `bubble`",
    "> こんにちは",
    "Hello world",
    "### p01_002 `bubble`",
    ">text",
    "Untouched tl",
    "",
    "```md",
    "unclosed fence",
  ].join("\n")

  const split = splitTopLevelMarkdownBlocks(src)
  expect(split.hasUnclosedFence).toBe(true)
  expect(split.blocks).toContain("> こんにちは")
  expect(split.blocks).toContain("Hello world")
  expect(split.blocks).toContain(">text")

  const { output } = editWord(src, "world", "everyone", "full")
  expect(output).toContain(
    [
      "## Page 1",
      "### p01_001 `bubble`",
      "> こんにちは",
      "Hello everyone",
      "### p01_002 `bubble`",
      ">text",
      "Untouched tl",
    ].join("\n")
  )
  const parsed = parseComicScript(output)
  expect(parsed.pages[0].blocks[0].src).toBe("こんにちは")
  expect(parsed.pages[0].blocks[0].tl).toBe("Hello everyone")
  expect(parsed.pages[0].blocks[1].src).toBe("text")
})

test("incremental heading transition refreshes script-source role for unchanged >5 items", () => {
  const scriptDoc = [
    "## Page 1",
    "### p01",
    ">5 items",
  ].join("\n")
  const notesDoc = [
    "## Page 1",
    "## Notes",
    ">5 items",
  ].join("\n")

  const transformers = getObsidianTransformers(true)

  // Script -> Notes: unchanged >5 items must become ParagraphNode, not stale QuoteNode.
  {
    const editor = createTestEditor()
    const cache = new Map<NodeKey, CachedBlockEntry>()
    editor.update(
      () => {
        reconcileExternalMarkdown("", scriptDoc, transformers, cache, {
          forceFull: true,
        })
      },
      { discrete: true }
    )
    editor.update(
      () => {
        reconcileExternalMarkdown(scriptDoc, notesDoc, transformers, cache)
      },
      { discrete: true }
    )
    let dirty = new Set<NodeKey>()
    const off = editor.registerUpdateListener(
      ({ editorState, dirtyElements, dirtyLeaves }) => {
        editorState.read(() => {
          dirty = findDirtyTopLevelKeys(dirtyElements, dirtyLeaves)
        })
      }
    )
    editor.update(
      () => {
        const visit = (node: LexicalNode) => {
          if ($isTextNode(node) && node.getTextContent().includes("items")) {
            node.setTextContent(node.getTextContent().replace("items", "boxes"))
          }
          const kids = (node as unknown as { getChildren?: () => LexicalNode[] })
            .getChildren?.()
          kids?.forEach(visit)
        }
        $getRoot().getChildren().forEach(visit)
      },
      { discrete: true }
    )
    off()
    let out = ""
    editor.getEditorState().read(() => {
      out = serializeBlocksIncremental(transformers, cache, dirty)
    })
    expect(out).toBe(notesDoc.replace("items", "boxes"))
  }

  // Notes -> Script: unchanged >5 items must become QuoteNode (not stale ParagraphNode).
  {
    const editor = createTestEditor()
    const cache = new Map<NodeKey, CachedBlockEntry>()
    editor.update(
      () => {
        reconcileExternalMarkdown("", notesDoc, transformers, cache, {
          forceFull: true,
        })
      },
      { discrete: true }
    )
    editor.update(
      () => {
        reconcileExternalMarkdown(notesDoc, scriptDoc, transformers, cache)
      },
      { discrete: true }
    )
    let lastNodeType = ""
    editor.getEditorState().read(() => {
      const children = $getRoot().getChildren()
      lastNodeType = children[children.length - 1]?.getType() ?? ""
    })
    expect(lastNodeType).toBe("quote")
  }
})

test("tight source quote before list or code fence stays in scriptSourceBlockIndices without duplicating lines", () => {
  const afterCases = [
    ["bullet list", "- bullet translation"],
    ["ordered list", "1. ordered item"],
    ["check list", "- [ ] check item"],
    ["closed fence", "```md\ncode\n```"],
    ["unclosed fence", "```md\nunclosed"],
  ] as const

  for (const [label, tail] of afterCases) {
    const src = [
      "## Page 1",
      "### p01_001 `bubble`",
      ">text",
      "> line 2",
      tail,
    ].join("\n")

    const split = splitTopLevelMarkdownBlocks(src)
    const quoteIdx = split.blocks.indexOf(">text\n> line 2")
    expect(quoteIdx, `${label}: quote block missing`).toBeGreaterThanOrEqual(0)
    expect(
      split.scriptSourceBlockIndices?.has(quoteIdx),
      `${label}: quote index missing from scriptSourceBlockIndices`
    ).toBe(true)

    const { output } = editWord(src, "line 2", "line two", "full")
    const matches = output.match(/^>\s?text$/gm) ?? []
    expect(matches.length, `${label}: duplicated >text line`).toBe(1)
    expect(output, `${label}: edited quote missing`).toMatch(/^>\s?text\n> line two$/m)
  }
})

test("ordinary prose blockquote outside script blocks keeps continuation merging", () => {
  const prose = [
    "## Notes",
    "> quoted line one",
    "continuation line two",
    "",
    "after paragraph",
  ].join("\n")

  const split = splitTopLevelMarkdownBlocks(prose)
  expect(split.blocks).toEqual([
    "## Notes",
    "> quoted line one\ncontinuation line two",
    "after paragraph",
  ])
})
