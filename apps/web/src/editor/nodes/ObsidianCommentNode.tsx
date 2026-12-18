import * as React from "react"
import {
  DecoratorNode,
  type LexicalNode,
  type NodeKey,
  type SerializedLexicalNode,
  type Spread,
} from "lexical"

export type SerializedObsidianCommentNode = Spread<
  {
    comment: string
  },
  SerializedLexicalNode
>

export const CommentBadge = React.memo(function CommentBadge({
  comment,
}: {
  comment: string
}) {
  const trimmed = comment.trim()

  return (
    <span
      role="note"
      className="mx-0.5 inline-flex items-center gap-1 rounded border border-[var(--havoc-hairline)] bg-[var(--ui-secondary)] px-1.5 py-0.5 font-mono text-xs text-[var(--havoc-amber)]"
      title="Obsidian comment (excluded from exports)"
    >
      <span aria-hidden="true">%%</span>
      {trimmed.length > 0 ? (
        <>
          <span className="sr-only">Comment (excluded from exports): </span>
          <span>{trimmed}</span>
          <span className="sr-only"> (end comment)</span>
        </>
      ) : (
        <span className="sr-only">Empty comment (excluded from exports)</span>
      )}
      <span aria-hidden="true">%%</span>
    </span>
  )
})

export class ObsidianCommentNode extends DecoratorNode<React.ReactElement> {
  __comment: string

  static getType(): string {
    return "obsidian-comment"
  }

  static clone(node: ObsidianCommentNode): ObsidianCommentNode {
    return new ObsidianCommentNode(node.__comment, node.__key)
  }

  static importJSON(
    serializedNode: SerializedObsidianCommentNode
  ): ObsidianCommentNode {
    return $createObsidianCommentNode(serializedNode.comment)
  }

  constructor(comment: string, key?: NodeKey) {
    super(key)
    this.__comment = comment
  }

  exportJSON(): SerializedObsidianCommentNode {
    return {
      ...super.exportJSON(),
      type: "obsidian-comment",
      comment: this.__comment,
      version: 1,
    }
  }

  createDOM(): HTMLElement {
    const span = document.createElement("span")
    span.className = "inline-block align-baseline"
    return span
  }

  updateDOM(): false {
    return false
  }

  isInline(): boolean {
    return true
  }

  getTextContent(): string {
    return `%% ${this.__comment.trim()} %%`
  }

  decorate(): React.ReactElement {
    return <CommentBadge comment={this.__comment} />
  }
}

export function $createObsidianCommentNode(
  comment: string
): ObsidianCommentNode {
  return new ObsidianCommentNode(comment)
}

export function $isObsidianCommentNode(
  node: LexicalNode | null | undefined
): node is ObsidianCommentNode {
  return node instanceof ObsidianCommentNode
}
