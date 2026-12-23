import { CodeHighlightNode, CodeNode } from "@lexical/code"
import { AutoLinkNode, LinkNode } from "@lexical/link"
import { ListItemNode, ListNode } from "@lexical/list"
import { HeadingNode, QuoteNode } from "@lexical/rich-text"
import { $convertFromMarkdownString } from "@lexical/markdown"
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

function newEditor() {
  return createEditor({
    namespace: "sep2",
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

/** Formats of every text node after re-importing markdown (0 = plain). */
function reimportFormats(md: string): number[] {
  const editor = newEditor()
  const out: number[] = []
  editor.update(
    () => {
      $convertFromMarkdownString(md, getObsidianTransformers(true))
    },
    { discrete: true }
  )
  editor.getEditorState().read(() => {
    const visit = (n: LexicalNode) => {
      if ($isTextNode(n)) out.push(n.getFormat())
      ;(n as unknown as { getChildren?: () => LexicalNode[] })
        .getChildren?.()
        .forEach(visit)
    }
    $getRoot().getChildren().forEach(visit)
  })
  return out
}

test("round trip: unescaped output re-imports as plain text", () => {
  for (const exported of [
    "[i]Hả\\~\\~\\~mille ơi\\~\\~ nhé",
    "\\~\\~\\~x\\~\\~\\~",
    "ơi\\~\\~\\~x\\~\\~ y",
    "[i]Hả\\~\\~\\~!? Mille-nium ơi\\~\\~",
    "Đ\\*t",
  ]) {
    const un = unescapeScriptMarkdown(exported)
    const expectedPlain = exported.replace(/\\([~*])/g, "$1")
    const formatsOfLiteral = reimportFormats(exported)
    expect(formatsOfLiteral.every((f) => f === 0)).toBe(true)
    // Whatever is unescaped must still re-import with no strike/italic.
    expect(reimportFormats(un).every((f) => f === 0)).toBe(true)
    if (exported.includes("!?") || exported.includes("Đ")) {
      expect(un).toBe(expectedPlain)
    }
  }
})

test("escapes guarding real pairs stay, including across protected spans", () => {
  for (const k of [
    "\\~\\~ơi\\~\\~\\~",
    "\\~\\~a\\~\\~\\~b\\~\\~",
    "\\*a `code` b\\*",
    "\\~\\~a `code` b\\~\\~",
    "\\~\\~a %%c%% b\\~\\~",
    "\\~\\~\\~x\\~\\~\\~",
  ]) {
    expect(unescapeScriptMarkdown(k)).toBe(k)
  }
  expect(unescapeScriptMarkdown("Hả\\~\\~\\~mille ơi\\~\\~ nhé")).toContain("\\~")
})

function makeSeeded(src: string) {
  const transformers = getObsidianTransformers(true)
  const editor = newEditor()
  const cache = new Map<NodeKey, CachedBlockEntry>()
  editor.update(
    () => {
      reconcileExternalMarkdown("", src, transformers, cache, { forceFull: true })
    },
    { discrete: true }
  )
  const serialize = (dirty: Set<NodeKey> = new Set()) => {
    let out = ""
    editor.getEditorState().read(() => {
      out = serializeBlocksIncremental(transformers, cache, dirty)
    })
    return out
  }
  const external = (prev: string, next: string) => {
    let outcome = ""
    editor.update(
      () => {
        outcome = reconcileExternalMarkdown(prev, next, transformers, cache)
      },
      { discrete: true }
    )
    return outcome
  }
  const editText = (find: string, repl: string) => {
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
        const visit = (n: LexicalNode) => {
          if ($isTextNode(n) && n.getTextContent().includes(find)) {
            n.setTextContent(n.getTextContent().replace(find, repl))
          }
          ;(n as unknown as { getChildren?: () => LexicalNode[] })
            .getChildren?.()
            .forEach(visit)
        }
        $getRoot().getChildren().forEach(visit)
      },
      { discrete: true }
    )
    off()
    return serialize(dirty)
  }
  return { serialize, external, editText }
}

test("external blank-line-only change is honoured by a later Rich edit", () => {
  const a = "## P\n### p01\n[n]one\n### p02\n[n]two"
  const b = "## P\n\n### p01\n\n[n]one\n\n### p02\n[n]two"
  const h = makeSeeded(a)
  expect(h.external(a, b)).toBe("noop")
  expect(h.serialize()).toBe(b)
  expect(h.editText("[n]two", "[n]TWO")).toBe(b.replace("[n]two", "[n]TWO"))
})

test("separators survive external structural insert, delete and reorder", () => {
  const a = "### p01\n[n]one\n\n### p02\n[n]two\n### p03\n[n]three"
  const cases = [
    // insert
    "### p01\n[n]one\n\n### p02\n[n]two\n\n### p02b\n[n]new\n### p03\n[n]three",
    // delete
    "### p01\n[n]one\n\n### p03\n[n]three",
    // reorder
    "### p03\n[n]three\n### p02\n[n]two\n\n### p01\n[n]one",
  ]
  for (const next of cases) {
    const h = makeSeeded(a)
    h.external(a, next)
    expect(h.serialize()).toBe(next)
    const edited = h.editText("[n]three", "[n]THREE")
    expect(edited).toBe(next.replace("[n]three", "[n]THREE"))
  }
})

test("punctuation-adjacent tilde runs round-trip without forming strikethrough", () => {
  const cases = [
    "~~a!~~~",
    '~~~"~~',
    "[i]~~wow!~~~",
    "[i]~~~(wow)~~",
    "[i]Hả~~~!? Mille-nium ơi~~",
  ]
  for (const plain of cases) {
    const exported = plain.replace(/~/g, "\\~")
    const un = unescapeScriptMarkdown(exported)
    // Whatever we emit must re-import with the same formatting as the
    // fully escaped (all plain) form.
    expect(reimportFormats(un)).toEqual(reimportFormats(exported))
  }
  const clean = "[i]Hả\\~\\~\\~!? Mille-nium ơi\\~\\~"
  expect(unescapeScriptMarkdown(clean)).toBe("[i]Hả~~~!? Mille-nium ơi~~")
  // Struck `a!~` keeps the escape touching the real closing `~~`.
  const struck = "\\~\\~a!\\~\\~\\~ !"
  expect(reimportFormats(unescapeScriptMarkdown(struck))).toEqual(
    reimportFormats(struck)
  )
  // Real closing `~~` after punctuation followed by escaped literal `~` or `~~`
  // must unescape cleanly and preserve strikethrough formatting on re-import.
  for (const [exported, expected] of [
    ["~~a!~~\\~", "~~a!~~~"],
    ["~~a!~~\\~\\~", "~~a!~~~~"],
  ] as const) {
    const out = unescapeScriptMarkdown(exported)
    expect(out).toBe(expected)
    expect(reimportFormats(out)).toEqual([4, 0])
  }
  const protectedStruck = "~~a!\\~~~ !"
  expect(unescapeScriptMarkdown(protectedStruck)).toBe(protectedStruck)
  expect(reimportFormats(unescapeScriptMarkdown(protectedStruck))).toEqual(
    reimportFormats(protectedStruck)
  )
  // Opening `~~` preceded by punctuation with no earlier opener must stay escaped.
  for (const openerCase of ["x(~~\\~(~~", "x(!~~\\~!~~", "x(~~\\~~~"]) {
    expect(reimportFormats(unescapeScriptMarkdown(openerCase))).toEqual(
      reimportFormats(openerCase)
    )
  }
})
