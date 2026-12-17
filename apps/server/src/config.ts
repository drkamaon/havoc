import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../../..")

const MIB = 1024 * 1024

export const DEFAULT_ALLOWED_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:3001",
  "http://127.0.0.1:3001",
  "https://imazise.tail3be15.ts.net",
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
 * Validates a request `Origin` against the configured allowlist or runtime
 * same-origin derived from the request `Host` header. Returns the matched
 * origin string (suitable for reflection in CORS headers) or `null`.
 */
export function resolveAllowedOrigin(
  originHeader: string | undefined,
  hostHeader: string | undefined,
  allowedOrigins: readonly string[]
): string | null {
  if (!originHeader) return null
  const normalized = normalizeOrigin(originHeader)
  if (!normalized) return null

  for (const allowed of allowedOrigins) {
    if (allowed.toLowerCase() === normalized) {
      return originHeader.trim()
    }
  }

  if (hostHeader) {
    const trimmedHost = hostHeader.trim()
    if (trimmedHost && !/[\s/@\\?#]/.test(trimmedHost)) {
      try {
        const originUrl = new URL(normalized)
        const hostUrl = new URL(`${originUrl.protocol}//${trimmedHost}`)
        if (
          hostUrl.username === "" &&
          hostUrl.password === "" &&
          hostUrl.pathname === "/" &&
          hostUrl.search === "" &&
          hostUrl.hash === "" &&
          hostUrl.origin.toLowerCase() === normalized
        ) {
          return originHeader.trim()
        }
      } catch {
        // Malformed Host header cannot establish same-origin.
      }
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

function envPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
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
  /** WebSocket frame/payload ceiling enforced by `ws`. */
  maxWsPayloadBytes: number
  /** Body limit for document/JSON routes. */
  maxJsonBodyBytes: number
  /** Upload cap for `POST /api/assets`. */
  maxAssetUploadBytes: number
}

export function loadConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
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
    maxWsPayloadBytes:
      overrides.maxWsPayloadBytes ??
      envPositiveInt("HAVOC_MAX_WS_PAYLOAD_BYTES", 2 * MIB),
    maxJsonBodyBytes:
      overrides.maxJsonBodyBytes ??
      envPositiveInt("HAVOC_MAX_JSON_BODY_BYTES", 5 * MIB),
    maxAssetUploadBytes:
      overrides.maxAssetUploadBytes ??
      envPositiveInt("HAVOC_MAX_ASSET_UPLOAD_BYTES", 15 * MIB),
  }
}
