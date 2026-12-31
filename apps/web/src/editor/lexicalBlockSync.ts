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
  /** Original source text between this block and the next seeded block. */
  sepAfter?: string
  /** Key of the node `sepAfter` was recorded against; stale when it differs. */
  sepNextKey?: NodeKey
}

export interface SplitMarkdownBlocksResult {
  blocks: string[]
  /**
   * `separators[i]` is the verbatim source text between `blocks[i]` and
   * `blocks[i + 1]` (`"\n"` for tight blocks, `"\n\n"` for one blank line).
   */
  separators: string[]
  hasUnclosedFence: boolean
  /**
   * When `hasUnclosedFence` is true, the raw markdown starting at the
   * unclosed fence line so full import can still normalize the safe prefix.
   */
  unclosedRemainder?: string
  /**
   * Block indices in `blocks` that are leading `> source` quote runs inside
   * script blocks (`SCRIPT_BLOCK_HEADING_RE`).
   */
  scriptSourceBlockIndices?: Set<number>
}

export type ExternalSyncOutcome = "noop" | "incremental" | "full"

const HEADING_RE = /^(#{1,6})\s/
const QUOTE_RE = /^>\s/
const SCRIPT_QUOTE_RE = /^>/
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
    return { blocks: [], separators: [], hasUnclosedFence: false }
  }

  const lines = normalized.split("\n")
  const blocks: string[] = []
  let currentLines: string[] = []
  let currentKind: BlockKind | null = null
  let currentStart = 0
  const starts: number[] = []
  const ends: number[] = []
  const scriptSourceBlockIndices = new Set<number>()
  let expectingScriptSource = false

  const pushBlock = (text: string, start: number, end: number) => {
    blocks.push(text)
    starts.push(start)
    ends.push(end)
  }

  const flushCurrent = () => {
    if (currentLines.length > 0) {
      if (currentKind === "quote" && expectingScriptSource) {
        scriptSourceBlockIndices.add(blocks.length)
        expectingScriptSource = false
      }
      pushBlock(
        currentLines.join("\n"),
        currentStart,
        currentStart + currentLines.length - 1
      )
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
      expectingScriptSource = false
      const fence = codeMatch[1]
      const fenceLen = fence.trim().length
      const afterFence = line.slice((codeMatch.index ?? 0) + fence.length)
      const singleLineEndRe = new RegExp("`{" + fenceLen + ",}$")
      if (singleLineEndRe.test(afterFence)) {
        pushBlock(line, i, i)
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
        const prefixSeparators: string[] = []
        for (let b = 0; b + 1 < blocks.length; b++) {
          prefixSeparators.push(
            ["", ...lines.slice(ends[b] + 1, starts[b + 1]), ""].join("\n")
          )
        }
        return {
          blocks,
          separators: prefixSeparators,
          hasUnclosedFence: true,
          unclosedRemainder: lines.slice(i).join("\n"),
          scriptSourceBlockIndices,
        }
      }
      pushBlock(lines.slice(i, endIdx + 1).join("\n"), i, endIdx)
      i = endIdx
      continue
    }

    // Heading is always a standalone 1-line top-level block.
    if (HEADING_RE.test(line)) {
      flushCurrent()
      pushBlock(line, i, i)
      expectingScriptSource = SCRIPT_BLOCK_HEADING_RE.test(line)
      continue
    }

    // Quote: consecutive `> ` lines merge into one QuoteNode. Inside a script
    // block's leading source run, bare `>` and `>text` also count as quote lines
    // to match `packages/shared/src/script-format.ts`.
    if (QUOTE_RE.test(line) || (expectingScriptSource && SCRIPT_QUOTE_RE.test(line))) {
      if (currentKind === "quote") {
        currentLines.push(line)
      } else {
        flushCurrent()
        currentKind = "quote"
        currentLines = [line]
        currentStart = i
      }
      continue
    }

    // Checklist / unordered / ordered list items merge with same-kind list.
    if (CHECK_LIST_RE.test(line)) {
      if (currentKind === "check") {
        currentLines.push(line)
      } else {
        flushCurrent()
        expectingScriptSource = false
        currentKind = "check"
        currentLines = [line]
        currentStart = i
      }
      continue
    }

    if (UNORDERED_LIST_RE.test(line)) {
      if (currentKind === "ul") {
        currentLines.push(line)
      } else {
        flushCurrent()
        expectingScriptSource = false
        currentKind = "ul"
        currentLines = [line]
        currentStart = i
      }
      continue
    }

    if (ORDERED_LIST_RE.test(line)) {
      if (currentKind === "ol") {
        currentLines.push(line)
      } else {
        flushCurrent()
        expectingScriptSource = false
        currentKind = "ol"
        currentLines = [line]
        currentStart = i
      }
      continue
    }

    // Plain paragraph line: appends to an open paragraph/quote/list block
    // (mirroring Lexical `$importBlocks` line-continuation merging), except
    // immediately after a script block's `> source` quote where an unprefixed
    // line starts the translation field rather than continuing the quote.
    if (currentKind !== null && !(currentKind === "quote" && expectingScriptSource)) {
      currentLines.push(line)
    } else {
      flushCurrent()
      expectingScriptSource = false
      currentKind = "paragraph"
      currentLines = [line]
      currentStart = i
    }
  }

  flushCurrent()
  const separators: string[] = []
  for (let b = 0; b + 1 < blocks.length; b++) {
    separators.push(["", ...lines.slice(ends[b] + 1, starts[b + 1]), ""].join("\n"))
  }
  return { blocks, separators, hasUnclosedFence: false, scriptSourceBlockIndices }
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

export function exportSingleTopLevelChild(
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

const PROTECTED_SPAN_RE = /(`[^`]*`|%%.*?%%|\]\([^)]*\))/
const FENCE_LINE_RE = /^\s*(`{3,}|~{3,})/
const WORD_CHAR_RE = /[\p{L}\p{N}]/u
const SPACE_RE = /\s/
const SCRIPT_BLOCK_HEADING_RE =
  /^(###\s+)((?:\\?_|[A-Za-z0-9-])+)((?:\s+`(?:bubble|free)`)?(?:\s+#skip)?\s*)$/

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && WORD_CHAR_RE.test(ch)
}

const PUNCT_RE = /[\p{P}\p{S}]/u
const PROTECTED_PLACEHOLDER = "\u0001"

/**
 * Drops the `\_` / `\~` / `\*` escapes Lexical adds to plain text, except where
 * the unescaped characters would pair up into `_emphasis_`, `*emphasis*` or
 * `~~strike~~`. Pairing is evaluated across the whole line with protected
 * spans (inline code, `%%` comments, link destinations) masked, and the
 * protected span bytes are never modified.
 */
function unescapeLine(line: string): string {
  const parts = line.split(PROTECTED_SPAN_RE)
  const pieces: Array<string | { slashes: string; ch: string; idx: number }> = []
  // Leading/trailing space stand in for the line boundaries.
  let cand = " "
  const escapedIdx = new Set<number>()
  for (let p = 0; p < parts.length; p++) {
    const part = parts[p]
    if (p % 2 === 1) {
      pieces.push(part)
      cand += PROTECTED_PLACEHOLDER
      continue
    }
    const re = /(\\+)([_~*])/g
    let last = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(part)) !== null) {
      const slashes = m[1]
      const ch = m[2]
      const before = part.slice(last, m.index)
      pieces.push(before)
      cand += before
      if (slashes.length % 2 === 1) {
        cand += slashes.slice(1)
        pieces.push({ slashes, ch, idx: cand.length })
        escapedIdx.add(cand.length)
        cand += ch
      } else {
        const raw = `${slashes}${ch}`
        pieces.push(raw)
        cand += raw
      }
      last = m.index + m[0].length
    }
    const tail = part.slice(last)
    pieces.push(tail)
    cand += tail
  }
  cand += " "

  type Run = { start: number; end: number }
  const underscoreIdx: number[] = []
  const tildeRuns: Run[] = []
  const starRuns: Run[] = []
  for (let i = 0; i < cand.length; i++) {
    const c = cand[i]
    if (c === "_") underscoreIdx.push(i)
    else if (c === "~" || c === "*") {
      let j = i
      while (cand[j + 1] === c) j++
      if (c === "*") starRuns.push({ start: i, end: j })
      else if (j > i) tildeRuns.push({ start: i, end: j })
      i = j
    }
  }
  const usOpener = (k: number) =>
    !SPACE_RE.test(cand[k + 1]) && cand[k + 1] !== "_" && !isWordChar(cand[k - 1])
  const usCloser = (k: number) =>
    !SPACE_RE.test(cand[k - 1]) && cand[k - 1] !== "_" && !isWordChar(cand[k + 1])
  const keepUnderscore = (k: number) =>
    (usOpener(k) && underscoreIdx.some((j) => j > k && usCloser(j))) ||
    (usCloser(k) && underscoreIdx.some((i) => i < k && usOpener(i)))

  // Normal flanking rule for every run of 2+ tildes: punctuation next to a
  // run only counts as a delimiter edge when the other side is space/punct.
  const edge = (c: string) =>
    SPACE_RE.test(c) || PUNCT_RE.test(c) || c === PROTECTED_PLACEHOLDER
  const tildeOpener = (r: Run) => {
    const pv = cand[r.start - 1]
    const n = cand[r.end + 1]
    return !SPACE_RE.test(n) && (!PUNCT_RE.test(n) || edge(pv))
  }
  const tildeCloser = (r: Run) => {
    const pv = cand[r.start - 1]
    const n = cand[r.end + 1]
    return !SPACE_RE.test(pv) && (!PUNCT_RE.test(pv) || edge(n))
  }
  const keepTilde = (k: number) => {
    const idx = tildeRuns.findIndex((r) => k >= r.start && k <= r.end)
    if (idx === -1) return false
    const r = tildeRuns[idx]
    const opens =
      tildeOpener(r) && tildeRuns.slice(idx + 1).some((x) => tildeCloser(x))
    const closes =
      tildeCloser(r) && tildeRuns.slice(0, idx).some((x) => tildeOpener(x))
    if (
      !escapedIdx.has(r.start) &&
      !escapedIdx.has(r.start + 1) &&
      escapedIdx.has(r.end) &&
      PUNCT_RE.test(cand[r.start - 1]) &&
      closes &&
      !opens
    ) {
      return false
    }
    if (opens || closes) return true
    // Any escape touching a real (unescaped) `~~` delimiter stays.
    let hasReal = false
    for (let q = r.start; q <= r.end; q++) if (!escapedIdx.has(q)) hasReal = true
    return hasReal && r.end > r.start
  }

  const starOpener = (r: Run) =>
    !SPACE_RE.test(cand[r.end + 1]) && cand[r.end + 1] !== "*"
  const starCloser = (r: Run) =>
    !SPACE_RE.test(cand[r.start - 1]) && cand[r.start - 1] !== "*"
  const keepStar = (k: number) => {
    const idx = starRuns.findIndex((r) => k >= r.start && k <= r.end)
    if (idx === -1) return false
    const r = starRuns[idx]
    // A leading `* item` would become a list marker.
    if (cand.slice(1, r.start).trim() === "" && SPACE_RE.test(cand[r.end + 1])) {
      return true
    }
    return (
      (starOpener(r) && starRuns.slice(idx + 1).some(starCloser)) ||
      (starCloser(r) && starRuns.slice(0, idx).some(starOpener))
    )
  }

  return pieces
    .map((piece) => {
      if (typeof piece === "string") return piece
      const keep =
        piece.ch === "_"
          ? keepUnderscore(piece.idx)
          : piece.ch === "*"
            ? keepStar(piece.idx)
            : keepTilde(piece.idx)
      return keep
        ? `${piece.slashes}${piece.ch}`
        : `${piece.slashes.slice(1)}${piece.ch}`
    })
    .join("")
}

/** Only genuine script block headings (`### p01_001 \`bubble\` #skip`) are repaired. */
function unescapeBlockHeading(line: string): string {
  const m = SCRIPT_BLOCK_HEADING_RE.exec(line)
  if (!m) return line
  return `${m[1]}${m[2].replace(/\\_/g, "_")}${m[3]}`
}

/**
 * Lexical's exporter escapes `_` and `~` in plain text (`p01\_001`, `ơi\~`).
 * Script files never need those escapes and block headings break with them.
 * Only undo the escapes in plain text: fenced code, inline code, link
 * destinations and `%%` comments are left byte-for-byte, and escapes that
 * guard a real `_emphasis_` / `~~strike~~` pair stay.
 */
export function unescapeScriptMarkdown(markdown: string): string {
  if (!markdown.includes("\\")) return markdown
  const lines = markdown.split("\n")
  let fence: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fenceMatch = FENCE_LINE_RE.exec(line)
    if (fence !== null) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence[0] &&
        fenceMatch[1].length >= fence.length
      ) {
        fence = null
      }
      continue
    }
    if (fenceMatch) {
      fence = fenceMatch[1]
      continue
    }
    if (!line.includes("\\")) continue
    if (SCRIPT_BLOCK_HEADING_RE.test(line)) {
      lines[i] = unescapeBlockHeading(line)
      continue
    }
    lines[i] = unescapeLine(line)
  }
  return lines.join("\n")
}

/**
 * Seeds `blockCache` with the exact source text of freshly imported top-level
 * blocks, so blocks the user never edits serialize back byte-for-byte instead
 * of being re-exported (and re-escaped) through Lexical.
 *
 * `nodes` must be the root children created from `sourceBlocks` (same order).
 * Must be called inside `editor.update()` / `editorState.read()`.
 */
export function seedBlockCacheFromSource(
  blockCache: Map<NodeKey, CachedBlockEntry>,
  nodes: LexicalNode[],
  sourceBlocks: string[],
  separators?: string[]
): void {
  if (nodes.length !== sourceBlocks.length) return
  for (let i = 0; i < nodes.length; i++) {
    const entry: CachedBlockEntry = {
      markdown: sourceBlocks[i],
      isEmptyParagraph: isEmptyParagraphNode(nodes[i]),
    }
    const sep = separators?.[i]
    if (sep !== undefined && i + 1 < nodes.length) {
      entry.sepAfter = sep
      entry.sepNextKey = nodes[i + 1].getKey()
    }
    blockCache.set(nodes[i].getKey(), entry)
  }
}

/** Re-links original separators across the boundary of a reconciled range. */
function relinkSeparators(
  blockCache: Map<NodeKey, CachedBlockEntry>,
  children: LexicalNode[],
  separators: string[],
  from: number,
  to: number
): void {
  for (let i = Math.max(0, from); i <= to && i + 1 < children.length; i++) {
    const entry = blockCache.get(children[i].getKey())
    const sep = separators[i]
    if (!entry || sep === undefined) continue
    entry.sepAfter = sep
    entry.sepNextKey = children[i + 1].getKey()
  }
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
  let prevEntry: CachedBlockEntry | undefined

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
        prevEntry = undefined
        continue
      }
      const old = blockCache.get(key)
      entry = { markdown: exported, isEmptyParagraph: isEmpty }
      if (old?.sepAfter !== undefined) {
        entry.sepAfter = old.sepAfter
        entry.sepNextKey = old.sepNextKey
      }
      blockCache.set(key, entry)
      onSerializeBlock?.(key)
    }

    let piece = entry.markdown
    if (i > 0 && !entry.isEmptyParagraph && !prevWasEmpty) {
      // Reuse the original separator only between two blocks that were
      // adjacent in the source; blocks inserted by the user get `\n\n`.
      const orig =
        prevEntry?.sepAfter !== undefined && prevEntry.sepNextKey === key
          ? prevEntry.sepAfter
          : "\n\n"
      piece = `${orig.slice(1)}${piece}`
    }
    output.push(piece)
    prevEntry = entry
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

function normalizeQuotesForLexicalImport(block: string): string {
  if (!block.startsWith(">")) return block
  return block
    .split("\n")
    .map((line) => (/^>(?! )/.test(line) ? `> ${line.slice(1)}` : line))
    .join("\n")
}

  const runFull = (): ExternalSyncOutcome => {
    blockCache.clear()
    const split = splitTopLevelMarkdownBlocks(nextNorm)
    const sourceIndices = split.scriptSourceBlockIndices
    const mapForImport = (block: string, idx: number) =>
      sourceIndices?.has(idx) ? normalizeQuotesForLexicalImport(block) : block
    if (!split.hasUnclosedFence && split.blocks.length > 0) {
      // Join with blank lines for Lexical import so tight script `> source`
      // quotes and their following translation line stay separate nodes.
      // Original verbatim separators are restored in the block cache below.
      $convertFromMarkdownString(
        split.blocks.map(mapForImport).join("\n\n"),
        transformers
      )
      seedBlockCacheFromSource(
        blockCache,
        $getRoot().getChildren(),
        split.blocks,
        split.separators
      )
    } else if (split.hasUnclosedFence && split.blocks.length > 0) {
      const normalizedPrefix = split.blocks.map(mapForImport).join("\n\n")
      const remainder = split.unclosedRemainder ?? ""
      $convertFromMarkdownString(
        remainder ? `${normalizedPrefix}\n\n${remainder}` : normalizedPrefix,
        transformers
      )
      const rootChildren = $getRoot().getChildren()
      const expectedCount = split.blocks.length + (remainder ? 1 : 0)
      if (rootChildren.length === expectedCount) {
        seedBlockCacheFromSource(
          blockCache,
          rootChildren.slice(0, split.blocks.length),
          split.blocks,
          split.separators
        )
      }
    } else {
      $convertFromMarkdownString(nextBody, transformers)
    }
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

  const prevSourceIndices = prevSplit.scriptSourceBlockIndices
  const nextSourceIndices = nextSplit.scriptSourceBlockIndices
  const sameBlockAt = (prevIdx: number, nextIdx: number) =>
    prevBlocks[prevIdx] === nextBlocks[nextIdx] &&
    Boolean(prevSourceIndices?.has(prevIdx)) ===
      Boolean(nextSourceIndices?.has(nextIdx))

  let prefix = 0
  while (
    prefix < prevBlocks.length &&
    prefix < nextBlocks.length &&
    sameBlockAt(prefix, prefix)
  ) {
    prefix++
  }

  let suffix = 0
  while (
    suffix < prevBlocks.length - prefix &&
    suffix < nextBlocks.length - prefix &&
    sameBlockAt(prevBlocks.length - 1 - suffix, nextBlocks.length - 1 - suffix)
  ) {
    suffix++
  }

  if (prefix === prevBlocks.length && prefix === nextBlocks.length) {
    // Only blank lines between blocks may have changed externally.
    const current = $getRoot().getChildren()
    if (current.length === nextBlocks.length) {
      relinkSeparators(blockCache, current, nextSplit.separators, 0, current.length)
    }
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
      nextChangedBlocks
        .map((block, i) =>
          nextSplit.scriptSourceBlockIndices?.has(prefix + i)
            ? normalizeQuotesForLexicalImport(block)
            : block
        )
        .join("\n\n"),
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
  seedBlockCacheFromSource(
    blockCache,
    replacementNodes,
    nextChangedBlocks,
    nextSplit.separators.slice(prefix, nextChangeEnd - 1)
  )
  relinkSeparators(
    blockCache,
    root.getChildren(),
    nextSplit.separators,
    0,
    nextBlocks.length
  )

  if (savedRange) {
    restoreRangeSelection(savedRange)
  }

  return "incremental"
}
