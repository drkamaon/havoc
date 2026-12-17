import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"
import {
  isComicScript,
  normalizeNewlines,
  parseFrontmatter,
  parseTyperExport,
} from "@havoc/shared"
import type { HavocDatabase } from "./db.js"

export interface VaultTreeNode {
  name: string
  path: string
  kind: "folder" | "doc" | "asset"
  docKind?: "script" | "note"
  children?: VaultTreeNode[]
}

const ASSET_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".svg",
])

export class VaultError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = "VaultError"
    this.status = status
    this.code = code
  }
}

function invalidPath(reason?: string): VaultError {
  return new VaultError(
    400,
    "INVALID_PATH",
    reason ? `Invalid vault path (${reason})` : "Invalid vault path"
  )
}

/**
 * Normalises a user supplied vault-relative path and rejects anything that must
 * never reach the filesystem: absolute paths, drive prefixes, null bytes, `..`
 * traversal and every dot-prefixed segment (`.env`, `.git`, `.havoc`, ...).
 */
export function normalizeRelPath(inputPath: string): string {
  if (typeof inputPath !== "string" || inputPath.length === 0) {
    throw invalidPath("empty")
  }
  if (inputPath.includes("\0")) {
    throw invalidPath("null byte")
  }
  const forward = inputPath.replace(/\\/g, "/").replace(/^\/+/, "")
  if (/^[a-zA-Z]:/.test(forward)) {
    throw invalidPath("absolute drive path")
  }

  // Check the raw segments before `posix.normalize` collapses `.`/`..`, so
  // hidden files cannot hide behind a redundant traversal segment.
  const rawSegments = forward.split("/")
  if (rawSegments.some((segment) => segment.startsWith("."))) {
    throw invalidPath("hidden or relative segment")
  }

  const normalized = path.posix.normalize(forward)
  if (
    !normalized ||
    normalized === "." ||
    normalized.startsWith("..") ||
    normalized.split("/").includes("..")
  ) {
    throw invalidPath("escapes vault root")
  }
  return normalized
}

export function requireMarkdownPath(rawPath: string): string {
  const clean = normalizeRelPath(rawPath)
  if (!clean.toLowerCase().endsWith(".md")) {
    throw new VaultError(
      400,
      "INVALID_MARKDOWN_PATH",
      "Invalid document path (expected .md)"
    )
  }
  return clean
}

function isPathInside(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

function hasDotSegmentRelativeTo(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  if (!rel) return false
  return rel
    .split(/[\\/]+/)
    .filter(Boolean)
    .some((segment) => segment.startsWith("."))
}

function canonicalizeIfExists(target: string): string | null {
  try {
    return realpathSync(target)
  } catch {
    return null
  }
}

/**
 * Resolves the canonical (symlink free) vault root. A not-yet-created vault
 * keeps its lexical path so first boot can still create it.
 */
function canonicalVaultRoot(vaultDir: string): string {
  const resolved = path.resolve(vaultDir)
  return canonicalizeIfExists(resolved) ?? resolved
}

function lstatSafe(target: string) {
  try {
    return { stat: lstatSync(target), missing: false, inaccessible: false }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { stat: null, missing: true, inaccessible: false }
    }
    return { stat: null, missing: false, inaccessible: true }
  }
}

/**
 * Walks every path segment inside `root` with `lstatSync`, rejecting every
 * symbolic link (even in-vault symlinks to `.env` or `.havoc/havoc.db`).
 * Then canonicalises the deepest existing ancestor, verifies containment inside
 * `root`, and rejects any canonical dot-prefixed relative segment.
 */
function canonicalizeContainedPath(
  root: string,
  cleanRel: string
): string {
  const segments = cleanRel.split("/")
  const rootLstat = lstatSafe(root)
  if (rootLstat.inaccessible) {
    throw new VaultError(403, "PATH_NOT_ACCESSIBLE", "Vault path is not accessible")
  }
  if (rootLstat.missing) {
    // Vault root does not exist yet: keep the lexical path, it is created on
    // the first write.
    const target = path.resolve(root, ...segments)
    if (!isPathInside(root, target) || hasDotSegmentRelativeTo(root, target)) {
      throw new VaultError(403, "PATH_ESCAPES_VAULT", "Path escapes vault directory")
    }
    return target
  }
  if (rootLstat.stat?.isSymbolicLink()) {
    throw new VaultError(
      403,
      "SYMLINK_FORBIDDEN",
      "Path escapes vault directory: symbolic links are not allowed"
    )
  }

  let current = root
  let deepestExisting = root
  let pending: string[] = []

  for (let i = 0; i < segments.length; i++) {
    current = path.join(current, segments[i])
    const { stat, missing, inaccessible } = lstatSafe(current)
    if (inaccessible) {
      throw new VaultError(403, "PATH_NOT_ACCESSIBLE", "Vault path is not accessible")
    }
    if (missing) {
      pending = segments.slice(i)
      break
    }
    if (stat!.isSymbolicLink()) {
      throw new VaultError(
        403,
        "SYMLINK_FORBIDDEN",
        "Path escapes vault directory: symbolic links are not allowed"
      )
    }
    if (i < segments.length - 1 && !stat!.isDirectory()) {
      throw invalidPath("parent is not a directory")
    }
    deepestExisting = current
  }

  const canonical = canonicalizeIfExists(deepestExisting)
  if (!canonical) {
    throw new VaultError(
      403,
      "SYMLINK_FORBIDDEN",
      "Path escapes vault directory: broken symlink"
    )
  }
  if (!isPathInside(root, canonical)) {
    throw new VaultError(403, "PATH_ESCAPES_VAULT", "Path escapes vault directory")
  }
  if (hasDotSegmentRelativeTo(root, canonical)) {
    throw new VaultError(403, "HIDDEN_PATH", "Hidden vault paths are not allowed")
  }

  const resolvedTarget =
    pending.length > 0 ? path.resolve(canonical, ...pending) : canonical
  if (!isPathInside(root, resolvedTarget) || resolvedTarget === root) {
    throw new VaultError(403, "PATH_ESCAPES_VAULT", "Path escapes vault directory")
  }
  if (hasDotSegmentRelativeTo(root, resolvedTarget)) {
    throw new VaultError(403, "HIDDEN_PATH", "Hidden vault paths are not allowed")
  }
  return resolvedTarget
}

export function resolveVaultPath(vaultDir: string, relPath: string): {
  relPath: string
  absPath: string
} {
  const cleanRel = normalizeRelPath(relPath)
  const rootAbs = canonicalVaultRoot(vaultDir)
  const targetAbs = path.resolve(rootAbs, cleanRel)
  if (targetAbs === rootAbs || !isPathInside(rootAbs, targetAbs)) {
    throw new VaultError(403, "PATH_ESCAPES_VAULT", "Path escapes vault directory")
  }
  const absPath = canonicalizeContainedPath(rootAbs, cleanRel)
  return { relPath: cleanRel, absPath }
}

function isRegularNonSymlinkFile(absPath: string): boolean {
  try {
    const st = lstatSync(absPath)
    return !st.isSymbolicLink() && st.isFile()
  } catch {
    return false
  }
}

function isSymlinkOrMissing(absPath: string, isEntrySymlink: boolean): boolean {
  if (isEntrySymlink) return true
  const { stat, missing, inaccessible } = lstatSafe(absPath)
  if (missing || inaccessible || !stat) return true
  return stat.isSymbolicLink()
}

export function ensureVaultDir(vaultDir: string): void {
  mkdirSync(vaultDir, { recursive: true })
  mkdirSync(path.join(vaultDir, "chapters"), { recursive: true })
  mkdirSync(path.join(vaultDir, "notes"), { recursive: true })
  mkdirSync(path.join(vaultDir, "assets"), { recursive: true })
}

function detectDocMeta(content: string, relPath: string): {
  title: string
  kind: "script" | "note"
  frontmatterJson: string | null
} {
  const fm = parseFrontmatter(content)
  const kind: "script" | "note" = isComicScript(content) ? "script" : "note"
  const title =
    typeof fm.frontmatter.chapter === "string" && fm.frontmatter.chapter.trim()
      ? fm.frontmatter.chapter.trim()
      : path.posix.basename(relPath, path.posix.extname(relPath))
  return {
    title,
    kind,
    frontmatterJson: fm.hasFrontmatter ? JSON.stringify(fm.frontmatter) : null,
  }
}

export function readVaultDocument(
  vaultDir: string,
  relPath: string
): { path: string; content: string; kind: "script" | "note" } {
  const resolved = resolveVaultPath(vaultDir, relPath)
  const { stat, missing, inaccessible } = lstatSafe(resolved.absPath)
  if (inaccessible) {
    throw new VaultError(403, "PATH_NOT_ACCESSIBLE", "Vault path is not accessible")
  }
  if (missing) {
    throw new VaultError(404, "DOCUMENT_NOT_FOUND", "Document not found")
  }
  if (stat!.isSymbolicLink()) {
    throw new VaultError(
      403,
      "SYMLINK_FORBIDDEN",
      "Path escapes vault directory: symbolic links are not allowed"
    )
  }
  if (!stat!.isFile()) {
    throw new VaultError(400, "NOT_A_FILE", "Not a file")
  }
  const content = normalizeNewlines(readFileSync(resolved.absPath, "utf8"))
  const meta = detectDocMeta(content, resolved.relPath)
  return {
    path: resolved.relPath,
    content,
    kind: meta.kind,
  }
}

export function writeVaultDocument(
  vaultDir: string,
  db: HavocDatabase,
  relPath: string,
  content: string,
  options?: { author?: string; snapshotMessage?: string }
): { path: string; content: string; kind: "script" | "note" } {
  const resolved = resolveVaultPath(vaultDir, relPath)
  const existing = lstatSafe(resolved.absPath)
  if (existing.inaccessible) {
    throw new VaultError(403, "PATH_NOT_ACCESSIBLE", "Vault path is not accessible")
  }
  if (!existing.missing) {
    if (existing.stat!.isSymbolicLink()) {
      throw new VaultError(
        403,
        "SYMLINK_FORBIDDEN",
        "Path escapes vault directory: symbolic links are not allowed"
      )
    }
    if (!existing.stat!.isFile()) {
      throw new VaultError(400, "NOT_A_FILE", "Not a file")
    }
  }
  mkdirSync(path.dirname(resolved.absPath), { recursive: true })
  const normalized = normalizeNewlines(content)
  writeFileSync(resolved.absPath, normalized, "utf8")

  const meta = detectDocMeta(normalized, resolved.relPath)
  db.upsertDocument({
    path: resolved.relPath,
    title: meta.title,
    kind: meta.kind,
    frontmatterJson: meta.frontmatterJson,
    author: options?.author ?? null,
  })

  if (options?.snapshotMessage) {
    db.createRevision({
      docPath: resolved.relPath,
      message: options.snapshotMessage,
      author: options.author ?? "anonymous",
      content: normalized,
    })
  }

  return {
    path: resolved.relPath,
    content: normalized,
    kind: meta.kind,
  }
}

export function deleteVaultDocument(
  vaultDir: string,
  db: HavocDatabase,
  relPath: string
): void {
  const resolved = resolveVaultPath(vaultDir, relPath)
  const { stat, missing, inaccessible } = lstatSafe(resolved.absPath)
  if (inaccessible) {
    throw new VaultError(403, "PATH_NOT_ACCESSIBLE", "Vault path is not accessible")
  }
  if (!missing) {
    if (stat!.isSymbolicLink()) {
      throw new VaultError(
        403,
        "SYMLINK_FORBIDDEN",
        "Path escapes vault directory: symbolic links are not allowed"
      )
    }
    if (!stat!.isFile()) {
      throw new VaultError(400, "NOT_A_FILE", "Not a file")
    }
    rmSync(resolved.absPath)
  }
  db.deleteDocument(resolved.relPath)
}

export function buildVaultTree(
  vaultDir: string,
  db: HavocDatabase
): VaultTreeNode[] {
  ensureVaultDir(vaultDir)
  const rootAbs = canonicalVaultRoot(vaultDir)

  const walk = (absDir: string, relPrefix: string): VaultTreeNode[] => {
    const entries = readdirSync(absDir, { withFileTypes: true })
    const folders: VaultTreeNode[] = []
    const files: VaultTreeNode[] = []

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      const absEntry = path.join(absDir, entry.name)
      if (isSymlinkOrMissing(absEntry, entry.isSymbolicLink())) continue

      const st = lstatSafe(absEntry).stat
      if (!st) continue

      if (st.isDirectory()) {
        folders.push({
          name: entry.name,
          path: relPath,
          kind: "folder",
          children: walk(absEntry, relPath),
        })
        continue
      }

      if (!st.isFile()) continue

      const ext = path.extname(entry.name).toLowerCase()
      if (ext === ".md") {
        const indexed = db.getDocument(relPath)
        let docKind = indexed?.kind
        if (!docKind) {
          const text = readFileSync(absEntry, "utf8")
          const meta = detectDocMeta(text, relPath)
          docKind = meta.kind
          db.upsertDocument({
            path: relPath,
            title: meta.title,
            kind: meta.kind,
            frontmatterJson: meta.frontmatterJson,
          })
        }
        files.push({
          name: entry.name,
          path: relPath,
          kind: "doc",
          docKind,
        })
      } else if (ASSET_EXTENSIONS.has(ext)) {
        files.push({
          name: entry.name,
          path: relPath,
          kind: "asset",
        })
      }
    }

    folders.sort((a, b) => a.name.localeCompare(b.name))
    files.sort((a, b) => a.name.localeCompare(b.name))
    return [...folders, ...files]
  }

  return walk(rootAbs, "")
}

export function findAssetPath(
  vaultDir: string,
  requested: string
): string | null {
  const base = path.posix.basename(requested.replace(/\\/g, "/"))
  // Hidden basenames and non-asset extensions are never served, even when the
  // request falls back to a basename lookup.
  if (!base || base.startsWith(".")) return null
  const requestedExt = path.extname(base).toLowerCase()
  if (!ASSET_EXTENSIONS.has(requestedExt)) return null

  const candidates: string[] = []
  try {
    candidates.push(resolveVaultPath(vaultDir, requested).absPath)
  } catch {
    // Not a valid vault-relative path (e.g. a bare file name): fall back to
    // the asset lookups below.
  }
  try {
    candidates.push(resolveVaultPath(vaultDir, `assets/${base}`).absPath)
  } catch {
    // Confinement rejected the fallback; the recursive scan decides.
  }
  for (const candidate of candidates) {
    const ext = path.extname(candidate).toLowerCase()
    if (ASSET_EXTENSIONS.has(ext) && isRegularNonSymlinkFile(candidate)) {
      return candidate
    }
  }

  const visited = new Set<string>()
  const stack = [canonicalVaultRoot(vaultDir)]
  while (stack.length > 0) {
    const dir = stack.pop()!
    if (visited.has(dir)) continue
    visited.add(dir)
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue
      const full = path.join(dir, entry.name)
      if (isSymlinkOrMissing(full, entry.isSymbolicLink())) continue
      const st = lstatSafe(full).stat
      if (!st) continue
      if (st.isDirectory()) {
        stack.push(full)
        continue
      }
      if (
        st.isFile() &&
        entry.name === base &&
        ASSET_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
      ) {
        return full
      }
    }
  }
  return null
}

export interface VaultSearchMatch {
  line: number
  text: string
}

export interface VaultSearchResult {
  path: string
  matches: VaultSearchMatch[]
}

export function searchVaultDocuments(
  vaultDir: string,
  query: string,
  options?: { caseSensitive?: boolean; maxResults?: number }
): VaultSearchResult[] {
  const needle = query.trim()
  if (!needle) return []
  const caseSensitive = options?.caseSensitive ?? false
  const needleCmp = caseSensitive ? needle : needle.toLowerCase()
  const maxResults = options?.maxResults ?? 100
  const results: VaultSearchResult[] = []
  let totalMatches = 0

  const stack: Array<{ abs: string; rel: string }> = [
    { abs: canonicalVaultRoot(vaultDir), rel: "" },
  ]

  while (stack.length > 0 && totalMatches < maxResults) {
    const { abs, rel } = stack.pop()!
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name
      const nextAbs = path.join(abs, entry.name)
      if (isSymlinkOrMissing(nextAbs, entry.isSymbolicLink())) continue
      const st = lstatSafe(nextAbs).stat
      if (!st) continue
      if (st.isDirectory()) {
        stack.push({ abs: nextAbs, rel: nextRel })
        continue
      }
      if (!st.isFile()) continue
      if (!entry.name.toLowerCase().endsWith(".md")) continue
      const content = normalizeNewlines(readFileSync(nextAbs, "utf8"))
      const lines = content.split("\n")
      const matches: VaultSearchMatch[] = []
      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i]
        const hay = caseSensitive ? lineText : lineText.toLowerCase()
        if (hay.includes(needleCmp)) {
          matches.push({ line: i + 1, text: lineText.trim() })
          totalMatches++
          if (totalMatches >= maxResults) break
        }
      }
      if (matches.length > 0) {
        results.push({ path: nextRel, matches })
      }
    }
  }

  results.sort((a, b) => a.path.localeCompare(b.path))
  return results
}

function hasAnyMarkdown(dir: string): boolean {
  if (!existsSync(dir)) return false
  const stack = [canonicalVaultRoot(dir)]
  while (stack.length > 0) {
    const current = stack.pop()!
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue
      const full = path.join(current, entry.name)
      if (isSymlinkOrMissing(full, entry.isSymbolicLink())) continue
      const st = lstatSafe(full).stat
      if (!st) continue
      if (st.isDirectory()) {
        stack.push(full)
      } else if (st.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        return true
      }
    }
  }
  return false
}

export function seedDemoVaultIfEmpty(
  vaultDir: string,
  specDemoDir: string,
  db: HavocDatabase
): void {
  ensureVaultDir(vaultDir)
  if (hasAnyMarkdown(vaultDir)) return

  const img1 = path.join(specDemoDir, "images/99767156_p5.jpg")
  const img2 = path.join(specDemoDir, "images/atest.png")
  if (existsSync(img1)) {
    copyFileSync(img1, path.join(vaultDir, "assets/p01.jpg"))
  }
  if (existsSync(img2)) {
    copyFileSync(img2, path.join(vaultDir, "assets/p02.png"))
  }

  const demoScript = `---
chapter: ch01
src: ja
tgt: vi
status: draft
tags:
  - comic-tl
---

## Page 01
![[p01.jpg]]

### p01_001 \`bubble\`
> ケイ「こちょこちょアクメ攻撃なんて効きませんから!!」

[n]"Kei sẽ không bị hạ gục bởi những đòn cù léc đâu!!"

### p01_002 \`free\`
> ミレニアム
> こちょこちょ
> 攻撃~!

[i]Mille-nium
[n]Tấn công!! Cù léc cù léc!!
%% TN: keep punchy title style %%

### p01_003 \`free\` #skip
> ドゴォォン

## Page 02
![[p02.png]]

### p02_001 \`bubble\`
> わっ ケイちゃん 大丈夫?
> んあぁ...

[n]Waa, Kei-chan có sao không đó?
[new3]Aa...
`

  const demoNote = `# Havoc Workspace Guide

Welcome to **Havoc**, a collaborative Obsidian Markdown editor and side-by-side comic script workspace.

- Open [[chapters/ch01.md|Chapter 01]] to try the split-pane **Image + SRC/TL Script** view.
- Use \`%% translator notes %%\` for inline editorial remarks that stay excluded from dataset exports.
- Embed reference assets directly with \`![[p01.jpg]]\`.

%% Internal note: TypeR styles are loaded in the TypeR Studio inspector. %%

![[p01.jpg]]
`

  writeVaultDocument(vaultDir, db, "chapters/ch01.md", demoScript, {
    author: "system",
    snapshotMessage: "Initial demo chapter",
  })
  writeVaultDocument(vaultDir, db, "notes/welcome.md", demoNote, {
    author: "system",
    snapshotMessage: "Initial workspace guide",
  })

  if (db.listTyperProfiles().length === 0) {
    const customPath = path.join(specDemoDir, "TypeR_Export_v3_custom.json")
    const defaultPath = path.join(specDemoDir, "TypeR_Export_v3_default.json")
    if (existsSync(customPath)) {
      const json = readFileSync(customPath, "utf8")
      const parsed = parseTyperExport(json, "Custom Scanlation")
      db.upsertTyperProfile({
        id: "custom-scanlation",
        name:
          !parsed.name || parsed.name.toLowerCase() === "default" || parsed.name === "Imported TypeR Profile"
            ? "Custom Scanlation"
            : parsed.name,
        jsonData: json,
        active: true,
      })
    }
    if (existsSync(defaultPath)) {
      const json = readFileSync(defaultPath, "utf8")
      const parsed = parseTyperExport(json, "default")
      db.upsertTyperProfile({
        id: parsed.id,
        name: parsed.name,
        jsonData: json,
        active: false,
      })
    }
  }
}
