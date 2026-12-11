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

function CommentBadge({ comment }: { comment: string }) {
  return (
    <span
      className="mx-0.5 inline-flex items-center gap-1 rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 font-mono text-xs text-amber-800 dark:text-amber-200"
      title="Obsidian comment (excluded from exports)"
    >
      <span aria-hidden="true" className="opacity-65">
        %%
      </span>
      <span>{comment.trim()}</span>
      <span aria-hidden="true" className="opacity-65">
        %%
      </span>
    </span>
  )
}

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
