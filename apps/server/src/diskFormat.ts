import { createHash } from "node:crypto"
import { isComicScript, normalizeNewlines, parseFrontmatter } from "@havoc/shared"

/**
 * On-disk text format of a Markdown document: leading UTF-8 BOM and
 * uniform line ending style. In-memory content is always LF without BOM.
 */
export interface DiskTextFormat {
  bom: boolean
  eol: "\n" | "\r\n"
}

export function defaultDiskTextFormat(): DiskTextFormat {
  return { bom: false, eol: "\n" }
}

/**
 * Detects a file's original BOM/EOL format from its raw bytes.
 * `r` alone is treated as LF (normalizeNewlines converts it to LF).
 * Mixed CRLF and bare LF line endings resolve to the majority style,
 * with ties resolving to LF; the 4 uniform cases are preserved verbatim.
 */
export function detectDiskTextFormat(raw: Buffer): DiskTextFormat {
  const bom =
    raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf
  const text = (bom ? raw.subarray(3) : raw).toString("utf8")
  let crlf = 0
  let lf = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) !== 10) continue
    if (i > 0 && text.charCodeAt(i - 1) === 13) crlf++
    else lf++
  }
  return { bom, eol: crlf > lf ? "\r\n" : "\n" }
}

/** Serializes LF-only, BOM-free text using the given on-disk format. */
export function serializeDiskText(normalized: string, format: DiskTextFormat): Buffer {
  const body = format.eol === "\r\n" ? normalized.replace(/\n/g, "\r\n") : normalized
  return format.bom
    ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body, "utf8")])
    : Buffer.from(body, "utf8")
}

/** SHA-256 of the exact bytes Havoc wrote to disk (BOM and EOL included). */
export function diskBytesSha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex")
}

/** Decodes raw disk bytes once into the normalized text and document metadata. */
export function decodeDiskTextWithMeta(
  raw: Buffer,
  relPath: string
): { content: string; kind: "script" | "note" } {
  const content = normalizeNewlines(raw.toString("utf8"))
  const fm = parseFrontmatter(content)
  return {
    content,
    kind: isComicScript(fm) ? "script" : "note",
  }
}

