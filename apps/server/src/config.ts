import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../../..")

export interface ServerConfig {
  port: number
  host: string
  vaultDir: string
  specDemoDir: string
  webDistDir: string
}

export function loadConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    port: Number(process.env.PORT ?? 3001),
    host: process.env.HOST ?? "127.0.0.1",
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
  }
}
