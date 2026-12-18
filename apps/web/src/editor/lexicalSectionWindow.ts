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
const BLOCK_HEADING_RE = /^###\s+([A-Za-z0-9_-]+)(?:\s|$)/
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
          ids.push(blockMatch[1])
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

export function computeBodyDiffRange(
  prevBody: string,
  nextBody: string
): BodyDiffRange {
  const prevLen = prevBody.length
  const nextLen = nextBody.length
  const minLen = Math.min(prevLen, nextLen)

  let prefix = 0
  while (
    prefix < minLen &&
    prevBody.charCodeAt(prefix) === nextBody.charCodeAt(prefix)
  ) {
    prefix++
  }

  let suffix = 0
  while (
    suffix < minLen - prefix &&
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
