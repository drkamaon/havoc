import path from "node:path"
import { fileURLToPath } from "node:url"
import { DEFAULT_VAULT_TREE_STAT_TTL_MS } from "./vault.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../../..")

const KIB = 1024
const MIB = 1024 * 1024

export const DEFAULT_ALLOWED_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:3001",
  "http://127.0.0.1:3001",
] as const

export const DEFAULT_ALLOWED_PLUGIN_IDS = [
  "obsidian-markdown",
  "typer-studio",
  "script-validator",
  "legacy-importer",
] as const

function normalizeOrigin(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed === "*" || trimmed === "null") return null
  try {
    const url = new URL(trimmed)
    if (url.protocol !== "http:" && url.protocol !== "https:") return null
    if (url.username || url.password) return null
    if (url.pathname !== "/" || url.search || url.hash) return null
    return url.origin.toLowerCase()
  } catch {
    return null
  }
}

function parseAllowedOrigins(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) {
    return [...DEFAULT_ALLOWED_ORIGINS]
  }
  const parsed = raw
    .split(",")
    .map((entry) => normalizeOrigin(entry))
    .filter((entry): entry is string => entry !== null)
  return parsed.length > 0
    ? Array.from(new Set(parsed))
    : [...DEFAULT_ALLOWED_ORIGINS]
}

/**
 * Validates a request `Origin` strictly against the configured allowlist.
 * Never trusts the client-supplied `Host` header (which would allow DNS
 * rebinding bypasses). Returns the matched origin string (suitable for
 * reflection in CORS headers) or `null`.
 */
export function resolveAllowedOrigin(
  originHeader: string | undefined,
  _hostHeader: string | undefined,
  allowedOrigins: readonly string[]
): string | null {
  if (!originHeader) return null
  const normalized = normalizeOrigin(originHeader)
  if (!normalized) return null

  for (const allowed of allowedOrigins) {
    const normalizedAllowed = normalizeOrigin(allowed)
    if (normalizedAllowed && normalizedAllowed === normalized) {
      return originHeader.trim()
    }
  }

  return null
}

export function isOriginAllowed(
  originHeader: string | undefined,
  hostHeader: string | undefined,
  allowedOrigins: readonly string[]
): boolean {
  return resolveAllowedOrigin(originHeader, hostHeader, allowedOrigins) !== null
}

function parseSqliteSynchronous(raw: string | undefined): "NORMAL" | "FULL" {
  if (!raw) return "NORMAL"
  return raw.trim().toUpperCase() === "FULL" ? "FULL" : "NORMAL"
}

function envPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function envNonNegativeInt(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined) return fallback
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return fallback
  const parsed = Number.parseInt(trimmed, 10)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback
}

export interface ServerConfig {
  port: number
  host: string
  vaultDir: string
  specDemoDir: string
  webDistDir: string
  /** Allowed browser origins for CORS and WebSocket upgrades. */
  allowedOrigins: string[]
  /** Upper bound on concurrently open collaborative rooms. */
  maxCollabRooms: number
  /** Maximum concurrent WebSocket connections per collaborative room. */
  maxConnectionsPerRoom: number
  /** Maximum concurrent WebSocket connections across the entire hub. */
  maxTotalConnections: number
  /** Maximum SyncStep1 messages accepted per room per 10s window. */
  maxRoomSyncStep1PerWindow: number
  /** Maximum SyncStep1 messages accepted across the hub per 10s window. */
  maxGlobalSyncStep1PerWindow: number
  /** Maximum WebSocket upgrade attempts accepted per room per 10s window. */
  maxRoomUpgradesPerWindow: number
  /** Maximum WebSocket upgrade attempts accepted across the hub per upgrade window. */
  maxGlobalUpgradesPerWindow: number
  /** Maximum outbound SyncStep2 bytes sent per room per 10s window. */
  maxRoomSyncStep2BytesPerWindow: number
  /** Sliding window duration (ms) for collaborative update and awareness rate limits. */
  collabUpdateWindowMs: number
  /** Maximum Yjs update/SyncStep2 frames accepted per connection per window. */
  maxUpdatesPerConnPerWindow: number
  /** Maximum Yjs update/SyncStep2 frames accepted per room per window. */
  maxUpdatesPerRoomPerWindow: number
  /** Maximum aggregate Yjs update/SyncStep2 bytes accepted per connection per window. */
  maxUpdateBytesPerConnPerWindow: number
  /** Maximum aggregate Yjs update/SyncStep2 bytes accepted per room per window. */
  maxUpdateBytesPerRoomPerWindow: number
  /** Maximum awareness frames accepted per connection per window. */
  maxAwarenessPerConnPerWindow: number
  /** Maximum awareness frames accepted per room per window. */
  maxAwarenessPerRoomPerWindow: number
  /** WebSocket frame/payload ceiling enforced by `ws`. */
  maxWsPayloadBytes: number
  /** Cumulative Yjs document byte cap per collaborative room. */
  maxYjsDocBytes: number
  /** Maximum aggregate bytes stored across all SQLite Yjs snapshots. */
  maxYjsSnapshotTotalBytes: number
  /** Quiet period (ms) before persisting a dirty Yjs snapshot to SQLite. */
  yjsSnapshotQuietMs: number
  /** Maximum dirty age (ms) before forcing a Yjs snapshot flush during continuous editing. */
  yjsSnapshotMaxAgeMs: number
  /** Accumulated dirty update bytes before forcing an immediate Yjs snapshot flush. */
  yjsSnapshotMaxBytes: number
  /** Minimum cooldown interval (ms) between automatic Yjs snapshot flushes per room. */
  yjsSnapshotMinIntervalMs: number
  /** Maximum awareness client IDs tracked per WebSocket connection. */
  maxAwarenessClientsPerConn: number
  /** Maximum UTF-8 byte length of a single awareness client state JSON payload. */
  maxAwarenessStateBytes: number
  /** Maximum aggregate UTF-8 byte length of all awareness states in a room. */
  maxRoomAwarenessBytes: number
  /** Body limit for document/JSON routes. */
  maxJsonBodyBytes: number
  /** Upload cap for `POST /api/assets`. */
  maxAssetUploadBytes: number
  /** Allowlisted built-in plugin IDs accepted by `PUT /api/plugins/:id`. */
  allowedPluginIds: string[]
  /** Maximum serialized UTF-8 byte size for plugin settings JSON. */
  maxPluginSettingsBytes: number
  /** Maximum number of TypeR profiles stored in SQLite. */
  maxTyperProfiles: number
  /** Maximum stored UTF-8 byte size per TypeR profile. */
  maxTyperProfileBytes: number
  /** Maximum aggregate UTF-8 byte size stored across all SQLite TypeR profiles. */
  maxTyperProfileTotalBytes: number
  /** Maximum retained revisions per document path. */
  maxRevisionsPerDoc: number
  /** Maximum retained revisions across the entire vault. */
  maxTotalRevisions: number
  /** Maximum aggregate UTF-8 bytes stored across all SQLite revisions. */
  maxRevisionTotalBytes: number
  /** Maximum number of markdown documents allowed in the vault. */
  maxVaultDocuments: number
  /** Maximum number of asset files allowed in the vault. */
  maxVaultAssets: number
  /** Maximum number of directories allowed in the vault. */
  maxVaultDirectories: number
  /** Maximum aggregate byte size of regular files in the vault. */
  maxVaultTotalBytes: number
  /** Maximum concurrent in-flight `/api/vault/search` requests. */
  maxConcurrentSearches: number
  /** Maximum concurrent in-flight `POST /api/assets` upload requests. */
  maxConcurrentAssetUploads: number
  /** Minimum interval (ms) between directory `stat()` sweeps for `GET /api/vault/tree` (`0` stats every request). */
  vaultTreeStatTtlMs: number
  /** SQLite WAL synchronous mode (`NORMAL` by default, or `FULL` for stricter power-loss durability). */
  sqliteSynchronous: "NORMAL" | "FULL"
}

export function loadConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const maxVaultTotalBytes =
    overrides.maxVaultTotalBytes ??
    envPositiveInt("HAVOC_MAX_VAULT_BYTES", 256 * MIB)
  const rawMaxRevisionTotalBytes =
    overrides.maxRevisionTotalBytes ??
    envPositiveInt("HAVOC_MAX_REVISION_BYTES", 64 * MIB)
  const maxRevisionTotalBytes = Math.min(
    rawMaxRevisionTotalBytes,
    maxVaultTotalBytes
  )

  return {
    port: overrides.port ?? envPositiveInt("PORT", 3001),
    host: overrides.host ?? process.env.HOST ?? "127.0.0.1",
    vaultDir:
      overrides.vaultDir ??
      path.resolve(process.env.HAVOC_VAULT_DIR ?? path.join(REPO_ROOT, "vault")),
    specDemoDir:
      overrides.specDemoDir ??
      path.resolve(
        process.env.HAVOC_SPEC_DIR ?? path.join(REPO_ROOT, ".spec/demo")
      ),
    webDistDir:
      overrides.webDistDir ??
      path.resolve(REPO_ROOT, "apps/web/dist"),
    allowedOrigins: overrides.allowedOrigins
      ? overrides.allowedOrigins
          .map((entry) => normalizeOrigin(entry))
          .filter((entry): entry is string => entry !== null)
      : parseAllowedOrigins(process.env.HAVOC_ALLOWED_ORIGINS),
    maxCollabRooms:
      overrides.maxCollabRooms ?? envPositiveInt("HAVOC_MAX_COLLAB_ROOMS", 64),
    maxConnectionsPerRoom:
      overrides.maxConnectionsPerRoom ??
      envPositiveInt("HAVOC_MAX_WS_CONNS_PER_ROOM", 16),
    maxTotalConnections:
      overrides.maxTotalConnections ??
      envPositiveInt("HAVOC_MAX_WS_CONNS_TOTAL", 128),
    maxRoomSyncStep1PerWindow:
      overrides.maxRoomSyncStep1PerWindow ??
      envPositiveInt("HAVOC_MAX_ROOM_SYNC_STEP1_PER_WINDOW", 24),
    maxGlobalSyncStep1PerWindow:
      overrides.maxGlobalSyncStep1PerWindow ??
      envPositiveInt("HAVOC_MAX_GLOBAL_SYNC_STEP1_PER_WINDOW", 64),
    maxRoomUpgradesPerWindow:
      overrides.maxRoomUpgradesPerWindow ??
      envPositiveInt("HAVOC_MAX_ROOM_UPGRADES_PER_WINDOW", 32),
    maxGlobalUpgradesPerWindow:
      overrides.maxGlobalUpgradesPerWindow ??
      envPositiveInt("HAVOC_MAX_GLOBAL_UPGRADES_PER_WINDOW", 120),
    maxRoomSyncStep2BytesPerWindow:
      overrides.maxRoomSyncStep2BytesPerWindow ??
      envPositiveInt("HAVOC_MAX_ROOM_SYNC_STEP2_BYTES_PER_WINDOW", 16 * MIB),
    collabUpdateWindowMs:
      overrides.collabUpdateWindowMs ??
      envPositiveInt("HAVOC_COLLAB_UPDATE_WINDOW_MS", 10_000),
    maxUpdatesPerConnPerWindow:
      overrides.maxUpdatesPerConnPerWindow ??
      envPositiveInt("HAVOC_MAX_UPDATES_PER_CONN_PER_WINDOW", 200),
    maxUpdatesPerRoomPerWindow:
      overrides.maxUpdatesPerRoomPerWindow ??
      envPositiveInt("HAVOC_MAX_UPDATES_PER_ROOM_PER_WINDOW", 600),
    maxUpdateBytesPerConnPerWindow:
      overrides.maxUpdateBytesPerConnPerWindow ??
      envPositiveInt("HAVOC_MAX_UPDATE_BYTES_PER_CONN_PER_WINDOW", 4 * MIB),
    maxUpdateBytesPerRoomPerWindow:
      overrides.maxUpdateBytesPerRoomPerWindow ??
      envPositiveInt("HAVOC_MAX_UPDATE_BYTES_PER_ROOM_PER_WINDOW", 12 * MIB),
    maxAwarenessPerConnPerWindow:
      overrides.maxAwarenessPerConnPerWindow ??
      envPositiveInt("HAVOC_MAX_AWARENESS_PER_CONN_PER_WINDOW", 100),
    maxAwarenessPerRoomPerWindow:
      overrides.maxAwarenessPerRoomPerWindow ??
      envPositiveInt("HAVOC_MAX_AWARENESS_PER_ROOM_PER_WINDOW", 300),
    maxWsPayloadBytes:
      overrides.maxWsPayloadBytes ??
      envPositiveInt("HAVOC_MAX_WS_PAYLOAD_BYTES", 2 * MIB),
    maxYjsDocBytes: Math.min(
      overrides.maxYjsDocBytes ?? envPositiveInt("HAVOC_MAX_YJS_DOC_BYTES", 4 * MIB),
      maxVaultTotalBytes
    ),
    maxYjsSnapshotTotalBytes: Math.min(
      overrides.maxYjsSnapshotTotalBytes ??
        envPositiveInt("HAVOC_MAX_YJS_SNAPSHOT_BYTES", 64 * MIB),
      maxVaultTotalBytes
    ),
    yjsSnapshotQuietMs:
      overrides.yjsSnapshotQuietMs ??
      envPositiveInt("HAVOC_YJS_SNAPSHOT_QUIET_MS", 6_000),
    yjsSnapshotMaxAgeMs:
      overrides.yjsSnapshotMaxAgeMs ??
      envPositiveInt("HAVOC_YJS_SNAPSHOT_MAX_AGE_MS", 30_000),
    yjsSnapshotMaxBytes:
      overrides.yjsSnapshotMaxBytes ??
      envPositiveInt("HAVOC_YJS_SNAPSHOT_MAX_BYTES", 64 * KIB),
    yjsSnapshotMinIntervalMs:
      overrides.yjsSnapshotMinIntervalMs ??
      envPositiveInt("HAVOC_YJS_SNAPSHOT_MIN_INTERVAL_MS", 1_000),
    maxAwarenessClientsPerConn:
      overrides.maxAwarenessClientsPerConn ??
      envPositiveInt("HAVOC_MAX_AWARENESS_CLIENTS_PER_CONN", 4),
    maxAwarenessStateBytes:
      overrides.maxAwarenessStateBytes ??
      envPositiveInt("HAVOC_MAX_AWARENESS_STATE_BYTES", 4 * KIB),
    maxRoomAwarenessBytes:
      overrides.maxRoomAwarenessBytes ??
      envPositiveInt("HAVOC_MAX_ROOM_AWARENESS_BYTES", 64 * KIB),
    maxJsonBodyBytes:
      overrides.maxJsonBodyBytes ??
      envPositiveInt("HAVOC_MAX_JSON_BODY_BYTES", 5 * MIB),
    maxAssetUploadBytes: Math.min(
      overrides.maxAssetUploadBytes ??
        envPositiveInt("HAVOC_MAX_ASSET_UPLOAD_BYTES", 15 * MIB),
      maxVaultTotalBytes
    ),
    allowedPluginIds: overrides.allowedPluginIds
      ? Array.from(
          new Set(
            overrides.allowedPluginIds
              .map((entry) => entry.trim())
              .filter(Boolean)
          )
        )
      : [...DEFAULT_ALLOWED_PLUGIN_IDS],
    maxPluginSettingsBytes:
      overrides.maxPluginSettingsBytes ??
      envPositiveInt("HAVOC_MAX_PLUGIN_SETTINGS_BYTES", 16 * KIB),
    maxTyperProfiles:
      overrides.maxTyperProfiles ??
      envPositiveInt("HAVOC_MAX_TYPER_PROFILES", 25),
    maxTyperProfileBytes: Math.min(
      overrides.maxTyperProfileBytes ??
        envPositiveInt("HAVOC_MAX_TYPER_PROFILE_BYTES", 512 * KIB),
      maxVaultTotalBytes
    ),
    maxTyperProfileTotalBytes: Math.min(
      overrides.maxTyperProfileTotalBytes ??
        envPositiveInt("HAVOC_MAX_TYPER_PROFILE_TOTAL_BYTES", 4 * MIB),
      maxVaultTotalBytes
    ),
    maxRevisionsPerDoc:
      overrides.maxRevisionsPerDoc ??
      envPositiveInt("HAVOC_MAX_REVISIONS_PER_DOC", 100),
    maxTotalRevisions:
      overrides.maxTotalRevisions ??
      envPositiveInt("HAVOC_MAX_TOTAL_REVISIONS", 2000),
    maxRevisionTotalBytes,
    maxVaultDocuments:
      overrides.maxVaultDocuments ??
      envPositiveInt("HAVOC_MAX_VAULT_DOCUMENTS", 500),
    maxVaultAssets:
      overrides.maxVaultAssets ??
      envPositiveInt("HAVOC_MAX_VAULT_ASSETS", 500),
    maxVaultDirectories:
      overrides.maxVaultDirectories ??
      envPositiveInt("HAVOC_MAX_VAULT_DIRECTORIES", 500),
    maxVaultTotalBytes,
    maxConcurrentSearches:
      overrides.maxConcurrentSearches ??
      envPositiveInt("HAVOC_MAX_CONCURRENT_SEARCHES", 4),
    maxConcurrentAssetUploads: Math.max(
      1,
      overrides.maxConcurrentAssetUploads ??
        envPositiveInt("HAVOC_MAX_CONCURRENT_ASSET_UPLOADS", 4)
    ),
    vaultTreeStatTtlMs:
      overrides.vaultTreeStatTtlMs !== undefined &&
      Number.isFinite(overrides.vaultTreeStatTtlMs) &&
      overrides.vaultTreeStatTtlMs >= 0
        ? Math.floor(overrides.vaultTreeStatTtlMs)
        : envNonNegativeInt(
            "HAVOC_VAULT_TREE_STAT_TTL_MS",
            DEFAULT_VAULT_TREE_STAT_TTL_MS
          ),
    sqliteSynchronous:
      overrides.sqliteSynchronous !== undefined
        ? parseSqliteSynchronous(overrides.sqliteSynchronous)
        : parseSqliteSynchronous(process.env.HAVOC_SQLITE_SYNCHRONOUS),
  }
}
