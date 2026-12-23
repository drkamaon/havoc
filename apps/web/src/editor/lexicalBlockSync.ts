import {
  $convertFromMarkdownString,
  $convertToMarkdownString,
  type Transformer,
} from "@lexical/markdown"
import { normalizeNewlines } from "@havoc/shared"
import {
  $createParagraphNode,
  $createRangeSelection,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isDecoratorNode,
  $isElementNode,
  $isParagraphNode,
  $isRangeSelection,
  $isTextNode,
  $setSelection,
  type ElementNode,
  type LexicalNode,
  type NodeKey,
} from "lexical"

export interface CachedBlockEntry {
  markdown: string
  isEmptyParagraph: boolean
}

export interface SplitMarkdownBlocksResult {
  blocks: string[]
  hasUnclosedFence: boolean
}

export type ExternalSyncOutcome = "noop" | "incremental" | "full"

const HEADING_RE = /^(#{1,6})\s/
const QUOTE_RE = /^>\s/
const CHECK_LIST_RE = /^(\s*)(?:[-*+])\s?(\[(\s|x)?\])\s/i
const UNORDERED_LIST_RE = /^(\s*)[-*+]\s/
const ORDERED_LIST_RE = /^(\s*)(\d+)\.\s/
const CODE_START_RE = /^([ \t]*`{3,})(\w+)?/
const EMPTY_LINE_RE = /^\s{0,3}$/

type BlockKind = "paragraph" | "quote" | "check" | "ul" | "ol"

/**
 * Normalizes a markdown body string for self-echo comparison between Lexical's
 * `$convertToMarkdownString` output (no synthetic trailing newline) and
 * parent-owned document markdown (which always appends a single trailing `\n`).
 */
export function normalizeSyncBody(text: string): string {
  return normalizeNewlines(text).replace(/\n$/, "")
}

/**
 * Matches Lexical's internal `isEmptyParagraph` check used by `@lexical/markdown`
 * when joining top-level exported blocks.
 */
export function isEmptyParagraphNode(node: LexicalNode | null | undefined): boolean {
  if (!$isParagraphNode(node)) return false
  const firstChild = node.getFirstChild()
  return (
    firstChild == null ||
    (node.getChildrenSize() === 1 &&
      $isTextNode(firstChild) &&
      EMPTY_LINE_RE.test(firstChild.getTextContent()))
  )
}

function hasFenceStartLine(blocks: string[]): boolean {
  for (const block of blocks) {
    const lines = block.split("\n")
    for (const line of lines) {
      if (CODE_START_RE.test(line)) return true
    }
  }
  return false
}

/**
 * Splits a normalized markdown body into top-level block strings aligned 1-to-1
 * with Lexical's `$convertFromMarkdownString` root children.
 *
 * Sets `hasUnclosedFence: true` when a fenced code block is not closed so the
 * caller can safely fall back to full document conversion.
 */
export function splitTopLevelMarkdownBlocks(
  markdown: string
): SplitMarkdownBlocksResult {
  const normalized = normalizeNewlines(markdown)
  if (normalized.length === 0) {
    return { blocks: [], hasUnclosedFence: false }
  }

  const lines = normalized.split("\n")
  const blocks: string[] = []
  let currentLines: string[] = []
  let currentKind: BlockKind | null = null

  const flushCurrent = () => {
    if (currentLines.length > 0) {
      blocks.push(currentLines.join("\n"))
      currentLines = []
      currentKind = null
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    // Blank lines delimit top-level blocks and are stripped by Lexical import
    // whenever root has more than 1 child.
    if (EMPTY_LINE_RE.test(line)) {
      flushCurrent()
      continue
    }

    // Fenced code block (multiline or single-line).
    const codeMatch = line.match(CODE_START_RE)
    if (codeMatch) {
      flushCurrent()
      const fence = codeMatch[1]
      const fenceLen = fence.trim().length
      const afterFence = line.slice((codeMatch.index ?? 0) + fence.length)
      const singleLineEndRe = new RegExp("`{" + fenceLen + ",}$")
      if (singleLineEndRe.test(afterFence)) {
        blocks.push(line)
        continue
      }
      const multilineEndRe = new RegExp("^[ \\t]*`{" + fenceLen + ",}$")
      let endIdx = -1
      for (let j = i + 1; j < lines.length; j++) {
        if (multilineEndRe.test(lines[j])) {
          endIdx = j
          break
        }
      }
      if (endIdx === -1) {
        return { blocks: [], hasUnclosedFence: true }
      }
      blocks.push(lines.slice(i, endIdx + 1).join("\n"))
      i = endIdx
      continue
    }

    // Heading is always a standalone 1-line top-level block.
    if (HEADING_RE.test(line)) {
      flushCurrent()
      blocks.push(line)
      continue
    }

    // Quote: consecutive `> ` lines merge into one QuoteNode.
    if (QUOTE_RE.test(line)) {
      if (currentKind === "quote") {
        currentLines.push(line)
      } else {
        flushCurrent()
        currentKind = "quote"
        currentLines = [line]
      }
      continue
    }

    // Checklist / unordered / ordered list items merge with same-kind list.
    if (CHECK_LIST_RE.test(line)) {
      if (currentKind === "check") {
        currentLines.push(line)
      } else {
        flushCurrent()
        currentKind = "check"
        currentLines = [line]
      }
      continue
    }

    if (UNORDERED_LIST_RE.test(line)) {
      if (currentKind === "ul") {
        currentLines.push(line)
      } else {
        flushCurrent()
        currentKind = "ul"
        currentLines = [line]
      }
      continue
    }

    if (ORDERED_LIST_RE.test(line)) {
      if (currentKind === "ol") {
        currentLines.push(line)
      } else {
        flushCurrent()
        currentKind = "ol"
        currentLines = [line]
      }
      continue
    }

    // Plain paragraph line: appends to an open paragraph/quote/list block
    // (mirroring Lexical `$importBlocks` line-continuation merging).
    if (currentKind !== null) {
      currentLines.push(line)
    } else {
      currentKind = "paragraph"
      currentLines = [line]
    }
  }

  flushCurrent()
  return { blocks, hasUnclosedFence: false }
}

/**
 * Resolves all dirty element and leaf keys from a Lexical update into the set
 * of affected top-level root child keys. Must be called inside `editorState.read()`.
 */
export function findDirtyTopLevelKeys(
  dirtyElements: Map<NodeKey, boolean>,
  dirtyLeaves: Set<NodeKey>
): Set<NodeKey> {
  const root = $getRoot()
  const rootKey = root.getKey()
  const dirtyTop = new Set<NodeKey>()

  const markTopLevel = (key: NodeKey) => {
    if (key === rootKey) return
    const node = $getNodeByKey(key)
    if (!node) return
    const top = node.getTopLevelElement()
    if (top) {
      dirtyTop.add(top.getKey())
    } else if (node.getParent()?.getKey() === rootKey) {
      dirtyTop.add(node.getKey())
    }
  }

  for (const key of dirtyElements.keys()) {
    markTopLevel(key)
  }
  for (const key of dirtyLeaves) {
    markTopLevel(key)
  }
  return dirtyTop
}

function exportSingleTopLevelChild(
  child: LexicalNode,
  transformers: Transformer[]
): string | null {
  if (!$isElementNode(child) && !$isDecoratorNode(child)) {
    return null
  }
  // `@lexical/markdown`'s `createMarkdownExport` only calls `node.getChildren()`
  // on the provided root argument, so a single-child proxy exports that exact
  // top-level block with identical escaping and transformer behavior.
  const singleChildRoot = {
    getChildren: () => [child],
  } as unknown as ElementNode
  return unescapeScriptMarkdown(
    $convertToMarkdownString(transformers, singleChildRoot)
  )
}

const PROTECTED_SPAN_RE =
  /(`[^`]*`|%%.*?%%|\]\([^)]*\)|https?:\/\/[^\s)]+)/
const FENCE_LINE_RE = /^\s*(`{3,}|~{3,})/
const WORD_CHAR_RE = /[\p{L}\p{N}]/u

function unescapePlainSegment(
  segment: string,
  prevChar: string,
  nextChar: string
): string {
  return segment.replace(
    /(\\+)([_~])/g,
    (match, slashes: string, ch: string, offset: number) => {
      if (slashes.length % 2 === 0) return match
      const before =
        offset > 0 ? segment[offset - 1] : prevChar
      const afterIdx = offset + match.length
      const after = afterIdx < segment.length ? segment[afterIdx] : nextChar
      if (ch === "_") {
        // Only intraword underscores (`p01\_001`) were escaped by Lexical for
        // the script's own ids/text; `\_not italic\_` stays a literal escape.
        if (WORD_CHAR_RE.test(before) && WORD_CHAR_RE.test(after)) {
          return `${slashes.slice(1)}_`
        }
        return match
      }
      // `~`: keep escapes that guard a `~~strikethrough~~` marker.
      if (before === "~" || after === "~" || after === "\\") return match
      return `${slashes.slice(1)}~`
    }
  )
}

function unescapeBlockHeading(line: string): string {
  const m = /^(###\s+)(\S+)(.*)$/.exec(line)
  if (!m) return line
  return `${m[1]}${m[2].replace(/\\_/g, "_")}${m[3]}`
}

/**
 * Lexical's exporter escapes `_` and `~` in plain text (`p01\_001`, `ơi\~`).
 * Script files never need those escapes and block headings break with them.
 * Only undo the escapes in plain text: fenced code, inline code, link
 * destinations, bare URLs and `%%` comments are left byte-for-byte.
 */
export function unescapeScriptMarkdown(markdown: string): string {
  if (!markdown.includes("\\")) return markdown
  const lines = markdown.split("\n")
  let fence: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fenceMatch = FENCE_LINE_RE.exec(line)
    if (fence !== null) {
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) {
        fence = null
      }
      continue
    }
    if (fenceMatch) {
      fence = fenceMatch[1]
      continue
    }
    if (!line.includes("\\")) continue
    const parts = unescapeBlockHeading(line).split(PROTECTED_SPAN_RE)
    // Odd indices are protected spans (captured by the split group).
    for (let p = 0; p < parts.length; p += 2) {
      const prev = p > 0 ? (parts[p - 1].slice(-1) || " ") : " "
      const next = p + 1 < parts.length ? (parts[p + 1][0] ?? " ") : " "
      parts[p] = unescapePlainSegment(parts[p], prev, next)
    }
    lines[i] = parts.join("")
  }
  return lines.join("\n")
}

/**
 * Incrementally serializes the Lexical root by re-exporting only top-level
 * blocks whose keys are in `dirtyKeys` or absent from `blockCache`, while
 * preserving exact byte-for-byte parity with `$convertToMarkdownString`.
 *
 * Must be called inside `editorState.read()`.
 */
export function serializeBlocksIncremental(
  transformers: Transformer[],
  blockCache: Map<NodeKey, CachedBlockEntry>,
  dirtyKeys: ReadonlySet<NodeKey>,
  onSerializeBlock?: (key: NodeKey) => void
): string {
  const children = $getRoot().getChildren()
  const activeKeys = new Set<NodeKey>()
  const output: string[] = []
  let prevWasEmpty = false

  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    const key = child.getKey()
    activeKeys.add(key)

    let entry = dirtyKeys.has(key) ? undefined : blockCache.get(key)
    if (!entry) {
      const exported = exportSingleTopLevelChild(child, transformers)
      const isEmpty = isEmptyParagraphNode(child)
      if (exported === null) {
        blockCache.delete(key)
        prevWasEmpty = isEmpty
        continue
      }
      entry = { markdown: exported, isEmptyParagraph: isEmpty }
      blockCache.set(key, entry)
      onSerializeBlock?.(key)
    }

    output.push(
      i > 0 && !entry.isEmptyParagraph && !prevWasEmpty
        ? `\n${entry.markdown}`
        : entry.markdown
    )
    prevWasEmpty = entry.isEmptyParagraph
  }

  for (const cachedKey of blockCache.keys()) {
    if (!activeKeys.has(cachedKey)) {
      blockCache.delete(cachedKey)
    }
  }

  return output.join("\n")
}

interface SavedRangeSelection {
  anchorKey: NodeKey
  anchorOffset: number
  anchorType: "text" | "element"
  focusKey: NodeKey
  focusOffset: number
  focusType: "text" | "element"
}

function captureSelectionOutsideRange(
  prevChildren: LexicalNode[],
  changeStart: number,
  changeEnd: number
): SavedRangeSelection | null {
  const selection = $getSelection()
  if (!$isRangeSelection(selection)) return null
  const anchorNode = selection.anchor.getNode()
  const focusNode = selection.focus.getNode()
  const anchorTop =
    anchorNode.getKey() === "root" ? null : anchorNode.getTopLevelElement()
  const focusTop =
    focusNode.getKey() === "root" ? null : focusNode.getTopLevelElement()
  const anchorIdx = anchorTop ? prevChildren.indexOf(anchorTop) : -1
  const focusIdx = focusTop ? prevChildren.indexOf(focusTop) : -1
  const isUnchanged = (idx: number) =>
    idx !== -1 && (idx < changeStart || idx >= changeEnd)
  if (!isUnchanged(anchorIdx) || !isUnchanged(focusIdx)) {
    return null
  }
  return {
    anchorKey: selection.anchor.key,
    anchorOffset: selection.anchor.offset,
    anchorType: selection.anchor.type,
    focusKey: selection.focus.key,
    focusOffset: selection.focus.offset,
    focusType: selection.focus.type,
  }
}

function restoreRangeSelection(saved: SavedRangeSelection) {
  const anchorNode = $getNodeByKey(saved.anchorKey)
  const focusNode = $getNodeByKey(saved.focusKey)
  if (!anchorNode || !focusNode) return
  const range = $createRangeSelection()
  range.anchor.set(saved.anchorKey, saved.anchorOffset, saved.anchorType)
  range.focus.set(saved.focusKey, saved.focusOffset, saved.focusType)
  $setSelection(range)
}

/**
 * Reconciles an external markdown update into the active Lexical editor tree.
 * Keeps unchanged leading and trailing top-level blocks (and their DOM nodes,
 * mounted embed previews, and caret selection) untouched whenever safe, and
 * falls back to full `$convertFromMarkdownString` on structural mismatches or
 * fenced code block toggles.
 *
 * Must be called inside `editor.update()`.
 */
export function reconcileExternalMarkdown(
  prevBody: string,
  nextBody: string,
  transformers: Transformer[],
  blockCache: Map<NodeKey, CachedBlockEntry>,
  options?: { forceFull?: boolean }
): ExternalSyncOutcome {
  const prevNorm = normalizeSyncBody(prevBody)
  const nextNorm = normalizeSyncBody(nextBody)

  if (!options?.forceFull && prevNorm === nextNorm) {
    return "noop"
  }

  const runFull = (): ExternalSyncOutcome => {
    blockCache.clear()
    $convertFromMarkdownString(nextBody, transformers)
    return "full"
  }

  if (options?.forceFull) {
    return runFull()
  }

  const prevSplit = splitTopLevelMarkdownBlocks(prevNorm)
  const nextSplit = splitTopLevelMarkdownBlocks(nextNorm)
  if (prevSplit.hasUnclosedFence || nextSplit.hasUnclosedFence) {
    return runFull()
  }

  const prevBlocks = prevSplit.blocks
  const nextBlocks = nextSplit.blocks

  if (prevBlocks.length === 0 || nextBlocks.length === 0) {
    return runFull()
  }

  let prefix = 0
  while (
    prefix < prevBlocks.length &&
    prefix < nextBlocks.length &&
    prevBlocks[prefix] === nextBlocks[prefix]
  ) {
    prefix++
  }

  let suffix = 0
  while (
    suffix < prevBlocks.length - prefix &&
    suffix < nextBlocks.length - prefix &&
    prevBlocks[prevBlocks.length - 1 - suffix] ===
      nextBlocks[nextBlocks.length - 1 - suffix]
  ) {
    suffix++
  }

  if (prefix === prevBlocks.length && prefix === nextBlocks.length) {
    return "noop"
  }

  // If every single block changed, full conversion is simpler and safer.
  if (prefix === 0 && suffix === 0) {
    return runFull()
  }

  const root = $getRoot()
  const prevChildren = root.getChildren()
  if (prevChildren.length !== prevBlocks.length) {
    return runFull()
  }

  const prevChangeEnd = prevBlocks.length - suffix
  const nextChangeEnd = nextBlocks.length - suffix
  const prevChangedBlocks = prevBlocks.slice(prefix, prevChangeEnd)
  const nextChangedBlocks = nextBlocks.slice(prefix, nextChangeEnd)

  // Fall back to full conversion when fenced code blocks are added, removed,
  // or modified within the changed slice.
  if (
    hasFenceStartLine(prevChangedBlocks) ||
    hasFenceStartLine(nextChangedBlocks)
  ) {
    return runFull()
  }

  const savedRange = captureSelectionOutsideRange(
    prevChildren,
    prefix,
    prevChangeEnd
  )

  let replacementNodes: LexicalNode[] = []
  if (nextChangedBlocks.length > 0) {
    const staging = $createParagraphNode()
    // Clear selection temporarily so `$convertFromMarkdownString` does not
    // move selection into the detached staging node.
    $setSelection(null)
    $convertFromMarkdownString(
      nextChangedBlocks.join("\n\n"),
      transformers,
      staging
    )
    replacementNodes = staging.getChildren()
    if (replacementNodes.length !== nextChangedBlocks.length) {
      return runFull()
    }
    for (const node of replacementNodes) {
      node.remove()
    }
  }

  for (let i = prefix; i < prevChangeEnd; i++) {
    blockCache.delete(prevChildren[i].getKey())
  }

  root.splice(prefix, prevChangeEnd - prefix, replacementNodes)

  if (savedRange) {
    restoreRangeSelection(savedRange)
  }

  return "incremental"
}
