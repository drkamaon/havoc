import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import type { Stats } from "node:fs"
import { createReadStream, existsSync } from "node:fs"
import { lstat, readFile, realpath } from "node:fs/promises"
import path from "node:path"
import { Readable } from "node:stream"
import {
  MAX_TYPER_PROFILE_ID_BYTES,
  MAX_TYPER_PROFILE_NAME_BYTES,
  normalizeNewlines,
  parseTyperExport,
  type TyperProfile,
} from "@havoc/shared"
import { Hono, type Context } from "hono"
import { bodyLimit } from "hono/body-limit"
import { compress } from "hono/compress"
import { cors } from "hono/cors"
import { secureHeaders } from "hono/secure-headers"
import { exceedsMaxYjsDocBytes, type CollabHub } from "./collab.js"
import { decodeDiskTextWithMeta, diskBytesSha256 } from "./diskFormat.js"
import { isOriginAllowed, resolveAllowedOrigin, type ServerConfig } from "./config.js"
import {
  assertValidAuthor,
  assertValidRevisionMessage,
  clampUtf8Bytes,
  computeRevisionEntryBytes,
  computeTyperProfileStoredBytes,
  MAX_REVISION_MESSAGE_BYTES,
  RevisionQuotaError,
  TyperProfileQuotaError,
  ValidationError,
  type DocumentRow,
  type HavocDatabase,
} from "./db.js"
import {
  assertVaultDocumentExistsAsync,
  buildVaultTreeWithMetaAsync,
  deleteVaultDocumentLockedAsync,
  ExternalEditGuardError,
  findAssetPathAsync,
  readResolvedVaultDocumentAsync,
  readVaultDocumentAsync,
  requireMarkdownPath,
  searchVaultDocumentsAsync,
  statVaultDocumentAsync,
  VaultError,
  writeVaultAssetWithQuotaAsync,
  writeVaultDocumentWithQuotaAsync,
} from "./vault.js"

const MIME_MAP: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
}

/** Uploads may only overwrite raster page images; SVG stays read-only. */
const UPLOAD_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"])

const STATIC_CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
}

const ASSET_CACHE_CONTROL = "private, max-age=60, must-revalidate"
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable"
const HTML_CACHE_CONTROL = "no-cache"

type FileValidatorHeaders = Record<string, string>

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"])
const MAX_SEARCH_QUERY_CHARS = 256

function sanitizeNodeError(err: unknown): {
  status: 400 | 403 | 404 | 409 | 413 | 422 | 500 | 507
  code: string
  message: string
} {
  if (err instanceof ExternalEditGuardError) {
    if (err.cause !== undefined) {
      const inner = sanitizeNodeError(err.cause)
      if (inner.status !== 500) return inner
    }
    if (/exceeds .* bytes/i.test(err.message)) {
      return { status: 413, code: "EXTERNAL_EDIT_TOO_LARGE", message: err.message }
    }
    if (/not valid UTF-8/i.test(err.message)) {
      return { status: 422, code: "EXTERNAL_EDIT_INVALID_UTF8", message: err.message }
    }
    return { status: 409, code: "EXTERNAL_EDIT_GUARD_REFUSED", message: err.message }
  }
  if (err instanceof VaultError) {
    return {
      status: err.status as 400 | 403 | 404 | 409 | 413 | 422 | 500 | 507,
      code: err.code,
      message: err.message,
    }
  }
  if (err instanceof ValidationError) {
    return {
      status: 400,
      code: err.code,
      message: err.message,
    }
  }
  if (err instanceof RevisionQuotaError || err instanceof TyperProfileQuotaError) {
    return {
      status: 507,
      code: err.code,
      message: err.message,
    }
  }
  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as NodeJS.ErrnoException).code)
      : undefined
  switch (code) {
    case "ENOENT":
      return { status: 404, code: "NOT_FOUND", message: "Resource not found" }
    case "ENOTDIR":
    case "EISDIR":
    case "EINVAL":
    case "ENAMETOOLONG":
      return { status: 400, code: "INVALID_PATH", message: "Invalid vault path" }
    case "EEXIST":
      return { status: 409, code: "ALREADY_EXISTS", message: "Resource already exists" }
    case "EACCES":
    case "EPERM":
      return { status: 403, code: "FORBIDDEN", message: "Vault path is not accessible" }
    default:
      return {
        status: 500,
        code: "INTERNAL_ERROR",
        message: "Internal server error",
      }
  }
}

function respondWithSafeError(c: Context, err: unknown): Response {
  const safe = sanitizeNodeError(err)
  return c.json({ error: safe.message, code: safe.code }, safe.status)
}

function weakEtag(fileStat: Stats): string {
  return `W/"${fileStat.size.toString(16)}-${Math.trunc(fileStat.mtimeMs).toString(16)}"`
}

function computeDocumentMetadataEtag(
  relPath: string,
  fileStat: Stats,
  row: DocumentRow | undefined,
  revisionCount: number
): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        relPath,
        fileStat.size,
        fileStat.mtimeMs,
        fileStat.ctimeMs,
        fileStat.ino,
        row?.updated_at ?? 0,
        row?.last_author ?? "",
        row?.title ?? "",
        row?.kind ?? "",
        row?.frontmatter_json ?? "",
        revisionCount,
      ])
    )
    .digest("hex")
    .slice(0, 24)
  return `W/"${digest}"`
}

type StaticFileResolution =
  | { status: "ok"; absPath: string; fileStat: Stats }
  | { status: "missing" }
  | { status: "forbidden" }

function isStrictlyInsideDir(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(rootDir, targetPath)
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel)
}

async function resolveSafeStaticFile(
  realDistRoot: string,
  candidate: string
): Promise<StaticFileResolution> {
  const rel = path.relative(realDistRoot, candidate)
  if (rel === "") return { status: "missing" }
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return { status: "forbidden" }
  }

  const segments = rel.split(path.sep).filter(Boolean)
  let current = realDistRoot
  let finalStat: Stats | null = null

  for (let i = 0; i < segments.length; i++) {
    current = path.join(current, segments[i])
    let st: Stats
    try {
      st = await lstat(current)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === "ENOENT" || code === "ENOTDIR") {
        return { status: "missing" }
      }
      return { status: "forbidden" }
    }
    if (st.isSymbolicLink()) {
      return { status: "forbidden" }
    }
    if (i < segments.length - 1) {
      if (!st.isDirectory()) return { status: "missing" }
    } else {
      if (!st.isFile()) return { status: "missing" }
      finalStat = st
    }
  }

  if (!finalStat) return { status: "missing" }

  let realTarget: string
  try {
    realTarget = await realpath(current)
  } catch {
    return { status: "forbidden" }
  }
  if (!isStrictlyInsideDir(realDistRoot, realTarget)) {
    return { status: "forbidden" }
  }
  return { status: "ok", absPath: realTarget, fileStat: finalStat }
}

async function lstatRegularFileAsync(absPath: string): Promise<Stats | null> {
  try {
    const fileStat = await lstat(absPath)
    return !fileStat.isSymbolicLink() && fileStat.isFile() ? fileStat : null
  } catch {
    return null
  }
}

function stripWeak(tag: string): string {
  return tag.trim().replace(/^W\//, "")
}

function matchesIfNoneMatch(
  ifNoneMatch: string | undefined,
  etag: string
): boolean {
  if (!ifNoneMatch) return false
  const target = stripWeak(etag)
  return ifNoneMatch.split(",").some((candidate) => {
    const tag = candidate.trim()
    return tag === "*" || stripWeak(tag) === target
  })
}

/**
 * Evaluates `If-None-Match` (preferred) and `If-Modified-Since` for the given
 * validator pair. Everything is compared at HTTP second precision.
 */
function isNotModified(
  c: Context,
  etag: string,
  mtimeMs: number
): boolean {
  const ifNoneMatch = c.req.header("if-none-match")
  if (ifNoneMatch) {
    return matchesIfNoneMatch(ifNoneMatch, etag)
  }
  const ifModifiedSince = c.req.header("if-modified-since")
  if (ifModifiedSince) {
    const since = Date.parse(ifModifiedSince)
    if (!Number.isNaN(since)) {
      return Math.floor(mtimeMs / 1000) <= Math.floor(since / 1000)
    }
  }
  return false
}

function fileHeaders(
  fileStat: Stats,
  contentType: string | null,
  cacheControl: string
): FileValidatorHeaders {
  const headers: FileValidatorHeaders = {
    "Cache-Control": cacheControl,
    ETag: weakEtag(fileStat),
    "Last-Modified": fileStat.mtime.toUTCString(),
    Vary: "Accept-Encoding",
  }
  if (contentType) headers["Content-Type"] = contentType
  return headers
}

function streamFileResponse(
  absPath: string,
  fileStat: Stats,
  headers: FileValidatorHeaders
): Response {
  const streamHeaders: FileValidatorHeaders = {
    ...headers,
    "Content-Length": String(fileStat.size),
  }
  const body = Readable.toWeb(
    createReadStream(absPath)
  ) as unknown as ReadableStream
  return new Response(body, { status: 200, headers: streamHeaders })
}

export function createApp(deps: {
  config: ServerConfig
  db: HavocDatabase
  collab: CollabHub
}): Hono {
  const { config, db, collab } = deps
  const allowedPluginIds = new Set(config.allowedPluginIds)
  const vaultQuotas = {
    maxVaultDocuments: config.maxVaultDocuments,
    maxVaultAssets: config.maxVaultAssets,
    maxVaultDirectories: config.maxVaultDirectories,
    maxVaultTotalBytes: config.maxVaultTotalBytes,
  }
  const maxConcurrentSearches = Math.max(1, config.maxConcurrentSearches)
  let inFlightSearches = 0
  const maxConcurrentAssetUploads = Math.max(
    1,
    config.maxConcurrentAssetUploads
  )
  let inFlightAssetUploads = 0
  const app = new Hono()

  // `overwrite: false` keeps handler-authored headers such as the SVG
  // `Content-Security-Policy: sandbox` while still applying the defaults to
  // every response that does not set them. CORP/HSTS defaults are disabled so
  // cross-port Vite dev previews and Tailscale hosts keep working.
  app.use(
    "*",
    secureHeaders({
      xFrameOptions: "DENY",
      xContentTypeOptions: "nosniff",
      contentSecurityPolicy: { frameAncestors: ["'none'"] },
      crossOriginResourcePolicy: false,
      strictTransportSecurity: false,
      overwrite: false,
    })
  )
  app.use(
    "*",
    cors({
      origin: (origin, c) =>
        resolveAllowedOrigin(origin, c.req.header("host"), config.allowedOrigins),
      exposeHeaders: ["ETag"],
    })
  )
  app.use("*", async (c, next) => {
    if (MUTATING_METHODS.has(c.req.method.toUpperCase())) {
      const origin = c.req.header("origin")
      if (
        origin !== undefined &&
        !isOriginAllowed(origin, c.req.header("host"), config.allowedOrigins)
      ) {
        return c.json(
          { error: "Origin not allowed", code: "FORBIDDEN_ORIGIN" },
          403
        )
      }
    }
    await next()
  })
  app.use("*", compress())

  app.onError((err, c) => respondWithSafeError(c, err))

  const jsonBodyLimit = bodyLimit({
    maxSize: config.maxJsonBodyBytes,
    onError: (c) => c.json({ error: "Payload too large" }, 413),
  })
  const assetBodyLimit = bodyLimit({
    // Multipart framing adds overhead on top of the file itself.
    maxSize: config.maxAssetUploadBytes + 1024 * 1024,
    onError: (c) => c.json({ error: "Asset upload is too large" }, 413),
  })

  app.use("/api/documents", jsonBodyLimit)
  app.use("/api/documents/*", jsonBodyLimit)
  app.use("/api/typer/profiles", jsonBodyLimit)
  app.use("/api/typer/profiles/*", jsonBodyLimit)
  app.use("/api/plugins/*", jsonBodyLimit)

  app.get("/api/health", (c) => {
    return c.json({ ok: true, timestamp: Date.now() })
  })

  app.get("/api/vault/tree", async (c) => {
    try {
      const refreshParam = c.req.query("refresh")
      const forceStat = refreshParam === "1" || refreshParam === "true"
      const { etag, jsonBuffer } = await buildVaultTreeWithMetaAsync(
        config.vaultDir,
        db,
        {
          statTtlMs: config.vaultTreeStatTtlMs,
          forceStat,
        }
      )
      c.header("ETag", etag)
      c.header("Cache-Control", "no-cache")
      if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
        return c.body(null, 304)
      }
      c.header("Content-Type", "application/json; charset=UTF-8")
      return c.body(
        new Uint8Array(
          jsonBuffer.buffer as ArrayBuffer,
          jsonBuffer.byteOffset,
          jsonBuffer.byteLength
        ),
        200
      )
    } catch (err) {
      return respondWithSafeError(c, err)
    }
  })

  app.get("/api/vault/search", async (c) => {
    const rawQuery = c.req.query("q") ?? ""
    const trimmedQuery = rawQuery.trim()
    if (!trimmedQuery) {
      return c.json(
        { error: "Missing search query", code: "INVALID_SEARCH_QUERY" },
        400
      )
    }
    if (rawQuery.length > MAX_SEARCH_QUERY_CHARS) {
      return c.json(
        {
          error: `Search query exceeds maximum length of ${MAX_SEARCH_QUERY_CHARS} characters`,
          code: "SEARCH_QUERY_TOO_LONG",
        },
        400
      )
    }
    if (inFlightSearches >= maxConcurrentSearches) {
      return c.json(
        { error: "Too many concurrent searches", code: "SEARCH_BUSY" },
        503
      )
    }
    if (c.req.raw.signal.aborted) {
      return c.json({ results: [] })
    }
    inFlightSearches++
    try {
      const caseSensitive = c.req.query("caseSensitive") === "1"
      const results = await searchVaultDocumentsAsync(
        config.vaultDir,
        db,
        trimmedQuery,
        {
          caseSensitive,
          signal: c.req.raw.signal,
        }
      )
      return c.json({ results })
    } catch (err) {
      return respondWithSafeError(c, err)
    } finally {
      inFlightSearches--
    }
  })

  app.get("/api/documents", async (c) => {
    const rawPath = c.req.query("path")
    if (!rawPath) return c.json({ error: "Missing path query parameter" }, 400)
    try {
      const clean = requireMarkdownPath(rawPath)
      const resolved = await statVaultDocumentAsync(config.vaultDir, clean)
      if (c.req.query("fields") === "sha256") {
        // Always read the same normalized disk text as the full GET. Metadata
        // alone cannot distinguish equal-size edits in the same clock tick.
        const { content } = await readResolvedVaultDocumentAsync(resolved)
        c.header("Cache-Control", "no-store")
        return c.json({ sha256: createHash("sha256").update(content).digest("hex") })
      }
      const row = db.getDocument(resolved.relPath)
      const revisionCount = db.countRevisions(resolved.relPath)
      const etag = computeDocumentMetadataEtag(
        resolved.relPath,
        resolved.stat,
        row,
        revisionCount
      )
      if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
        c.header("ETag", etag)
        c.header("Cache-Control", "no-cache")
        return c.body(null, 304)
      }
      const raw = await readFile(resolved.absPath)
      const doc = {
        path: resolved.relPath,
        ...decodeDiskTextWithMeta(raw, resolved.relPath),
      }
      if (resolved.relPath && !collab.hasActiveRoom(resolved.relPath)) {
        db.setDiskWriteHashIfUnset(
          resolved.relPath,
          diskBytesSha256(raw)
        )
      }
      c.header("ETag", etag)
      c.header("Cache-Control", "no-cache")
      return c.json({
        ...doc,
        updatedAt: row?.updated_at ?? Date.now(),
        lastAuthor: row?.last_author ?? null,
        revisionCount,
      })
    } catch (err) {
      return respondWithSafeError(c, err)
    }
  })

  app.post("/api/documents", async (c) => {
    const body = await c.req
      .json<{
        path?: string
        content?: string
        author?: string
        snapshotMessage?: string
      }>()
      .catch(() => null)
    if (!body || typeof body.path !== "string" || !body.path) {
      return c.json({ error: "Missing path" }, 400)
    }
    const rawTarget = body.path.toLowerCase().endsWith(".md")
      ? body.path
      : `${body.path}.md`
    try {
      assertValidAuthor(body.author)
      assertValidRevisionMessage(body.snapshotMessage)
      const targetPath = requireMarkdownPath(rawTarget)
      const nextContent = normalizeNewlines(body.content ?? "")
      if (exceedsMaxYjsDocBytes(nextContent, config.maxYjsDocBytes)) {
        return c.json(
          {
            error: "Document content exceeds collaborative size limit",
            code: "DOCUMENT_TOO_LARGE",
          },
          413
        )
      }
      const saved = await writeVaultDocumentWithQuotaAsync(
        config.vaultDir,
        db,
        targetPath,
        nextContent,
        vaultQuotas,
        {
          author: body.author ?? "user",
          snapshotMessage: body.snapshotMessage ?? "Created document",
          createOnly: true,
        }
      )
      const syncResult = await collab.pushExternalContent(saved.path, saved.content)
      if (!syncResult.ok) {
        return c.json(
          {
            error:
              syncResult.error ??
              "Failed to propagate restored document to collaborative room",
            code:
              syncResult.reason === "doc-too-large"
                ? "DOCUMENT_TOO_LARGE"
                : "COLLAB_SYNC_FAILED",
          },
          syncResult.reason === "doc-too-large" ? 413 : 500
        )
      }
      return c.json({ ...saved, revisionCount: db.countRevisions(saved.path) }, 201)
    } catch (err) {
      return respondWithSafeError(c, err)
    }
  })

  app.put("/api/documents", async (c) => {
    const rawPath = c.req.query("path")
    if (!rawPath) return c.json({ error: "Missing path query parameter" }, 400)
    const fields = c.req.query("fields")
    const fieldsValues = c.req.queries("fields")
    if (
      (fields !== undefined && fields !== "metadata") ||
      (fieldsValues !== undefined && fieldsValues.length > 1)
    ) {
      return c.json(
        {
          error: "Invalid fields query parameter; supported value: metadata",
          code: "INVALID_FIELDS",
        },
        400
      )
    }
    let targetPath: string
    try {
      targetPath = requireMarkdownPath(rawPath)
    } catch (err) {
      return respondWithSafeError(c, err)
    }
    const body = await c.req
      .json<{
        content?: string
        author?: string
        snapshotMessage?: string
      }>()
      .catch(() => null)
    if (!body || typeof body.content !== "string") {
      return c.json({ error: "Missing string content" }, 400)
    }
    try {
      assertValidAuthor(body.author)
      assertValidRevisionMessage(body.snapshotMessage)
      const nextContent = normalizeNewlines(body.content)
      if (exceedsMaxYjsDocBytes(nextContent, config.maxYjsDocBytes)) {
        return c.json(
          {
            error: "Document content exceeds collaborative size limit",
            code: "DOCUMENT_TOO_LARGE",
          },
          413
        )
      }
      const saved = await writeVaultDocumentWithQuotaAsync(
        config.vaultDir,
        db,
        targetPath,
        nextContent,
        vaultQuotas,
        {
          author: body.author ?? "user",
          snapshotMessage: body.snapshotMessage,
          externalGuard: {
            maxFileBytes: vaultQuotas.maxVaultTotalBytes,
            skipSnapshotOnExternalEdit: true,
            saveCopy: async (diskContent) => {
              db.createRevision({
                docPath: targetPath,
                message: "External disk edit",
                author: "disk",
                content: diskContent,
                includeContent: false,
              })
            },
          },
        }
      )
      const syncResult = await collab.pushExternalContent(saved.path, saved.content)
      if (saved.externalEditPreserved) {
        collab.notifyExternalEditPreserved(saved.path)
      }
      if (!syncResult.ok) {
        return c.json(
          {
            error:
              syncResult.error ??
              "Failed to propagate restored document to collaborative room",
            code:
              syncResult.reason === "doc-too-large"
                ? "DOCUMENT_TOO_LARGE"
                : "COLLAB_SYNC_FAILED",
            ...(saved.externalEditPreserved
              ? { externalEditPreserved: true }
              : {}),
          },
          syncResult.reason === "doc-too-large" ? 413 : 500
        )
      }
      const revisionCount = db.countRevisions(saved.path)
      if (fields === "metadata") {
        const payload = JSON.stringify({
          path: saved.path,
          kind: saved.kind,
          revisionCount,
          ...(saved.revision ? { revision: saved.revision } : {}),
          ...(saved.externalEditPreserved ? { externalEditPreserved: true } : {}),
        })
        return c.body(payload, 200, {
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(payload, "utf8")),
        })
      }
      return c.json({
        path: saved.path,
        content: saved.content,
        kind: saved.kind,
        revisionCount,
        ...(saved.revision ? { revision: saved.revision } : {}),
        ...(saved.externalEditPreserved ? { externalEditPreserved: true } : {}),
      })
    } catch (err) {
      return respondWithSafeError(c, err)
    }
  })

  app.delete("/api/documents", async (c) => {
    const rawPath = c.req.query("path")
    if (!rawPath) return c.json({ error: "Missing path query parameter" }, 400)
    try {
      const clean = requireMarkdownPath(rawPath)
      await collab.withRoomDiscarded(clean, async () => {
        await deleteVaultDocumentLockedAsync(config.vaultDir, db, clean)
      })
      return c.json({ ok: true })
    } catch (err) {
      return respondWithSafeError(c, err)
    }
  })

  app.get("/api/documents/revisions", (c) => {
    const rawPath = c.req.query("path")
    if (!rawPath) return c.json({ error: "Missing path query parameter" }, 400)
    try {
      const clean = requireMarkdownPath(rawPath)
      const revisions = db.listRevisions(clean)
      return c.json({ revisions })
    } catch (err) {
      return respondWithSafeError(c, err)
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
    const fields = c.req.query("fields")
    const fieldsValues = c.req.queries("fields")
    if (
      (fields !== undefined && fields !== "metadata") ||
      (fieldsValues !== undefined && fieldsValues.length > 1)
    ) {
      return c.json(
        {
          error: "Invalid fields query parameter; supported value: metadata",
          code: "INVALID_FIELDS",
        },
        400
      )
    }
    const body = await c.req
      .json<{
        message?: string
        author?: string
        content?: string
      }>()
      .catch(() => null)
    try {
      assertValidAuthor(body?.author)
      assertValidRevisionMessage(body?.message)
      const clean = requireMarkdownPath(rawPath)
      let content: string
      if (typeof body?.content === "string") {
        await assertVaultDocumentExistsAsync(config.vaultDir, clean)
        content = body.content
      } else {
        content = (await readVaultDocumentAsync(config.vaultDir, clean)).content
      }
      const message = body?.message?.trim() || "Manual snapshot"
      const author = body?.author?.trim() || "user"
      const entryBytes = computeRevisionEntryBytes({
        docPath: clean,
        message,
        author,
        content,
      })
      const maxSingleRevisionBytes = Math.min(
        config.maxJsonBodyBytes,
        config.maxRevisionTotalBytes
      )
      if (entryBytes > maxSingleRevisionBytes) {
        return c.json(
          {
            error: "Revision size exceeds storage quota",
            code: "REVISION_QUOTA_EXCEEDED",
          },
          entryBytes > config.maxJsonBodyBytes ? 413 : 507
        )
      }
      if (fields === "metadata") {
        const rev = db.createRevision({
          docPath: clean,
          message,
          author,
          content,
          force: true,
          includeContent: false,
        })
        const payload = JSON.stringify({ revision: rev })
        return c.body(payload, 201, {
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(payload, "utf8")),
        })
      }
      const rev = db.createRevision({
        docPath: clean,
        message,
        author,
        content,
        force: true,
      })
      return c.json({ revision: rev }, 201)
    } catch (err) {
      return respondWithSafeError(c, err)
    }
  })

  app.post("/api/documents/revisions/:id/restore", async (c) => {
    const rawPath = c.req.query("path")
    const id = Number.parseInt(c.req.param("id"), 10)
    const rev = db.getRevision(id)
    if (!rev) return c.json({ error: "Revision not found" }, 404)
    try {
      const revDocPath = requireMarkdownPath(rev.doc_path)
      if (rawPath && requireMarkdownPath(rawPath) !== revDocPath) {
        return c.json(
          { error: "Revision does not belong to requested document" },
          400
        )
      }
      const body = await c.req
        .json<{ author?: string }>()
        .catch(() => ({} as { author?: string }))
      assertValidAuthor(body?.author)
      const restorePrefix = `Restored from #${rev.id} (`
      const restoreSuffix = ")"
      const maxInnerBytes = Math.max(
        0,
        MAX_REVISION_MESSAGE_BYTES -
          Buffer.byteLength(restorePrefix, "utf8") -
          Buffer.byteLength(restoreSuffix, "utf8")
      )
      const restoreMessage =
        maxInnerBytes > 0
          ? `${restorePrefix}${clampUtf8Bytes(rev.message, maxInnerBytes)}${restoreSuffix}`
          : clampUtf8Bytes(
              `Restored from #${rev.id}`,
              MAX_REVISION_MESSAGE_BYTES
            )
      const restoreContent = normalizeNewlines(rev.content)
      if (exceedsMaxYjsDocBytes(restoreContent, config.maxYjsDocBytes)) {
        return c.json(
          {
            error: "Document content exceeds collaborative size limit",
            code: "DOCUMENT_TOO_LARGE",
          },
          413
        )
      }
      const saved = await writeVaultDocumentWithQuotaAsync(
        config.vaultDir,
        db,
        revDocPath,
        restoreContent,
        vaultQuotas,
        {
          author: body?.author ?? "user",
          snapshotMessage: restoreMessage,
          externalGuard: {
            maxFileBytes: vaultQuotas.maxVaultTotalBytes,
            skipSnapshotOnExternalEdit: true,
            saveCopy: async (diskContent) => {
              db.createRevision({
                docPath: revDocPath,
                message: "External disk edit",
                author: "disk",
                content: diskContent,
                includeContent: false,
              })
            },
          },
        }
      )
      const syncResult = await collab.pushExternalContent(saved.path, saved.content)
      if (saved.externalEditPreserved) {
        collab.notifyExternalEditPreserved(saved.path)
      }
      if (!syncResult.ok) {
        return c.json(
          {
            error:
              syncResult.error ??
              "Failed to propagate restored document to collaborative room",
            code:
              syncResult.reason === "doc-too-large"
                ? "DOCUMENT_TOO_LARGE"
                : "COLLAB_SYNC_FAILED",
            ...(saved.externalEditPreserved
              ? { externalEditPreserved: true }
              : {}),
          },
          syncResult.reason === "doc-too-large" ? 413 : 500
        )
      }
      return c.json({
        path: saved.path,
        content: saved.content,
        kind: saved.kind,
        revisionCount: db.countRevisions(saved.path),
        ...(saved.revision ? { revision: saved.revision } : {}),
        ...(saved.externalEditPreserved ? { externalEditPreserved: true } : {}),
      })
    } catch (err) {
      return respondWithSafeError(c, err)
    }
  })

  app.get("/api/assets/*", async (c) => {
    let requested: string
    try {
      requested = decodeURIComponent(c.req.path.slice("/api/assets/".length))
    } catch {
      return c.json({ error: "Invalid asset path" }, 400)
    }
    if (!requested) return c.json({ error: "Missing asset path" }, 400)

    try {
      const found = await findAssetPathAsync(config.vaultDir, requested)
      const fileStat = found ? await lstatRegularFileAsync(found) : null
      if (!found || !fileStat) return c.json({ error: "Asset not found" }, 404)

      const ext = path.extname(found).toLowerCase()
      const mime = MIME_MAP[ext] ?? "application/octet-stream"
      const headers = fileHeaders(fileStat, mime, ASSET_CACHE_CONTROL)
      if (ext === ".svg") {
        // Uploads never accept SVG, but pre-existing files still must not run
        // script when opened directly.
        headers["X-Content-Type-Options"] = "nosniff"
        headers["Content-Security-Policy"] = "sandbox"
        headers["Content-Disposition"] = "attachment"
      }

      if (isNotModified(c, headers.ETag, fileStat.mtimeMs)) {
        delete headers["Content-Type"]
        return new Response(null, { status: 304, headers })
      }
      return streamFileResponse(found, fileStat, headers)
    } catch (err) {
      return respondWithSafeError(c, err)
    }
  })

  app.post(
    "/api/assets",
    async (c, next) => {
      if (inFlightAssetUploads >= maxConcurrentAssetUploads) {
        return c.json(
          { error: "Too many concurrent asset uploads", code: "UPLOAD_BUSY" },
          503
        )
      }
      inFlightAssetUploads++
      try {
        await next()
      } finally {
        inFlightAssetUploads--
      }
    },
    assetBodyLimit,
    async (c) => {
      const form = await c.req.formData().catch(() => null)
      if (!form) return c.json({ error: "Invalid multipart body" }, 400)
      const file = form.get("file")
      if (!(file instanceof File)) {
        return c.json({ error: "Missing multipart file field" }, 400)
      }
      const targetName = path.posix
        .basename(file.name.replace(/\\/g, "/"))
        .trim()
      const ext = path.extname(targetName).toLowerCase()
      if (
        !targetName ||
        targetName.startsWith(".") ||
        !UPLOAD_EXTENSIONS.has(ext)
      ) {
        return c.json(
          {
            error:
              "Unsupported asset type: only .png, .jpg, .jpeg, .webp and .gif uploads are allowed",
          },
          400
        )
      }
      if (file.size > config.maxAssetUploadBytes) {
        return c.json({ error: "Asset upload is too large" }, 413)
      }
      try {
        const relPath = `assets/${targetName}`
        const bytes = new Uint8Array(await file.arrayBuffer())
        if (bytes.byteLength > config.maxAssetUploadBytes) {
          return c.json({ error: "Asset upload is too large" }, 413)
        }
        const resolved = await writeVaultAssetWithQuotaAsync(
          config.vaultDir,
          relPath,
          bytes,
          vaultQuotas
        )
        return c.json({ path: resolved.relPath, name: targetName }, 201)
      } catch (err) {
        return respondWithSafeError(c, err)
      }
    }
  )

  app.get("/api/typer/profiles", (c) => {
    const rows = db.listTyperProfileSummaries()
    const profiles = rows.map((row) => {
      const summary = JSON.parse(row.summary_json!) as TyperProfile
      return {
        ...summary,
        id: row.id,
        name: row.name,
        active: row.active === 1,
        updatedAt: row.updated_at,
      }
    })
    return c.json({ profiles })
  })

  app.post("/api/typer/profiles", async (c) => {
    const body = await c.req
      .json<{
        name?: unknown
        json?: unknown
        activate?: boolean
      }>()
      .catch(() => null)
    if (!body?.json) return c.json({ error: "Missing json payload" }, 400)
    if (body.name !== undefined) {
      if (typeof body.name !== "string") {
        return c.json(
          {
            error: "TypeR profile name must be a string",
            code: "INVALID_TYPER_PROFILE_NAME",
          },
          400
        )
      }
      if (Buffer.byteLength(body.name, "utf8") > MAX_TYPER_PROFILE_NAME_BYTES) {
        return c.json(
          {
            error: `TypeR profile name exceeds maximum length of ${MAX_TYPER_PROFILE_NAME_BYTES} bytes`,
            code: "TYPER_PROFILE_NAME_TOO_LONG",
          },
          400
        )
      }
    }
    let jsonStr: string
    try {
      jsonStr =
        typeof body.json === "string" ? body.json : JSON.stringify(body.json)
    } catch {
      return c.json({ error: "Invalid TypeR profile payload" }, 400)
    }
    if (Buffer.byteLength(jsonStr, "utf8") > config.maxTyperProfileBytes) {
      return c.json(
        { error: "TypeR profile payload too large", code: "PAYLOAD_TOO_LARGE" },
        413
      )
    }
    try {
      const requestedName =
        typeof body.name === "string" ? body.name.trim() : undefined
      const parsed = parseTyperExport(jsonStr, requestedName || undefined)
      if (Buffer.byteLength(parsed.name, "utf8") > MAX_TYPER_PROFILE_NAME_BYTES) {
        return c.json(
          {
            error: `TypeR profile name exceeds maximum length of ${MAX_TYPER_PROFILE_NAME_BYTES} bytes`,
            code: "TYPER_PROFILE_NAME_TOO_LONG",
          },
          400
        )
      }
      const name = requestedName || parsed.name
      if (Buffer.byteLength(name, "utf8") > MAX_TYPER_PROFILE_NAME_BYTES) {
        return c.json(
          {
            error: `TypeR profile name exceeds maximum length of ${MAX_TYPER_PROFILE_NAME_BYTES} bytes`,
            code: "TYPER_PROFILE_NAME_TOO_LONG",
          },
          400
        )
      }
      const id =
        parsed.id || `profile_${Math.random().toString(36).slice(2, 8)}`
      if (Buffer.byteLength(id, "utf8") > MAX_TYPER_PROFILE_ID_BYTES) {
        return c.json(
          {
            error: `TypeR profile ID exceeds maximum length of ${MAX_TYPER_PROFILE_ID_BYTES} bytes`,
            code: "TYPER_PROFILE_ID_TOO_LONG",
          },
          400
        )
      }
      const summaryJson = JSON.stringify({ ...parsed, id, name })
      const totalStoredBytes = computeTyperProfileStoredBytes({
        id,
        name,
        jsonData: jsonStr,
        summaryJson,
      })
      if (totalStoredBytes > config.maxTyperProfileBytes) {
        return c.json(
          { error: "TypeR profile payload too large", code: "PAYLOAD_TOO_LARGE" },
          413
        )
      }
      if (
        !db.hasTyperProfile(id) &&
        db.countTyperProfiles() >= config.maxTyperProfiles
      ) {
        return c.json(
          {
            error: "Maximum number of TypeR profiles reached",
            code: "TYPER_PROFILE_LIMIT",
          },
          429
        )
      }
      const stored = db.upsertTyperProfile({
        id,
        name,
        jsonData: jsonStr,
        summaryJson,
        active: body.activate ?? true,
      })
      return c.json(
        {
          ok: true,
          id,
          profile: {
            ...parsed,
            id,
            name,
            active: stored.active,
            updatedAt: stored.updatedAt,
          },
        },
        201
      )
    } catch (err) {
      if (
        err instanceof TyperProfileQuotaError ||
        err instanceof ValidationError
      ) {
        return respondWithSafeError(c, err)
      }
      return c.json(
        {
          error:
            err instanceof Error ? err.message : "Invalid TypeR profile payload",
        },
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
    if (!allowedPluginIds.has(id)) {
      return c.json({ error: "Unknown plugin", code: "UNKNOWN_PLUGIN" }, 404)
    }
    const body = await c.req
      .json<{
        enabled?: boolean
        settings?: Record<string, unknown>
      }>()
      .catch(() => null)
    if (!body) return c.json({ error: "Invalid JSON body" }, 400)
    let settingsJson: string | undefined
    if (body.settings !== undefined) {
      if (
        typeof body.settings !== "object" ||
        body.settings === null ||
        Array.isArray(body.settings)
      ) {
        return c.json({ error: "Plugin settings must be a JSON object" }, 400)
      }
      settingsJson = JSON.stringify(body.settings)
      if (Buffer.byteLength(settingsJson, "utf8") > config.maxPluginSettingsBytes) {
        return c.json(
          {
            error: "Plugin settings payload too large",
            code: "PAYLOAD_TOO_LARGE",
          },
          413
        )
      }
    }
    db.upsertPluginConfig(id, body.enabled ?? true, settingsJson)
    return c.json({ ok: true })
  })

  if (process.env.NODE_ENV === "production" && existsSync(config.webDistDir)) {
    const distRoot = path.resolve(config.webDistDir)
    let realDistRootPromise: Promise<string | null> | null = null
    const getRealDistRoot = (): Promise<string | null> => {
      if (!realDistRootPromise) {
        realDistRootPromise = realpath(distRoot).catch(() => null)
      }
      return realDistRootPromise
    }

    app.on(["GET", "HEAD"], "*", async (c) => {
      const realDistRoot = await getRealDistRoot()
      if (!realDistRoot) return c.text("Not Found", 404)

      let decodedPath: string
      try {
        decodedPath = decodeURIComponent(c.req.path)
      } catch {
        return c.text("Bad Request", 400)
      }
      if (decodedPath.includes("\0")) {
        return c.text("Forbidden", 403)
      }

      const assetsRoot = path.join(realDistRoot, "assets")
      const indexHtml = path.join(realDistRoot, "index.html")
      const reqPath = decodedPath === "/" ? "/index.html" : decodedPath
      const candidate = path.resolve(realDistRoot, `.${reqPath}`)

      let resolved: StaticFileResolution
      let servedCandidate = false
      if (candidate !== indexHtml) {
        const candidateRes = await resolveSafeStaticFile(realDistRoot, candidate)
        if (candidateRes.status === "forbidden") {
          return c.text("Forbidden", 403)
        }
        if (candidateRes.status === "ok") {
          resolved = candidateRes
          servedCandidate = true
        } else {
          resolved = await resolveSafeStaticFile(realDistRoot, indexHtml)
        }
      } else {
        resolved = await resolveSafeStaticFile(realDistRoot, indexHtml)
      }

      if (resolved.status === "forbidden") {
        return c.text("Forbidden", 403)
      }
      if (resolved.status !== "ok") {
        return c.text("Not Found", 404)
      }

      const target = resolved.absPath
      const fileStat = resolved.fileStat
      const ext = path.extname(target).toLowerCase()
      const isHashedAsset =
        servedCandidate &&
        (target === assetsRoot || target.startsWith(`${assetsRoot}${path.sep}`))
      const headers = fileHeaders(
        fileStat,
        STATIC_CONTENT_TYPES[ext] ?? "application/octet-stream",
        isHashedAsset ? IMMUTABLE_CACHE_CONTROL : HTML_CACHE_CONTROL
      )

      if (isNotModified(c, headers.ETag, fileStat.mtimeMs)) {
        delete headers["Content-Type"]
        return new Response(null, { status: 304, headers })
      }
      if (c.req.method === "HEAD") {
        headers["Content-Length"] = String(fileStat.size)
        return new Response(null, { status: 200, headers })
      }
      return streamFileResponse(target, fileStat, headers)
    })
  }

  return app
}
