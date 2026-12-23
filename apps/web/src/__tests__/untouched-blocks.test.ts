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
} from "../editor/lexicalBlockSync"
import { ObsidianCommentNode } from "../editor/nodes/ObsidianCommentNode"
import { ObsidianEmbedNode } from "../editor/nodes/ObsidianEmbedNode"
import { ObsidianWikilinkNode } from "../editor/nodes/ObsidianWikilinkNode"
import { getObsidianTransformers } from "../editor/transformers/obsidianTransformers"

const SOURCE = [
  "### p01_001 `bubble`",
  "> こんにちは",
  "[n]EDIT ME",
  "[n]Chủ tịch ơi~~",
  "[n]Hả~~~!?",
  "[n]vui quá ^_^",
  "[n]____",
  "http://x.com/a_b",
  "### \\_word\\_ example",
  "[n]Đ*t",
]
  // one top-level block per entry: blank-line separated
  .join("\n\n")

test("editing one paragraph leaves untouched source blocks byte-identical", () => {
  const transformers = getObsidianTransformers(true)
  const editor = createEditor({
    namespace: "untouched",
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
  const cache = new Map<NodeKey, CachedBlockEntry>()
  editor.update(
    () => {
      reconcileExternalMarkdown("", SOURCE, transformers, cache, {
        forceFull: true,
      })
    },
    { discrete: true }
  )

  // Untouched import -> nothing dirty -> exact source back.
  let same = ""
  editor.getEditorState().read(() => {
    same = serializeBlocksIncremental(transformers, cache, new Set())
  })
  expect(same).toBe(SOURCE)

  // Edit exactly one paragraph and collect dirty top-level keys.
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
      for (const child of $getRoot().getChildren()) {
        if (child.getTextContent().includes("EDIT ME")) {
          const text = (
            child as unknown as { getFirstChild(): LexicalNode | null }
          ).getFirstChild()
          if ($isTextNode(text)) text.setTextContent("[n]EDITED")
        }
      }
    },
    { discrete: true }
  )
  off()
  expect(dirty.size).toBe(1)

  let out = ""
  editor.getEditorState().read(() => {
    out = serializeBlocksIncremental(transformers, cache, dirty)
  })
  expect(out).toBe(SOURCE.replace("[n]EDIT ME", "[n]EDITED"))
  for (const line of [
    "[n]Chủ tịch ơi~~",
    "[n]Hả~~~!?",
    "[n]vui quá ^_^",
    "[n]____",
    "http://x.com/a_b",
    "### \\_word\\_ example",
  ]) {
    expect(out).toContain(line)
  }
})
