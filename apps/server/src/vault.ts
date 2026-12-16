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

function invalidPath(inputPath: string, reason?: string): Error {
  return new Error(
    reason
      ? `Invalid vault path (${reason}): ${inputPath}`
      : `Invalid vault path: ${inputPath}`
  )
}

/**
 * Normalises a user supplied vault-relative path and rejects anything that must
 * never reach the filesystem: absolute paths, drive prefixes, null bytes, `..`
 * traversal and every dot-prefixed segment (`.env`, `.git`, `.havoc`, ...).
 */
export function normalizeRelPath(inputPath: string): string {
  if (typeof inputPath !== "string" || inputPath.length === 0) {
    throw invalidPath(String(inputPath), "empty")
  }
  if (inputPath.includes("\0")) {
    throw invalidPath(inputPath, "null byte")
  }
  const forward = inputPath.replace(/\\/g, "/").replace(/^\/+/, "")
  if (/^[a-zA-Z]:/.test(forward)) {
    throw invalidPath(inputPath, "absolute drive path")
  }

  // Check the raw segments before `posix.normalize` collapses `.`/`..`, so
  // hidden files cannot hide behind a redundant traversal segment.
  const rawSegments = forward.split("/")
  if (rawSegments.some((segment) => segment.startsWith("."))) {
    throw invalidPath(inputPath, "hidden or relative segment")
  }

  const normalized = path.posix.normalize(forward)
  if (
    !normalized ||
    normalized === "." ||
    normalized.startsWith("..") ||
    normalized.split("/").includes("..")
  ) {
    throw invalidPath(inputPath, "escapes vault root")
  }
  return normalized
}

function isPathInside(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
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

function lstatOrNull(target: string): { exists: boolean; inaccessible: boolean } {
  try {
    lstatSync(target)
    return { exists: true, inaccessible: false }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { exists: false, inaccessible: false }
    }
    return { exists: false, inaccessible: true }
  }
}

/**
 * Canonicalises `targetAbs` (which is lexically inside `root`) and verifies the
 * real location is still inside `root`. For creates, the nearest existing
 * ancestor is canonicalised instead. Symlinks that point outside the vault and
 * dangling symlinks are rejected.
 */
function canonicalizeContainedPath(
  root: string,
  targetAbs: string,
  relPath: string
): string {
  let probe = targetAbs
  const pending: string[] = []

  for (;;) {
    const { exists, inaccessible } = lstatOrNull(probe)
    if (inaccessible) {
      throw new Error(`Vault path is not accessible: ${relPath}`)
    }

    if (exists) {
      const canonical = canonicalizeIfExists(probe)
      if (!canonical) {
        // `lstat` succeeded but `realpath` failed: dangling symlink (or a
        // cycle). Never let a later write follow it.
        throw new Error(`Vault path contains a broken symlink: ${relPath}`)
      }
      if (!isPathInside(root, canonical)) {
        throw new Error(`Path escapes vault directory: ${relPath}`)
      }
      const resolvedTarget =
        pending.length > 0 ? path.resolve(canonical, ...pending) : canonical
      if (!isPathInside(root, resolvedTarget)) {
        throw new Error(`Path escapes vault directory: ${relPath}`)
      }
      return resolvedTarget
    }

    if (probe === root) {
      // Vault root does not exist yet: keep the lexical path, it is created on
      // the first write.
      return path.resolve(root, ...pending)
    }

    const parent = path.dirname(probe)
    if (parent === probe) {
      throw new Error(`Path escapes vault directory: ${relPath}`)
    }
    pending.unshift(path.basename(probe))
    probe = parent
  }
}

export function resolveVaultPath(vaultDir: string, relPath: string): {
  relPath: string
  absPath: string
} {
  const cleanRel = normalizeRelPath(relPath)
  const rootAbs = canonicalVaultRoot(vaultDir)
  const targetAbs = path.resolve(rootAbs, cleanRel)
  if (targetAbs === rootAbs || !isPathInside(rootAbs, targetAbs)) {
    throw new Error(`Path escapes vault directory: ${relPath}`)
  }
  const absPath = canonicalizeContainedPath(rootAbs, targetAbs, relPath)
  return { relPath: cleanRel, absPath }
}

function isRegularFile(absPath: string): boolean {
  try {
    return statSync(absPath).isFile()
  } catch {
    return false
  }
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
  if (!isRegularFile(resolved.absPath)) {
    throw new Error(
      existsSync(resolved.absPath)
        ? `Not a file: ${resolved.relPath}`
        : `Document not found: ${resolved.relPath}`
    )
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
  if (existsSync(resolved.absPath)) {
    if (!isRegularFile(resolved.absPath)) {
      throw new Error(`Not a file: ${resolved.relPath}`)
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

  const walk = (absDir: string, relPrefix: string): VaultTreeNode[] => {
    const entries = readdirSync(absDir, { withFileTypes: true })
    const folders: VaultTreeNode[] = []
    const files: VaultTreeNode[] = []

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue
      if (entry.isSymbolicLink()) continue
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      const absEntry = path.join(absDir, entry.name)

      if (entry.isDirectory()) {
        folders.push({
          name: entry.name,
          path: relPath,
          kind: "folder",
          children: walk(absEntry, relPath),
        })
        continue
      }

      if (!entry.isFile()) continue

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

  return walk(vaultDir, "")
}

export function findAssetPath(
  vaultDir: string,
  requested: string
): string | null {
  const base = path.posix.basename(requested.replace(/\\/g, "/"))
  // Hidden basenames are never served, even when the request fell back to a
  // basename lookup.
  if (!base || base.startsWith(".")) return null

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
    if (isRegularFile(candidate)) return candidate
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
      if (entry.isSymbolicLink()) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
        continue
      }
      if (entry.isFile() && entry.name === base) return full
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
    { abs: vaultDir, rel: "" },
  ]

  while (stack.length > 0 && totalMatches < maxResults) {
    const { abs, rel } = stack.pop()!
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue
      if (entry.isSymbolicLink()) continue
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name
      const nextAbs = path.join(abs, entry.name)
      if (entry.isDirectory()) {
        stack.push({ abs: nextAbs, rel: nextRel })
        continue
      }
      if (!entry.isFile()) continue
      if (!entry.name.endsWith(".md")) continue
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
  const stack = [dir]
  while (stack.length > 0) {
    const current = stack.pop()!
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue
      if (entry.isSymbolicLink()) continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.name.endsWith(".md")) {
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
