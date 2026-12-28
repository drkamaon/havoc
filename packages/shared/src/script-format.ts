import { parse as parseYaml, stringify as stringifyYaml } from "yaml"

export interface ScriptFrontmatter {
  chapter?: string
  src?: string
  tgt?: string
  status?: string
  tags?: string[]
  [key: string]: unknown
}

export interface TextSpan {
  start: number
  end: number
}

export interface TextRangePatch {
  index: number
  remove: number
  insert: string
}

export interface TextDeltaRange {
  start: number
  oldEnd: number
  newEnd: number
}

export interface ScriptBlock {
  id: string
  type?: "bubble" | "free"
  skip: boolean
  src: string
  tl: string
  line: number
  span?: TextSpan
}

export interface ScriptPage {
  heading: string
  pageNumber: number | null
  imageEmbed?: string
  blocks: ScriptBlock[]
  line: number
  span?: TextSpan
}

export interface ComicScriptDocument {
  hasFrontmatter: boolean
  frontmatter: ScriptFrontmatter
  rawFrontmatter: string
  frontmatterSpan?: TextSpan
  preamble: string
  pages: ScriptPage[]
  orphanBlocks: ScriptBlock[]
  /** Source metadata retained so parsed-document helpers match string helpers. */
  bodyLines?: string[]
  bodyStartLine?: number
  frontmatterError?: string
  /**
   * Monotonic token that remains unchanged across body-only block edits
   * (`patchComicScriptBlock` / `reparseComicScriptIncremental`) and increments
   * whenever frontmatter, headings, block IDs, block count/order, or
   * structural boundaries change.
   */
  structuralRevision?: number
}

export interface ValidationIssue {
  severity: "error" | "warning"
  code?: "MISSING_TRANSLATION" | "MISSING_SOURCE"
  line: number
  blockId?: string
  filePath?: string
  message: string
}

export interface DatasetPair {
  id: string
  src: string
  tl: string
}

export interface DatasetExtractionOptions {
  /** Precomputed validation issues to reuse instead of re-running `validateComicScript`. */
  issues?: ValidationIssue[]
  /**
   * Maximum number of pair objects to allocate and return in `pairs`.
   * Exact `eligible`, `pairCount`, and `skippedCount` are still computed across the full document.
   */
  previewLimit?: number
}

export interface DatasetExtractionResult {
  eligible: boolean
  pairs: DatasetPair[]
  /** Total number of exportable pairs in the document (matches `pairs.length` when unbounded). */
  pairCount: number
  skippedCount: number
  issues: ValidationIssue[]
}

let nextStructuralRevision = 1

function allocateStructuralRevision(): number {
  return nextStructuralRevision++
}

function bumpStructuralRevision(prevRevision?: number): number {
  const minNext = (prevRevision ?? 0) + 1
  if (nextStructuralRevision < minNext) {
    nextStructuralRevision = minNext
  }
  return nextStructuralRevision++
}

const PAGE_HEADING_RE = /^##\s+Page\s+(\d+).*$/
const ANY_H2_RE = /^##(?!#)\s+(.*)$/
const BLOCK_HEADING_RE =
  /^###\s+((?:\\?_|[A-Za-z0-9-])+)(?:\s+`(bubble|free)`)?(?:\s+(#skip))?\s*$/
const ANY_H3_RE = /^###\s*(.*)$/
const EMBED_LINE_RE = /^!\[\[([^\]]+)\]\]\s*$/
const HEADING_H1_RE = /^#\s+(.+)$/
const HEADING_H2_RE = /^##\s+(.+)$/
const HEADING_H3_RE = /^###\s+((?:\\?_|[A-Za-z0-9-])+)(.*)$/

/** Strip markdown escapes (`p01\_001`) left by damaged Rich-mode saves. */
function cleanBlockId(raw: string): string {
  return raw.replace(/\\_/g, "_")
}
const FIRST_DEFINED_AT_LINE_RE = /\(first defined at line (\d+)\)/

export function normalizeNewlines(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
}

export interface ParsedFrontmatter {
  hasFrontmatter: boolean
  frontmatter: ScriptFrontmatter
  rawFrontmatter: string
  body: string
  bodyStartLine: number
  error?: string
}

interface ScannedLines {
  lines: string[]
  starts: number[]
  ends: number[]
}

function scanRawLines(text: string): ScannedLines {
  const hasBom = text.charCodeAt(0) === 0xfeff
  const hasCr = text.includes("\r")
  if (!hasBom && !hasCr) {
    const lines = text.split("\n")
    const starts = new Array<number>(lines.length)
    const ends = new Array<number>(lines.length)
    let offset = 0
    for (let i = 0; i < lines.length; i++) {
      starts[i] = offset
      const end = offset + lines[i].length
      ends[i] = end
      offset = end + 1
    }
    return { lines, starts, ends }
  }

  const lines: string[] = []
  const starts: number[] = []
  const ends: number[] = []
  let pos = hasBom ? 1 : 0
  let lineStart = pos
  const len = text.length
  while (pos < len) {
    const ch = text.charCodeAt(pos)
    if (ch === 10) {
      lines.push(text.slice(lineStart, pos))
      starts.push(lineStart)
      ends.push(pos)
      pos++
      lineStart = pos
    } else if (ch === 13) {
      lines.push(text.slice(lineStart, pos))
      starts.push(lineStart)
      ends.push(pos)
      pos += pos + 1 < len && text.charCodeAt(pos + 1) === 10 ? 2 : 1
      lineStart = pos
    } else {
      pos++
    }
  }
  lines.push(text.slice(lineStart, len))
  starts.push(lineStart)
  ends.push(len)
  return { lines, starts, ends }
}

interface DetailedFrontmatter {
  fm: ParsedFrontmatter
  frontmatterSpan?: TextSpan
  bodyLines: string[]
  bodyStarts: number[]
  bodyEnds: number[]
}

function parseFrontmatterYaml(
  rawFrontmatter: string,
  body: string,
  bodyStartLine: number
): ParsedFrontmatter {
  try {
    const parsed = parseYaml(rawFrontmatter)
    if (parsed === null || parsed === undefined) {
      return {
        hasFrontmatter: true,
        frontmatter: {},
        rawFrontmatter,
        body,
        bodyStartLine,
      }
    }
    if (typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        hasFrontmatter: true,
        frontmatter: {},
        rawFrontmatter,
        body,
        bodyStartLine,
        error: "YAML frontmatter must be a mapping of key-value pairs.",
      }
    }
    return {
      hasFrontmatter: true,
      frontmatter: parsed as ScriptFrontmatter,
      rawFrontmatter,
      body,
      bodyStartLine,
    }
  } catch (err) {
    return {
      hasFrontmatter: true,
      frontmatter: {},
      rawFrontmatter,
      body,
      bodyStartLine,
      error: `Malformed YAML frontmatter: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

function readNextHeaderLine(
  text: string,
  pos: number,
  hasCr: boolean
): { line: string; nextPos: number; hasNewline: boolean } {
  if (!hasCr) {
    const nl = text.indexOf("\n", pos)
    if (nl === -1) {
      return { line: text.slice(pos), nextPos: text.length, hasNewline: false }
    }
    return { line: text.slice(pos, nl), nextPos: nl + 1, hasNewline: true }
  }
  const len = text.length
  let end = pos
  while (end < len) {
    const ch = text.charCodeAt(end)
    if (ch === 10) {
      return { line: text.slice(pos, end), nextPos: end + 1, hasNewline: true }
    }
    if (ch === 13) {
      const nextPos =
        end + 1 < len && text.charCodeAt(end + 1) === 10 ? end + 2 : end + 1
      return { line: text.slice(pos, end), nextPos, hasNewline: true }
    }
    end++
  }
  return { line: text.slice(pos), nextPos: len, hasNewline: false }
}

function parseFrontmatterDetailed(markdown: string): DetailedFrontmatter {
  const scanned = scanRawLines(markdown)
  const { lines, starts, ends } = scanned
  if (lines[0]?.trimEnd() !== "---") {
    const body = lines.join("\n")
    return {
      fm: {
        hasFrontmatter: false,
        frontmatter: {},
        rawFrontmatter: "",
        body,
        bodyStartLine: 1,
      },
      bodyLines: lines,
      bodyStarts: starts,
      bodyEnds: ends,
    }
  }

  let endIdx = -1
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trimEnd() === "---") {
      endIdx = i
      break
    }
  }

  if (endIdx === -1) {
    const body = lines.join("\n")
    return {
      fm: {
        hasFrontmatter: true,
        frontmatter: {},
        rawFrontmatter: lines.slice(1).join("\n"),
        body,
        bodyStartLine: 1,
        error: "Unterminated YAML frontmatter block (missing closing '---').",
      },
      bodyLines: lines,
      bodyStarts: starts,
      bodyEnds: ends,
    }
  }

  const frontmatterSpan: TextSpan = { start: starts[0], end: ends[endIdx] }
  const rawFrontmatter = lines.slice(1, endIdx).join("\n")
  const bodyLines = lines.slice(endIdx + 1)
  const bodyStarts = starts.slice(endIdx + 1)
  const bodyEnds = ends.slice(endIdx + 1)
  const body = bodyLines.join("\n")
  const bodyStartLine = endIdx + 2
  const normalizedBodyLines = bodyLines.length > 0 ? bodyLines : [""]
  const normalizedBodyStarts =
    bodyStarts.length > 0 ? bodyStarts : [ends[endIdx]]
  const normalizedBodyEnds = bodyEnds.length > 0 ? bodyEnds : [ends[endIdx]]

  return {
    fm: parseFrontmatterYaml(rawFrontmatter, body, bodyStartLine),
    frontmatterSpan,
    bodyLines: normalizedBodyLines,
    bodyStarts: normalizedBodyStarts,
    bodyEnds: normalizedBodyEnds,
  }
}

export function parseFrontmatter(markdown: string): ParsedFrontmatter {
  const hasBom = markdown.charCodeAt(0) === 0xfeff
  const startPos = hasBom ? 1 : 0
  const hasCr = markdown.includes("\r")

  const first = readNextHeaderLine(markdown, startPos, hasCr)
  if (first.line.trimEnd() !== "---") {
    const body = hasCr
      ? normalizeNewlines(markdown)
      : hasBom
        ? markdown.slice(1)
        : markdown
    return {
      hasFrontmatter: false,
      frontmatter: {},
      rawFrontmatter: "",
      body,
      bodyStartLine: 1,
    }
  }

  const headerLines: string[] = []
  let endIdx = -1
  let bodyOffset = markdown.length

  if (first.hasNewline) {
    let pos = first.nextPos
    let lineIndex = 1
    while (true) {
      const next = readNextHeaderLine(markdown, pos, hasCr)
      if (next.line.trimEnd() === "---") {
        endIdx = lineIndex
        bodyOffset = next.nextPos
        break
      }
      headerLines.push(next.line)
      if (!next.hasNewline) {
        break
      }
      pos = next.nextPos
      lineIndex++
    }
  }

  if (endIdx === -1) {
    const body = hasCr
      ? normalizeNewlines(markdown)
      : hasBom
        ? markdown.slice(1)
        : markdown
    return {
      hasFrontmatter: true,
      frontmatter: {},
      rawFrontmatter: headerLines.join("\n"),
      body,
      bodyStartLine: 1,
      error: "Unterminated YAML frontmatter block (missing closing '---').",
    }
  }

  const rawFrontmatter = headerLines.join("\n")
  const rawBody = markdown.slice(bodyOffset)
  const body = hasCr ? rawBody.replace(/\r\n?/g, "\n") : rawBody
  const bodyStartLine = endIdx + 2
  return parseFrontmatterYaml(rawFrontmatter, body, bodyStartLine)
}

export function isComicScript(
  input: string | ComicScriptDocument | ParsedFrontmatter
): boolean {
  if (typeof input !== "string" && "pages" in input) {
    if (
      input.hasFrontmatter &&
      ("chapter" in input.frontmatter ||
        ("src" in input.frontmatter && "tgt" in input.frontmatter))
    ) {
      return true
    }
    return (
      input.orphanBlocks.length > 0 ||
      input.pages.some((p) => p.blocks.length > 0)
    )
  }
  const fm = typeof input === "string" ? parseFrontmatter(input) : input
  if (
    fm.hasFrontmatter &&
    ("chapter" in fm.frontmatter ||
      ("src" in fm.frontmatter && "tgt" in fm.frontmatter))
  ) {
    return true
  }
  const body = fm.body
  let searchFrom = 0
  while (searchFrom < body.length) {
    const idx = body.indexOf("###", searchFrom)
    if (idx === -1) return false
    if (idx === 0 || body.charCodeAt(idx - 1) === 10) {
      const lineEnd = body.indexOf("\n", idx + 3)
      const line = lineEnd === -1 ? body.slice(idx) : body.slice(idx, lineEnd)
      if (BLOCK_HEADING_RE.test(line)) return true
      if (lineEnd === -1) return false
      searchFrom = lineEnd + 1
    } else {
      searchFrom = idx + 3
    }
  }
  return false
}

function trimBlankEdges(lines: string[]): string[] {
  let start = 0
  let end = lines.length
  while (start < end && lines[start].trim() === "") start++
  while (end > start && lines[end - 1].trim() === "") end--
  return lines.slice(start, end)
}

function parseBlockLines(lines: string[]): { src: string; tl: string } {
  let idx = 0
  while (idx < lines.length && lines[idx].trim() === "") {
    idx++
  }

  const srcLines: string[] = []
  while (idx < lines.length && lines[idx].startsWith(">")) {
    srcLines.push(lines[idx].replace(/^>\s?/, ""))
    idx++
  }

  const tlLines = trimBlankEdges(lines.slice(idx))
  return {
    src: srcLines.join("\n"),
    tl: tlLines.join("\n"),
  }
}

export function parseComicScript(markdown: string): ComicScriptDocument {
  const {
    fm,
    frontmatterSpan,
    bodyLines: lines,
    bodyStarts,
    bodyEnds,
  } = parseFrontmatterDetailed(markdown)

  const pages: ScriptPage[] = []
  const orphanBlocks: ScriptBlock[] = []
  const preambleLines: string[] = []

  let currentPage: ScriptPage | null = null
  let currentPageStart = 0
  let currentPageLastNonBlankEnd = 0
  let currentBlock: {
    id: string
    type?: "bubble" | "free"
    skip: boolean
    line: number
    startOffset: number
    lastNonBlankEnd: number
    contentLines: string[]
  } | null = null
  let inNonPageH2 = false
  let expectingEmbed = false

  const flushBlock = () => {
    if (!currentBlock) return
    const { src, tl } = parseBlockLines(currentBlock.contentLines)
    const block: ScriptBlock = {
      id: currentBlock.id,
      type: currentBlock.type,
      skip: currentBlock.skip,
      src,
      tl,
      line: currentBlock.line,
      span: {
        start: currentBlock.startOffset,
        end: currentBlock.lastNonBlankEnd,
      },
    }
    if (currentPage) {
      currentPage.blocks.push(block)
    } else {
      orphanBlocks.push(block)
    }
    currentBlock = null
  }

  const flushPage = () => {
    if (!currentPage) return
    currentPage.span = {
      start: currentPageStart,
      end: currentPageLastNonBlankEnd,
    }
    currentPage = null
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const lineNum = fm.bodyStartLine + i
    const lineStart = bodyStarts[i]
    const lineEnd = bodyEnds[i]

    const pageMatch = PAGE_HEADING_RE.exec(line)
    if (pageMatch) {
      flushBlock()
      flushPage()
      inNonPageH2 = false
      currentPage = {
        heading: line.replace(/^##\s+/, "").trim(),
        pageNumber: Number.parseInt(pageMatch[1], 10),
        blocks: [],
        line: lineNum,
      }
      currentPageStart = lineStart
      currentPageLastNonBlankEnd = lineEnd
      pages.push(currentPage)
      expectingEmbed = true
      continue
    }

    if (ANY_H2_RE.test(line)) {
      flushBlock()
      flushPage()
      inNonPageH2 = true
      expectingEmbed = false
      continue
    }

    const blockMatch = BLOCK_HEADING_RE.exec(line)
    if (blockMatch) {
      flushBlock()
      expectingEmbed = false
      inNonPageH2 = false
      currentBlock = {
        id: cleanBlockId(blockMatch[1]),
        type: blockMatch[2] as "bubble" | "free" | undefined,
        skip: Boolean(blockMatch[3]),
        line: lineNum,
        startOffset: lineStart,
        lastNonBlankEnd: lineEnd,
        contentLines: [],
      }
      if (currentPage) {
        currentPageLastNonBlankEnd = lineEnd
      }
      continue
    }

    if (expectingEmbed && currentPage) {
      if (line.trim() === "") {
        continue
      }
      const embedMatch = EMBED_LINE_RE.exec(line.trim())
      if (embedMatch && !currentPage.imageEmbed) {
        currentPage.imageEmbed = embedMatch[1].trim()
        currentPageLastNonBlankEnd = lineEnd
        expectingEmbed = false
        continue
      }
      expectingEmbed = false
    }

    if (currentBlock) {
      currentBlock.contentLines.push(line)
      if (line.trim() !== "") {
        currentBlock.lastNonBlankEnd = lineEnd
        if (currentPage) {
          currentPageLastNonBlankEnd = lineEnd
        }
      }
    } else if (!currentPage && !inNonPageH2) {
      preambleLines.push(line)
    } else if (currentPage && line.trim() !== "") {
      currentPageLastNonBlankEnd = lineEnd
    }
  }

  flushBlock()
  flushPage()

  const structuralRevision = allocateStructuralRevision()
  const doc: ComicScriptDocument = {
    hasFrontmatter: fm.hasFrontmatter,
    frontmatter: fm.frontmatter,
    rawFrontmatter: fm.rawFrontmatter,
    preamble: trimBlankEdges(preambleLines).join("\n"),
    pages,
    orphanBlocks,
    bodyLines: lines,
    bodyStartLine: fm.bodyStartLine,
    frontmatterError: fm.error,
    structuralRevision,
  }
  if (frontmatterSpan !== undefined) {
    doc.frontmatterSpan = frontmatterSpan
  }
  chunkedLineStoreMap.set(doc, createChunkedLineStore(lines, lines))
  initBodyEditDeltaRoot(doc, structuralRevision)
  return doc
}

function serializeBlock(block: ScriptBlock): string {
  const parts = [`### ${block.id}`]
  if (block.type) parts.push(`\`${block.type}\``)
  if (block.skip) parts.push("#skip")

  const lines: string[] = [parts.join(" ")]
  const srcLines = block.src.split("\n")
  for (const s of srcLines) {
    lines.push(s === "" ? ">" : `> ${s}`)
  }

  if (block.tl.trim() !== "") {
    lines.push("")
    lines.push(block.tl)
  }

  return lines.join("\n")
}

export function serializeFrontmatter(frontmatter: ScriptFrontmatter): string {
  const ordered: Record<string, unknown> = {}
  const preferredOrder = ["chapter", "src", "tgt", "status", "tags"]
  for (const key of preferredOrder) {
    if (frontmatter[key] !== undefined) {
      ordered[key] = frontmatter[key]
    }
  }
  for (const [key, value] of Object.entries(frontmatter)) {
    if (!preferredOrder.includes(key) && value !== undefined) {
      ordered[key] = value
    }
  }
  const yamlText = stringifyYaml(ordered, { lineWidth: 0 }).trimEnd()
  return `---\n${yamlText}\n---`
}

export function serializeComicScript(doc: ComicScriptDocument): string {
  const sections: string[] = []

  if (doc.hasFrontmatter || Object.keys(doc.frontmatter).length > 0) {
    if (doc.frontmatterError) {
      const isUnclosed = doc.frontmatterSpan === undefined
      if (!isUnclosed) {
        sections.push(`---\n${doc.rawFrontmatter}\n---`)
      }
    } else {
      sections.push(serializeFrontmatter(doc.frontmatter))
    }
  }

  if (doc.preamble.trim() !== "") {
    sections.push(doc.preamble.trim())
  }

  for (const block of doc.orphanBlocks) {
    sections.push(serializeBlock(block))
  }

  for (const page of doc.pages) {
    const pageChunks: string[] = [`## ${page.heading}`]
    if (page.imageEmbed) {
      pageChunks[0] += `\n![[${page.imageEmbed}]]`
    }
    for (const block of page.blocks) {
      pageChunks.push(serializeBlock(block))
    }
    sections.push(pageChunks.join("\n\n"))
  }

  return `${sections.join("\n\n")}\n`
}

const VALID_BLOCK_ID_RE = /^[A-Za-z0-9_-]+$/
const ANY_H1_RE = /^#\s+/

function isStructuralLine(line: string): boolean {
  return (
    ANY_H1_RE.test(line) ||
    ANY_H2_RE.test(line) ||
    ANY_H3_RE.test(line) ||
    line.trimEnd() === "---"
  )
}

function hasStructuralHeadingOrFence(text: string): boolean {
  if (text === "") return false
  const lines = text.split("\n")
  for (const line of lines) {
    if (isStructuralLine(line)) {
      return true
    }
  }
  return false
}

const BODY_LINE_CHUNK_SIZE = 64
const BODY_LINE_CHUNK_SPLIT_THRESHOLD = 128
const BODY_LINE_CHUNK_MERGE_THRESHOLD = 32

interface ChunkedLineStore {
  chunks: string[][]
  totalLines: number
  flattened?: string[]
}

interface PageShiftDelta {
  charShift: number
  lineShift: number
  suffixStart: number
  suffixCharShift: number
  suffixLineShift: number
}

const chunkedLineStoreMap = new WeakMap<ComicScriptDocument, ChunkedLineStore>()
const pageShiftDeltaMap = new WeakMap<ScriptPage, PageShiftDelta>()
const outlineCacheMap = new WeakMap<ComicScriptDocument, ScriptOutlineSymbol[]>()

const MAX_BODY_EDIT_DELTA_STEPS = 64

export interface BodyEditLineDelta {
  readonly editLine: number
  readonly lineDelta: number
}

interface InternalBodyEditLineDelta extends BodyEditLineDelta {
  readonly layoutEpoch: number
}

interface BodyEditDeltaState {
  readonly structuralRevision: number
  readonly layoutEpoch: number
  readonly baseEpoch: number
  readonly deltas: readonly InternalBodyEditLineDelta[]
}

const EMPTY_BODY_EDIT_DELTAS: readonly InternalBodyEditLineDelta[] = []
let nextBodyEditLayoutEpoch = 1
const bodyEditDeltaMap = new WeakMap<ComicScriptDocument, BodyEditDeltaState>()

function initBodyEditDeltaRoot(
  doc: ComicScriptDocument,
  structuralRevision: number
): void {
  const rootEpoch = nextBodyEditLayoutEpoch++
  bodyEditDeltaMap.set(doc, {
    structuralRevision,
    layoutEpoch: rootEpoch,
    baseEpoch: rootEpoch,
    deltas: EMPTY_BODY_EDIT_DELTAS,
  })
}

function recordBodyEditDelta(
  prevDoc: ComicScriptDocument,
  nextDoc: ComicScriptDocument,
  editLine: number,
  lineDelta: number,
  structuralRevision: number
): void {
  let prevState = bodyEditDeltaMap.get(prevDoc)
  if (!prevState || prevState.structuralRevision !== structuralRevision) {
    const rootEpoch = nextBodyEditLayoutEpoch++
    prevState = {
      structuralRevision,
      layoutEpoch: rootEpoch,
      baseEpoch: rootEpoch,
      deltas: EMPTY_BODY_EDIT_DELTAS,
    }
    bodyEditDeltaMap.set(prevDoc, prevState)
  }
  if (lineDelta === 0) {
    bodyEditDeltaMap.set(nextDoc, prevState)
    return
  }
  const nextEpoch = nextBodyEditLayoutEpoch++
  const step: InternalBodyEditLineDelta = {
    layoutEpoch: nextEpoch,
    editLine,
    lineDelta,
  }
  let nextBaseEpoch = prevState.baseEpoch
  let nextDeltas: InternalBodyEditLineDelta[]
  if (prevState.deltas.length < MAX_BODY_EDIT_DELTA_STEPS) {
    nextDeltas = [...prevState.deltas, step]
  } else {
    nextBaseEpoch = prevState.deltas[0].layoutEpoch
    nextDeltas = [...prevState.deltas.slice(1), step]
  }
  bodyEditDeltaMap.set(nextDoc, {
    structuralRevision,
    layoutEpoch: nextEpoch,
    baseEpoch: nextBaseEpoch,
    deltas: nextDeltas,
  })
}

function propagateOutlineCache(
  prevDoc: ComicScriptDocument,
  nextDoc: ComicScriptDocument,
  targetBlockLine: number,
  lineDelta: number
): void {
  const prevOutline = outlineCacheMap.get(prevDoc)
  if (prevOutline === undefined) return
  if (
    lineDelta === 0 ||
    prevOutline.length === 0 ||
    prevOutline[prevOutline.length - 1].line <= targetBlockLine
  ) {
    outlineCacheMap.set(nextDoc, prevOutline)
    return
  }
  const nextOutline = new Array<ScriptOutlineSymbol>(prevOutline.length)
  for (let i = 0; i < prevOutline.length; i++) {
    const sym = prevOutline[i]
    if (sym.line > targetBlockLine) {
      const nextLine = sym.line + lineDelta
      nextOutline[i] = {
        ...sym,
        id: `h${sym.level}-${nextLine}`,
        line: nextLine,
      }
    } else {
      nextOutline[i] = sym
    }
  }
  outlineCacheMap.set(nextDoc, nextOutline)
}

/**
 * Returns the chronological sequence of non-zero body-edit line deltas
 * connecting `prevDoc` to `nextDoc` when both share an unchanged
 * `structuralRevision` within the bounded edit journal, or `null` when a full
 * recomputation is required. Never flattens lazy `bodyLines`.
 */
export function collectBodyEditLineDeltas(
  prevDoc: ComicScriptDocument,
  nextDoc: ComicScriptDocument
): readonly BodyEditLineDelta[] | null {
  if (prevDoc === nextDoc) return EMPTY_BODY_EDIT_DELTAS
  if (
    prevDoc.structuralRevision === undefined ||
    nextDoc.structuralRevision === undefined ||
    prevDoc.structuralRevision !== nextDoc.structuralRevision
  ) {
    return null
  }
  const prevState = bodyEditDeltaMap.get(prevDoc)
  const nextState = bodyEditDeltaMap.get(nextDoc)
  if (
    !prevState ||
    !nextState ||
    prevState.structuralRevision !== prevDoc.structuralRevision ||
    nextState.structuralRevision !== nextDoc.structuralRevision
  ) {
    return null
  }
  if (prevState.layoutEpoch === nextState.layoutEpoch) {
    return EMPTY_BODY_EDIT_DELTAS
  }
  if (prevState.layoutEpoch === nextState.baseEpoch) {
    return nextState.deltas
  }
  const deltas = nextState.deltas
  for (let i = 0; i < deltas.length; i++) {
    if (deltas[i].layoutEpoch === prevState.layoutEpoch) {
      return deltas.slice(i + 1)
    }
  }
  return null
}

/**
 * Shifts cached `ValidationIssue[]` line numbers from `prevDoc` to `nextDoc`
 * using the bounded body-edit line-delta journal in O(issues * steps) without
 * scanning blocks or flattening lazy `bodyLines`. Returns `null` whenever
 * `structuralRevision` differs or the delta journal cannot connect the two
 * documents so callers can fall back cleanly to `validateComicScript`.
 */
export function shiftValidationIssuesIncremental(
  prevDoc: ComicScriptDocument,
  nextDoc: ComicScriptDocument,
  prevIssues: readonly ValidationIssue[]
): ValidationIssue[] | null {
  const deltas = collectBodyEditLineDeltas(prevDoc, nextDoc)
  if (deltas === null) return null
  const hasChangedPairIssues = (previous: ScriptBlock[], next: ScriptBlock[]) =>
    previous !== next &&
    next.some((block, index) =>
      block !== previous[index] &&
      getPairIssue(block) !== getPairIssue(previous[index])
    )
  if (
    hasChangedPairIssues(prevDoc.orphanBlocks, nextDoc.orphanBlocks) ||
    nextDoc.pages.some((page, index) =>
      hasChangedPairIssues(prevDoc.pages[index].blocks, page.blocks)
    )
  ) {
    return null
  }
  if (prevIssues.length === 0 || deltas.length === 0) {
    return prevIssues as ValidationIssue[]
  }

  const shiftLine = (line: number): number => {
    let current = line
    for (let i = 0; i < deltas.length; i++) {
      const d = deltas[i]
      if (current > d.editLine) {
        current += d.lineDelta
      }
    }
    return current
  }

  let changed = false
  const shifted = prevIssues.map((issue) => {
    const nextLine = shiftLine(issue.line)
    const nextMessage = issue.message.replace(
      FIRST_DEFINED_AT_LINE_RE,
      (_match, rawLine: string) =>
        `(first defined at line ${shiftLine(Number(rawLine))})`
    )
    if (nextLine === issue.line && nextMessage === issue.message) {
      return issue
    }
    changed = true
    return {
      ...issue,
      line: nextLine,
      message: nextMessage,
    }
  })
  return changed ? shifted : (prevIssues as ValidationIssue[])
}

function createChunkedLineStore(
  lines: string[],
  flattened?: string[]
): ChunkedLineStore {
  const chunks: string[][] = []
  for (let i = 0; i < lines.length; i += BODY_LINE_CHUNK_SIZE) {
    chunks.push(lines.slice(i, i + BODY_LINE_CHUNK_SIZE))
  }
  return {
    chunks,
    totalLines: lines.length,
    flattened,
  }
}

function copyChunksToFlatArray(store: ChunkedLineStore): string[] {
  const flat = new Array<string>(store.totalLines)
  let offset = 0
  for (let c = 0; c < store.chunks.length; c++) {
    const chunk = store.chunks[c]
    for (let i = 0; i < chunk.length; i++) {
      flat[offset++] = chunk[i]
    }
  }
  return flat
}

function flattenChunkedLineStore(store: ChunkedLineStore): string[] {
  if (store.flattened !== undefined) return store.flattened
  const flat = copyChunksToFlatArray(store)
  store.flattened = flat
  return flat
}

function hasBodyLinesStore(doc: ComicScriptDocument): boolean {
  if (chunkedLineStoreMap.has(doc)) return true
  return doc.bodyLines !== undefined
}

function getOrCreateChunkedLineStore(
  doc: ComicScriptDocument
): ChunkedLineStore | null {
  const existing = chunkedLineStoreMap.get(doc)
  if (existing) return existing
  if (doc.bodyLines === undefined) return null
  const created = createChunkedLineStore(doc.bodyLines, doc.bodyLines)
  chunkedLineStoreMap.set(doc, created)
  return created
}

function getChunkedLineAt(
  store: ChunkedLineStore,
  lineIndex: number
): string | undefined {
  if (lineIndex < 0 || lineIndex >= store.totalLines) return undefined
  let remaining = lineIndex
  for (let c = 0; c < store.chunks.length; c++) {
    const chunk = store.chunks[c]
    if (remaining < chunk.length) {
      return chunk[remaining]
    }
    remaining -= chunk.length
  }
  return undefined
}

function forEachDocBodyLine(
  doc: ComicScriptDocument,
  visitor: (line: string, lineIndex: number) => void
): boolean {
  const store = chunkedLineStoreMap.get(doc)
  if (store) {
    let lineIndex = 0
    for (let c = 0; c < store.chunks.length; c++) {
      const chunk = store.chunks[c]
      for (let i = 0; i < chunk.length; i++) {
        visitor(chunk[i], lineIndex++)
      }
    }
    return true
  }
  if (doc.bodyLines !== undefined) {
    const lines = doc.bodyLines
    for (let i = 0; i < lines.length; i++) {
      visitor(lines[i], i)
    }
    return true
  }
  return false
}

function spliceChunkedLineStore(
  store: ChunkedLineStore,
  startLine: number,
  deleteCount: number,
  insertLines: string[]
): ChunkedLineStore {
  if (deleteCount === 0 && insertLines.length === 0) {
    return store
  }

  const nextTotalLines = store.totalLines - deleteCount + insertLines.length
  if (store.chunks.length === 0) {
    return createChunkedLineStore(insertLines)
  }

  let firstChunkIdx = store.chunks.length - 1
  let firstChunkStart = store.totalLines - store.chunks[firstChunkIdx].length
  let startOffset = store.chunks[firstChunkIdx].length

  let running = 0
  for (let c = 0; c < store.chunks.length; c++) {
    const len = store.chunks[c].length
    if (startLine < running + len) {
      firstChunkIdx = c
      firstChunkStart = running
      startOffset = startLine - running
      break
    }
    running += len
  }

  let lastChunkIdx = firstChunkIdx
  let endOffset = startOffset
  if (deleteCount > 0) {
    const endLine = startLine + deleteCount
    let cRunning = firstChunkStart
    for (let c = firstChunkIdx; c < store.chunks.length; c++) {
      const len = store.chunks[c].length
      if (endLine <= cRunning + len) {
        lastChunkIdx = c
        endOffset = endLine - cRunning
        break
      }
      cRunning += len
    }
  }

  // Fast path: edit stays strictly inside a single chunk with bounded size.
  if (firstChunkIdx === lastChunkIdx) {
    const chunk = store.chunks[firstChunkIdx]
    const newLen = chunk.length - deleteCount + insertLines.length
    if (
      newLen > 0 &&
      newLen <= BODY_LINE_CHUNK_SPLIT_THRESHOLD &&
      (newLen >= BODY_LINE_CHUNK_MERGE_THRESHOLD || store.chunks.length === 1)
    ) {
      let nextChunk: string[]
      if (deleteCount === insertLines.length) {
        nextChunk = chunk.slice()
        for (let k = 0; k < insertLines.length; k++) {
          nextChunk[startOffset + k] = insertLines[k]
        }
      } else {
        nextChunk = new Array<string>(newLen)
        let out = 0
        for (let i = 0; i < startOffset; i++) nextChunk[out++] = chunk[i]
        for (let i = 0; i < insertLines.length; i++) {
          nextChunk[out++] = insertLines[i]
        }
        for (let i = endOffset; i < chunk.length; i++) {
          nextChunk[out++] = chunk[i]
        }
      }
      const nextChunks = store.chunks.slice()
      nextChunks[firstChunkIdx] = nextChunk
      return {
        chunks: nextChunks,
        totalLines: nextTotalLines,
      }
    }
  }

  // General path: cross-chunk splice, split oversized chunks (> 128), merge small chunks, or prune empty chunks.
  let leftChunkIdx = firstChunkIdx
  let rightChunkIdx = lastChunkIdx
  const prefixChunk = store.chunks[firstChunkIdx]
  const suffixChunk = store.chunks[lastChunkIdx]
  const mergedLen =
    startOffset + insertLines.length + (suffixChunk.length - endOffset)
  let merged = new Array<string>(mergedLen)
  let out = 0
  for (let i = 0; i < startOffset; i++) merged[out++] = prefixChunk[i]
  for (let i = 0; i < insertLines.length; i++) merged[out++] = insertLines[i]
  for (let i = endOffset; i < suffixChunk.length; i++) {
    merged[out++] = suffixChunk[i]
  }

  if (merged.length > 0 && merged.length < BODY_LINE_CHUNK_MERGE_THRESHOLD) {
    if (
      leftChunkIdx > 0 &&
      store.chunks[leftChunkIdx - 1].length + merged.length <=
        BODY_LINE_CHUNK_SIZE
    ) {
      merged = store.chunks[leftChunkIdx - 1].concat(merged)
      leftChunkIdx -= 1
    } else if (
      rightChunkIdx + 1 < store.chunks.length &&
      merged.length + store.chunks[rightChunkIdx + 1].length <=
        BODY_LINE_CHUNK_SIZE
    ) {
      merged = merged.concat(store.chunks[rightChunkIdx + 1])
      rightChunkIdx += 1
    }
  }

  const replacementChunks: string[][] = []
  if (merged.length > 0) {
    if (merged.length <= BODY_LINE_CHUNK_SPLIT_THRESHOLD) {
      replacementChunks.push(merged)
    } else {
      for (let i = 0; i < merged.length; i += BODY_LINE_CHUNK_SIZE) {
        replacementChunks.push(merged.slice(i, i + BODY_LINE_CHUNK_SIZE))
      }
    }
  }

  const nextChunks = new Array<string[]>(
    leftChunkIdx +
      replacementChunks.length +
      (store.chunks.length - rightChunkIdx - 1)
  )
  let cOut = 0
  for (let c = 0; c < leftChunkIdx; c++) nextChunks[cOut++] = store.chunks[c]
  for (let c = 0; c < replacementChunks.length; c++) {
    nextChunks[cOut++] = replacementChunks[c]
  }
  for (let c = rightChunkIdx + 1; c < store.chunks.length; c++) {
    nextChunks[cOut++] = store.chunks[c]
  }

  return {
    chunks: nextChunks,
    totalLines: nextTotalLines,
  }
}

function createIncrementalDoc(
  base: ComicScriptDocument,
  pages: ScriptPage[],
  orphanBlocks: ScriptBlock[],
  structuralRevision: number,
  nextLineStore: ChunkedLineStore | null
): ComicScriptDocument {
  // Construct explicitly without `{ ...base }` spread so lazy `bodyLines` getters are never triggered.
  const nextDoc: ComicScriptDocument = {
    hasFrontmatter: base.hasFrontmatter,
    frontmatter: base.frontmatter,
    rawFrontmatter: base.rawFrontmatter,
    preamble: base.preamble,
    pages,
    orphanBlocks,
    bodyStartLine: base.bodyStartLine,
    frontmatterError: base.frontmatterError,
    structuralRevision,
  }
  if (base.frontmatterSpan !== undefined) {
    nextDoc.frontmatterSpan = base.frontmatterSpan
  }
  if (nextLineStore !== null) {
    chunkedLineStoreMap.set(nextDoc, nextLineStore)
    Object.defineProperty(nextDoc, "bodyLines", {
      enumerable: true,
      configurable: true,
      get() {
        return flattenChunkedLineStore(nextLineStore)
      },
    })
  }
  return nextDoc
}

function getBlockCharShift(
  delta: PageShiftDelta | undefined,
  blockIndex: number
): number {
  if (!delta) return 0
  return blockIndex >= delta.suffixStart
    ? delta.charShift + delta.suffixCharShift
    : delta.charShift
}

function getBlockLineShift(
  delta: PageShiftDelta | undefined,
  blockIndex: number
): number {
  if (!delta) return 0
  return blockIndex >= delta.suffixStart
    ? delta.lineShift + delta.suffixLineShift
    : delta.lineShift
}

/**
 * Returns the total number of body lines in `doc` in O(1) without flattening
 * chunked `bodyLines`.
 */
export function getBodyLineCount(doc: ComicScriptDocument): number {
  const store = chunkedLineStoreMap.get(doc)
  if (store) return store.totalLines
  return doc.bodyLines?.length ?? 0
}

/**
 * Resolves the exact UTF-16 `TextSpan` of a block in O(1), applying any
 * page-relative shift deltas without materializing downstream `ScriptBlock`s.
 * Pass `pageIndex = -1` to resolve an orphan block.
 */
export function getBlockSpan(
  doc: ComicScriptDocument,
  pageIndex: number,
  blockIndex: number
): TextSpan | undefined {
  if (pageIndex === -1) {
    return doc.orphanBlocks[blockIndex]?.span
  }
  const page = doc.pages[pageIndex]
  const block = page?.blocks[blockIndex]
  if (!block?.span) return undefined
  const charShift = getBlockCharShift(pageShiftDeltaMap.get(page), blockIndex)
  return charShift === 0
    ? block.span
    : { start: block.span.start + charShift, end: block.span.end + charShift }
}

/**
 * Resolves the exact 1-based line number of a block in O(1), applying any
 * page-relative shift deltas without materializing downstream `ScriptBlock`s.
 * Pass `pageIndex = -1` to resolve an orphan block.
 */
export function getBlockLine(
  doc: ComicScriptDocument,
  pageIndex: number,
  blockIndex: number
): number {
  if (pageIndex === -1) {
    return doc.orphanBlocks[blockIndex]?.line ?? 0
  }
  const page = doc.pages[pageIndex]
  const block = page?.blocks[blockIndex]
  if (!block) return 0
  const lineShift = getBlockLineShift(pageShiftDeltaMap.get(page), blockIndex)
  return block.line + lineShift
}

/**
 * Returns a fully materialized `ComicScriptDocument` where every `ScriptBlock`'s
 * `line`/`span` and `doc.bodyLines` have all deferred page-relative shifts and
 * chunked lines applied. Does not mutate `doc`.
 */
export function materializeComicScriptOffsets(
  doc: ComicScriptDocument
): ComicScriptDocument {
  const pages = doc.pages.map((page) => {
    const delta = pageShiftDeltaMap.get(page)
    if (!delta) return page
    const blocks = page.blocks.map((block, blockIndex) => {
      const charShift = getBlockCharShift(delta, blockIndex)
      const lineShift = getBlockLineShift(delta, blockIndex)
      return shiftBlock(block, charShift, lineShift)
    })
    return {
      ...page,
      blocks,
    }
  })

  const store = chunkedLineStoreMap.get(doc)
  const bodyLines = store
    ? store.flattened !== undefined
      ? store.flattened
      : copyChunksToFlatArray(store)
    : doc.bodyLines

  const materialized: ComicScriptDocument = {
    hasFrontmatter: doc.hasFrontmatter,
    frontmatter: doc.frontmatter,
    rawFrontmatter: doc.rawFrontmatter,
    preamble: doc.preamble,
    pages,
    orphanBlocks: doc.orphanBlocks,
    bodyStartLine: doc.bodyStartLine,
    frontmatterError: doc.frontmatterError,
    structuralRevision: doc.structuralRevision,
  }
  if (bodyLines !== undefined) {
    materialized.bodyLines = bodyLines
  }
  if (doc.frontmatterSpan !== undefined) {
    materialized.frontmatterSpan = doc.frontmatterSpan
  }
  return materialized
}

function shiftSpan(span: TextSpan | undefined, delta: number): TextSpan | undefined {
  if (!span) return undefined
  return delta === 0 ? span : { start: span.start + delta, end: span.end + delta }
}

function shiftBlock(
  block: ScriptBlock,
  delta: number,
  lineDelta: number
): ScriptBlock {
  if (delta === 0 && lineDelta === 0) return block
  return {
    ...block,
    line: block.line + lineDelta,
    span: shiftSpan(block.span, delta),
  }
}

function shiftPage(
  page: ScriptPage,
  delta: number,
  lineDelta: number
): ScriptPage {
  if (delta === 0 && lineDelta === 0) return page
  const nextPage: ScriptPage = {
    ...page,
    line: page.line + lineDelta,
    span: shiftSpan(page.span, delta),
  }
  const prev = pageShiftDeltaMap.get(page)
  const nextCharShift = (prev?.charShift ?? 0) + delta
  const nextLineShift = (prev?.lineShift ?? 0) + lineDelta
  const nextSuffixStart = prev?.suffixStart ?? Number.POSITIVE_INFINITY
  const nextSuffixCharShift = prev?.suffixCharShift ?? 0
  const nextSuffixLineShift = prev?.suffixLineShift ?? 0
  if (
    nextCharShift !== 0 ||
    nextLineShift !== 0 ||
    nextSuffixCharShift !== 0 ||
    nextSuffixLineShift !== 0
  ) {
    pageShiftDeltaMap.set(nextPage, {
      charShift: nextCharShift,
      lineShift: nextLineShift,
      suffixStart: nextSuffixStart,
      suffixCharShift: nextSuffixCharShift,
      suffixLineShift: nextSuffixLineShift,
    })
  }
  return nextPage
}

function updatePageWithReplacedBlock(
  page: ScriptPage,
  blockIndex: number,
  nextBlockAbsolute: ScriptBlock,
  delta: number,
  lineDelta: number,
  nextPageSpan: TextSpan | undefined
): ScriptPage {
  const prev = pageShiftDeltaMap.get(page)
  const hasSuffixShift =
    prev !== undefined &&
    (prev.suffixCharShift !== 0 || prev.suffixLineShift !== 0)
  const canUseInPlaceSuffix =
    !hasSuffixShift || prev.suffixStart === blockIndex + 1

  if (canUseInPlaceSuffix) {
    const baseCharShift = prev?.charShift ?? 0
    const baseLineShift = prev?.lineShift ?? 0
    const storedNextBlock =
      baseCharShift === 0 && baseLineShift === 0
        ? nextBlockAbsolute
        : shiftBlock(nextBlockAbsolute, -baseCharShift, -baseLineShift)

    const nextBlocks = page.blocks.slice()
    nextBlocks[blockIndex] = storedNextBlock

    const nextPage: ScriptPage = {
      ...page,
      span: nextPageSpan,
      blocks: nextBlocks,
    }

    const hasTrailingBlocks = blockIndex + 1 < nextBlocks.length
    const nextSuffixCharShift = hasTrailingBlocks
      ? (prev?.suffixCharShift ?? 0) + delta
      : 0
    const nextSuffixLineShift = hasTrailingBlocks
      ? (prev?.suffixLineShift ?? 0) + lineDelta
      : 0
    const nextSuffixStart =
      nextSuffixCharShift !== 0 || nextSuffixLineShift !== 0
        ? blockIndex + 1
        : Number.POSITIVE_INFINITY

    if (
      baseCharShift !== 0 ||
      baseLineShift !== 0 ||
      nextSuffixCharShift !== 0 ||
      nextSuffixLineShift !== 0
    ) {
      pageShiftDeltaMap.set(nextPage, {
        charShift: baseCharShift,
        lineShift: baseLineShift,
        suffixStart: nextSuffixStart,
        suffixCharShift: nextSuffixCharShift,
        suffixLineShift: nextSuffixLineShift,
      })
    }
    return nextPage
  }

  const nextBlocks = new Array<ScriptBlock>(page.blocks.length)
  for (let j = 0; j < page.blocks.length; j++) {
    if (j === blockIndex) {
      nextBlocks[j] = nextBlockAbsolute
    } else if (j < blockIndex) {
      nextBlocks[j] = shiftBlock(
        page.blocks[j],
        getBlockCharShift(prev, j),
        getBlockLineShift(prev, j)
      )
    } else {
      nextBlocks[j] = shiftBlock(
        page.blocks[j],
        getBlockCharShift(prev, j) + delta,
        getBlockLineShift(prev, j) + lineDelta
      )
    }
  }
  return {
    ...page,
    span: nextPageSpan,
    blocks: nextBlocks,
  }
}

function findPageIndexForSpan(
  pages: ScriptPage[],
  start: number,
  oldEnd: number
): number {
  let lo = 0
  let hi = pages.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const span = pages[mid].span
    if (!span) return -1
    if (start < span.start) {
      hi = mid - 1
    } else if (start > span.end) {
      lo = mid + 1
    } else {
      return oldEnd <= span.end ? mid : -1
    }
  }
  return -1
}

function findBlockIndexForSpan(
  blocks: ScriptBlock[],
  start: number,
  oldEnd: number,
  pageDelta?: PageShiftDelta
): number {
  let lo = 0
  let hi = blocks.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const rawSpan = blocks[mid].span
    if (!rawSpan) return -1
    const charShift = getBlockCharShift(pageDelta, mid)
    const spanStart = rawSpan.start + charShift
    const spanEnd = rawSpan.end + charShift
    if (start < spanStart) {
      hi = mid - 1
    } else if (start > spanEnd) {
      lo = mid + 1
    } else {
      return oldEnd <= spanEnd ? mid : -1
    }
  }
  return -1
}

function findPrecedingSpanIndex(
  items: ReadonlyArray<{ span?: TextSpan }>,
  offset: number
): number {
  let lo = 0
  let hi = items.length - 1
  let result = -1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const span = items[mid].span
    if (!span) return -1
    if (span.start <= offset) {
      result = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return result
}

function findPrecedingBlockIndex(
  blocks: readonly ScriptBlock[],
  offset: number,
  pageDelta?: PageShiftDelta
): number {
  let lo = 0
  let hi = blocks.length - 1
  let result = -1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const rawSpan = blocks[mid].span
    if (!rawSpan) return -1
    const spanStart = rawSpan.start + getBlockCharShift(pageDelta, mid)
    if (spanStart <= offset) {
      result = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return result
}

interface ResolvedTrailingGapTarget {
  isOrphan: boolean
  pageIndex: number
  blockIndex: number
  hasNextBoundary: boolean
  nextBoundaryStart: number
}

function findPrecedingBlockForTrailingGap(
  doc: ComicScriptDocument,
  start: number,
  oldEnd: number,
  textLength: number
): ResolvedTrailingGapTarget | null {
  const prevPageIdx = findPrecedingSpanIndex(doc.pages, start)
  const prevOrphanIdx = findPrecedingSpanIndex(doc.orphanBlocks, start)
  if (prevPageIdx === -1 && prevOrphanIdx === -1) {
    return null
  }

  let nextPageStart = textLength
  if (prevPageIdx + 1 < doc.pages.length) {
    const nextPageSpan = doc.pages[prevPageIdx + 1].span
    if (!nextPageSpan) return null
    nextPageStart = nextPageSpan.start
  }

  let nextOrphanStart = textLength
  if (prevOrphanIdx + 1 < doc.orphanBlocks.length) {
    const nextOrphanSpan = doc.orphanBlocks[prevOrphanIdx + 1].span
    if (!nextOrphanSpan) return null
    nextOrphanStart = nextOrphanSpan.start
  }

  const prevPageSpan =
    prevPageIdx !== -1 ? doc.pages[prevPageIdx].span : undefined
  const prevOrphanSpan =
    prevOrphanIdx !== -1 ? doc.orphanBlocks[prevOrphanIdx].span : undefined

  if (prevPageIdx !== -1 && !prevPageSpan) return null
  if (prevOrphanIdx !== -1 && !prevOrphanSpan) return null

  const usePage =
    prevPageSpan !== undefined &&
    (prevOrphanSpan === undefined ||
      prevPageSpan.start > prevOrphanSpan.start)

  if (usePage) {
    const page = doc.pages[prevPageIdx]
    const pageDelta = pageShiftDeltaMap.get(page)
    const prevBlockIdx = findPrecedingBlockIndex(page.blocks, start, pageDelta)
    if (prevBlockIdx === -1) {
      return null
    }
    let nextBlockStart = textLength
    if (prevBlockIdx + 1 < page.blocks.length) {
      const nextBlockSpan = page.blocks[prevBlockIdx + 1].span
      if (!nextBlockSpan) return null
      nextBlockStart =
        nextBlockSpan.start + getBlockCharShift(pageDelta, prevBlockIdx + 1)
    }
    const nextBoundaryStart = Math.min(
      nextBlockStart,
      nextPageStart,
      nextOrphanStart
    )
    const hasNextBoundary = nextBoundaryStart < textLength
    if (hasNextBoundary ? oldEnd >= nextBoundaryStart : oldEnd > textLength) {
      return null
    }
    return {
      isOrphan: false,
      pageIndex: prevPageIdx,
      blockIndex: prevBlockIdx,
      hasNextBoundary,
      nextBoundaryStart,
    }
  }

  const nextBoundaryStart = Math.min(nextPageStart, nextOrphanStart)
  const hasNextBoundary = nextBoundaryStart < textLength
  if (hasNextBoundary ? oldEnd >= nextBoundaryStart : oldEnd > textLength) {
    return null
  }
  return {
    isOrphan: true,
    pageIndex: -1,
    blockIndex: prevOrphanIdx,
    hasNextBoundary,
    nextBoundaryStart,
  }
}

function isBlankGapOnly(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    if (ch !== 10 && ch !== 32 && ch !== 9) {
      return false
    }
  }
  return true
}

/**
 * Computes a minimal single-range patch from `prev` to `next` using a
 * common-prefix / common-suffix scan with UTF-16 surrogate-pair boundary guards
 * matching `apps/server/src/collab.ts`'s `applyMinimalYTextDiff`.
 */
const DIFF_COMPARE_CHUNK = 4096

export function computeSurrogateSafeDiff(
  prev: string,
  next: string
): TextRangePatch | null {
  if (prev === next) return null

  const prevLen = prev.length
  const nextLen = next.length
  const minLen = Math.min(prevLen, nextLen)

  // Comparing chunks first avoids per-char UTF-16 scans on large documents.
  let prefix = 0
  while (
    prefix + DIFF_COMPARE_CHUNK <= minLen &&
    prev.slice(prefix, prefix + DIFF_COMPARE_CHUNK) ===
      next.slice(prefix, prefix + DIFF_COMPARE_CHUNK)
  ) {
    prefix += DIFF_COMPARE_CHUNK
  }
  while (
    prefix < minLen &&
    prev.charCodeAt(prefix) === next.charCodeAt(prefix)
  ) {
    prefix++
  }
  if (
    prefix > 0 &&
    prev.charCodeAt(prefix - 1) >= 0xd800 &&
    prev.charCodeAt(prefix - 1) <= 0xdbff
  ) {
    prefix--
  }

  let suffix = 0
  const maxSuffix = minLen - prefix
  while (
    suffix + DIFF_COMPARE_CHUNK <= maxSuffix &&
    prev.slice(prevLen - suffix - DIFF_COMPARE_CHUNK, prevLen - suffix) ===
      next.slice(nextLen - suffix - DIFF_COMPARE_CHUNK, nextLen - suffix)
  ) {
    suffix += DIFF_COMPARE_CHUNK
  }
  while (
    suffix < maxSuffix &&
    prev.charCodeAt(prevLen - 1 - suffix) ===
      next.charCodeAt(nextLen - 1 - suffix)
  ) {
    suffix++
  }
  if (
    suffix > 0 &&
    prev.charCodeAt(prevLen - suffix) >= 0xdc00 &&
    prev.charCodeAt(prevLen - suffix) <= 0xdfff
  ) {
    suffix--
  }

  const remove = prevLen - prefix - suffix
  const insert = next.slice(prefix, nextLen - suffix)
  if (remove === 0 && insert.length === 0) return null

  return { index: prefix, remove, insert }
}

export interface PatchBlockResult {
  markdown: string
  doc: ComicScriptDocument
  patch: TextRangePatch
}

/**
 * Applies a targeted single-block update directly into `markdown` and shifts
 * downstream block/page spans in O(blocks) arithmetic without re-serializing
 * the full document or re-parsing YAML frontmatter. Returns `null` whenever
 * span verification fails or structural lines are introduced so callers can
 * safely fall back to full `serializeComicScript` + `parseComicScript`.
 */
export function patchComicScriptBlock(
  markdown: string,
  doc: ComicScriptDocument,
  pageIndex: number,
  blockIndex: number,
  updater: (block: ScriptBlock) => ScriptBlock
): PatchBlockResult | null {
  if (pageIndex < 0 || pageIndex >= doc.pages.length) return null
  const page = doc.pages[pageIndex]
  if (blockIndex < 0 || blockIndex >= page.blocks.length) return null

  const targetBlock = page.blocks[blockIndex]
  const pageDelta = pageShiftDeltaMap.get(page)
  const targetCharShift = getBlockCharShift(pageDelta, blockIndex)
  const targetLineShift = getBlockLineShift(pageDelta, blockIndex)
  const rawSpan = targetBlock.span
  const span = rawSpan
    ? targetCharShift === 0
      ? rawSpan
      : {
          start: rawSpan.start + targetCharShift,
          end: rawSpan.end + targetCharShift,
        }
    : undefined
  const targetBlockLine = targetBlock.line + targetLineShift
  if (
    !span ||
    span.start < 0 ||
    span.end < span.start ||
    span.end > markdown.length
  ) {
    return null
  }
  if (span.start > 0 && markdown.charCodeAt(span.start - 1) !== 10) return null
  const endCharOk =
    span.end === markdown.length ||
    markdown.charCodeAt(span.end) === 10 ||
    (markdown.charCodeAt(span.end) === 13 &&
      span.end + 1 < markdown.length &&
      markdown.charCodeAt(span.end + 1) === 10)
  if (!endCharOk) return null

  if (span.end < markdown.length) {
    let scan = span.end
    if (markdown.charCodeAt(scan) === 13) scan++
    if (scan < markdown.length && markdown.charCodeAt(scan) === 10) scan++
    let nextNonBlank: string | null = null
    while (scan < markdown.length) {
      let lineEnd = markdown.indexOf("\n", scan)
      if (lineEnd === -1) lineEnd = markdown.length
      const rawLine =
        lineEnd > scan && markdown.charCodeAt(lineEnd - 1) === 13
          ? markdown.slice(scan, lineEnd - 1)
          : markdown.slice(scan, lineEnd)
      if (rawLine.trim() !== "") {
        nextNonBlank = rawLine
        break
      }
      scan = lineEnd < markdown.length ? lineEnd + 1 : markdown.length
    }
    if (
      nextNonBlank !== null &&
      !ANY_H2_RE.test(nextNonBlank) &&
      !BLOCK_HEADING_RE.test(nextNonBlank)
    ) {
      return null
    }
  }

  const currentRaw = markdown.slice(span.start, span.end)
  const hasCrlf = markdown.includes("\r\n")
  const normalizedRaw = hasCrlf ? currentRaw.replace(/\r\n/g, "\n") : currentRaw
  if (normalizedRaw.includes("\r")) return null

  const oldLines = normalizedRaw.split("\n")
  const headingMatch = BLOCK_HEADING_RE.exec(oldLines[0] ?? "")
  if (!headingMatch) return null
  const rawId = cleanBlockId(headingMatch[1])
  const rawType = headingMatch[2] as "bubble" | "free" | undefined
  const rawSkip = Boolean(headingMatch[3])
  const parsedRaw = parseBlockLines(oldLines.slice(1))
  if (
    rawId !== targetBlock.id ||
    rawType !== targetBlock.type ||
    rawSkip !== targetBlock.skip ||
    parsedRaw.src !== targetBlock.src ||
    parsedRaw.tl !== targetBlock.tl
  ) {
    return null
  }

  const effectiveTargetBlock =
    targetCharShift === 0 && targetLineShift === 0
      ? targetBlock
      : { ...targetBlock, line: targetBlockLine, span }
  const rawNextBlock = updater(effectiveTargetBlock)
  if (!VALID_BLOCK_ID_RE.test(rawNextBlock.id)) return null
  if (rawNextBlock.src.includes("\r") || rawNextBlock.tl.includes("\r")) {
    return null
  }
  if (hasStructuralHeadingOrFence(rawNextBlock.tl)) return null

  const normalizedTl =
    rawNextBlock.tl.trim() === ""
      ? ""
      : trimBlankEdges(rawNextBlock.tl.split("\n")).join("\n")

  const nextBlockCandidate: ScriptBlock = {
    ...rawNextBlock,
    tl: normalizedTl,
  }
  const serializedNextBlock = serializeBlock(nextBlockCandidate)
  const serializedNextRaw = hasCrlf
    ? serializedNextBlock.replace(/\n/g, "\r\n")
    : serializedNextBlock
  const start = span.start
  const end = span.end
  const remove = end - start
  const delta = serializedNextRaw.length - remove

  const newLines = serializedNextBlock.split("\n")
  const lineDelta = newLines.length - oldLines.length

  const prevLineStore = getOrCreateChunkedLineStore(doc)
  let nextLineStore: ChunkedLineStore | null = null
  if (prevLineStore !== null) {
    const bodyStartLine = doc.bodyStartLine ?? 1
    const bodyLineStart = targetBlockLine - bodyStartLine
    if (
      bodyLineStart < 0 ||
      bodyLineStart + oldLines.length > prevLineStore.totalLines ||
      getChunkedLineAt(prevLineStore, bodyLineStart) !== oldLines[0]
    ) {
      return null
    }
    nextLineStore = spliceChunkedLineStore(
      prevLineStore,
      bodyLineStart,
      oldLines.length,
      newLines
    )
  }

  const nextBlock: ScriptBlock = {
    ...nextBlockCandidate,
    line: targetBlockLine,
    span: { start, end: start + serializedNextRaw.length },
  }

  const nextPageSpan = page.span
    ? delta === 0
      ? page.span
      : { start: page.span.start, end: page.span.end + delta }
    : undefined
  const nextPage = updatePageWithReplacedBlock(
    page,
    blockIndex,
    nextBlock,
    delta,
    lineDelta,
    nextPageSpan
  )

  const nextPages = new Array<ScriptPage>(doc.pages.length)
  for (let p = 0; p < doc.pages.length; p++) {
    if (p < pageIndex) nextPages[p] = doc.pages[p]
    else if (p === pageIndex) nextPages[p] = nextPage
    else nextPages[p] = shiftPage(doc.pages[p], delta, lineDelta)
  }

  let nextOrphanBlocks = doc.orphanBlocks
  if ((delta !== 0 || lineDelta !== 0) && doc.orphanBlocks.length > 0) {
    let orphanChanged = false
    const shifted = doc.orphanBlocks.map((block) => {
      if (block.span && block.span.start >= end) {
        orphanChanged = true
        return shiftBlock(block, delta, lineDelta)
      }
      return block
    })
    if (orphanChanged) nextOrphanBlocks = shifted
  }

  const innerDiff = computeSurrogateSafeDiff(currentRaw, serializedNextRaw)
  const patch: TextRangePatch = innerDiff
    ? {
        index: start + innerDiff.index,
        remove: innerDiff.remove,
        insert: innerDiff.insert,
      }
    : {
        index: start,
        remove: 0,
        insert: "",
      }

  const nextMarkdown =
    markdown.slice(0, start) + serializedNextRaw + markdown.slice(end)
  const headingChanged = oldLines[0] !== newLines[0]
  let oldBodyHasStructural = false
  for (let k = 1; k < oldLines.length; k++) {
    if (isStructuralLine(oldLines[k])) {
      oldBodyHasStructural = true
      break
    }
  }
  const isStructuralEdit = headingChanged || oldBodyHasStructural
  const nextRevision = isStructuralEdit
    ? bumpStructuralRevision(doc.structuralRevision)
    : (doc.structuralRevision ?? allocateStructuralRevision())
  const nextDoc = createIncrementalDoc(
    doc,
    nextPages,
    nextOrphanBlocks,
    nextRevision,
    nextLineStore
  )
  if (isStructuralEdit) {
    initBodyEditDeltaRoot(nextDoc, nextRevision)
  } else {
    propagateOutlineCache(doc, nextDoc, targetBlockLine, lineDelta)
    recordBodyEditDelta(doc, nextDoc, targetBlockLine, lineDelta, nextRevision)
  }

  return {
    markdown: nextMarkdown,
    doc: nextDoc,
    patch,
  }
}

/**
 * Incrementally re-parses `nextMarkdown` when `deltaRange` falls strictly
 * inside a single `ScriptBlock`'s body (not touching frontmatter, page or block
 * headings, and introducing no structural delimiters). Falls back cleanly to
 * full `parseComicScript(nextMarkdown)` whenever structural boundaries are
 * touched or verification fails.
 */
export function reparseComicScriptIncremental(
  prevMarkdown: string,
  prevDoc: ComicScriptDocument,
  nextMarkdown: string,
  deltaRange?: TextDeltaRange
): ComicScriptDocument {
  if (prevMarkdown === nextMarkdown) return prevDoc

  const fallbackFullParse = (): ComicScriptDocument => {
    const parsed = parseComicScript(nextMarkdown)
    if (
      prevDoc.structuralRevision !== undefined &&
      (parsed.structuralRevision ?? 0) <= prevDoc.structuralRevision
    ) {
      const nextRevision = bumpStructuralRevision(prevDoc.structuralRevision)
      parsed.structuralRevision = nextRevision
      initBodyEditDeltaRoot(parsed, nextRevision)
    }
    return parsed
  }

  let range = deltaRange
  if (!range) {
    const diff = computeSurrogateSafeDiff(prevMarkdown, nextMarkdown)
    if (!diff) return prevDoc
    range = {
      start: diff.index,
      oldEnd: diff.index + diff.remove,
      newEnd: diff.index + diff.insert.length,
    }
  }

  let { start, oldEnd, newEnd } = range
  const delta = newEnd - oldEnd
  if (
    start < 0 ||
    oldEnd < start ||
    newEnd < start ||
    oldEnd > prevMarkdown.length ||
    newEnd > nextMarkdown.length ||
    nextMarkdown.length - prevMarkdown.length !== delta ||
    prevMarkdown.charCodeAt(0) === 0xfeff ||
    nextMarkdown.charCodeAt(0) === 0xfeff
  ) {
    return fallbackFullParse()
  }

  const resolveExactBlock = (s: number, oe: number) => {
    const pIdx = findPageIndexForSpan(prevDoc.pages, s, oe)
    if (pIdx !== -1) {
      const page = prevDoc.pages[pIdx]
      const bIdx = findBlockIndexForSpan(
        page.blocks,
        s,
        oe,
        pageShiftDeltaMap.get(page)
      )
      if (bIdx !== -1) {
        return { isOrphan: false, pageIndex: pIdx, blockIndex: bIdx }
      }
      return null
    }
    const oIdx = findBlockIndexForSpan(prevDoc.orphanBlocks, s, oe)
    if (oIdx !== -1) {
      return { isOrphan: true, pageIndex: -1, blockIndex: oIdx }
    }
    return null
  }

  let exactMatch = resolveExactBlock(start, oldEnd)
  const exactHitHeadingStart =
    exactMatch !== null &&
    (exactMatch.isOrphan
      ? prevDoc.orphanBlocks[exactMatch.blockIndex].span?.start === start
      : getBlockSpan(prevDoc, exactMatch.pageIndex, exactMatch.blockIndex)
          ?.start === start)

  // When a diff (such as computeSurrogateSafeDiff) slides a trailing blank-line
  // edit onto the exact start of the next heading because both the preceding
  // byte and the trailing byte of the edit are '\n', shift the equivalent
  // window left by 1 byte so it resolves to the preceding block's trailing gap.
  if (
    (exactMatch === null || exactHitHeadingStart) &&
    start > 0 &&
    oldEnd > 0 &&
    newEnd > 0 &&
    prevMarkdown.charCodeAt(start - 1) === nextMarkdown.charCodeAt(start - 1) &&
    prevMarkdown.charCodeAt(oldEnd - 1) === 10 &&
    nextMarkdown.charCodeAt(newEnd - 1) === 10
  ) {
    start -= 1
    oldEnd -= 1
    newEnd -= 1
    exactMatch = resolveExactBlock(start, oldEnd)
  }

  if (prevDoc.frontmatterSpan && start <= prevDoc.frontmatterSpan.end) {
    return fallbackFullParse()
  }

  const removed = prevMarkdown.slice(start, oldEnd)
  const inserted = nextMarkdown.slice(start, newEnd)
  if (
    removed.includes("\r") ||
    inserted.includes("\r") ||
    removed.includes("\n# ") ||
    removed.includes("\n## ") ||
    removed.includes("\n### ") ||
    removed.includes("---") ||
    inserted.includes("\n# ") ||
    inserted.includes("\n## ") ||
    inserted.includes("\n### ") ||
    inserted.includes("---")
  ) {
    return fallbackFullParse()
  }

  let pageIndex = -1
  let blockIndex = -1
  let isOrphan = false
  let hasNextBoundary = false
  let nextBoundaryStart = prevMarkdown.length

  if (exactMatch !== null) {
    isOrphan = exactMatch.isOrphan
    pageIndex = exactMatch.pageIndex
    blockIndex = exactMatch.blockIndex
  } else {
    const gapTarget = findPrecedingBlockForTrailingGap(
      prevDoc,
      start,
      oldEnd,
      prevMarkdown.length
    )
    if (!gapTarget) {
      return fallbackFullParse()
    }
    isOrphan = gapTarget.isOrphan
    pageIndex = gapTarget.pageIndex
    blockIndex = gapTarget.blockIndex
    hasNextBoundary = gapTarget.hasNextBoundary
    nextBoundaryStart = gapTarget.nextBoundaryStart
  }

  const targetBlock = isOrphan
    ? prevDoc.orphanBlocks[blockIndex]
    : prevDoc.pages[pageIndex].blocks[blockIndex]
  const span = isOrphan
    ? targetBlock.span
    : getBlockSpan(prevDoc, pageIndex, blockIndex)
  const targetBlockLine = isOrphan
    ? targetBlock.line
    : getBlockLine(prevDoc, pageIndex, blockIndex)
  if (
    !span ||
    span.start < 0 ||
    span.end < span.start ||
    span.end > prevMarkdown.length
  ) {
    return fallbackFullParse()
  }
  if (span.start > 0 && prevMarkdown.charCodeAt(span.start - 1) !== 10) {
    return fallbackFullParse()
  }
  if (span.end < prevMarkdown.length && prevMarkdown.charCodeAt(span.end) !== 10) {
    return fallbackFullParse()
  }

  const headingLineEnd = prevMarkdown.indexOf("\n", span.start)
  if (headingLineEnd === -1 || headingLineEnd > span.end) {
    return fallbackFullParse()
  }
  // Never incrementally re-parse edits touching the `### ...` heading line.
  if (start <= headingLineEnd) {
    return fallbackFullParse()
  }

  let effectiveOldEnd = span.end
  if (oldEnd > span.end) {
    const oldEndLineBreak = prevMarkdown.indexOf("\n", oldEnd)
    effectiveOldEnd =
      oldEndLineBreak === -1 ? prevMarkdown.length : oldEndLineBreak
    if (hasNextBoundary && effectiveOldEnd >= nextBoundaryStart) {
      return fallbackFullParse()
    }
    if (!isBlankGapOnly(prevMarkdown.slice(span.end, effectiveOldEnd))) {
      return fallbackFullParse()
    }
  }
  if (
    effectiveOldEnd < prevMarkdown.length &&
    prevMarkdown.charCodeAt(effectiveOldEnd) !== 10
  ) {
    return fallbackFullParse()
  }

  const prevBlockSlice = prevMarkdown.slice(span.start, effectiveOldEnd)
  if (prevBlockSlice.includes("\r")) {
    return fallbackFullParse()
  }

  const nextBlockRawEnd = effectiveOldEnd + delta
  if (
    nextBlockRawEnd < headingLineEnd + 1 ||
    nextBlockRawEnd > nextMarkdown.length
  ) {
    return fallbackFullParse()
  }
  if (
    nextBlockRawEnd < nextMarkdown.length &&
    nextMarkdown.charCodeAt(nextBlockRawEnd) !== 10
  ) {
    return fallbackFullParse()
  }

  const prevHeading = prevMarkdown.slice(span.start, headingLineEnd)
  const prevBlockLines = prevBlockSlice.split("\n")
  const nextBlockRawSlice = nextMarkdown.slice(span.start, nextBlockRawEnd)
  const nextBlockLines = nextBlockRawSlice.split("\n")
  if (nextBlockLines[0] !== prevHeading) {
    return fallbackFullParse()
  }

  for (let k = 1; k < prevBlockLines.length; k++) {
    if (isStructuralLine(prevBlockLines[k])) {
      return fallbackFullParse()
    }
  }
  for (let k = 1; k < nextBlockLines.length; k++) {
    if (isStructuralLine(nextBlockLines[k])) {
      return fallbackFullParse()
    }
  }

  const oldBlockLinesCount = prevBlockLines.length
  const lineDelta = nextBlockLines.length - oldBlockLinesCount

  const prevLineStore = getOrCreateChunkedLineStore(prevDoc)
  let nextLineStore: ChunkedLineStore | null = null
  if (prevLineStore !== null) {
    const bodyStartLine = prevDoc.bodyStartLine ?? 1
    const bodyLineStart = targetBlockLine - bodyStartLine
    if (
      bodyLineStart < 0 ||
      bodyLineStart + oldBlockLinesCount > prevLineStore.totalLines ||
      getChunkedLineAt(prevLineStore, bodyLineStart) !== prevHeading
    ) {
      return fallbackFullParse()
    }
    nextLineStore = spliceChunkedLineStore(
      prevLineStore,
      bodyLineStart,
      oldBlockLinesCount,
      nextBlockLines
    )
  }

  const { src, tl } = parseBlockLines(nextBlockLines.slice(1))
  let lastNonBlankIdx = 0
  for (let k = nextBlockLines.length - 1; k >= 1; k--) {
    if (nextBlockLines[k].trim() !== "") {
      lastNonBlankIdx = k
      break
    }
  }
  let actualBlockSpanEnd = span.start
  for (let k = 0; k <= lastNonBlankIdx; k++) {
    actualBlockSpanEnd += nextBlockLines[k].length
    if (k < lastNonBlankIdx) actualBlockSpanEnd += 1
  }

  const nextBlock: ScriptBlock = {
    ...targetBlock,
    src,
    tl,
    line: targetBlockLine,
    span: { start: span.start, end: actualBlockSpanEnd },
  }

  const preservedRevision =
    prevDoc.structuralRevision ?? allocateStructuralRevision()

  if (isOrphan) {
    const nextOrphanBlocks = new Array<ScriptBlock>(prevDoc.orphanBlocks.length)
    for (let j = 0; j < prevDoc.orphanBlocks.length; j++) {
      if (j < blockIndex) nextOrphanBlocks[j] = prevDoc.orphanBlocks[j]
      else if (j === blockIndex) nextOrphanBlocks[j] = nextBlock
      else nextOrphanBlocks[j] = shiftBlock(prevDoc.orphanBlocks[j], delta, lineDelta)
    }
    let nextPages = prevDoc.pages
    if ((delta !== 0 || lineDelta !== 0) && prevDoc.pages.length > 0) {
      let pageChanged = false
      const shifted = prevDoc.pages.map((page) => {
        if (page.span && page.span.start >= effectiveOldEnd) {
          pageChanged = true
          return shiftPage(page, delta, lineDelta)
        }
        return page
      })
      if (pageChanged) nextPages = shifted
    }
    const nextDoc = createIncrementalDoc(
      prevDoc,
      nextPages,
      nextOrphanBlocks,
      preservedRevision,
      nextLineStore
    )
    propagateOutlineCache(prevDoc, nextDoc, targetBlockLine, lineDelta)
    recordBodyEditDelta(
      prevDoc,
      nextDoc,
      targetBlockLine,
      lineDelta,
      preservedRevision
    )
    return nextDoc
  }

  const page = prevDoc.pages[pageIndex]
  const nextPageSpanEnd =
    blockIndex === page.blocks.length - 1
      ? actualBlockSpanEnd
      : page.span
        ? page.span.end + delta
        : actualBlockSpanEnd
  const nextPageSpan = page.span
    ? { start: page.span.start, end: nextPageSpanEnd }
    : undefined
  const nextPage = updatePageWithReplacedBlock(
    page,
    blockIndex,
    nextBlock,
    delta,
    lineDelta,
    nextPageSpan
  )

  const nextPages = new Array<ScriptPage>(prevDoc.pages.length)
  for (let p = 0; p < prevDoc.pages.length; p++) {
    if (p < pageIndex) nextPages[p] = prevDoc.pages[p]
    else if (p === pageIndex) nextPages[p] = nextPage
    else nextPages[p] = shiftPage(prevDoc.pages[p], delta, lineDelta)
  }

  let nextOrphanBlocks = prevDoc.orphanBlocks
  if ((delta !== 0 || lineDelta !== 0) && prevDoc.orphanBlocks.length > 0) {
    let orphanChanged = false
    const shifted = prevDoc.orphanBlocks.map((block) => {
      if (block.span && block.span.start >= effectiveOldEnd) {
        orphanChanged = true
        return shiftBlock(block, delta, lineDelta)
      }
      return block
    })
    if (orphanChanged) nextOrphanBlocks = shifted
  }

  const nextDoc = createIncrementalDoc(
    prevDoc,
    nextPages,
    nextOrphanBlocks,
    preservedRevision,
    nextLineStore
  )
  propagateOutlineCache(prevDoc, nextDoc, targetBlockLine, lineDelta)
  recordBodyEditDelta(
    prevDoc,
    nextDoc,
    targetBlockLine,
    lineDelta,
    preservedRevision
  )
  return nextDoc
}

export function validateComicScript(
  input: string | ComicScriptDocument,
  filePath?: string
): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const doc = typeof input === "string"
    ? parseComicScript(input)
    : hasBodyLinesStore(input)
      ? input
      : parseComicScript(serializeComicScript(input))
  const { frontmatter, frontmatterError, bodyStartLine = 1 } = doc

  if (!doc.hasFrontmatter) {
    issues.push({
      severity: "error",
      line: 1,
      filePath,
      message: "Missing YAML frontmatter block at line 1.",
    })
  } else if (frontmatterError) {
    issues.push({
      severity: "error",
      line: 1,
      filePath,
      message: frontmatterError,
    })
  } else {
    const required: Array<keyof ScriptFrontmatter> = [
      "chapter",
      "src",
      "tgt",
      "status",
    ]
    for (const key of required) {
      const value = frontmatter[key]
      if (typeof value !== "string" || value.trim() === "") {
        issues.push({
          severity: "error",
          line: 1,
          filePath,
          message: `Missing or empty required frontmatter key '${String(key)}'.`,
        })
      }
    }
    if (
      typeof frontmatter.status === "string" &&
      frontmatter.status !== "draft" &&
      frontmatter.status !== "done"
    ) {
      issues.push({
        severity: "error",
        line: 1,
        filePath,
        message: `Invalid frontmatter status '${frontmatter.status}'. Allowed values: 'draft', 'done'.`,
      })
    }
  }

  const seenIds = new Map<string, number>()
  const visitLine = (line: string, i: number) => {
    const lineNum = bodyStartLine + i
    if (!ANY_H3_RE.test(line)) return

    const match = BLOCK_HEADING_RE.exec(line)
    if (!match) {
      issues.push({
        severity: "error",
        line: lineNum,
        filePath,
        message: `Malformed block heading '${line.trim()}'. Expected: ### <id> [\`bubble|free\`] [#skip].`,
      })
      return
    }

    const blockId = cleanBlockId(match[1])
    const prevLine = seenIds.get(blockId)
    if (prevLine !== undefined) {
      issues.push({
        severity: "error",
        line: lineNum,
        blockId,
        filePath,
        message: `Duplicate block ID '${blockId}' (first defined at line ${prevLine}).`,
      })
    } else {
      seenIds.set(blockId, lineNum)
    }
  }

  forEachDocBodyLine(doc, visitLine)

  const checkTranslations = (blocks: ScriptBlock[], pageIndex: number) => {
    blocks.forEach((block, blockIndex) => {
      const code = getPairIssue(block)
      if (!code) return
      issues.push({
        severity: "warning",
        code,
        line: getBlockLine(doc, pageIndex, blockIndex),
        blockId: block.id,
        filePath,
        message: code === "MISSING_SOURCE"
          ? "Translation has no source text. Add SRC text or mark the block #skip."
          : "Source text has no translation. Add TL text or mark the block #skip.",
      })
    })
  }
  checkTranslations(doc.orphanBlocks, -1)
  doc.pages.forEach((page, index) => checkTranslations(page.blocks, index))
  return issues
}

export interface ScriptOutlineSymbol {
  id: string
  label: string
  level: 1 | 2 | 3
  line: number
  blockId?: string
}

export function extractComicScriptOutline(
  input: string | ComicScriptDocument
): ScriptOutlineSymbol[] {
  const isDocInput = typeof input !== "string"
  if (isDocInput) {
    const cached = outlineCacheMap.get(input)
    if (cached !== undefined) return cached
  }
  const doc = isDocInput ? input : parseComicScript(input)
  const symbols: ScriptOutlineSymbol[] = []
  let bodyStartLine = doc.bodyStartLine ?? 1
  const visitLine = (line: string, i: number) => {
    const lineNum = bodyStartLine + i
    const h1 = HEADING_H1_RE.exec(line)
    if (h1) symbols.push({ id: `h1-${lineNum}`, label: h1[1].trim(), level: 1, line: lineNum })
    else {
      const h2 = HEADING_H2_RE.exec(line)
      if (h2) symbols.push({ id: `h2-${lineNum}`, label: h2[1].trim(), level: 2, line: lineNum })
      else {
        const h3 = HEADING_H3_RE.exec(line)
        if (h3) symbols.push({ id: `h3-${lineNum}`, label: `${cleanBlockId(h3[1])} ${h3[2].trim()}`.trim(), level: 3, line: lineNum, blockId: cleanBlockId(h3[1]) })
      }
    }
  }
  if (!forEachDocBodyLine(doc, visitLine)) {
    const fm = parseFrontmatter(serializeComicScript(doc))
    bodyStartLine = fm.bodyStartLine
    const lines = fm.body.split("\n")
    for (let i = 0; i < lines.length; i++) {
      visitLine(lines[i], i)
    }
  }
  if (isDocInput) {
    outlineCacheMap.set(input, symbols)
  }
  return symbols
}

export function sanitizeText(text: string, mode: "src" | "tl"): string {
  let result = normalizeNewlines(text)
  result = result.replace(/%%[\s\S]*?%%/g, "")
  result = result.replace(/!\[\[.*?\]\]/g, "")
  if (mode === "tl") {
    result = result.replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, "$1")
    result = result.replace(/\[\[([^\]]+)\]\]/g, "$1")
  }
  const trimmed = trimBlankEdges(result.split("\n"))
  return trimmed.join("\n")
}

function hasSanitizedContent(text: string, mode: "src" | "tl"): boolean {
  if (text.trim() === "") return false
  const hasComment = text.includes("%%")
  const hasEmbed = text.includes("![[")
  const hasWikilink = mode === "tl" && text.includes("[[")
  if (!hasComment && !hasEmbed && !hasWikilink) {
    return mode === "src" || hasTranslationText(text)
  }
  let result = normalizeNewlines(text)
  if (hasComment) result = result.replace(/%%[\s\S]*?%%/g, "")
  if (result.includes("![[")) result = result.replace(/!\[\[.*?\]\]/g, "")
  if (mode === "tl" && result.includes("[[")) {
    result = result.replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, "$1")
    result = result.replace(/\[\[([^\]]+)\]\]/g, "$1")
  }
  return mode === "src" ? result.trim() !== "" : hasTranslationText(result)
}

function hasTranslationText(text: string): boolean {
  const trimmed = text.trim()
  return trimmed !== "" && !/^(?:\[[A-Za-z0-9!/?_+.~:<*-]+\]\s*)+$/.test(trimmed)
}

function getPairIssue(block: ScriptBlock): ValidationIssue["code"] {
  if (block.skip) return
  const hasSource = hasSanitizedContent(block.src, "src")
  const hasTranslation = hasSanitizedContent(block.tl, "tl")
  if (hasSource && !hasTranslation) return "MISSING_TRANSLATION"
  if (hasTranslation && !hasSource) return "MISSING_SOURCE"
}

interface CachedDatasetBlock {
  id: string
  src: string
  tl: string
  skip: boolean
  valid: boolean
  pair?: DatasetPair
}

interface CachedDatasetPageSummary {
  length: number
  pairCount: number
  skippedCount: number
}

const datasetBlockCache = new WeakMap<ScriptBlock, CachedDatasetBlock>()
const datasetPageSummaryCache = new WeakMap<
  ScriptBlock[],
  CachedDatasetPageSummary
>()

export function extractDatasetPairs(
  input: string | ComicScriptDocument,
  filePath?: string,
  options?: DatasetExtractionOptions
): DatasetExtractionResult {
  const useCache = typeof input !== "string"
  const doc = useCache ? input : parseComicScript(input)
  const issues =
    options?.issues !== undefined
      ? options.issues
      : validateComicScript(doc, filePath)
  const status = doc.frontmatter.status

  if (status !== "done" || issues.some((issue) =>
    issue.code === "MISSING_TRANSLATION" || issue.code === "MISSING_SOURCE"
  )) {
    return {
      eligible: false,
      pairs: [],
      pairCount: 0,
      skippedCount: 0,
      issues,
    }
  }

  const previewLimit =
    options?.previewLimit !== undefined
      ? Math.max(0, Math.floor(options.previewLimit))
      : Number.POSITIVE_INFINITY

  const pairs: DatasetPair[] = []
  let pairCount = 0
  let skippedCount = 0

  const visitBlockList = (blocks: ScriptBlock[]) => {
    if (blocks.length === 0) return

    if (useCache) {
      const cachedPage = datasetPageSummaryCache.get(blocks)
      if (
        cachedPage &&
        cachedPage.length === blocks.length &&
        (pairs.length >= previewLimit || cachedPage.pairCount === 0)
      ) {
        pairCount += cachedPage.pairCount
        skippedCount += cachedPage.skippedCount
        return
      }
    }

    let listPairCount = 0
    let listSkippedCount = 0

    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i]
      if (useCache) {
        const cached = datasetBlockCache.get(block)
        if (
          cached &&
          cached.id === block.id &&
          cached.src === block.src &&
          cached.tl === block.tl &&
          cached.skip === block.skip
        ) {
          if (!cached.valid) {
            skippedCount++
            listSkippedCount++
            continue
          }
          pairCount++
          listPairCount++
          if (pairs.length < previewLimit) {
            let pair = cached.pair
            if (!pair) {
              pair = {
                id: block.id,
                src: sanitizeText(block.src, "src"),
                tl: sanitizeText(block.tl, "tl"),
              }
              cached.pair = pair
            }
            pairs.push({ id: pair.id, src: pair.src, tl: pair.tl })
          }
          continue
        }
      }

      if (block.skip) {
        skippedCount++
        listSkippedCount++
        if (useCache) {
          datasetBlockCache.set(block, {
            id: block.id,
            src: block.src,
            tl: block.tl,
            skip: block.skip,
            valid: false,
          })
        }
        continue
      }

      if (pairs.length < previewLimit) {
        const src = sanitizeText(block.src, "src")
        const tl = sanitizeText(block.tl, "tl")
        if (src === "" || !hasTranslationText(tl)) {
          skippedCount++
          listSkippedCount++
          if (useCache) {
            datasetBlockCache.set(block, {
              id: block.id,
              src: block.src,
              tl: block.tl,
              skip: block.skip,
              valid: false,
            })
          }
          continue
        }
        pairCount++
        listPairCount++
        const pair: DatasetPair = { id: block.id, src, tl }
        if (useCache) {
          datasetBlockCache.set(block, {
            id: block.id,
            src: block.src,
            tl: block.tl,
            skip: block.skip,
            valid: true,
            pair,
          })
          pairs.push({ id: pair.id, src: pair.src, tl: pair.tl })
        } else {
          pairs.push(pair)
        }
        continue
      }

      const valid =
        hasSanitizedContent(block.src, "src") &&
        hasSanitizedContent(block.tl, "tl")
      if (!valid) {
        skippedCount++
        listSkippedCount++
      } else {
        pairCount++
        listPairCount++
      }
      if (useCache) {
        datasetBlockCache.set(block, {
          id: block.id,
          src: block.src,
          tl: block.tl,
          skip: block.skip,
          valid,
        })
      }
    }

    if (useCache) {
      datasetPageSummaryCache.set(blocks, {
        length: blocks.length,
        pairCount: listPairCount,
        skippedCount: listSkippedCount,
      })
    }
  }

  visitBlockList(doc.orphanBlocks)
  for (let i = 0; i < doc.pages.length; i++) {
    visitBlockList(doc.pages[i].blocks)
  }

  return {
    eligible: true,
    pairs,
    pairCount,
    skippedCount,
    issues,
  }
}

interface LegacyPageSection {
  pageIndex: number
  lines: string[]
}

function parseEqualsPageSections(text: string): LegacyPageSection[] | null {
  const lines = normalizeNewlines(text).split("\n")
  const sections = new Map<number, LegacyPageSection>()
  let current: LegacyPageSection | null = null

  for (const rawLine of lines) {
    const marker = /^==\s*(\d+)(?:\s+(.*))?$/.exec(rawLine.trim())
    if (marker) {
      const pageIndex = Number.parseInt(marker[1], 10)
      current = sections.get(pageIndex) ?? { pageIndex, lines: [] }
      sections.set(pageIndex, current)
      if (marker[2]) current.lines.push(marker[2])
      continue
    }
    if (current) {
      const trimmed = rawLine.trim()
      if (trimmed !== "") {
        current.lines.push(trimmed)
      }
    }
  }

  return sections.size > 0 ? [...sections.values()] : null
}

function parseBracedLangSections(
  text: string
): Map<string, string[]> | null {
  const lines = normalizeNewlines(text).split("\n")
  const sections = new Map<string, string[]>()
  let current: string[] | undefined

  for (const rawLine of lines) {
    const langMatch = /^\{([a-zA-Z0-9_-]+)\}\s*$/.exec(rawLine.trim())
    if (langMatch) {
      const lang = langMatch[1].toLowerCase()
      current = sections.get(lang) ?? []
      sections.set(lang, current)
      continue
    }
    if (current) {
      const trimmed = rawLine.trim()
      if (trimmed !== "") {
        current.push(trimmed)
      }
    }
  }

  return sections.size > 0 ? sections : null
}

function formatBlockId(pageNum: number, seq: number): string {
  const p = String(pageNum).padStart(2, "0")
  const s = String(seq).padStart(3, "0")
  return `p${p}_${s}`
}

export type LegacyImportLineRole = "src" | "tl" | null

export interface LegacyImportOptions {
  chapter: string
  srcLang: string
  tgtLang: string
  srcText: string
  tlText?: string
  imageExt?: string
}

export interface LegacyImportResult {
  markdown: string
  lines: string[]
  lineRoles: LegacyImportLineRole[]
  pages: ScriptPage[]
  unusedLanguageTags: string[]
}

function resolveLegacyLanguageSections(
  sections: Map<string, string[]>,
  sourceTag: string,
  targetTag: string
) {
  const tags = [sourceTag, targetTag].map((tag) => tag.trim().toLowerCase())
  const exactMatches = tags.map((tag) => sections.get(tag)?.length ? tag : undefined)
  const matches = tags.map((tag, index) => {
    if (exactMatches[index]) return exactMatches[index]
    const base = tag.split("-")[0]
    const candidates = [...sections].filter(([key, lines]) =>
      lines.length > 0 && key.split("-")[0] === base && !exactMatches.includes(key)
    )
    return candidates.length === 1 ? candidates[0][0] : undefined
  })
  const [source, target] = matches
  return source === target ? [] : matches
}

function serializeBlockWithLineRoles(block: ScriptBlock): {
  lines: string[]
  roles: LegacyImportLineRole[]
} {
  const parts = [`### ${block.id}`]
  if (block.type) parts.push(`\`${block.type}\``)
  if (block.skip) parts.push("#skip")

  const lines: string[] = [parts.join(" ")]
  const roles: LegacyImportLineRole[] = [null]

  const srcLines = block.src.split("\n")
  for (const s of srcLines) {
    lines.push(s === "" ? ">" : `> ${s}`)
    roles.push("src")
  }

  if (block.tl.trim() !== "") {
    lines.push("")
    roles.push(null)
    for (const tlLine of block.tl.split("\n")) {
      lines.push(tlLine)
      roles.push("tl")
    }
  }

  return { lines, roles }
}

function serializeComicScriptWithLineRoles(
  doc: ComicScriptDocument,
  unusedLanguageTags: string[]
): LegacyImportResult {
  const lines: string[] = []
  const lineRoles: LegacyImportLineRole[] = []

  const appendSection = (
    sectionLines: string[],
    sectionRoles: LegacyImportLineRole[]
  ) => {
    if (lines.length > 0) {
      lines.push("")
      lineRoles.push(null)
    }
    for (let i = 0; i < sectionLines.length; i++) {
      lines.push(sectionLines[i])
      lineRoles.push(sectionRoles[i])
    }
  }

  if (doc.hasFrontmatter || Object.keys(doc.frontmatter).length > 0) {
    const fmLines = serializeFrontmatter(doc.frontmatter).split("\n")
    appendSection(
      fmLines,
      new Array<LegacyImportLineRole>(fmLines.length).fill(null)
    )
  }

  if (doc.preamble.trim() !== "") {
    const preambleLines = doc.preamble.trim().split("\n")
    appendSection(
      preambleLines,
      new Array<LegacyImportLineRole>(preambleLines.length).fill(null)
    )
  }

  for (const block of doc.orphanBlocks) {
    const serialized = serializeBlockWithLineRoles(block)
    appendSection(serialized.lines, serialized.roles)
  }

  for (const page of doc.pages) {
    const headerLines = [`## ${page.heading}`]
    const headerRoles: LegacyImportLineRole[] = [null]
    if (page.imageEmbed) {
      headerLines.push(`![[${page.imageEmbed}]]`)
      headerRoles.push(null)
    }
    appendSection(headerLines, headerRoles)

    for (const block of page.blocks) {
      const serialized = serializeBlockWithLineRoles(block)
      appendSection(serialized.lines, serialized.roles)
    }
  }

  if (lines.length === 0) {
    lines.push("")
    lineRoles.push(null)
  }
  lines.push("")
  lineRoles.push(null)

  return {
    markdown: lines.join("\n"),
    lines,
    lineRoles,
    pages: doc.pages,
    unusedLanguageTags,
  }
}

function buildLegacyImportDocument(
  options: LegacyImportOptions
) {
  const fm = parseFrontmatter(options.srcText)
  const srcBody = fm.hasFrontmatter ? fm.body : normalizeNewlines(options.srcText)
  const tlBody = options.tlText ? normalizeNewlines(options.tlText) : ""

  const srcPages = parseEqualsPageSections(srcBody)
  const tlPages = tlBody ? parseEqualsPageSections(tlBody) : null

  const doc: ComicScriptDocument = {
    hasFrontmatter: true,
    frontmatter: {
      chapter: options.chapter || "ch01",
      src: options.srcLang || "ja",
      tgt: options.tgtLang || "vi",
      status: "draft",
      tags: ["comic-tl"],
    },
    rawFrontmatter: "",
    preamble: "",
    pages: [],
    orphanBlocks: [],
  }
  const result = { doc, unusedLanguageTags: [] as string[] }

  if (srcPages) {
    const tlMap = new Map<number, string[]>()
    for (const tp of tlPages ?? []) {
      tlMap.set(tp.pageIndex, tp.lines)
    }

    const sourcePageNumbers = new Set(srcPages.map((page) => page.pageIndex))
    const pages = srcPages.concat(
      [...tlMap.keys()]
        .filter((pageIndex) => !sourcePageNumbers.has(pageIndex))
        .map((pageIndex) => ({ pageIndex, lines: [] }))
    )
    for (const sp of pages) {
      const pLabel = String(sp.pageIndex).padStart(2, "0")
      const tlLines = tlMap.get(sp.pageIndex) ?? []
      const count = Math.max(sp.lines.length, tlLines.length)
      const blocks: ScriptBlock[] = []

      for (let i = 0; i < count; i++) {
        const srcLine = sp.lines[i] ?? ""
        const tlLine = tlLines[i] ?? ""
        blocks.push({
          id: formatBlockId(sp.pageIndex, i + 1),
          type: "bubble",
          skip: false,
          src: srcLine,
          tl: tlLine,
          line: 1,
        })
      }

      doc.pages.push({
        heading: `Page ${pLabel}`,
        pageNumber: sp.pageIndex,
        imageEmbed: options.imageExt
          ? `p${pLabel}.${options.imageExt}`
          : undefined,
        blocks,
        line: 1,
      })
    }

    return result
  }

  const braced = parseBracedLangSections(srcBody)
  if (braced) {
    const [source, target] = resolveLegacyLanguageSections(
      braced,
      options.srcLang || "ja",
      options.tgtLang || "vi"
    )
    const srcLines = source ? braced.get(source) ?? [] : []
    const tlLines = target ? braced.get(target) ?? [] : []
    result.unusedLanguageTags = [...braced]
      .filter(([tag, lines]) => lines.length > 0 && tag !== source && tag !== target)
      .map(([tag]) => tag)
    const count = Math.max(srcLines.length, tlLines.length)
    const blocks: ScriptBlock[] = []
    for (let i = 0; i < count; i++) {
      blocks.push({
        id: formatBlockId(1, i + 1),
        type: "bubble",
        skip: false,
        src: srcLines[i] ?? "",
        tl: tlLines[i] ?? "",
        line: 1,
      })
    }
    doc.pages.push({
      heading: "Page 01",
      pageNumber: 1,
      blocks,
      line: 1,
    })
    return result
  }

  const rawLines = srcBody
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
  const rawTlLines = tlBody
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)

  const count = Math.max(rawLines.length, rawTlLines.length)
  const blocks: ScriptBlock[] = []
  for (let i = 0; i < count; i++) {
    blocks.push({
      id: formatBlockId(1, i + 1),
      type: "bubble",
      skip: false,
      src: rawLines[i] ?? "",
      tl: rawTlLines[i] ?? "",
      line: 1,
    })
  }
  doc.pages.push({
    heading: "Page 01",
    pageNumber: 1,
    blocks,
    line: 1,
  })
  return result
}

export function importLegacyScriptWithMetadata(
  options: LegacyImportOptions
): LegacyImportResult {
  const { doc, unusedLanguageTags } = buildLegacyImportDocument(options)
  return serializeComicScriptWithLineRoles(doc, unusedLanguageTags)
}

export function importLegacyScript(options: LegacyImportOptions): string {
  return serializeComicScript(buildLegacyImportDocument(options).doc)
}
