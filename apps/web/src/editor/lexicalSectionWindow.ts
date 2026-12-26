import {
  normalizeNewlines,
  type ComicScriptDocument,
  type TextRangePatch,
} from "@havoc/shared"
import { splitTopLevelMarkdownBlocks } from "./lexicalBlockSync"
import type { EditorFocusRequest } from "../components/types"

export const VIRTUALIZATION_SECTION_THRESHOLD = 3
export const DEFAULT_BLOCKS_PER_SECTION = 24
export const DEFAULT_OVERSCAN_SECTIONS = 2
export const DEFAULT_VIEWPORT_HEIGHT = 720
export const MAX_VIRTUAL_HISTORY_ENTRIES = 200

const PAGE_HEADING_RE = /^##\s+(Page\s+\d+.*)$/
const BLOCK_HEADING_RE = /^###\s+((?:\\?_|[A-Za-z0-9-])+)(?:\s|$)/
const CODE_FENCE_START_RE = /^([ \t]*`{3,})/

export interface DocumentSection {
  id: string
  kind: "preamble" | "page" | "blocks"
  index: number
  pageIndex: number | null
  heading: string | null
  startOffset: number
  contentEndOffset: number
  endOffset: number
  startLine: number
  endLine: number
  blockIds: string[]
  blockCount: number
  estimatedHeight: number
}

export interface PartitionOptions {
  bodyStartLine?: number
  bodyCharOffset?: number
  parsedDoc?: ComicScriptDocument | null
  blocksPerSection?: number
}

export interface SectionLayout {
  offsets: Float64Array
  heights: Float64Array
  totalHeight: number
}

export interface SectionWindowRange {
  start: number
  end: number
}

export interface BodyDiffRange {
  changeStart: number
  oldChangeEnd: number
  newChangeEnd: number
  delta: number
}

export interface VirtualHistoryEntry {
  forwardPatch: TextRangePatch
  inversePatch: TextRangePatch
  sectionIndex: number
  bodyOffset: number
  timestamp: number
}

export interface MeasuredSectionHeight {
  id: string
  index: number
  height: number
}

function countNewlinesInRange(
  text: string,
  start: number,
  end: number
): number {
  let count = 0
  let pos = text.indexOf("\n", start)
  while (pos !== -1 && pos < end) {
    count++
    pos = text.indexOf("\n", pos + 1)
  }
  return count
}

function trimTrailingNewlinesOffset(
  text: string,
  startOffset: number,
  endOffset: number
): number {
  let pos = endOffset
  while (pos > startOffset && text.charCodeAt(pos - 1) === 10) {
    pos--
  }
  return pos
}

export function estimateSectionHeight(
  sectionSlice: string,
  lineCount: number
): number {
  let nonEmptyLines = 0
  let embedCount = 0
  let headingCount = 0
  let pos = 0
  const len = sectionSlice.length
  while (pos < len) {
    const nl = sectionSlice.indexOf("\n", pos)
    const end = nl === -1 ? len : nl
    const line = sectionSlice.slice(pos, end).trim()
    if (line.length > 0) {
      nonEmptyLines++
      if (line.includes("![[")) embedCount++
      if (line.startsWith("#")) headingCount++
    }
    if (nl === -1) break
    pos = nl + 1
  }
  const effectiveLines = Math.max(nonEmptyLines, Math.ceil(lineCount * 0.5))
  const estimated =
    32 + effectiveLines * 28 + headingCount * 14 + embedCount * 160
  return Math.max(64, estimated)
}

function extractBlockIdsFromSlice(slice: string): string[] {
  const ids: string[] = []
  let pos = 0
  const len = slice.length
  let inFenceLen = 0
  while (pos < len) {
    const nl = slice.indexOf("\n", pos)
    const end = nl === -1 ? len : nl
    const line = slice.slice(pos, end)
    if (inFenceLen > 0) {
      const trimmed = line.trim()
      if (
        trimmed.length >= inFenceLen &&
        /^`+$/.test(trimmed)
      ) {
        inFenceLen = 0
      }
    } else {
      const fenceMatch = CODE_FENCE_START_RE.exec(line)
      if (fenceMatch) {
        const fenceTicks = fenceMatch[1].trim().length
        const afterFence = line.slice(fenceMatch[1].length)
        if (!new RegExp("`{" + fenceTicks + ",}$").test(afterFence)) {
          inFenceLen = fenceTicks
        }
      } else {
        const blockMatch = BLOCK_HEADING_RE.exec(line)
        if (blockMatch) {
          ids.push(blockMatch[1].replace(/\\_/g, "_"))
        }
      }
    }
    if (nl === -1) break
    pos = nl + 1
  }
  return ids
}

function buildPageSectionsFromBoundaries(
  normalizedBody: string,
  bodyStartLine: number,
  boundaries: Array<{
    startOffset: number
    heading: string
    pageIndex: number
    blockIds?: string[]
  }>,
  preambleBlockIds?: string[]
): DocumentSection[] {
  const sections: DocumentSection[] = []
  let lineCursor = bodyStartLine
  let offsetCursor = 0

  const advanceLineTo = (targetOffset: number): number => {
    if (targetOffset > offsetCursor) {
      lineCursor += countNewlinesInRange(
        normalizedBody,
        offsetCursor,
        targetOffset
      )
      offsetCursor = targetOffset
    }
    return lineCursor
  }

  if (boundaries[0].startOffset > 0) {
    const startOffset = 0
    const endOffset = boundaries[0].startOffset
    const contentEndOffset = trimTrailingNewlinesOffset(
      normalizedBody,
      startOffset,
      endOffset
    )
    const startLine = bodyStartLine
    const nextLine = advanceLineTo(endOffset)
    const endLine = Math.max(startLine, nextLine - 1)
    const slice = normalizedBody.slice(startOffset, contentEndOffset)
    const blockIds = preambleBlockIds ?? extractBlockIdsFromSlice(slice)
    sections.push({
      id: "preamble",
      kind: "preamble",
      index: 0,
      pageIndex: null,
      heading: null,
      startOffset,
      contentEndOffset,
      endOffset,
      startLine,
      endLine,
      blockIds,
      blockCount: 0,
      estimatedHeight: estimateSectionHeight(slice, endLine - startLine + 1),
    })
  }

  for (let i = 0; i < boundaries.length; i++) {
    const boundary = boundaries[i]
    const startOffset = boundary.startOffset
    const endOffset =
      i + 1 < boundaries.length
        ? boundaries[i + 1].startOffset
        : normalizedBody.length
    const contentEndOffset =
      i + 1 < boundaries.length
        ? trimTrailingNewlinesOffset(normalizedBody, startOffset, endOffset)
        : endOffset
    const startLine = advanceLineTo(startOffset)
    const endLine =
      i + 1 < boundaries.length
        ? Math.max(startLine, advanceLineTo(endOffset) - 1)
        : startLine + countNewlinesInRange(normalizedBody, startOffset, endOffset)
    const slice = normalizedBody.slice(startOffset, contentEndOffset)
    const blockIds = boundary.blockIds ?? extractBlockIdsFromSlice(slice)
    sections.push({
      id: `page:${boundary.pageIndex}:${boundary.heading}`,
      kind: "page",
      index: sections.length,
      pageIndex: boundary.pageIndex,
      heading: boundary.heading,
      startOffset,
      contentEndOffset,
      endOffset,
      startLine,
      endLine,
      blockIds,
      blockCount: 0,
      estimatedHeight: estimateSectionHeight(slice, endLine - startLine + 1),
    })
  }

  return sections
}

function tryPartitionFromParsedDoc(
  normalizedBody: string,
  bodyStartLine: number,
  bodyCharOffset: number,
  parsedDoc: ComicScriptDocument
): DocumentSection[] | null {
  if (!parsedDoc.pages || parsedDoc.pages.length === 0) return null
  const boundaries: Array<{
    startOffset: number
    heading: string
    pageIndex: number
    blockIds: string[]
  }> = []

  let prevStart = -1
  for (let i = 0; i < parsedDoc.pages.length; i++) {
    const page = parsedDoc.pages[i]
    if (!page.span) return null
    const startOffset = page.span.start - bodyCharOffset
    if (
      startOffset < 0 ||
      startOffset >= normalizedBody.length ||
      startOffset <= prevStart
    ) {
      return null
    }
    if (
      startOffset > 0 &&
      normalizedBody.charCodeAt(startOffset - 1) !== 10
    ) {
      return null
    }
    if (!normalizedBody.startsWith("##", startOffset)) {
      return null
    }
    prevStart = startOffset
    boundaries.push({
      startOffset,
      heading: page.heading,
      pageIndex: i,
      blockIds: page.blocks.map((b) => b.id),
    })
  }

  return buildPageSectionsFromBoundaries(
    normalizedBody,
    bodyStartLine,
    boundaries,
    parsedDoc.orphanBlocks.map((b) => b.id)
  )
}

function tryPartitionByPageHeadings(
  normalizedBody: string,
  bodyStartLine: number
): DocumentSection[] | null {
  const boundaries: Array<{
    startOffset: number
    heading: string
    pageIndex: number
  }> = []

  let pos = 0
  const len = normalizedBody.length
  let inFenceLen = 0
  while (pos < len) {
    const nl = normalizedBody.indexOf("\n", pos)
    const end = nl === -1 ? len : nl
    const line = normalizedBody.slice(pos, end)

    if (inFenceLen > 0) {
      const trimmed = line.trim()
      if (trimmed.length >= inFenceLen && /^`+$/.test(trimmed)) {
        inFenceLen = 0
      }
    } else {
      const fenceMatch = CODE_FENCE_START_RE.exec(line)
      if (fenceMatch) {
        const fenceTicks = fenceMatch[1].trim().length
        const afterFence = line.slice(fenceMatch[1].length)
        if (!new RegExp("`{" + fenceTicks + ",}$").test(afterFence)) {
          inFenceLen = fenceTicks
        }
      } else {
        const pageMatch = PAGE_HEADING_RE.exec(line)
        if (pageMatch) {
          boundaries.push({
            startOffset: pos,
            heading: pageMatch[1].trim(),
            pageIndex: boundaries.length,
          })
        }
      }
    }

    if (nl === -1) break
    pos = nl + 1
  }

  if (boundaries.length === 0) return null
  return buildPageSectionsFromBoundaries(
    normalizedBody,
    bodyStartLine,
    boundaries
  )
}

function makeSingleFallbackSection(
  normalizedBody: string,
  bodyStartLine: number,
  blockCount: number
): DocumentSection[] {
  const totalNewlines = countNewlinesInRange(
    normalizedBody,
    0,
    normalizedBody.length
  )
  const endLine = bodyStartLine + totalNewlines
  return [
    {
      id: "blocks:0",
      kind: "blocks",
      index: 0,
      pageIndex: null,
      heading: null,
      startOffset: 0,
      contentEndOffset: normalizedBody.length,
      endOffset: normalizedBody.length,
      startLine: bodyStartLine,
      endLine,
      blockIds: extractBlockIdsFromSlice(normalizedBody),
      blockCount,
      estimatedHeight: estimateSectionHeight(
        normalizedBody,
        endLine - bodyStartLine + 1
      ),
    },
  ]
}

let fullPartitionCallCount = 0

export function getFullPartitionCallCount(): number {
  return fullPartitionCallCount
}

export function resetFullPartitionCallCount(): void {
  fullPartitionCallCount = 0
}

export function bodyPatchToDiffRange(patch: TextRangePatch): BodyDiffRange {
  return {
    changeStart: patch.index,
    oldChangeEnd: patch.index + patch.remove,
    newChangeEnd: patch.index + patch.insert.length,
    delta: patch.insert.length - patch.remove,
  }
}

/**
 * Verifies a body-level `TextRangePatch` against `prevCommittedMarkdown` and
 * `nextMarkdown` in O(frontmatterPrefix.length + candidate.insert.length) time
 * without concatenating full-document slices. Returns `null` when any
 * precondition fails so the caller can fall back to `computeSurrogateSafeDiff`.
 */
export function resolveFastFullMarkdownPatch(params: {
  prevCommittedMarkdown: string
  nextMarkdown: string
  prevCanonicalBody: string
  lastCommittedBody: string
  frontmatterPrefix: string
  bodyPatch: TextRangePatch | null
}): TextRangePatch | null {
  const {
    prevCommittedMarkdown,
    nextMarkdown,
    prevCanonicalBody,
    lastCommittedBody,
    frontmatterPrefix,
    bodyPatch,
  } = params
  if (
    !bodyPatch ||
    prevCanonicalBody !== lastCommittedBody ||
    bodyPatch.index < 0 ||
    bodyPatch.remove < 0 ||
    bodyPatch.index + bodyPatch.remove > prevCanonicalBody.length ||
    !prevCommittedMarkdown.startsWith(frontmatterPrefix) ||
    !prevCommittedMarkdown.endsWith("\n") ||
    !nextMarkdown.endsWith("\n")
  ) {
    return null
  }
  const prevTailLen = prevCanonicalBody.endsWith("\n") ? 0 : 1
  if (
    prevCommittedMarkdown.length !==
    frontmatterPrefix.length + prevCanonicalBody.length + prevTailLen
  ) {
    return null
  }
  const candidate: TextRangePatch = {
    index: frontmatterPrefix.length + bodyPatch.index,
    remove: bodyPatch.remove,
    insert: bodyPatch.insert,
  }
  if (
    candidate.index + candidate.remove > prevCommittedMarkdown.length ||
    prevCommittedMarkdown.length - candidate.remove + candidate.insert.length !==
      nextMarkdown.length ||
    !nextMarkdown.startsWith(candidate.insert, candidate.index)
  ) {
    return null
  }
  return candidate
}

function scanSliceForPageBoundaries(
  text: string,
  sliceStart: number,
  sliceEnd: number
): {
  boundaries: Array<{ relOffset: number; startOffset: number; heading: string }>
  hasUnclosedFence: boolean
} {
  const boundaries: Array<{
    relOffset: number
    startOffset: number
    heading: string
  }> = []
  let pos = sliceStart
  let inFenceLen = 0
  while (pos < sliceEnd) {
    const nl = text.indexOf("\n", pos)
    const end = nl === -1 || nl >= sliceEnd ? sliceEnd : nl
    const line = text.slice(pos, end)

    if (inFenceLen > 0) {
      const trimmed = line.trim()
      if (trimmed.length >= inFenceLen && /^`+$/.test(trimmed)) {
        inFenceLen = 0
      }
    } else {
      const fenceMatch = CODE_FENCE_START_RE.exec(line)
      if (fenceMatch) {
        const fenceTicks = fenceMatch[1].trim().length
        const afterFence = line.slice(fenceMatch[1].length)
        if (!new RegExp("`{" + fenceTicks + ",}$").test(afterFence)) {
          inFenceLen = fenceTicks
        }
      } else {
        const pageMatch = PAGE_HEADING_RE.exec(line)
        if (pageMatch) {
          boundaries.push({
            relOffset: pos - sliceStart,
            startOffset: pos,
            heading: pageMatch[1].trim(),
          })
        }
      }
    }

    if (nl === -1 || nl >= sliceEnd) break
    pos = nl + 1
  }
  return { boundaries, hasUnclosedFence: inFenceLen > 0 }
}

/**
 * Partitions normalized body markdown (without YAML frontmatter) into ordered,
 * contiguous sections whose slices join byte-for-byte back to `normalizedBody`.
 *
 * - Comic scripts (`parsedDoc.pages` or `## Page` headings): partitioned by page
 *   boundaries plus an optional leading preamble/orphan section.
 * - Non-comic markdown: partitioned into fixed-size groups of top-level blocks
 *   via `splitTopLevelMarkdownBlocks`.
 */
export function partitionDocumentSections(
  bodyMarkdown: string,
  options?: PartitionOptions
): DocumentSection[] {
  fullPartitionCallCount++
  const normalizedBody = bodyMarkdown.includes("\r")
    ? normalizeNewlines(bodyMarkdown)
    : bodyMarkdown
  const bodyStartLine = options?.bodyStartLine ?? 1
  const bodyCharOffset = options?.bodyCharOffset ?? 0
  const blocksPerSection = Math.max(
    1,
    options?.blocksPerSection ?? DEFAULT_BLOCKS_PER_SECTION
  )

  if (normalizedBody.length === 0) {
    return makeSingleFallbackSection("", bodyStartLine, 0)
  }

  if (options?.parsedDoc && options.parsedDoc.pages.length > 0) {
    const fromParsed = tryPartitionFromParsedDoc(
      normalizedBody,
      bodyStartLine,
      bodyCharOffset,
      options.parsedDoc
    )
    if (fromParsed) return fromParsed
  }

  const fromHeadings = tryPartitionByPageHeadings(
    normalizedBody,
    bodyStartLine
  )
  if (fromHeadings) return fromHeadings

  const split = splitTopLevelMarkdownBlocks(normalizedBody)
  if (split.hasUnclosedFence || split.blocks.length === 0) {
    return makeSingleFallbackSection(
      normalizedBody,
      bodyStartLine,
      split.blocks.length
    )
  }

  const blocks = split.blocks
  const blockStarts = new Int32Array(blocks.length)
  const blockEnds = new Int32Array(blocks.length)
  let cursor = 0
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    let found = normalizedBody.indexOf(block, cursor)
    while (
      found !== -1 &&
      found > 0 &&
      normalizedBody.charCodeAt(found - 1) !== 10
    ) {
      found = normalizedBody.indexOf(block, found + 1)
    }
    if (found === -1) {
      return makeSingleFallbackSection(
        normalizedBody,
        bodyStartLine,
        blocks.length
      )
    }
    blockStarts[i] = found
    blockEnds[i] = found + block.length
    cursor = found + block.length
  }

  const sections: DocumentSection[] = []
  let lineCursor = bodyStartLine
  let offsetCursor = 0
  const advanceLineTo = (targetOffset: number): number => {
    if (targetOffset > offsetCursor) {
      lineCursor += countNewlinesInRange(
        normalizedBody,
        offsetCursor,
        targetOffset
      )
      offsetCursor = targetOffset
    }
    return lineCursor
  }

  for (let firstIdx = 0; firstIdx < blocks.length; firstIdx += blocksPerSection) {
    const nextFirstIdx = firstIdx + blocksPerSection
    const lastIdx = Math.min(blocks.length, nextFirstIdx) - 1
    const isFirst = firstIdx === 0
    const isLast = nextFirstIdx >= blocks.length
    const startOffset = isFirst ? 0 : blockStarts[firstIdx]
    const endOffset = isLast
      ? normalizedBody.length
      : blockStarts[nextFirstIdx]
    const contentEndOffset = isLast
      ? normalizedBody.length
      : blockEnds[lastIdx]
    const startLine = advanceLineTo(startOffset)
    const endLine = isLast
      ? startLine + countNewlinesInRange(normalizedBody, startOffset, endOffset)
      : Math.max(startLine, advanceLineTo(endOffset) - 1)
    const slice = normalizedBody.slice(startOffset, contentEndOffset)
    const sectionIndex = sections.length
    sections.push({
      id: `blocks:${sectionIndex}`,
      kind: "blocks",
      index: sectionIndex,
      pageIndex: null,
      heading: null,
      startOffset,
      contentEndOffset,
      endOffset,
      startLine,
      endLine,
      blockIds: extractBlockIdsFromSlice(slice),
      blockCount: lastIdx - firstIdx + 1,
      estimatedHeight: estimateSectionHeight(slice, endLine - startLine + 1),
    })
  }

  return sections
}

/**
 * Incrementally patches `prevSections` after an edit described by `diff`
 * (`{ changeStart, oldChangeEnd, newChangeEnd, delta }`) without rescanning
 * untouched prefix or suffix text.
 *
 * - Untouched prefix sections (`0..startSec-1`) are reused by reference (`===`).
 * - Only the edited section window `[startSec, endSec]` is repartitioned.
 * - Untouched downstream suffix sections (`endSec+1..prevSections.length-1`)
 *   are shifted in O(S_after) time (offsets, lines, indices, and comic
 *   `pageIndex` / `page:${pageIndex}:${heading}` IDs).
 * - Falls back to `partitionDocumentSections(nextBody, options)` for small
 *   documents, empty body, full-document spans, unclosed code fences, or
 *   comic <-> prose mode transitions.
 */
export function patchDocumentSectionsIncremental(
  prevSections: readonly DocumentSection[],
  nextBody: string,
  diff: BodyDiffRange,
  options?: PartitionOptions
): DocumentSection[] {
  const prevCount = prevSections.length
  if (
    prevCount <= VIRTUALIZATION_SECTION_THRESHOLD ||
    nextBody.length === 0 ||
    nextBody.includes("\r")
  ) {
    return partitionDocumentSections(nextBody, options)
  }

  const prevTotalLen = prevSections[prevCount - 1].endOffset
  const bodyStartLine = options?.bodyStartLine ?? prevSections[0].startLine
  const blocksPerSection = Math.max(
    1,
    options?.blocksPerSection ?? DEFAULT_BLOCKS_PER_SECTION
  )

  if (
    bodyStartLine !== prevSections[0].startLine ||
    prevSections[0].startOffset !== 0 ||
    diff.changeStart < 0 ||
    diff.oldChangeEnd < diff.changeStart ||
    diff.oldChangeEnd > prevTotalLen ||
    diff.newChangeEnd < diff.changeStart ||
    diff.newChangeEnd > nextBody.length ||
    diff.newChangeEnd - diff.oldChangeEnd !== diff.delta ||
    prevTotalLen + diff.delta !== nextBody.length
  ) {
    return partitionDocumentSections(nextBody, options)
  }

  if (diff.changeStart === diff.oldChangeEnd && diff.delta === 0) {
    return prevSections.slice()
  }

  const wasComicMode = prevSections[prevCount - 1].kind === "page"
  let startSec = findSectionIndexAtOffset(prevSections, diff.changeStart)
  let endSec =
    diff.oldChangeEnd > diff.changeStart
      ? findSectionIndexAtOffset(prevSections, diff.oldChangeEnd - 1)
      : startSec
  if (endSec < startSec) endSec = startSec

  // Expand left if edit touches the start boundary of startSec
  if (startSec > 0 && diff.changeStart <= prevSections[startSec].startOffset) {
    startSec--
  }

  // Expand right if edit touches the trailing separator / end boundary of endSec
  if (
    endSec < prevCount - 1 &&
    (diff.oldChangeEnd > prevSections[endSec].contentEndOffset ||
      diff.oldChangeEnd >= prevSections[endSec].endOffset)
  ) {
    endSec++
  }

  if (wasComicMode) {
    // If edit touched the first line of a `page` section at startSec > 0 and
    // removed/altered its `## Page` heading, expand left so it merges into startSec - 1.
    if (startSec > 0 && prevSections[startSec].kind === "page") {
      const secStart = prevSections[startSec].startOffset
      const nl = nextBody.indexOf("\n", secStart)
      const firstLineEnd = nl === -1 ? nextBody.length : nl
      if (
        diff.changeStart <= firstLineEnd &&
        !PAGE_HEADING_RE.test(nextBody.slice(secStart, firstLineEnd))
      ) {
        startSec--
      }
    }
  }

  while (true) {
    if (startSec === 0 && endSec === prevCount - 1) {
      return partitionDocumentSections(nextBody, options)
    }

    const sliceStart = prevSections[startSec].startOffset
    const sliceEnd = prevSections[endSec].endOffset + diff.delta
    if (sliceEnd < sliceStart) {
      return partitionDocumentSections(nextBody, options)
    }

    // Empty slice: absorb a neighbor so we never leave an empty gap and so a
    // newly-last section recalculates its untrimmed contentEndOffset/endLine.
    if (sliceEnd === sliceStart) {
      if (startSec > 0) {
        startSec--
        continue
      }
      if (endSec < prevCount - 1) {
        endSec++
        continue
      }
      return partitionDocumentSections(nextBody, options)
    }

    const hasSuffix = endSec < prevCount - 1
    // When a suffix follows, the edited slice must end with `\n` so the suffix
    // still begins at a line start.
    if (hasSuffix && nextBody.charCodeAt(sliceEnd - 1) !== 10) {
      endSec++
      continue
    }

    const sliceStartLine = prevSections[startSec].startLine

    if (wasComicMode) {
      const scan = scanSliceForPageBoundaries(nextBody, sliceStart, sliceEnd)
      if (scan.hasUnclosedFence) {
        return partitionDocumentSections(nextBody, options)
      }

      // Leading non-heading text when startSec > 0 merges into startSec - 1.
      if (
        startSec > 0 &&
        (scan.boundaries.length === 0 || scan.boundaries[0].relOffset > 0)
      ) {
        startSec--
        continue
      }

      const hasPrefixPreamble =
        startSec > 0 && prevSections[0].kind === "preamble"
      const prefixPageCount =
        startSec === 0 ? 0 : hasPrefixPreamble ? startSec - 1 : startSec
      const suffixPageCount = prevCount - 1 - endSec

      // Comic -> prose mode transition (no `## Page` headings left anywhere)
      if (prefixPageCount + scan.boundaries.length + suffixPageCount === 0) {
        return partitionDocumentSections(nextBody, options)
      }

      let lineCursor = sliceStartLine
      let offsetCursor = sliceStart
      const advanceLineTo = (targetOffset: number): number => {
        if (targetOffset > offsetCursor) {
          lineCursor += countNewlinesInRange(
            nextBody,
            offsetCursor,
            targetOffset
          )
          offsetCursor = targetOffset
        }
        return lineCursor
      }

      const midSections: DocumentSection[] = []

      if (
        startSec === 0 &&
        (scan.boundaries.length === 0 || scan.boundaries[0].relOffset > 0)
      ) {
        const preambleEnd =
          scan.boundaries.length > 0 ? scan.boundaries[0].startOffset : sliceEnd
        const contentEndOffset = trimTrailingNewlinesOffset(
          nextBody,
          0,
          preambleEnd
        )
        const nextLine = advanceLineTo(preambleEnd)
        const endLine = Math.max(sliceStartLine, nextLine - 1)
        const slice = nextBody.slice(0, contentEndOffset)
        midSections.push({
          id: "preamble",
          kind: "preamble",
          index: 0,
          pageIndex: null,
          heading: null,
          startOffset: 0,
          contentEndOffset,
          endOffset: preambleEnd,
          startLine: sliceStartLine,
          endLine,
          blockIds: extractBlockIdsFromSlice(slice),
          blockCount: 0,
          estimatedHeight: estimateSectionHeight(
            slice,
            endLine - sliceStartLine + 1
          ),
        })
      }

      for (let i = 0; i < scan.boundaries.length; i++) {
        const boundary = scan.boundaries[i]
        const isDocLast = !hasSuffix && i === scan.boundaries.length - 1
        const secStartOffset = boundary.startOffset
        const secEndOffset =
          i + 1 < scan.boundaries.length
            ? scan.boundaries[i + 1].startOffset
            : sliceEnd
        const secContentEndOffset = isDocLast
          ? secEndOffset
          : trimTrailingNewlinesOffset(nextBody, secStartOffset, secEndOffset)
        const secStartLine = advanceLineTo(secStartOffset)
        const secEndLine = isDocLast
          ? secStartLine +
            countNewlinesInRange(nextBody, secStartOffset, secEndOffset)
          : Math.max(secStartLine, advanceLineTo(secEndOffset) - 1)
        const secSlice = nextBody.slice(secStartOffset, secContentEndOffset)
        const pageIndex = prefixPageCount + i
        const sectionIndex = startSec + midSections.length
        midSections.push({
          id: `page:${pageIndex}:${boundary.heading}`,
          kind: "page",
          index: sectionIndex,
          pageIndex,
          heading: boundary.heading,
          startOffset: secStartOffset,
          contentEndOffset: secContentEndOffset,
          endOffset: secEndOffset,
          startLine: secStartLine,
          endLine: secEndLine,
          blockIds: extractBlockIdsFromSlice(secSlice),
          blockCount: 0,
          estimatedHeight: estimateSectionHeight(
            secSlice,
            secEndLine - secStartLine + 1
          ),
        })
      }

      const result: DocumentSection[] = []
      for (let i = 0; i < startSec; i++) {
        result.push(prevSections[i])
      }
      for (let i = 0; i < midSections.length; i++) {
        result.push(midSections[i])
      }

      if (hasSuffix) {
        const charDelta = diff.delta
        const nextSuffixStartLine =
          midSections.length > 0
            ? midSections[midSections.length - 1].endLine + 1
            : sliceStartLine
        const lineDelta = nextSuffixStartLine - prevSections[endSec + 1].startLine
        const replacedCount = endSec - startSec + 1
        const indexDelta = midSections.length - replacedCount
        const oldSlicePageCount =
          replacedCount -
          (startSec === 0 && prevSections[0].kind === "preamble" ? 1 : 0)
        const pageIndexDelta = scan.boundaries.length - oldSlicePageCount

        for (let k = endSec + 1; k < prevCount; k++) {
          const s = prevSections[k]
          if (
            charDelta === 0 &&
            lineDelta === 0 &&
            indexDelta === 0 &&
            pageIndexDelta === 0
          ) {
            result.push(s)
            continue
          }
          const nextPageIndex =
            s.pageIndex !== null ? s.pageIndex + pageIndexDelta : null
          const nextId =
            s.kind === "page" && nextPageIndex !== null && s.heading !== null
              ? `page:${nextPageIndex}:${s.heading}`
              : s.id
          result.push({
            ...s,
            id: nextId,
            index: s.index + indexDelta,
            pageIndex: nextPageIndex,
            startOffset: s.startOffset + charDelta,
            contentEndOffset: s.contentEndOffset + charDelta,
            endOffset: s.endOffset + charDelta,
            startLine: s.startLine + lineDelta,
            endLine: s.endLine + lineDelta,
          })
        }
      }

      return result
    }

    // Non-comic `blocks` mode
    const scan = scanSliceForPageBoundaries(nextBody, sliceStart, sliceEnd)
    if (scan.hasUnclosedFence || scan.boundaries.length > 0) {
      // Unclosed code fence OR `blocks` -> comic `page` mode transition
      return partitionDocumentSections(nextBody, options)
    }

    const editedSlice = nextBody.slice(sliceStart, sliceEnd)
    const split = splitTopLevelMarkdownBlocks(editedSlice)
    if (split.hasUnclosedFence) {
      return partitionDocumentSections(nextBody, options)
    }
    if (split.blocks.length === 0) {
      if (startSec > 0) {
        startSec--
        continue
      }
      if (hasSuffix) {
        endSec++
        continue
      }
      return partitionDocumentSections(nextBody, options)
    }

    const blocks = split.blocks
    const blockStarts = new Int32Array(blocks.length)
    const blockEnds = new Int32Array(blocks.length)
    let cursor = 0
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i]
      let found = editedSlice.indexOf(block, cursor)
      while (
        found !== -1 &&
        found > 0 &&
        editedSlice.charCodeAt(found - 1) !== 10
      ) {
        found = editedSlice.indexOf(block, found + 1)
      }
      if (found === -1) {
        return partitionDocumentSections(nextBody, options)
      }
      blockStarts[i] = sliceStart + found
      blockEnds[i] = sliceStart + found + block.length
      cursor = found + block.length
    }

    // Leading blank lines in a non-first section belong to startSec - 1's separator.
    if (startSec > 0 && blockStarts[0] > sliceStart) {
      startSec--
      continue
    }

    // If the separator before startSec had < 2 chars (single `\n`, no blank line)
    // and the edit touched the first block of startSec, expand left to handle
    // possible block merging with startSec - 1.
    if (
      startSec > 0 &&
      prevSections[startSec - 1].endOffset -
        prevSections[startSec - 1].contentEndOffset <
        2 &&
      diff.changeStart <= blockEnds[0]
    ) {
      startSec--
      continue
    }

    // If a suffix follows with < 2 separator chars and the edit touched the
    // last block of the slice, expand right to handle possible block merging.
    if (
      hasSuffix &&
      sliceEnd - blockEnds[blocks.length - 1] < 2 &&
      diff.newChangeEnd >= blockStarts[blocks.length - 1]
    ) {
      endSec++
      continue
    }

    const origCount = endSec - startSec + 1
    const ranges: Array<[number, number]> = []
    let firstIdx = 0
    while (firstIdx < blocks.length) {
      const remaining = blocks.length - firstIdx
      if (
        remaining <= blocksPerSection ||
        (ranges.length + 1 >= origCount && remaining < blocksPerSection * 2)
      ) {
        ranges.push([firstIdx, blocks.length - 1])
        break
      }
      ranges.push([firstIdx, firstIdx + blocksPerSection - 1])
      firstIdx += blocksPerSection
    }

    let lineCursor = sliceStartLine
    let offsetCursor = sliceStart
    const advanceLineTo = (targetOffset: number): number => {
      if (targetOffset > offsetCursor) {
        lineCursor += countNewlinesInRange(nextBody, offsetCursor, targetOffset)
        offsetCursor = targetOffset
      }
      return lineCursor
    }

    const midSections: DocumentSection[] = []
    for (let r = 0; r < ranges.length; r++) {
      const [firstBlockIdx, lastBlockIdx] = ranges[r]
      const isDocFirst = startSec === 0 && r === 0
      const isDocLast = !hasSuffix && r === ranges.length - 1
      const secStartOffset = isDocFirst ? 0 : blockStarts[firstBlockIdx]
      const secEndOffset =
        r + 1 < ranges.length ? blockStarts[ranges[r + 1][0]] : sliceEnd
      const secContentEndOffset = isDocLast
        ? sliceEnd
        : blockEnds[lastBlockIdx]
      const secStartLine = advanceLineTo(secStartOffset)
      const secEndLine = isDocLast
        ? secStartLine +
          countNewlinesInRange(nextBody, secStartOffset, secEndOffset)
        : Math.max(secStartLine, advanceLineTo(secEndOffset) - 1)
      const secSlice = nextBody.slice(secStartOffset, secContentEndOffset)
      const sectionIndex = startSec + r
      midSections.push({
        id: `blocks:${sectionIndex}`,
        kind: "blocks",
        index: sectionIndex,
        pageIndex: null,
        heading: null,
        startOffset: secStartOffset,
        contentEndOffset: secContentEndOffset,
        endOffset: secEndOffset,
        startLine: secStartLine,
        endLine: secEndLine,
        blockIds: extractBlockIdsFromSlice(secSlice),
        blockCount: lastBlockIdx - firstBlockIdx + 1,
        estimatedHeight: estimateSectionHeight(
          secSlice,
          secEndLine - secStartLine + 1
        ),
      })
    }

    const result: DocumentSection[] = []
    for (let i = 0; i < startSec; i++) {
      result.push(prevSections[i])
    }
    for (let i = 0; i < midSections.length; i++) {
      result.push(midSections[i])
    }

    if (hasSuffix) {
      const charDelta = diff.delta
      const nextSuffixStartLine =
        midSections[midSections.length - 1].endLine + 1
      const lineDelta = nextSuffixStartLine - prevSections[endSec + 1].startLine
      const indexDelta = midSections.length - origCount

      for (let k = endSec + 1; k < prevCount; k++) {
        const s = prevSections[k]
        if (charDelta === 0 && lineDelta === 0 && indexDelta === 0) {
          result.push(s)
          continue
        }
        const nextIndex = s.index + indexDelta
        result.push({
          ...s,
          id: `blocks:${nextIndex}`,
          index: nextIndex,
          startOffset: s.startOffset + charDelta,
          contentEndOffset: s.contentEndOffset + charDelta,
          endOffset: s.endOffset + charDelta,
          startLine: s.startLine + lineDelta,
          endLine: s.endLine + lineDelta,
        })
      }
    }

    return result
  }
}

export function shouldVirtualizeSections(
  sections: readonly DocumentSection[]
): boolean {
  return sections.length > VIRTUALIZATION_SECTION_THRESHOLD
}

export function computeSectionLayout(
  sections: readonly DocumentSection[],
  measuredHeights: ReadonlyMap<string, number>
): SectionLayout {
  const count = sections.length
  const offsets = new Float64Array(count)
  const heights = new Float64Array(count)
  let totalHeight = 0
  for (let i = 0; i < count; i++) {
    offsets[i] = totalHeight
    const measured = measuredHeights.get(sections[i].id)
    const h =
      measured !== undefined && Number.isFinite(measured) && measured > 0
        ? measured
        : sections[i].estimatedHeight
    heights[i] = h
    totalHeight += h
  }
  return { offsets, heights, totalHeight }
}

export function findFirstVisibleSectionIndex(
  layout: SectionLayout,
  scrollTop: number
): number {
  const count = layout.offsets.length
  if (count === 0) return 0
  const effectiveTop = Math.max(0, scrollTop)
  let lo = 0
  let hi = count - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (layout.offsets[mid] + layout.heights[mid] <= effectiveTop) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return lo
}

export function computeVisibleSectionRange(
  layout: SectionLayout,
  scrollTop: number,
  viewportHeight: number,
  overscan: number = DEFAULT_OVERSCAN_SECTIONS,
  pinnedSectionIndex: number | null = null
): SectionWindowRange {
  const count = layout.offsets.length
  if (count === 0) return { start: 0, end: 0 }

  const effectiveScrollTop = Math.max(0, scrollTop)
  const effectiveViewportHeight =
    viewportHeight > 0 ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT
  const viewportBottom = effectiveScrollTop + effectiveViewportHeight

  const visStart = findFirstVisibleSectionIndex(layout, effectiveScrollTop)

  let lo = visStart
  let hi = count - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    if (layout.offsets[mid] < viewportBottom) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  const visEnd = lo

  let start = Math.max(0, visStart - overscan)
  let end = Math.min(count - 1, visEnd + overscan)

  if (
    pinnedSectionIndex !== null &&
    pinnedSectionIndex >= 0 &&
    pinnedSectionIndex < count
  ) {
    start = Math.min(start, pinnedSectionIndex)
    end = Math.max(end, pinnedSectionIndex)
  }

  return { start, end }
}

export function isSameSectionWindowRange(
  a: SectionWindowRange,
  b: SectionWindowRange
): boolean {
  return a.start === b.start && a.end === b.end
}

export function clampSectionWindowRange(
  range: SectionWindowRange,
  sectionCount: number
): SectionWindowRange {
  if (sectionCount <= 0) return { start: 0, end: 0 }
  const maxIdx = sectionCount - 1
  const start = Math.max(0, Math.min(range.start, maxIdx))
  const end = Math.max(start, Math.min(range.end, maxIdx))
  return { start, end }
}

const DIFF_COMPARE_CHUNK = 4096

export function computeBodyDiffRange(
  prevBody: string,
  nextBody: string
): BodyDiffRange {
  const prevLen = prevBody.length
  const nextLen = nextBody.length
  if (prevBody === nextBody) {
    return {
      changeStart: prevLen,
      oldChangeEnd: prevLen,
      newChangeEnd: nextLen,
      delta: 0,
    }
  }
  const minLen = Math.min(prevLen, nextLen)

  // Comparing chunks first avoids per-char UTF-16 scans on large documents.
  let prefix = 0
  while (
    prefix + DIFF_COMPARE_CHUNK <= minLen &&
    prevBody.slice(prefix, prefix + DIFF_COMPARE_CHUNK) ===
      nextBody.slice(prefix, prefix + DIFF_COMPARE_CHUNK)
  ) {
    prefix += DIFF_COMPARE_CHUNK
  }
  while (
    prefix < minLen &&
    prevBody.charCodeAt(prefix) === nextBody.charCodeAt(prefix)
  ) {
    prefix++
  }

  let suffix = 0
  const maxSuffix = minLen - prefix
  while (
    suffix + DIFF_COMPARE_CHUNK <= maxSuffix &&
    prevBody.slice(prevLen - suffix - DIFF_COMPARE_CHUNK, prevLen - suffix) ===
      nextBody.slice(nextLen - suffix - DIFF_COMPARE_CHUNK, nextLen - suffix)
  ) {
    suffix += DIFF_COMPARE_CHUNK
  }
  while (
    suffix < maxSuffix &&
    prevBody.charCodeAt(prevLen - 1 - suffix) ===
      nextBody.charCodeAt(nextLen - 1 - suffix)
  ) {
    suffix++
  }

  return {
    changeStart: prefix,
    oldChangeEnd: prevLen - suffix,
    newChangeEnd: nextLen - suffix,
    delta: nextLen - prevLen,
  }
}

export function reassembleBodyWithWindow(
  prefix: string,
  nextWindowBody: string,
  trailingSeparator: string,
  suffix: string
): string {
  if (nextWindowBody.length > 0) {
    return `${prefix}${nextWindowBody}${trailingSeparator}${suffix}`
  }
  if (prefix.length === 0) {
    return suffix
  }
  if (suffix.length === 0) {
    return prefix.replace(/\n+$/, "")
  }
  return `${prefix}${suffix}`
}

export function findSectionIndexAtOffset(
  sections: readonly DocumentSection[],
  offset: number
): number {
  if (sections.length === 0) return 0
  const clamped = Math.max(0, offset)
  let lo = 0
  let hi = sections.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (sections[mid].endOffset <= clamped) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return lo
}

export function findSectionIndexForLine(
  sections: readonly DocumentSection[],
  line: number
): number {
  if (sections.length === 0) return 0
  if (line <= sections[0].startLine) return 0
  const last = sections.length - 1
  if (line >= sections[last].startLine) return last
  let lo = 0
  let hi = last
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (sections[mid].endLine < line) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return lo
}

export function resolveFocusTargetSection(
  sections: readonly DocumentSection[],
  canonicalBody: string,
  focusRequest: EditorFocusRequest
): number | null {
  if (sections.length === 0) return null

  if (focusRequest.blockId) {
    const targetId = focusRequest.blockId
    for (let i = 0; i < sections.length; i++) {
      if (sections[i].blockIds.includes(targetId)) {
        return i
      }
    }
    // Fallback: scan canonicalBody for `### <blockId>`
    const escaped = targetId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const match = new RegExp(`^###\\s+${escaped}(?:\\s|$)`, "m").exec(
      canonicalBody
    )
    if (match) {
      return findSectionIndexAtOffset(sections, match.index)
    }
  }

  if (
    typeof focusRequest.pageIndex === "number" &&
    Number.isFinite(focusRequest.pageIndex)
  ) {
    const byPage = sections.findIndex(
      (s) => s.pageIndex === focusRequest.pageIndex
    )
    if (byPage !== -1) return byPage
  }

  if (
    typeof focusRequest.line === "number" &&
    Number.isFinite(focusRequest.line)
  ) {
    return findSectionIndexForLine(sections, focusRequest.line)
  }

  return null
}

export function invertTextRangePatch(
  prevText: string,
  patch: TextRangePatch
): TextRangePatch {
  return {
    index: patch.index,
    remove: patch.insert.length,
    insert: prevText.slice(patch.index, patch.index + patch.remove),
  }
}

export function applyTextRangePatchSafe(
  text: string,
  patch: TextRangePatch,
  expectedRemoved?: string
): string | null {
  if (
    patch.index < 0 ||
    patch.remove < 0 ||
    patch.index + patch.remove > text.length
  ) {
    return null
  }
  if (expectedRemoved !== undefined) {
    const actual = text.slice(patch.index, patch.index + patch.remove)
    if (actual !== expectedRemoved) {
      return null
    }
  }
  return (
    text.slice(0, patch.index) +
    patch.insert +
    text.slice(patch.index + patch.remove)
  )
}

export function transformHistoryStackForExternalDiff(
  stack: VirtualHistoryEntry[],
  diff: BodyDiffRange
): VirtualHistoryEntry[] {
  if (diff.changeStart === diff.oldChangeEnd && diff.delta === 0) {
    return stack
  }
  const next: VirtualHistoryEntry[] = []
  for (const entry of stack) {
    const entryStart = entry.forwardPatch.index
    const entrySpanEnd =
      entryStart +
      Math.max(entry.forwardPatch.remove, entry.inversePatch.remove)
    if (diff.oldChangeEnd <= entryStart) {
      next.push({
        ...entry,
        forwardPatch: {
          ...entry.forwardPatch,
          index: entry.forwardPatch.index + diff.delta,
        },
        inversePatch: {
          ...entry.inversePatch,
          index: entry.inversePatch.index + diff.delta,
        },
        bodyOffset: entry.bodyOffset + diff.delta,
      })
    } else if (diff.changeStart >= entrySpanEnd) {
      next.push(entry)
    }
    // Overlapping external edit invalidates only that conflicted entry.
  }
  return next
}

/**
 * Resolves the section index inside `mountedSections` corresponding to a
 * top-level child index inside `.havoc-lexical-root`.
 */
export function resolveMountedSectionForChildIndex(
  mountedSections: readonly DocumentSection[],
  children: ReadonlyArray<{ getType: () => string; getTextContent: () => string }>,
  childIdx: number
): number {
  if (mountedSections.length === 0) return 0
  if (mountedSections.length === 1 || childIdx <= 0) {
    return mountedSections[0].index
  }

  const hasPages = mountedSections.some((s) => s.kind === "page")
  if (hasPages) {
    let secOffset = 0
    for (let i = 0; i <= childIdx && i < children.length; i++) {
      const child = children[i]
      if (child.getType() !== "heading") continue
      const text = child.getTextContent().trim()
      if (!/^Page\s+\d+/i.test(text)) continue
      for (let next = secOffset + 1; next < mountedSections.length; next++) {
        if (
          mountedSections[next].kind === "page" &&
          mountedSections[next].heading?.trim() === text
        ) {
          secOffset = next
          break
        }
      }
    }
    return mountedSections[secOffset].index
  }

  let acc = 0
  for (let i = 0; i < mountedSections.length; i++) {
    acc += Math.max(1, mountedSections[i].blockCount)
    if (childIdx < acc) {
      return mountedSections[i].index
    }
  }
  return mountedSections[mountedSections.length - 1].index
}

/**
 * Measures rendered heights for each section in `mountedSections` from the
 * live `.havoc-lexical-root` DOM element. Returns an empty array when the
 * element has no layout height (e.g. unlaid-out jsdom).
 */
export function measureMountedSectionHeights(
  rootEl: HTMLElement,
  mountedSections: readonly DocumentSection[],
  previousHeights: ReadonlyMap<string, number>
): MeasuredSectionHeight[] {
  if (mountedSections.length === 0) return []
  const rootRect = rootEl.getBoundingClientRect()
  const totalMeasuredHeight =
    rootRect.height > 0 ? rootRect.height : rootEl.offsetHeight
  if (!Number.isFinite(totalMeasuredHeight) || totalMeasuredHeight <= 0) {
    return []
  }

  if (mountedSections.length === 1) {
    return [
      {
        id: mountedSections[0].id,
        index: mountedSections[0].index,
        height: totalMeasuredHeight,
      },
    ]
  }

  const domChildren = Array.from(rootEl.children) as HTMLElement[]
  if (domChildren.length === 0) return []

  const startChildIndices: number[] | null = (() => {
    const hasPages = mountedSections.some((s) => s.kind === "page")
    if (hasPages) {
      const indices = new Array<number>(mountedSections.length).fill(-1)
      indices[0] = 0
      let scanFrom = mountedSections[0].kind === "page" ? 1 : 0
      for (let k = 1; k < mountedSections.length; k++) {
        const targetHeading = mountedSections[k].heading?.trim()
        if (!targetHeading) return null
        let found = -1
        for (let c = scanFrom; c < domChildren.length; c++) {
          const el = domChildren[c]
          if (el.tagName !== "H2") continue
          if (el.textContent?.trim() === targetHeading) {
            found = c
            break
          }
        }
        if (found === -1) return null
        indices[k] = found
        scanFrom = found + 1
      }
      return indices
    }

    let expectedTotal = 0
    for (const s of mountedSections) expectedTotal += s.blockCount
    if (expectedTotal !== domChildren.length) return null
    const indices = new Array<number>(mountedSections.length)
    let acc = 0
    for (let k = 0; k < mountedSections.length; k++) {
      indices[k] = acc
      acc += mountedSections[k].blockCount
    }
    return indices
  })()

  if (startChildIndices) {
    const results: MeasuredSectionHeight[] = []
    let allPositive = true
    for (let k = 0; k < mountedSections.length; k++) {
      const top =
        k === 0
          ? rootRect.top
          : domChildren[startChildIndices[k]].getBoundingClientRect().top
      const bottom =
        k + 1 < mountedSections.length
          ? domChildren[startChildIndices[k + 1]].getBoundingClientRect().top
          : rootRect.bottom
      const h = bottom - top
      if (!Number.isFinite(h) || h <= 0) {
        allPositive = false
        break
      }
      results.push({
        id: mountedSections[k].id,
        index: mountedSections[k].index,
        height: h,
      })
    }
    if (allPositive) return results
  }

  // Fallback: distribute total measured height proportionally across mounted sections.
  let weightSum = 0
  const weights = mountedSections.map((s) => {
    const prev = previousHeights.get(s.id)
    const w =
      prev !== undefined && Number.isFinite(prev) && prev > 0
        ? prev
        : s.estimatedHeight
    weightSum += w
    return w
  })
  if (weightSum <= 0) return []
  return mountedSections.map((s, idx) => ({
    id: s.id,
    index: s.index,
    height: (totalMeasuredHeight * weights[idx]) / weightSum,
  }))
}
