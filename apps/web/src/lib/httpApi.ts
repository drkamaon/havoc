import type { TyperProfile } from "@havoc/shared/typer"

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

export type SaveDocumentResponse = {
  path: string
  kind: DocumentPayload["kind"]
  revisionCount?: number
}

export interface RevisionSummary {
  id: number
  doc_path: string
  message: string
  author: string
  content_hash?: string
  created_at: number
  bytes: number
  lines: number
}

export interface RevisionDetail extends RevisionSummary {
  content: string
  content_hash: string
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
  searchVault(
    query: string,
    caseSensitive?: boolean,
    signal?: AbortSignal
  ): Promise<VaultSearchResult[]>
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
  ): Promise<SaveDocumentResponse>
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
      return fetchJson<SaveDocumentResponse>(
        `${baseUrl}/api/documents?path=${encodeURIComponent(docPath)}&fields=metadata`,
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
        `${baseUrl}/api/documents/revisions?path=${encodeURIComponent(docPath)}&fields=metadata`,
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
