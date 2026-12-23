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
  unescapeScriptMarkdown,
} from "../editor/lexicalBlockSync"
import { ObsidianCommentNode } from "../editor/nodes/ObsidianCommentNode"
import { ObsidianEmbedNode } from "../editor/nodes/ObsidianEmbedNode"
import { ObsidianWikilinkNode } from "../editor/nodes/ObsidianWikilinkNode"
import { getObsidianTransformers } from "../editor/transformers/obsidianTransformers"

function editBlock(source: string, find: string, replacement: string): string {
  const transformers = getObsidianTransformers(true)
  const editor = createEditor({
    namespace: "sep",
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
      reconcileExternalMarkdown("", source, transformers, cache, {
        forceFull: true,
      })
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
  let out = ""
  editor.getEditorState().read(() => {
    out = serializeBlocksIncremental(transformers, cache, dirty)
  })
  return out
}

test("split reports verbatim separators between blocks", () => {
  const r = splitTopLevelMarkdownBlocks("## Page\n### p01\n\n[n]a\n\n\n[n]b")
  expect(r.blocks).toEqual(["## Page", "### p01", "[n]a", "[n]b"])
  expect(r.separators).toEqual(["\n", "\n\n", "\n\n\n"])
})

test("editing one [sfx] line in a tight chapter yields a one-line diff", () => {
  const src = [
    "## Page 1",
    "### p01_001",
    "![[p01.png]]",
    "[sfx]BOOM",
    "### p01_002",
    "[n]hello",
  ].join("\n")
  const out = editBlock(src, "[sfx]BOOM", "[sfx]BANG")
  expect(out).toBe(src.replace("[sfx]BOOM", "[sfx]BANG"))
  expect(out.split("\n").length).toBe(src.split("\n").length)
})

test("mixed tight and loose separators are preserved", () => {
  const src = "## Page\n### p01_001\n\n[n]one\n\n\n[n]two\n### p01_002\n[n]three"
  expect(editBlock(src, "[n]two", "[n]TWO")).toBe(src.replace("[n]two", "[n]TWO"))
})

test("edited blocks unescape lone * and multi-tilde runs", () => {
  const src = "### p01_001\n\n[n]old\n\n[i]old2"
  const out = editBlock(src, "[n]old", "[n]Kei ơi~~ đừng cù nữa mà ^_^ ____ Đ*t!")
  expect(out).toContain("[n]Kei ơi~~ đừng cù nữa mà ^_^ ____ Đ*t!")
  const out2 = editBlock(src, "[i]old2", "[i]Hả~~~!? Mille-nium ơi~~")
  expect(out2).toContain("[i]Hả~~~!? Mille-nium ơi~~")
  for (const o of [out, out2]) {
    expect(o).not.toContain("\\*")
    expect(o).not.toContain("\\~")
  }
})

test("unescape keeps real pairs and protected spans", () => {
  const keep = [
    "\\_word\\_",
    "\\~\\~strike\\~\\~",
    "\\*emph\\*",
    "\\* item",
    "`a\\_b\\*c\\~d`",
    "%%a\\*b\\~\\~c%%",
    "[l](http://x/a\\_b)",
  ]
  for (const k of keep) expect(unescapeScriptMarkdown(k)).toBe(k)
  const fenced = "```\nx\\*y\\~\\~z\n```"
  expect(unescapeScriptMarkdown(fenced)).toBe(fenced)
  expect(unescapeScriptMarkdown("Đ\\*t")).toBe("Đ*t")
  expect(unescapeScriptMarkdown("Hả\\~\\~\\~!? ơi\\~\\~")).toBe("Hả~~~!? ơi~~")
})
