import type { VaultTreeNode } from "./httpApi"

/** Largest local file `File > Open File` will read (text scripts are tiny). */
export const MAX_LOCAL_FILE_BYTES = 2 * 1024 * 1024

export class LocalFileError extends Error {}

function readAsArrayBuffer(file: Blob): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === "function") return file.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () =>
      reject(reader.error ?? new LocalFileError("Could not read file"))
    reader.readAsArrayBuffer(file)
  })
}

/**
 * Reads a user-chosen file as UTF-8 text. Rejects oversized files before
 * reading, and binary or non-UTF-8 content (NUL bytes, invalid sequences).
 */
export async function readLocalTextFile(file: File): Promise<string> {
  if (file.size > MAX_LOCAL_FILE_BYTES) {
    throw new LocalFileError(
      `File is too large (${Math.ceil(file.size / 1024)} KB). Limit is ${MAX_LOCAL_FILE_BYTES / 1024 / 1024} MB.`
    )
  }
  const bytes = new Uint8Array(await readAsArrayBuffer(file))
  if (bytes.includes(0)) {
    throw new LocalFileError("This looks like a binary file, not a text script.")
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    throw new LocalFileError("File is not valid UTF-8 text.")
  }
}

/** Pick a vault path for a locally chosen file that does not collide with an existing document. */
export function pickLocalFileVaultPath(
  fileName: string,
  nodes: VaultTreeNode[]
): string {
  const taken = new Set<string>()
  const stack = [...nodes]
  while (stack.length > 0) {
    const n = stack.pop()!
    if (n.kind === "doc") taken.add(n.path.toLowerCase())
    if (n.children) stack.push(...n.children)
  }
  const base =
    fileName
      .normalize("NFC")
      .replace(/^.*[\\/]/, "")
      .replace(/\.(md|markdown|txt)$/i, "")
      .replace(/[^\p{L}\p{N}\p{M} ._-]+/gu, "-")
      // The vault rejects dot-leading segments.
      .replace(/^[.\s-]+/, "")
      .trim() || "untitled"
  let candidate = `chapters/${base}.md`
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) {
    candidate = `chapters/${base}-${n}.md`
  }
  return candidate
}
