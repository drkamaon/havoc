import {
  parseComicScript,
  type ComicScriptDocument,
  type ScriptBlock,
} from "./script-format.js"

export const MAX_TYPER_PROFILE_NAME_BYTES = 256
export const MAX_TYPER_PROFILE_ID_BYTES = 128

function buildTyperProfileId(raw: string, fallback = "typer-profile"): string {
  const slug = raw.toLowerCase().replace(/[^a-z0-9]+/g, "-")
  if (!slug) return fallback
  if (slug.length <= MAX_TYPER_PROFILE_ID_BYTES) return slug
  const capped = slug.slice(0, MAX_TYPER_PROFILE_ID_BYTES).replace(/-+$/g, "")
  return capped || fallback
}

export interface TyperFolder {
  id: string
  name: string
  parentId: string | null
  order?: number
}

export interface TyperStyleSummary {
  id: string
  name: string
  folder: string | null
  prefixes: string[]
  prefixColor: string
  fontName: string
  fontPostScriptName: string
  fontSize: number
  alignment: "left" | "center" | "right"
  syntheticBold: boolean
  syntheticItalic: boolean
  color: string
  stroke?: {
    enabled: boolean
    size: number
    color: string
  }
}

export interface TyperProfile {
  id: string
  name: string
  version: string
  folders: TyperFolder[]
  styles: TyperStyleSummary[]
  ignoreLinePrefixes: string[]
  ignoreTags: string[]
}

export interface PrefixMatchResult {
  style: TyperStyleSummary
  prefix: string
  body: string
}

interface RawColor {
  red?: number
  green?: number
  blue?: number
  r?: number
  g?: number
  b?: number
}

function rgbToHex(c?: RawColor): string {
  if (!c) return "#111111"
  const r = Math.round(c.red ?? c.r ?? 0)
  const g = Math.round(c.green ?? c.g ?? 0)
  const b = Math.round(c.blue ?? c.b ?? 0)
  const hex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, "0")
  return `#${hex(r)}${hex(g)}${hex(b)}`
}

function normalizeAlignment(value: unknown): "left" | "center" | "right" {
  if (typeof value !== "string") return "center"
  const lower = value.toLowerCase()
  if (lower.includes("left")) return "left"
  if (lower.includes("right")) return "right"
  return "center"
}

function extractStyleSummary(rawStyle: Record<string, unknown>, fallbackFolder: string | null): TyperStyleSummary {
  const textProps = (rawStyle.textProps ?? {}) as Record<string, unknown>
  const layerText = (textProps.layerText ?? {}) as Record<string, unknown>
  const textStyleRanges = Array.isArray(layerText.textStyleRange) ? layerText.textStyleRange : []
  const firstTextStyle = ((textStyleRanges[0] as Record<string, unknown> | undefined)?.textStyle ??
    {}) as Record<string, unknown>

  const paraRanges = Array.isArray(layerText.paragraphStyleRange) ? layerText.paragraphStyleRange : []
  const firstParaStyle = ((paraRanges[0] as Record<string, unknown> | undefined)?.paragraphStyle ??
    {}) as Record<string, unknown>

  const rawStroke = rawStyle.stroke as Record<string, unknown> | undefined
  const prefixes = Array.isArray(rawStyle.prefixes)
    ? rawStyle.prefixes.filter((p): p is string => typeof p === "string" && p.length > 0)
    : []

  return {
    id: typeof rawStyle.id === "string" ? rawStyle.id : `style_${Math.random().toString(36).slice(2, 8)}`,
    name: typeof rawStyle.name === "string" ? rawStyle.name : "Unnamed Style",
    folder: typeof rawStyle.folder === "string" ? rawStyle.folder : fallbackFolder,
    prefixes,
    prefixColor: typeof rawStyle.prefixColor === "string" ? rawStyle.prefixColor : "#E5E7EB",
    fontName:
      typeof firstTextStyle.fontName === "string"
        ? firstTextStyle.fontName
        : typeof firstTextStyle.fontPostScriptName === "string"
          ? firstTextStyle.fontPostScriptName
          : "System Sans",
    fontPostScriptName:
      typeof firstTextStyle.fontPostScriptName === "string"
        ? firstTextStyle.fontPostScriptName
        : "SystemSans",
    fontSize: typeof firstTextStyle.size === "number" ? firstTextStyle.size : 20,
    alignment: normalizeAlignment(firstParaStyle.alignment),
    syntheticBold: Boolean(firstTextStyle.syntheticBold),
    syntheticItalic: Boolean(firstTextStyle.syntheticItalic),
    color: rgbToHex(firstTextStyle.color as RawColor | undefined),
    stroke: rawStroke
      ? {
          enabled: Boolean(rawStroke.enabled),
          size: typeof rawStroke.size === "number" ? rawStroke.size : 0,
          color: rgbToHex(rawStroke.color as RawColor | undefined),
        }
      : undefined,
  }
}

export function parseTyperExport(
  jsonTextOrObj: string | unknown,
  fallbackName = "Imported TypeR Profile"
): TyperProfile {
  const data = (
    typeof jsonTextOrObj === "string" ? JSON.parse(jsonTextOrObj) : jsonTextOrObj
  ) as Record<string, unknown>

  if (!data || typeof data !== "object") {
    throw new Error("Invalid TypeR export payload.")
  }

  // Single-folder export shape: { name, exportedStyles: [...] }
  if (Array.isArray(data.exportedStyles)) {
    const folderId = "folder_root"
    const folderName = typeof data.name === "string" ? data.name : fallbackName
    const folders: TyperFolder[] = [{ id: folderId, name: folderName, parentId: null, order: 0 }]
    const styles = data.exportedStyles
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
      .map((s) => extractStyleSummary(s, folderId))
    return {
      id: buildTyperProfileId(folderName),
      name: folderName,
      version: typeof data.version === "string" ? data.version : "folder-export",
      folders,
      styles,
      ignoreLinePrefixes: ["##"],
      ignoreTags: [],
    }
  }

  const folders: TyperFolder[] = Array.isArray(data.folders)
    ? data.folders
        .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === "object"))
        .map((f, idx) => ({
          id: typeof f.id === "string" ? f.id : `folder_${idx}`,
          name: typeof f.name === "string" ? f.name : `Folder ${idx + 1}`,
          parentId: typeof f.parentId === "string" ? f.parentId : null,
          order: typeof f.order === "number" ? f.order : idx,
        }))
    : []

  const styles: TyperStyleSummary[] = Array.isArray(data.styles)
    ? data.styles
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
        .map((s) => extractStyleSummary(s, null))
    : []

  const name =
    typeof data.profileName === "string" && data.profileName.trim()
      ? data.profileName.trim()
      : fallbackName

  return {
    id: buildTyperProfileId(name),
    name,
    version: typeof data.version === "string" ? data.version : "legacy",
    folders,
    styles,
    ignoreLinePrefixes: Array.isArray(data.ignoreLinePrefixes)
      ? data.ignoreLinePrefixes.filter((p): p is string => typeof p === "string")
      : ["##"],
    ignoreTags: Array.isArray(data.ignoreTags)
      ? data.ignoreTags.filter((t): t is string => typeof t === "string")
      : [],
  }
}

export function createPrefixMatcher(profile: TyperProfile | null | undefined): (
  line: string,
  folderId?: string | null
) => PrefixMatchResult | null {
  const entries = new Map<string, Array<{ style: TyperStyleSummary; prefix: string }>>()
  for (const style of profile?.styles ?? []) {
    for (const prefix of style.prefixes) {
      if (!prefix) continue
      const key = prefix[0]
      const bucket = entries.get(key) ?? []
      bucket.push({ style, prefix })
      entries.set(key, bucket)
    }
  }
  for (const bucket of entries.values()) bucket.sort((a, b) => b.prefix.length - a.prefix.length)
  const ignored = profile?.ignoreLinePrefixes ?? []

  return (line, folderId) => {
    if (!profile || !line) return null
    const trimmed = line.trimStart()
    if (!trimmed || ignored.some((prefix) => prefix && trimmed.startsWith(prefix))) return null
    for (const entry of entries.get(trimmed[0]) ?? []) {
      if ((!folderId || entry.style.folder === folderId) && trimmed.startsWith(entry.prefix)) {
        return {
          ...entry,
          body: trimmed.slice(entry.prefix.length).replace(/^\s+/, ""),
        }
      }
    }
    return null
  }
}

export function matchLinePrefix(
  line: string,
  profile: TyperProfile | null | undefined,
  folderId?: string | null
): PrefixMatchResult | null {
  if (!profile || !line) return null
  const trimmed = line.trimStart()
  if (!trimmed) return null

  for (const ignored of profile.ignoreLinePrefixes) {
    if (ignored && trimmed.startsWith(ignored)) {
      return null
    }
  }

  let best: PrefixMatchResult | null = null
  for (const style of profile.styles) {
    if (folderId && style.folder !== folderId) continue
    for (const prefix of style.prefixes) {
      if (!prefix) continue
      if (trimmed.startsWith(prefix)) {
        if (!best || prefix.length > best.prefix.length) {
          best = {
            style,
            prefix,
            body: trimmed.slice(prefix.length).replace(/^\s+/, ""),
          }
        }
      }
    }
  }

  return best
}

export function applyStylePrefix(
  line: string,
  newPrefix: string,
  profile?: TyperProfile | null
): string {
  const match = profile ? matchLinePrefix(line, profile) : null
  const cleanBody = match ? match.body : line.trimStart()
  if (!newPrefix) return cleanBody
  const needsSpace = /[:\w]$/.test(newPrefix)
  return `${newPrefix}${needsSpace && cleanBody ? " " : ""}${cleanBody}`
}

interface CachedTyperBlock {
  tl: string
  skip: boolean
  cleaned: string
}

interface CachedTyperPage {
  pageTitle: string
  chunk: string
}

const typerBlockCleanCache = new WeakMap<ScriptBlock, CachedTyperBlock>()
const typerPageChunkCache = new WeakMap<ScriptBlock[], CachedTyperPage>()

function cleanTyperBlockText(tl: string): string {
  return tl
    .replace(/%%([\s\S]*?)%%/g, (_m, inner: string) =>
      inner
        .split("\n")
        .map((l) => `## ${l.trim()}`)
        .join("\n")
    )
    .replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, "$1")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .trim()
}

function getCleanedTyperBlock(block: ScriptBlock, useCache: boolean): string {
  if (useCache) {
    const cached = typerBlockCleanCache.get(block)
    if (cached && cached.tl === block.tl && cached.skip === block.skip) {
      return cached.cleaned
    }
  }
  const cleaned = block.skip ? "" : cleanTyperBlockText(block.tl)
  if (useCache) {
    typerBlockCleanCache.set(block, {
      tl: block.tl,
      skip: block.skip,
      cleaned,
    })
  }
  return cleaned
}

function getTyperPageChunk(
  pageTitle: string,
  blocks: ScriptBlock[],
  useCache: boolean
): string {
  if (useCache) {
    const cached = typerPageChunkCache.get(blocks)
    if (cached && cached.pageTitle === pageTitle) {
      return cached.chunk
    }
  }
  const pageChunks: string[] = [pageTitle]
  for (let i = 0; i < blocks.length; i++) {
    const cleaned = getCleanedTyperBlock(blocks[i], useCache)
    if (cleaned) pageChunks.push(cleaned)
  }
  pageChunks.push("")
  const chunk = pageChunks.join("\n")
  if (useCache) {
    typerPageChunkCache.set(blocks, { pageTitle, chunk })
  }
  return chunk
}

export function exportToTyperScript(input: ComicScriptDocument | string): string {
  const useCache = typeof input !== "string"
  const doc = useCache ? input : parseComicScript(input)

  const chunks: string[] = []
  for (let i = 0; i < doc.orphanBlocks.length; i++) {
    const cleaned = getCleanedTyperBlock(doc.orphanBlocks[i], useCache)
    if (cleaned) chunks.push(cleaned)
  }

  for (let i = 0; i < doc.pages.length; i++) {
    const page = doc.pages[i]
    const pageTitle =
      page.pageNumber !== null ? `Page ${page.pageNumber}` : page.heading
    chunks.push(getTyperPageChunk(pageTitle, page.blocks, useCache))
  }

  return `${chunks.join("\n").trimEnd()}\n`
}
