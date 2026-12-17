import { serve } from "@hono/node-server"
import { CollabHub } from "./collab.js"
import { loadConfig, type ServerConfig } from "./config.js"
import { HavocDatabase } from "./db.js"
import { createApp } from "./app.js"
import { seedDemoVaultIfEmpty } from "./vault.js"

export function startServer(overrides: Partial<ServerConfig> = {}) {
  const config = loadConfig(overrides)
  const db = new HavocDatabase(config.vaultDir)
  seedDemoVaultIfEmpty(config.vaultDir, config.specDemoDir, db)

  const collab = new CollabHub(config.vaultDir, db, {
    maxCollabRooms: config.maxCollabRooms,
    maxWsPayloadBytes: config.maxWsPayloadBytes,
    maxYjsDocBytes: config.maxYjsDocBytes,
    allowedOrigins: config.allowedOrigins,
  })
  const app = createApp({ config, db, collab })

  let resolveReady!: (port: number) => void
  const ready = new Promise<number>((resolve) => {
    resolveReady = resolve
  })

  const server = serve(
    {
      fetch: app.fetch,
      hostname: config.host,
      port: config.port,
    },
    (info) => {
      resolveReady(info.port)
    }
  )

  server.on("upgrade", (request, socket, head) => {
    const handled = collab.handleUpgrade(request, socket, head)
    if (!handled) {
      socket.destroy()
    }
  })

  return {
    config,
    db,
    collab,
    app,
    server,
    ready,
    close: () =>
      new Promise<void>((resolve) => {
        collab.close()
        server.close(() => {
          db.close()
          resolve()
        })
        if (
          "closeAllConnections" in server &&
          typeof server.closeAllConnections === "function"
        ) {
          server.closeAllConnections()
        }
      }),
  }
}

const isEntrypoint =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"))

if (isEntrypoint) {
  const instance = startServer()
  console.log(
    `Havoc server listening on http://${instance.config.host}:${instance.config.port} (vault: ${instance.config.vaultDir})`
  )
}
