import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../../..")

const MIB = 1024 * 1024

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
