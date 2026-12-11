import {
  TRANSFORMERS,
  type TextMatchTransformer,
  type Transformer,
} from "@lexical/markdown"
import {
  $createObsidianCommentNode,
  $isObsidianCommentNode,
  ObsidianCommentNode,
} from "../nodes/ObsidianCommentNode"
import {
  $createObsidianEmbedNode,
  $isObsidianEmbedNode,
  ObsidianEmbedNode,
} from "../nodes/ObsidianEmbedNode"
import {
  $createObsidianWikilinkNode,
  $isObsidianWikilinkNode,
  ObsidianWikilinkNode,
} from "../nodes/ObsidianWikilinkNode"

export const EMBED_TRANSFORMER: TextMatchTransformer = {
  dependencies: [ObsidianEmbedNode],
  export: (node) => {
    if (!$isObsidianEmbedNode(node)) return null
    return `![[${node.__target}]]`
  },
  importRegExp: /!\[\[([^\]]+)\]\]/,
  regExp: /!\[\[([^\]]+)\]\]$/,
  replace: (textNode, match) => {
    const embedNode = $createObsidianEmbedNode(match[1].trim())
    textNode.replace(embedNode)
  },
  trigger: "]",
  type: "text-match",
}

export const WIKILINK_TRANSFORMER: TextMatchTransformer = {
  dependencies: [ObsidianWikilinkNode],
  export: (node) => {
    if (!$isObsidianWikilinkNode(node)) return null
    return node.__alias
      ? `[[${node.__target}|${node.__alias}]]`
      : `[[${node.__target}]]`
  },
  importRegExp: /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/,
  regExp: /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/,
  replace: (textNode, match) => {
    const wikilinkNode = $createObsidianWikilinkNode(
      match[1].trim(),
      match[2]?.trim()
    )
    textNode.replace(wikilinkNode)
  },
  trigger: "]",
  type: "text-match",
}

export const COMMENT_TRANSFORMER: TextMatchTransformer = {
  dependencies: [ObsidianCommentNode],
  export: (node) => {
    if (!$isObsidianCommentNode(node)) return null
    return `%% ${node.__comment.trim()} %%`
  },
  importRegExp: /%%([\s\S]*?)%%/,
  regExp: /%%([\s\S]*?)%%$/,
  replace: (textNode, match) => {
    const commentNode = $createObsidianCommentNode(match[1])
    textNode.replace(commentNode)
  },
  trigger: "%",
  type: "text-match",
}

export function getObsidianTransformers(enableObsidian = true): Transformer[] {
  if (!enableObsidian) return TRANSFORMERS
  return [
    EMBED_TRANSFORMER,
    WIKILINK_TRANSFORMER,
    COMMENT_TRANSFORMER,
    ...TRANSFORMERS,
  ]
}
