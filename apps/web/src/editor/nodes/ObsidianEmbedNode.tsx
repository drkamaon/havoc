import * as React from "react"
import {
  DecoratorNode,
  type LexicalNode,
  type NodeKey,
  type SerializedLexicalNode,
  type Spread,
} from "lexical"
import { useObsidianEditorContext } from "../ObsidianContext"

export type SerializedObsidianEmbedNode = Spread<
  {
    target: string
  },
  SerializedLexicalNode
>

export const EmbedPreview = React.memo(function EmbedPreview({
  target,
}: {
  target: string
}) {
  const { resolveAssetUrl } = useObsidianEditorContext()
  const [failed, setFailed] = React.useState(false)
  const src = resolveAssetUrl(target)

  return (
    <span className="my-1.5 inline-flex max-w-full flex-col gap-1 rounded-md border border-[var(--ui-border)] bg-[var(--ui-muted)] p-2">
      {!failed ? (
        <img
          src={src}
          alt={target}
          onError={() => setFailed(true)}
          className="max-h-64 max-w-full rounded object-contain"
        />
      ) : (
        <span className="text-xs text-[var(--ui-muted-foreground)]">
          Asset preview unavailable
        </span>
      )}
      <span className="font-mono text-xs text-[var(--ui-muted-foreground)]">
        ![[{target}]]
      </span>
    </span>
  )
})

export class ObsidianEmbedNode extends DecoratorNode<React.ReactElement> {
  __target: string

  static getType(): string {
    return "obsidian-embed"
  }

  static clone(node: ObsidianEmbedNode): ObsidianEmbedNode {
    return new ObsidianEmbedNode(node.__target, node.__key)
  }

  static importJSON(
    serializedNode: SerializedObsidianEmbedNode
  ): ObsidianEmbedNode {
    return $createObsidianEmbedNode(serializedNode.target)
  }

  constructor(target: string, key?: NodeKey) {
    super(key)
    this.__target = target
  }

  exportJSON(): SerializedObsidianEmbedNode {
    return {
      ...super.exportJSON(),
      type: "obsidian-embed",
      target: this.__target,
      version: 1,
    }
  }

  createDOM(): HTMLElement {
    const span = document.createElement("span")
    span.className = "block"
    return span
  }

  updateDOM(): false {
    return false
  }

  isInline(): boolean {
    return true
  }

  getTextContent(): string {
    return `![[${this.__target}]]`
  }

  decorate(): React.ReactElement {
    return <EmbedPreview target={this.__target} />
  }
}

export function $createObsidianEmbedNode(target: string): ObsidianEmbedNode {
  return new ObsidianEmbedNode(target)
}

export function $isObsidianEmbedNode(
  node: LexicalNode | null | undefined
): node is ObsidianEmbedNode {
  return node instanceof ObsidianEmbedNode
}
