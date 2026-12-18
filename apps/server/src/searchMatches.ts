export interface SearchLineMatch {
  line: number
  text: string
}

export interface SearchMatchRow {
  path: string
  matches: SearchLineMatch[]
}

export type VaultSearchMatch = SearchLineMatch
export type VaultSearchResult = SearchMatchRow

export const DEFAULT_SEARCH_MAX_MATCHES = 200

const MATCH_ROW_BASE_OVERHEAD_BYTES = 24
const MATCH_ENTRY_OVERHEAD_BYTES = 24

export function estimateSearchMatchRowBytes(row: SearchMatchRow): number {
  let bytes =
    Buffer.byteLength(row.path, "utf8") + MATCH_ROW_BASE_OVERHEAD_BYTES
  for (const match of row.matches) {
    bytes +=
      Buffer.byteLength(match.text, "utf8") + MATCH_ENTRY_OVERHEAD_BYTES
  }
  return bytes
}

export function extractMatchesFromContent(
  content: string,
  needle: string,
  caseSensitive: boolean,
  limit: number
): SearchLineMatch[] {
  if (limit <= 0 || !content || !needle) return []
  const needleCmp = caseSensitive ? needle : needle.toLowerCase()
  const matches: SearchLineMatch[] = []
  const hay = caseSensitive ? content : content.toLowerCase()

  if (caseSensitive || hay.length === content.length) {
    let pos = 0
    let lineNum = 1
    let countedUpTo = 0
    let currentLineStart = 0

    while (matches.length < limit && pos <= hay.length) {
      const hit = hay.indexOf(needleCmp, pos)
      if (hit === -1) break

      let nl = hay.indexOf("\n", countedUpTo)
      while (nl !== -1 && nl < hit) {
        lineNum++
        currentLineStart = nl + 1
        nl = hay.indexOf("\n", currentLineStart)
      }

      const lineEnd = hay.indexOf("\n", hit)
      const endIdx = lineEnd === -1 ? content.length : lineEnd
      matches.push({
        line: lineNum,
        text: content.slice(currentLineStart, endIdx).trim(),
      })

      if (lineEnd === -1) break
      pos = lineEnd + 1
      countedUpTo = pos
      currentLineStart = pos
      lineNum++
    }
    return matches
  }

  // Fallback for rare Unicode characters whose lowercase expansion alters
  // UTF-16 length (e.g. U+0130): scan line bounds with indexOf("\n") without
  // allocating an array of all lines via split().
  let lineStart = 0
  let lineNum = 1
  while (matches.length < limit && lineStart <= content.length) {
    const lineEnd = content.indexOf("\n", lineStart)
    const endIdx = lineEnd === -1 ? content.length : lineEnd
    const lineText = content.slice(lineStart, endIdx)
    if (lineText.toLowerCase().includes(needleCmp)) {
      matches.push({ line: lineNum, text: lineText.trim() })
    }
    if (lineEnd === -1) break
    lineStart = lineEnd + 1
    lineNum++
  }
  return matches
}
