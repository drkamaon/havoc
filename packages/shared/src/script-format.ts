import { parse as parseYaml, stringify as stringifyYaml } from "yaml"

export interface ScriptFrontmatter {
  chapter?: string
  src?: string
  tgt?: string
  status?: string
  tags?: string[]
  [key: string]: unknown
}

export interface ScriptBlock {
  id: string
  type?: "bubble" | "free"
  skip: boolean
  src: string
  tl: string
  line: number
}

export interface ScriptPage {
  heading: string
  pageNumber: number | null
  imageEmbed?: string
  blocks: ScriptBlock[]
  line: number
}

export interface ComicScriptDocument {
  hasFrontmatter: boolean
  frontmatter: ScriptFrontmatter
  rawFrontmatter: string
  preamble: string
  pages: ScriptPage[]
  orphanBlocks: ScriptBlock[]
  /** Source metadata retained so parsed-document helpers match string helpers. */
  bodyLines?: string[]
  bodyStartLine?: number
  frontmatterError?: string
}

export interface ValidationIssue {
  severity: "error" | "warning"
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

export interface DatasetExtractionResult {
  eligible: boolean
  pairs: DatasetPair[]
  skippedCount: number
  issues: ValidationIssue[]
}

const PAGE_HEADING_RE = /^##\s+Page\s+(\d+).*$/
const ANY_H2_RE = /^##(?!#)\s+(.*)$/
const BLOCK_HEADING_RE =
  /^###\s+([A-Za-z0-9_-]+)(?:\s+`(bubble|free)`)?(?:\s+(#skip))?\s*$/
const ANY_H3_RE = /^###\s*(.*)$/
const EMBED_LINE_RE = /^!\[\[([^\]]+)\]\]\s*$/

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

export function parseFrontmatter(markdown: string): ParsedFrontmatter {
  const normalized = normalizeNewlines(markdown)
  const lines = normalized.split("\n")
  if (lines[0]?.trimEnd() !== "---") {
    return {
      hasFrontmatter: false,
      frontmatter: {},
      rawFrontmatter: "",
      body: normalized,
      bodyStartLine: 1,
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
    return {
      hasFrontmatter: true,
      frontmatter: {},
      rawFrontmatter: lines.slice(1).join("\n"),
      body: normalized,
      bodyStartLine: 1,
      error: "Unterminated YAML frontmatter block (missing closing '---').",
    }
  }

  const rawFrontmatter = lines.slice(1, endIdx).join("\n")
  const body = lines.slice(endIdx + 1).join("\n")
  const bodyStartLine = endIdx + 2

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

export function isComicScript(input: string | ComicScriptDocument): boolean {
  if (typeof input !== "string") {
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
  const fm = parseFrontmatter(input)
  if (
    fm.hasFrontmatter &&
    ("chapter" in fm.frontmatter ||
      ("src" in fm.frontmatter && "tgt" in fm.frontmatter))
  ) {
    return true
  }
  const lines = fm.body.split("\n")
  let hasPage = false
  let hasBlock = false
  for (const line of lines) {
    if (PAGE_HEADING_RE.test(line)) hasPage = true
    if (BLOCK_HEADING_RE.test(line)) hasBlock = true
    if (hasPage && hasBlock) return true
  }
  return hasBlock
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
  const fm = parseFrontmatter(markdown)
  const lines = fm.body.split("\n")

  const pages: ScriptPage[] = []
  const orphanBlocks: ScriptBlock[] = []
  const preambleLines: string[] = []

  let currentPage: ScriptPage | null = null
  let currentBlock: {
    id: string
    type?: "bubble" | "free"
    skip: boolean
    line: number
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
    }
    if (currentPage) {
      currentPage.blocks.push(block)
    } else {
      orphanBlocks.push(block)
    }
    currentBlock = null
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const lineNum = fm.bodyStartLine + i

    const pageMatch = PAGE_HEADING_RE.exec(line)
    if (pageMatch) {
      flushBlock()
      inNonPageH2 = false
      currentPage = {
        heading: line.replace(/^##\s+/, "").trim(),
        pageNumber: Number.parseInt(pageMatch[1], 10),
        blocks: [],
        line: lineNum,
      }
      pages.push(currentPage)
      expectingEmbed = true
      continue
    }

    if (ANY_H2_RE.test(line)) {
      flushBlock()
      currentPage = null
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
        id: blockMatch[1],
        type: blockMatch[2] as "bubble" | "free" | undefined,
        skip: Boolean(blockMatch[3]),
        line: lineNum,
        contentLines: [],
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
        expectingEmbed = false
        continue
      }
      expectingEmbed = false
    }

    if (currentBlock) {
      currentBlock.contentLines.push(line)
    } else if (!currentPage && !inNonPageH2) {
      preambleLines.push(line)
    }
  }

  flushBlock()

  return {
    hasFrontmatter: fm.hasFrontmatter,
    frontmatter: fm.frontmatter,
    rawFrontmatter: fm.rawFrontmatter,
    preamble: trimBlankEdges(preambleLines).join("\n"),
    pages,
    orphanBlocks,
    bodyLines: lines,
    bodyStartLine: fm.bodyStartLine,
    frontmatterError: fm.error,
  }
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
    sections.push(serializeFrontmatter(doc.frontmatter))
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

export function validateComicScript(
  input: string | ComicScriptDocument,
  filePath?: string
): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const fm =
    typeof input === "string"
      ? parseFrontmatter(input)
      : input.bodyLines !== undefined
        ? {
            hasFrontmatter: input.hasFrontmatter,
            frontmatter: input.frontmatter,
            error: input.frontmatterError,
            body: "",
            bodyStartLine: input.bodyStartLine ?? 1,
          }
        : parseFrontmatter(serializeComicScript(input))

  if (!fm.hasFrontmatter) {
    issues.push({
      severity: "error",
      line: 1,
      filePath,
      message: "Missing YAML frontmatter block at line 1.",
    })
  } else if (fm.error) {
    issues.push({
      severity: "error",
      line: 1,
      filePath,
      message: fm.error,
    })
  } else {
    const required: Array<keyof ScriptFrontmatter> = [
      "chapter",
      "src",
      "tgt",
      "status",
    ]
    for (const key of required) {
      const value = fm.frontmatter[key]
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
      typeof fm.frontmatter.status === "string" &&
      fm.frontmatter.status !== "draft" &&
      fm.frontmatter.status !== "done"
    ) {
      issues.push({
        severity: "error",
        line: 1,
        filePath,
        message: `Invalid frontmatter status '${fm.frontmatter.status}'. Allowed values: 'draft', 'done'.`,
      })
    }
  }

  const lines = typeof input === "string" ? fm.body.split("\n") : input.bodyLines ?? fm.body.split("\n")
  const seenIds = new Map<string, number>()

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const lineNum = fm.bodyStartLine + i
    if (!ANY_H3_RE.test(line)) continue

    const match = BLOCK_HEADING_RE.exec(line)
    if (!match) {
      issues.push({
        severity: "error",
        line: lineNum,
        filePath,
        message: `Malformed block heading '${line.trim()}'. Expected: ### <id> [\`bubble|free\`] [#skip].`,
      })
      continue
    }

    const blockId = match[1]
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
  const doc = typeof input === "string" ? parseComicScript(input) : input
  const symbols: ScriptOutlineSymbol[] = []
  let lines = doc.bodyLines
  let bodyStartLine = doc.bodyStartLine ?? 1
  if (lines === undefined) {
    const fm = parseFrontmatter(serializeComicScript(doc))
    lines = fm.body.split("\n")
    bodyStartLine = fm.bodyStartLine
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const lineNum = bodyStartLine + i
    const h1 = /^#\s+(.+)$/.exec(line)
    if (h1) symbols.push({ id: `h1-${lineNum}`, label: h1[1].trim(), level: 1, line: lineNum })
    else {
      const h2 = /^##\s+(.+)$/.exec(line)
      if (h2) symbols.push({ id: `h2-${lineNum}`, label: h2[1].trim(), level: 2, line: lineNum })
      else {
        const h3 = /^###\s+([A-Za-z0-9_-]+)(.*)$/.exec(line)
        if (h3) symbols.push({ id: `h3-${lineNum}`, label: `${h3[1]} ${h3[2].trim()}`.trim(), level: 3, line: lineNum, blockId: h3[1] })
      }
    }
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

export function extractDatasetPairs(
  input: string | ComicScriptDocument,
  filePath?: string
): DatasetExtractionResult {
  const doc = typeof input === "string" ? parseComicScript(input) : input
  const issues = validateComicScript(doc, filePath)
  const status = doc.frontmatter.status

  if (status !== "done") {
    return {
      eligible: false,
      pairs: [],
      skippedCount: 0,
      issues,
    }
  }

  const allBlocks = [
    ...doc.orphanBlocks,
    ...doc.pages.flatMap((page) => page.blocks),
  ]

  const pairs: DatasetPair[] = []
  let skippedCount = 0

  for (const block of allBlocks) {
    if (block.skip) {
      skippedCount++
      continue
    }
    const src = sanitizeText(block.src, "src")
    const tl = sanitizeText(block.tl, "tl")
    if (src === "" || tl === "") {
      skippedCount++
      continue
    }
    pairs.push({ id: block.id, src, tl })
  }

  return {
    eligible: true,
    pairs,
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
  const sections: LegacyPageSection[] = []
  let current: LegacyPageSection | null = null

  for (const rawLine of lines) {
    const marker = /^==\s*(\d+)\s*$/.exec(rawLine.trim())
    if (marker) {
      current = { pageIndex: Number.parseInt(marker[1], 10), lines: [] }
      sections.push(current)
      continue
    }
    if (current) {
      const trimmed = rawLine.trim()
      if (trimmed !== "") {
        current.lines.push(trimmed)
      }
    }
  }

  return sections.length > 0 ? sections : null
}

function parseBracedLangSections(
  text: string
): Record<string, string[]> | null {
  const lines = normalizeNewlines(text).split("\n")
  const sections: Record<string, string[]> = {}
  let currentLang: string | null = null

  for (const rawLine of lines) {
    const langMatch = /^\{([a-zA-Z0-9_-]+)\}\s*$/.exec(rawLine.trim())
    if (langMatch) {
      currentLang = langMatch[1].toLowerCase()
      sections[currentLang] ??= []
      continue
    }
    if (currentLang) {
      const trimmed = rawLine.trim()
      if (trimmed !== "") {
        sections[currentLang].push(trimmed)
      }
    }
  }

  return Object.keys(sections).length > 0 ? sections : null
}

function formatBlockId(pageNum: number, seq: number): string {
  const p = String(pageNum).padStart(2, "0")
  const s = String(seq).padStart(3, "0")
  return `p${p}_${s}`
}

export interface LegacyImportOptions {
  chapter: string
  srcLang: string
  tgtLang: string
  srcText: string
  tlText?: string
  imageExt?: string
}

export function importLegacyScript(options: LegacyImportOptions): string {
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

  if (srcPages) {
    const tlMap = new Map<number, string[]>()
    for (const tp of tlPages ?? []) {
      tlMap.set(tp.pageIndex, tp.lines)
    }

    for (const sp of srcPages) {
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

    return serializeComicScript(doc)
  }

  const braced = parseBracedLangSections(srcBody)
  if (braced) {
    const langs = Object.keys(braced)
    const srcLines =
      braced[options.srcLang.toLowerCase()] ?? braced[langs[0]] ?? []
    const tlLines =
      braced[options.tgtLang.toLowerCase()] ??
      (langs[1] ? braced[langs[1]] : [])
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
    return serializeComicScript(doc)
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
  return serializeComicScript(doc)
}
