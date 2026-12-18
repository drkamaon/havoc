import { CodeHighlightNode, CodeNode } from "@lexical/code"
import { AutoLinkNode, LinkNode } from "@lexical/link"
import { ListItemNode, ListNode } from "@lexical/list"
import {
  $convertFromMarkdownString,
  $convertToMarkdownString,
} from "@lexical/markdown"
import { HeadingNode, QuoteNode } from "@lexical/rich-text"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import { $getRoot, createEditor } from "lexical"
import * as React from "react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { LexicalObsidianEditor } from "../editor/LexicalObsidianEditor"
import {
  $createObsidianCommentNode,
  CommentBadge,
  ObsidianCommentNode,
} from "../editor/nodes/ObsidianCommentNode"
import { ObsidianEmbedNode } from "../editor/nodes/ObsidianEmbedNode"
import { ObsidianWikilinkNode } from "../editor/nodes/ObsidianWikilinkNode"
import {
  COMMENT_TRANSFORMER,
  getObsidianTransformers,
} from "../editor/transformers/obsidianTransformers"

function getAccessibleText(el: HTMLElement): string {
  return Array.from(el.children)
    .filter((child) => child.getAttribute("aria-hidden") !== "true")
    .map((child) => child.textContent ?? "")
    .join("")
}

function createHeadlessEditor() {
  return createEditor({
    namespace: "a11y-89-obsidian-comment-test",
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

describe('Issue #89 (c5ee06c3): CommentBadge role="note" and sr-only boundaries', () => {
  afterEach(() => {
    cleanup()
  })

  test('renders non-empty comment with role="note", no aria-label, aria-hidden delimiters, and sr-only start/end boundaries', () => {
    render(<CommentBadge comment="  TN: keep honorific  " />)

    const note = screen.getByRole("note")
    expect(note.tagName).toBe("SPAN")
    expect(note.getAttribute("aria-label")).toBeNull()
    expect(note.getAttribute("title")).toBe(
      "Obsidian comment (excluded from exports)"
    )
    expect(note.querySelector("[aria-label]")).toBeNull()

    const delimiters = Array.from(
      note.querySelectorAll<HTMLElement>('[aria-hidden="true"]')
    )
    expect(delimiters).toHaveLength(2)
    expect(delimiters.map((el) => el.textContent)).toEqual(["%%", "%%"])

    const srOnly = Array.from(note.querySelectorAll<HTMLElement>(".sr-only"))
    expect(srOnly).toHaveLength(2)
    expect(srOnly[0].textContent).toBe("Comment (excluded from exports): ")
    expect(srOnly[1].textContent).toBe(" (end comment)")

    const children = Array.from(note.children)
    expect(children).toHaveLength(5)
    expect(children[0]).toBe(delimiters[0])
    expect(children[1]).toBe(srOnly[0])
    expect(children[2].tagName).toBe("SPAN")
    expect(children[2].className).toBe("")
    expect(children[2].getAttribute("aria-hidden")).toBeNull()
    expect(children[2].textContent).toBe("TN: keep honorific")
    expect(children[3]).toBe(srOnly[1])
    expect(children[4]).toBe(delimiters[1])

    expect(getAccessibleText(note)).toBe(
      "Comment (excluded from exports): TN: keep honorific (end comment)"
    )
  })

  test.each(["", "   ", "\t\n  "])(
    'renders empty/whitespace comment (%j) with single sr-only empty message and no empty start/end markers',
    (rawComment) => {
      render(<CommentBadge comment={rawComment} />)

      const note = screen.getByRole("note")
      expect(note.tagName).toBe("SPAN")
      expect(note.getAttribute("aria-label")).toBeNull()
      expect(note.querySelector("[aria-label]")).toBeNull()

      const delimiters = Array.from(
        note.querySelectorAll<HTMLElement>('[aria-hidden="true"]')
      )
      expect(delimiters).toHaveLength(2)
      expect(delimiters.map((el) => el.textContent)).toEqual(["%%", "%%"])

      const srOnly = Array.from(note.querySelectorAll<HTMLElement>(".sr-only"))
      expect(srOnly).toHaveLength(1)
      expect(srOnly[0].textContent).toBe(
        "Empty comment (excluded from exports)"
      )

      const children = Array.from(note.children)
      expect(children).toHaveLength(3)
      expect(children[0]).toBe(delimiters[0])
      expect(children[1]).toBe(srOnly[0])
      expect(children[2]).toBe(delimiters[1])

      expect(getAccessibleText(note)).toBe(
        "Empty comment (excluded from exports)"
      )
    }
  )

  test("calls comment.trim() only once per render and preserves React.memo bailout", () => {
    expect((CommentBadge as unknown as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for("react.memo")
    )

    function Harness({ tick, comment }: { tick: number; comment: string }) {
      return (
        <div data-tick={tick}>
          <CommentBadge comment={comment} />
        </div>
      )
    }

    const trimSpy = vi.spyOn(String.prototype, "trim")
    try {
      const { rerender } = render(
        <Harness tick={0} comment="  TN: check tone  " />
      )
      expect(trimSpy).toHaveBeenCalledTimes(1)

      // No-op parent re-renders with identical comment prop must not re-render CommentBadge.
      rerender(<Harness tick={1} comment="  TN: check tone  " />)
      rerender(<Harness tick={2} comment="  TN: check tone  " />)
      expect(trimSpy).toHaveBeenCalledTimes(1)

      // Changing comment to whitespace-only triggers exactly one render and one trim().
      rerender(<Harness tick={3} comment="   " />)
      expect(trimSpy).toHaveBeenCalledTimes(2)

      // No-op parent re-render with unchanged whitespace comment stays memoized.
      rerender(<Harness tick={4} comment="   " />)
      expect(trimSpy).toHaveBeenCalledTimes(2)
    } finally {
      trimSpy.mockRestore()
    }
  })

  test("ObsidianCommentNode.getTextContent() and COMMENT_TRANSFORMER still serialize %% ... %% unchanged", () => {
    const editor = createHeadlessEditor()
    const transformers = getObsidianTransformers(true)

    let nodeTextContent = ""
    let exportedByTransformer: string | null = null
    let emptyTextContent = ""
    let emptyExported: string | null = null
    let roundTripped = ""

    editor.update(
      () => {
        const node = $createObsidianCommentNode("  TN: keep SFX raw  ")
        nodeTextContent = node.getTextContent()
        exportedByTransformer = COMMENT_TRANSFORMER.export?.(
          node,
          () => "",
          () => ""
        ) ?? null

        const emptyNode = $createObsidianCommentNode("   ")
        emptyTextContent = emptyNode.getTextContent()
        emptyExported = COMMENT_TRANSFORMER.export?.(
          emptyNode,
          () => "",
          () => ""
        ) ?? null

        $convertFromMarkdownString(
          "Dialogue line %% TN: note %% and %%   %% tail.",
          transformers
        )
        const root = $getRoot()
        expect(root.getTextContent()).toContain("%% TN: note %%")
        roundTripped = $convertToMarkdownString(transformers)
      },
      { discrete: true }
    )

    expect(nodeTextContent).toBe("%% TN: keep SFX raw %%")
    expect(exportedByTransformer).toBe("%% TN: keep SFX raw %%")
    expect(emptyTextContent).toBe("%%  %%")
    expect(emptyExported).toBe("%%  %%")
    expect(roundTripped).toBe("Dialogue line %% TN: note %% and %%  %% tail.")
  })

  test("LexicalObsidianEditor renders Obsidian comments with note role and sr-only boundaries", async () => {
    render(
      <LexicalObsidianEditor
        docKey="notes/comment-a11y.md"
        markdown={"Intro %% TN: verify kanji %% outro\n"}
        onChange={vi.fn()}
        onOpenWikilink={vi.fn()}
        resolveAssetUrl={(ref) => `/assets/${ref}`}
      />
    )

    await waitFor(() => {
      const note = screen.getByRole("note")
      expect(note.getAttribute("aria-label")).toBeNull()
      expect(getAccessibleText(note)).toBe(
        "Comment (excluded from exports): TN: verify kanji (end comment)"
      )
    })
  })
})
