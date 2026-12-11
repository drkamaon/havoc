import * as React from "react"
import {
  DecoratorNode,
  type LexicalNode,
  type NodeKey,
  type SerializedLexicalNode,
  type Spread,
} from "lexical"
import { useObsidianEditorContext } from "../ObsidianContext"

export type SerializedObsidianWikilinkNode = Spread<
  {
    target: string
    alias?: string
  },
  SerializedLexicalNode
>

function WikilinkBadge({ target, alias }: { target: string; alias?: string }) {
  const { onOpenWikilink } = useObsidianEditorContext()
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault()
        onOpenWikilink(target)
      }}
      className="mx-0.5 inline-flex items-center gap-1 rounded border border-blue-500/35 bg-blue-500/10 px-1.5 py-0.5 text-sm font-medium text-blue-700 hover:bg-blue-500/20 dark:text-blue-300"
      title={`Open [[${target}]]`}
    >
      <span aria-hidden="true" className="opacity-65">
        [[
      </span>
      <span>{alias || target}</span>
      <span aria-hidden="true" className="opacity-65">
        ]]
      </span>
    </button>
  )
}

export class ObsidianWikilinkNode extends DecoratorNode<React.ReactElement> {
  __target: string
  __alias?: string

  static getType(): string {
    return "obsidian-wikilink"
  }

  static clone(node: ObsidianWikilinkNode): ObsidianWikilinkNode {
    return new ObsidianWikilinkNode(node.__target, node.__alias, node.__key)
  }

  static importJSON(
    serializedNode: SerializedObsidianWikilinkNode
  ): ObsidianWikilinkNode {
    return $createObsidianWikilinkNode(
      serializedNode.target,
      serializedNode.alias
    )
  }

  constructor(target: string, alias?: string, key?: NodeKey) {
    super(key)
    this.__target = target
    this.__alias = alias
  }

  exportJSON(): SerializedObsidianWikilinkNode {
    return {
      ...super.exportJSON(),
      type: "obsidian-wikilink",
      target: this.__target,
      alias: this.__alias,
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
    return this.__alias
      ? `[[${this.__target}|${this.__alias}]]`
      : `[[${this.__target}]]`
  }

  decorate(): React.ReactElement {
    return <WikilinkBadge target={this.__target} alias={this.__alias} />
  }
}

export function $createObsidianWikilinkNode(
  target: string,
  alias?: string
): ObsidianWikilinkNode {
  return new ObsidianWikilinkNode(target, alias)
}

export function $isObsidianWikilinkNode(
  node: LexicalNode | null | undefined
): node is ObsidianWikilinkNode {
  return node instanceof ObsidianWikilinkNode
}
