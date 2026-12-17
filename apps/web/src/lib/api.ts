import {
  isComicScript,
  parseTyperExport,
  type TyperProfile,
} from "@havoc/shared"

export interface VaultTreeNode {
  name: string
  path: string
  kind: "folder" | "doc" | "asset"
  docKind?: "script" | "note"
  children?: VaultTreeNode[]
}

export interface DocumentPayload {
  path: string
  content: string
  kind: "script" | "note"
  updatedAt?: number
  lastAuthor?: string | null
  revisionCount?: number
}

export interface RevisionSummary {
  id: number
  doc_path: string
  message: string
  author: string
  content_hash: string
  created_at: number
  bytes: number
  lines: number
}

export interface RevisionDetail extends RevisionSummary {
  content: string
}

export interface StoredTyperProfile extends TyperProfile {
  active: boolean
  updatedAt?: number
}

export interface PluginConfigState {
  id: string
  enabled: boolean
  settings: Record<string, unknown>
}

export interface VaultSearchMatch {
  line: number
  text: string
}

export interface VaultSearchResult {
  path: string
  matches: VaultSearchMatch[]
}

export interface ApiClient {
  getVaultTree(): Promise<VaultTreeNode[]>
  searchVault(query: string, caseSensitive?: boolean, signal?: AbortSignal): Promise<VaultSearchResult[]>
  getDocument(docPath: string): Promise<DocumentPayload>
  createDocument(input: {
    path: string
    content: string
    author?: string
    snapshotMessage?: string
  }): Promise<DocumentPayload>
  saveDocument(
    docPath: string,
    input: { content: string; author?: string; snapshotMessage?: string }
  ): Promise<DocumentPayload>
  deleteDocument(docPath: string): Promise<void>
  listRevisions(docPath: string): Promise<RevisionSummary[]>
  getRevision(id: number): Promise<RevisionDetail>
  createRevision(
    docPath: string,
    input: { message: string; author: string; content?: string }
  ): Promise<RevisionSummary | null>
  restoreRevision(
    id: number,
    docPath: string,
    author: string
  ): Promise<DocumentPayload>
  uploadAsset(file: File): Promise<{ path: string; name: string }>
  assetUrl(ref: string): string
  listTyperProfiles(): Promise<StoredTyperProfile[]>
  importTyperProfile(input: {
    name?: string
    json: unknown
    activate?: boolean
  }): Promise<void>
  activateTyperProfile(id: string): Promise<void>
  listPluginConfigs(): Promise<PluginConfigState[]>
  savePluginConfig(
    id: string,
    input: { enabled: boolean; settings?: Record<string, unknown> }
  ): Promise<void>
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(body.error || `HTTP ${res.status}`)
  }
  return res.json() as Promise<T>
}

export function createHttpApiClient(baseUrl = ""): ApiClient {
  let cachedTreeEtag: string | null = null
  let cachedTree: VaultTreeNode[] | null = null

  return {
    async getVaultTree() {
      const init: RequestInit | undefined =
        cachedTreeEtag && cachedTree
          ? { headers: { "If-None-Match": cachedTreeEtag } }
          : undefined
      const res = await fetch(`${baseUrl}/api/vault/tree`, init)
      if (res.status === 304 && cachedTree) {
        const nextEtag = res.headers?.get?.("etag") ?? null
        if (nextEtag) cachedTreeEtag = nextEtag
        return cachedTree
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: res.statusText }))
        throw new Error(body.error || `HTTP ${res.status}`)
      }
      const data = (await res.json()) as { tree: VaultTreeNode[] }
      const etag = res.headers?.get?.("etag") ?? null
      if (etag) {
        cachedTreeEtag = etag
        cachedTree = data.tree
      } else {
        cachedTreeEtag = null
        cachedTree = null
      }
      return data.tree
    },
    async searchVault(query, caseSensitive = false, signal) {
      if (!query.trim()) return []
      const data = await fetchJson<{ results: VaultSearchResult[] }>(
        `${baseUrl}/api/vault/search?q=${encodeURIComponent(query)}&caseSensitive=${caseSensitive ? "1" : "0"}`,
        signal ? { signal } : undefined
      )
      return data.results
    },
    async getDocument(docPath) {
      return fetchJson<DocumentPayload>(
        `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`
      )
    },
    async createDocument(input) {
      return fetchJson<DocumentPayload>(`${baseUrl}/api/documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
    },
    async saveDocument(docPath, input) {
      return fetchJson<DocumentPayload>(
        `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        }
      )
    },
    async deleteDocument(docPath) {
      await fetchJson(
        `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}`,
        { method: "DELETE" }
      )
    },
    async listRevisions(docPath) {
      const data = await fetchJson<{ revisions: RevisionSummary[] }>(
        `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(docPath)}`
      )
      return data.revisions
    },
    async getRevision(id) {
      const data = await fetchJson<{ revision: RevisionDetail }>(
        `${baseUrl}/api/documents/revisions/${id}`
      )
      return data.revision
    },
    async createRevision(docPath, input) {
      const data = await fetchJson<{ revision: RevisionSummary | null }>(
        `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(docPath)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        }
      )
      return data.revision
    },
    async restoreRevision(id, docPath, author) {
      return fetchJson<DocumentPayload>(
        `${baseUrl}/api/documents/revisions/${id}/restore?path=${encodeURIComponent(docPath)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ author }),
        }
      )
    },
    async uploadAsset(file) {
      const form = new FormData()
      form.append("file", file)
      return fetchJson<{ path: string; name: string }>(
        `${baseUrl}/api/assets`,
        {
          method: "POST",
          body: form,
        }
      )
    },
    assetUrl(ref) {
      const clean = ref.replace(/^\/+/, "")
      return `${baseUrl}/api/assets/${encodeURIComponent(clean)}`
    },
    async listTyperProfiles() {
      const data = await fetchJson<{ profiles: StoredTyperProfile[] }>(
        `${baseUrl}/api/typer/profiles`
      )
      return data.profiles
    },
    async importTyperProfile(input) {
      await fetchJson(`${baseUrl}/api/typer/profiles`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
    },
    async activateTyperProfile(id) {
      await fetchJson(
        `${baseUrl}/api/typer/profiles/${encodeURIComponent(id)}/activate`,
        { method: "PUT" }
      )
    },
    async listPluginConfigs() {
      const data = await fetchJson<{ plugins: PluginConfigState[] }>(
        `${baseUrl}/api/plugins`
      )
      return data.plugins
    },
    async savePluginConfig(id, input) {
      await fetchJson(`${baseUrl}/api/plugins/${encodeURIComponent(id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
    },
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
    })
  }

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
      for (const [docPath, content] of docs.entries()) {
        const lines = content.split("\n")
        const matches: VaultSearchMatch[] = []
        lines.forEach((line, idx) => {
          const hay = caseSensitive ? line : line.toLowerCase()
          if (hay.includes(cmp)) {
            matches.push({ line: idx + 1, text: line.trim() })
          }
        })
        if (matches.length > 0) results.push({ path: docPath, matches })
      }
      return results.sort((a, b) => a.path.localeCompare(b.path))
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
      revList.unshift({
        id: nextRevId++,
        doc_path: target,
        message: input.snapshotMessage ?? "Created document",
        author: input.author ?? "user",
        content: input.content,
        content_hash: `${target}:${input.content.length}`,
        created_at: Date.now(),
        bytes: input.content.length,
        lines: input.content.split("\n").length,
      })
      revisions.set(target, revList)
      return {
        path: target,
        content: input.content,
        kind: isComicScript(input.content) ? "script" : "note",
        revisionCount: revList.length,
      }
    },
    async saveDocument(docPath, input) {
      docs.set(docPath, input.content)
      if (input.snapshotMessage) {
        const revList = revisions.get(docPath) ?? []
        revList.unshift({
          id: nextRevId++,
          doc_path: docPath,
          message: input.snapshotMessage,
          author: input.author ?? "user",
          content: input.content,
          content_hash: `${docPath}:${input.content.length}`,
          created_at: Date.now(),
          bytes: input.content.length,
          lines: input.content.split("\n").length,
        })
        revisions.set(docPath, revList)
      }
      return {
        path: docPath,
        content: input.content,
        kind: isComicScript(input.content) ? "script" : "note",
        revisionCount: (revisions.get(docPath) ?? []).length,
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
      list.unshift({
        id: nextRevId++,
        doc_path: docPath,
        message: `Restored from #${id}`,
        author,
        content: target.content,
        content_hash: target.content_hash,
        created_at: Date.now(),
        bytes: target.content.length,
        lines: target.content.split("\n").length,
      })
      return {
        path: docPath,
        content: target.content,
        kind: isComicScript(target.content) ? "script" : "note",
        revisionCount: list.length,
      }
    },
    async uploadAsset(file) {
      return { path: `assets/${file.name}`, name: file.name }
    },
    assetUrl(ref) {
      return `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='120'><rect width='200' height='120' fill='%23eee'/><text x='16' y='64' font-size='14' fill='%23333'>${encodeURIComponent(ref)}</text></svg>`
    },
    async listTyperProfiles() {
      return profiles
    },
    async importTyperProfile(input) {
      const parsed = parseTyperExport(input.json, input.name)
      if (input.activate) {
        for (const p of profiles) p.active = false
      }
      profiles.push({ ...parsed, active: Boolean(input.activate) })
    },
    async activateTyperProfile(id) {
      for (const p of profiles) {
        p.active = p.id === id
      }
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
