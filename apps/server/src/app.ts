import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { parseTyperExport } from "@havoc/shared"
import { Hono } from "hono"
import { cors } from "hono/cors"
import type { CollabHub } from "./collab.js"
import type { ServerConfig } from "./config.js"
import type { HavocDatabase } from "./db.js"
import {
  buildVaultTree,
  deleteVaultDocument,
  findAssetPath,
  normalizeRelPath,
  readVaultDocument,
  resolveVaultPath,
  searchVaultDocuments,
  writeVaultDocument,
} from "./vault.js"

const MIME_MAP: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
}

export function createApp(deps: {
  config: ServerConfig
  db: HavocDatabase
  collab: CollabHub
}): Hono {
  const { config, db, collab } = deps
  const app = new Hono()

  app.use("*", cors())

  app.get("/api/health", (c) => {
    return c.json({
      ok: true,
      vaultDir: config.vaultDir,
      timestamp: Date.now(),
    })
  })

  app.get("/api/vault/tree", (c) => {
    const tree = buildVaultTree(config.vaultDir, db)
    return c.json({ tree })
  })

  app.get("/api/vault/search", (c) => {
    const q = c.req.query("q") ?? ""
    const caseSensitive = c.req.query("caseSensitive") === "1"
    const results = searchVaultDocuments(config.vaultDir, q, { caseSensitive })
    return c.json({ results })
  })

  app.get("/api/documents", (c) => {
    const rawPath = c.req.query("path")
    if (!rawPath) return c.json({ error: "Missing path query parameter" }, 400)
    try {
      const doc = readVaultDocument(config.vaultDir, rawPath)
      const row = db.getDocument(doc.path)
      return c.json({
        ...doc,
        updatedAt: row?.updated_at ?? Date.now(),
        lastAuthor: row?.last_author ?? null,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return c.json({ error: msg }, msg.includes("Invalid") || msg.includes("escapes") ? 400 : 404)
    }
  })

  app.post("/api/documents", async (c) => {
    const body = await c.req.json<{
      path?: string
      content?: string
      author?: string
      snapshotMessage?: string
    }>()
    if (!body.path) return c.json({ error: "Missing path" }, 400)
    const targetPath = body.path.endsWith(".md") ? body.path : `${body.path}.md`
    try {
      const saved = writeVaultDocument(
        config.vaultDir,
        db,
        targetPath,
        body.content ?? "",
        {
          author: body.author ?? "user",
          snapshotMessage: body.snapshotMessage ?? "Created document",
        }
      )
      collab.pushExternalContent(saved.path, saved.content)
      return c.json(saved, 201)
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400
      )
    }
  })

  app.put("/api/documents", async (c) => {
    const rawPath = c.req.query("path")
    if (!rawPath) return c.json({ error: "Missing path query parameter" }, 400)
    const body = await c.req.json<{
      content?: string
      author?: string
      snapshotMessage?: string
    }>()
    if (typeof body.content !== "string") {
      return c.json({ error: "Missing string content" }, 400)
    }
    try {
      const saved = writeVaultDocument(
        config.vaultDir,
        db,
        rawPath,
        body.content,
        {
          author: body.author ?? "user",
          snapshotMessage: body.snapshotMessage,
        }
      )
      collab.pushExternalContent(saved.path, saved.content)
      return c.json(saved)
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400
      )
    }
  })

  app.delete("/api/documents", (c) => {
    const rawPath = c.req.query("path")
    if (!rawPath) return c.json({ error: "Missing path query parameter" }, 400)
    try {
      deleteVaultDocument(config.vaultDir, db, rawPath)
      return c.json({ ok: true })
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400
      )
    }
  })

  app.get("/api/documents/revisions", (c) => {
    const rawPath = c.req.query("path")
    if (!rawPath) return c.json({ error: "Missing path query parameter" }, 400)
    try {
      const clean = normalizeRelPath(rawPath)
      const revisions = db.listRevisions(clean)
      return c.json({ revisions })
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400
      )
    }
  })

  app.get("/api/documents/revisions/:id", (c) => {
    const id = Number.parseInt(c.req.param("id"), 10)
    const rev = db.getRevision(id)
    if (!rev) return c.json({ error: "Revision not found" }, 404)
    return c.json({ revision: rev })
  })

  app.post("/api/documents/revisions", async (c) => {
    const rawPath = c.req.query("path")
    if (!rawPath) return c.json({ error: "Missing path query parameter" }, 400)
    const body = await c.req.json<{
      message?: string
      author?: string
      content?: string
    }>()
    try {
      const clean = normalizeRelPath(rawPath)
      const content =
        typeof body.content === "string"
          ? body.content
          : readVaultDocument(config.vaultDir, clean).content
      const rev = db.createRevision({
        docPath: clean,
        message: body.message?.trim() || "Manual snapshot",
        author: body.author?.trim() || "user",
        content,
        force: true,
      })
      return c.json({ revision: rev }, 201)
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400
      )
    }
  })

  app.post("/api/documents/revisions/:id/restore", async (c) => {
    const rawPath = c.req.query("path")
    const id = Number.parseInt(c.req.param("id"), 10)
    const rev = db.getRevision(id)
    if (!rev) return c.json({ error: "Revision not found" }, 404)
    if (rawPath && normalizeRelPath(rawPath) !== rev.doc_path) {
      return c.json({ error: "Revision does not belong to requested document" }, 400)
    }
    const body = await c.req.json<{ author?: string }>().catch(() => ({} as { author?: string }))
    const saved = writeVaultDocument(
      config.vaultDir,
      db,
      rev.doc_path,
      rev.content,
      {
        author: body.author ?? "user",
        snapshotMessage: `Restored from #${rev.id} (${rev.message})`,
      }
    )
    collab.pushExternalContent(saved.path, saved.content)
    return c.json(saved)
  })

  app.get("/api/assets/*", (c) => {
    const requested = decodeURIComponent(c.req.path.slice("/api/assets/".length))
    if (!requested) return c.json({ error: "Missing asset path" }, 400)
    const found = findAssetPath(config.vaultDir, requested)
    if (!found) return c.json({ error: "Asset not found" }, 404)
    const ext = path.extname(found).toLowerCase()
    const mime = MIME_MAP[ext] ?? "application/octet-stream"
    const bytes = readFileSync(found)
    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": mime,
        "Cache-Control": "no-cache",
      },
    })
  })

  app.post("/api/assets", async (c) => {
    const form = await c.req.formData()
    const file = form.get("file")
    if (!(file instanceof File)) {
      return c.json({ error: "Missing multipart file field" }, 400)
    }
    const targetName = path.posix.basename(file.name.replace(/\\/g, "/"))
    const relPath = `assets/${targetName}`
    const resolved = resolveVaultPath(config.vaultDir, relPath)
    mkdirSync(path.dirname(resolved.absPath), { recursive: true })
    const bytes = new Uint8Array(await file.arrayBuffer())
    writeFileSync(resolved.absPath, bytes)
    return c.json({ path: resolved.relPath, name: targetName }, 201)
  })

  app.get("/api/typer/profiles", (c) => {
    const rows = db.listTyperProfiles()
    const profiles = rows.map((row) => ({
      ...parseTyperExport(row.json_data, row.name),
      id: row.id,
      name: row.name,
      active: row.active === 1,
      updatedAt: row.updated_at,
    }))
    return c.json({ profiles })
  })

  app.post("/api/typer/profiles", async (c) => {
    const body = await c.req.json<{
      name?: string
      json?: unknown
      activate?: boolean
    }>()
    if (!body.json) return c.json({ error: "Missing json payload" }, 400)
    try {
      const jsonStr =
        typeof body.json === "string" ? body.json : JSON.stringify(body.json)
      const parsed = parseTyperExport(jsonStr, body.name)
      const id =
        parsed.id ||
        `profile_${Math.random().toString(36).slice(2, 8)}`
      db.upsertTyperProfile({
        id,
        name: body.name?.trim() || parsed.name,
        jsonData: jsonStr,
        active: body.activate ?? true,
      })
      return c.json({ ok: true, id, profile: parsed }, 201)
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400
      )
    }
  })

  app.put("/api/typer/profiles/:id/activate", (c) => {
    const id = c.req.param("id")
    const ok = db.activateTyperProfile(id)
    if (!ok) return c.json({ error: "Profile not found" }, 404)
    return c.json({ ok: true })
  })

  app.delete("/api/typer/profiles/:id", (c) => {
    db.deleteTyperProfile(c.req.param("id"))
    return c.json({ ok: true })
  })

  app.get("/api/plugins", (c) => {
    const configs = db.listPluginConfigs().map((row) => ({
      id: row.plugin_id,
      enabled: row.enabled === 1,
      settings: JSON.parse(row.settings_json || "{}") as Record<string, unknown>,
    }))
    return c.json({ plugins: configs })
  })

  app.put("/api/plugins/:id", async (c) => {
    const id = c.req.param("id")
    const body = await c.req.json<{
      enabled?: boolean
      settings?: Record<string, unknown>
    }>()
    db.upsertPluginConfig(
      id,
      body.enabled ?? true,
      body.settings ? JSON.stringify(body.settings) : undefined
    )
    return c.json({ ok: true })
  })

  if (process.env.NODE_ENV === "production" && existsSync(config.webDistDir)) {
    app.get("*", (c) => {
      const reqPath = c.req.path === "/" ? "/index.html" : c.req.path
      const candidate = path.resolve(config.webDistDir, `.${reqPath}`)
      const target =
        candidate.startsWith(config.webDistDir) &&
        existsSync(candidate) &&
        statSync(candidate).isFile()
          ? candidate
          : path.join(config.webDistDir, "index.html")
      const ext = path.extname(target).toLowerCase()
      const contentTypes: Record<string, string> = {
        ".html": "text/html; charset=utf-8",
        ".js": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".svg": "image/svg+xml",
        ".json": "application/json",
      }
      return new Response(readFileSync(target), {
        status: 200,
        headers: {
          "Content-Type": contentTypes[ext] ?? "application/octet-stream",
        },
      })
    })
  }

  return app
}
