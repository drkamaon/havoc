import { isComicScript } from "@havoc/shared/script-format"
import { parseTyperExport } from "@havoc/shared/typer"
import type {
  ApiClient,
  PluginConfigState,
  RevisionDetail,
  RevisionSummary,
  StoredTyperProfile,
  VaultSearchMatch,
  VaultSearchResult,
  VaultTreeNode,
} from "./httpApi"

export const DEFAULT_SEARCH_MAX_MATCHES = 200

function toRevisionSummary(rev: RevisionDetail): RevisionSummary {
  return {
    id: rev.id,
    doc_path: rev.doc_path,
    message: rev.message,
    author: rev.author,
    created_at: rev.created_at,
    bytes: rev.bytes,
    lines: rev.lines,
  }
}

export function createMemoryApiClient(seed?: {
  docs?: Record<string, string>
  profiles?: Array<{ name: string; json: unknown; active?: boolean }>
}): ApiClient {
  const docs = new Map<string, string>(
    Object.entries(
      seed?.docs ?? {
        "chapters/ch01.md": `---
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
> お前、本当に
> やる気か？

[n]Mày định làm thật đấy à?

### p01_002 \`free\` #skip
> ドゴォォン
`,
        "notes/welcome.md": `# Welcome to Havoc\n\nLink to [[chapters/ch01.md|Chapter 01]].\n`,
      }
    )
  )

  let nextRevId = 1
  const revisions = new Map<string, RevisionDetail[]>()
  for (const [docPath, content] of docs.entries()) {
    revisions.set(docPath, [
      {
        id: nextRevId++,
        doc_path: docPath,
        message: "Initial fixture",
        author: "system",
        content,
        content_hash: `${docPath}:${content.length}`,
        created_at: Date.now() - 60_000,
        bytes: content.length,
        lines: content.split("\n").length,
      },
    ])
  }

  const profiles: StoredTyperProfile[] = (seed?.profiles ?? []).map((p, i) => ({
    ...parseTyperExport(p.json, p.name),
    active: p.active ?? i === 0,
    updatedAt: Date.now() - ((seed?.profiles?.length ?? 0) - i),
  }))
  if (profiles.length === 0) {
    profiles.push({
      id: "demo-typer",
      name: "Demo TypeR",
      version: "3.0.1",
      folders: [{ id: "f1", name: "General", parentId: null, order: 0 }],
      styles: [
        {
          id: "s1",
          name: "[n] Normal Oval",
          folder: "f1",
          prefixes: ["[n]"],
          prefixColor: "#FFF3B0",
          fontName: "CCVictorySpeech",
          fontPostScriptName: "CCVictorySpeech",
          fontSize: 20,
          alignment: "center",
          syntheticBold: false,
          syntheticItalic: false,
          color: "#000000",
        },
        {
          id: "s2",
          name: "[hw] Handwriting",
          folder: "f1",
          prefixes: ["[hw]"],
          prefixColor: "#D1FAE5",
          fontName: "SkippySharp",
          fontPostScriptName: "SkippySharp",
          fontSize: 24,
          alignment: "center",
          syntheticBold: false,
          syntheticItalic: false,
          color: "#111827",
        },
      ],
      ignoreLinePrefixes: ["##"],
      ignoreTags: [],
      active: true,
      updatedAt: Date.now(),
    })
  }

  const sortProfiles = () => {
    profiles.sort(
      (a, b) =>
        Number(b.active) - Number(a.active) ||
        (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
    )
  }
  sortProfiles()

  const pluginConfigs = new Map<string, PluginConfigState>()

  const buildTree = (): VaultTreeNode[] => {
    const folders = new Map<string, VaultTreeNode>()
    const root: VaultTreeNode[] = []
    for (const [docPath, content] of Array.from(docs.entries()).sort(([a], [b]) =>
      a.localeCompare(b)
    )) {
      const parts = docPath.split("/")
      const fileName = parts[parts.length - 1]
      const node: VaultTreeNode = {
        name: fileName,
        path: docPath,
        kind: "doc",
        docKind: isComicScript(content) ? "script" : "note",
      }
      if (parts.length === 1) {
        root.push(node)
      } else {
        const folderName = parts.slice(0, -1).join("/")
        let folder = folders.get(folderName)
        if (!folder) {
          folder = {
            name: folderName,
            path: folderName,
            kind: "folder",
            children: [],
          }
          folders.set(folderName, folder)
          root.push(folder)
        }
        folder.children!.push(node)
      }
    }
    return root
  }

  return {
    async getVaultTree() {
      return buildTree()
    },
    async searchVault(query, caseSensitive = false, signal) {
      if (signal?.aborted) {
        throw new DOMException("The operation was aborted.", "AbortError")
      }
      const needle = query.trim()
      if (!needle) return []
      const cmp = caseSensitive ? needle : needle.toLowerCase()
      const results: VaultSearchResult[] = []
      const sortedDocs = Array.from(docs.entries()).sort(([a], [b]) =>
        a.localeCompare(b)
      )
      let totalMatches = 0
      for (const [docPath, content] of sortedDocs) {
        if (totalMatches >= DEFAULT_SEARCH_MAX_MATCHES) break
        const lines = content.split("\n")
        const matches: VaultSearchMatch[] = []
        for (let idx = 0; idx < lines.length; idx++) {
          if (totalMatches >= DEFAULT_SEARCH_MAX_MATCHES) break
          const line = lines[idx]
          const hay = caseSensitive ? line : line.toLowerCase()
          if (hay.includes(cmp)) {
            matches.push({ line: idx + 1, text: line.trim() })
            totalMatches += 1
          }
        }
        if (matches.length > 0) results.push({ path: docPath, matches })
      }
      return results
    },
    async getDocument(docPath) {
      const content = docs.get(docPath)
      if (content === undefined) throw new Error(`Document not found: ${docPath}`)
      return {
        path: docPath,
        content,
        kind: isComicScript(content) ? "script" : "note",
        updatedAt: Date.now(),
        revisionCount: (revisions.get(docPath) ?? []).length,
      }
    },
    async createDocument(input) {
      const target = input.path.endsWith(".md") ? input.path : `${input.path}.md`
      docs.set(target, input.content)
      const revList = revisions.get(target) ?? []
      const createdRevision: RevisionDetail = {
        id: nextRevId++,
        doc_path: target,
        message: input.snapshotMessage ?? "Created document",
        author: input.author ?? "user",
        content: input.content,
        content_hash: `${target}:${input.content.length}`,
        created_at: Date.now(),
        bytes: input.content.length,
        lines: input.content.split("\n").length,
      }
      revList.unshift(createdRevision)
      revisions.set(target, revList)
      return {
        path: target,
        content: input.content,
        kind: isComicScript(input.content) ? "script" : "note",
        revisionCount: revList.length,
        revision: toRevisionSummary(createdRevision),
      }
    },
    async saveDocument(docPath, input) {
      docs.set(docPath, input.content)
      let createdRevision: RevisionDetail | null = null
      if (input.snapshotMessage) {
        const revList = revisions.get(docPath) ?? []
        createdRevision = {
          id: nextRevId++,
          doc_path: docPath,
          message: input.snapshotMessage,
          author: input.author ?? "user",
          content: input.content,
          content_hash: `${docPath}:${input.content.length}`,
          created_at: Date.now(),
          bytes: input.content.length,
          lines: input.content.split("\n").length,
        }
        revList.unshift(createdRevision)
        revisions.set(docPath, revList)
      }
      return {
        path: docPath,
        kind: isComicScript(input.content) ? "script" : "note",
        revisionCount: (revisions.get(docPath) ?? []).length,
        ...(createdRevision
          ? { revision: toRevisionSummary(createdRevision) }
          : {}),
      }
    },
    async deleteDocument(docPath) {
      docs.delete(docPath)
      revisions.delete(docPath)
    },
    async listRevisions(docPath) {
      return revisions.get(docPath) ?? []
    },
    async getRevision(id) {
      for (const list of revisions.values()) {
        const found = list.find((r) => r.id === id)
        if (found) return found
      }
      throw new Error("Revision not found")
    },
    async createRevision(docPath, input) {
      const content = input.content ?? docs.get(docPath) ?? ""
      const rev: RevisionDetail = {
        id: nextRevId++,
        doc_path: docPath,
        message: input.message,
        author: input.author,
        content,
        content_hash: `${docPath}:${Date.now()}`,
        created_at: Date.now(),
        bytes: content.length,
        lines: content.split("\n").length,
      }
      const list = revisions.get(docPath) ?? []
      list.unshift(rev)
      revisions.set(docPath, list)
      return rev
    },
    async restoreRevision(id, docPath, author) {
      const list = revisions.get(docPath) ?? []
      const target = list.find((r) => r.id === id)
      if (!target) throw new Error("Revision not found")
      docs.set(docPath, target.content)
      const restoredRevision: RevisionDetail = {
        id: nextRevId++,
        doc_path: docPath,
        message: `Restored from #${id}`,
        author,
        content: target.content,
        content_hash: target.content_hash,
        created_at: Date.now(),
        bytes: target.content.length,
        lines: target.content.split("\n").length,
      }
      list.unshift(restoredRevision)
      return {
        path: docPath,
        content: target.content,
        kind: isComicScript(target.content) ? "script" : "note",
        revisionCount: list.length,
        revision: toRevisionSummary(restoredRevision),
      }
    },
    async uploadAsset(file) {
      return { path: `assets/${file.name}`, name: file.name }
    },
    assetUrl(ref) {
      return `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='120'><rect width='200' height='120' fill='%23eee'/><text x='16' y='64' font-size='14' fill='%23333'>${encodeURIComponent(ref)}</text></svg>`
    },
    async listTyperProfiles() {
      return profiles.map((p) => ({ ...p }))
    },
    async importTyperProfile(input) {
      const parsed = parseTyperExport(input.json, input.name)
      const id =
        parsed.id || `profile_${Math.random().toString(36).slice(2, 8)}`
      const name = input.name?.trim() || parsed.name
      const activate = Boolean(input.activate ?? true)
      const existingIdx = profiles.findIndex((p) => p.id === id)
      const active =
        activate || (existingIdx >= 0 ? profiles[existingIdx].active : false)
      if (activate) {
        for (const p of profiles) p.active = false
      }
      const stored: StoredTyperProfile = {
        ...parsed,
        id,
        name,
        active,
        updatedAt: Date.now(),
      }
      if (existingIdx >= 0) {
        profiles[existingIdx] = stored
      } else {
        profiles.push(stored)
      }
      sortProfiles()
      return { ...stored }
    },
    async activateTyperProfile(id) {
      const exists = profiles.some((p) => p.id === id)
      if (!exists) throw new Error("Profile not found")
      for (const p of profiles) {
        p.active = p.id === id
      }
      sortProfiles()
    },
    async listPluginConfigs() {
      return Array.from(pluginConfigs.values())
    },
    async savePluginConfig(id, input) {
      pluginConfigs.set(id, {
        id,
        enabled: input.enabled,
        settings: input.settings ?? {},
      })
    },
  }
}
