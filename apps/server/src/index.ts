import { serve } from "@hono/node-server"
import { CollabHub } from "./collab.js"
import { loadConfig, type ServerConfig } from "./config.js"
import { HavocDatabase } from "./db.js"
import { createApp } from "./app.js"
import { seedDemoVaultIfEmpty } from "./vault.js"

export function startServer(overrides: Partial<ServerConfig> = {}) {
  const config = loadConfig(overrides)
  const db = new HavocDatabase(config.vaultDir, {
    maxRevisionsPerDoc: config.maxRevisionsPerDoc,
    maxTotalRevisions: config.maxTotalRevisions,
    maxRevisionTotalBytes: config.maxRevisionTotalBytes,
    maxYjsSnapshotTotalBytes: config.maxYjsSnapshotTotalBytes,
    maxTyperProfileTotalBytes: config.maxTyperProfileTotalBytes,
    sqliteSynchronous: config.sqliteSynchronous,
  })
  seedDemoVaultIfEmpty(config.vaultDir, config.specDemoDir, db)

  const collab = new CollabHub(config.vaultDir, db, {
    maxCollabRooms: config.maxCollabRooms,
    maxConnectionsPerRoom: config.maxConnectionsPerRoom,
    maxTotalConnections: config.maxTotalConnections,
    maxRoomSyncStep1PerWindow: config.maxRoomSyncStep1PerWindow,
    maxGlobalSyncStep1PerWindow: config.maxGlobalSyncStep1PerWindow,
    maxRoomUpgradesPerWindow: config.maxRoomUpgradesPerWindow,
    maxGlobalUpgradesPerWindow: config.maxGlobalUpgradesPerWindow,
    maxRoomSyncStep2BytesPerWindow: config.maxRoomSyncStep2BytesPerWindow,
    collabUpdateWindowMs: config.collabUpdateWindowMs,
    maxUpdatesPerConnPerWindow: config.maxUpdatesPerConnPerWindow,
    maxUpdatesPerRoomPerWindow: config.maxUpdatesPerRoomPerWindow,
    maxUpdateBytesPerConnPerWindow: config.maxUpdateBytesPerConnPerWindow,
    maxUpdateBytesPerRoomPerWindow: config.maxUpdateBytesPerRoomPerWindow,
    maxAwarenessPerConnPerWindow: config.maxAwarenessPerConnPerWindow,
    maxAwarenessPerRoomPerWindow: config.maxAwarenessPerRoomPerWindow,
    maxWsPayloadBytes: config.maxWsPayloadBytes,
    maxYjsDocBytes: config.maxYjsDocBytes,
    yjsSnapshotQuietMs: config.yjsSnapshotQuietMs,
    yjsSnapshotMaxAgeMs: config.yjsSnapshotMaxAgeMs,
    yjsSnapshotMaxBytes: config.yjsSnapshotMaxBytes,
    yjsSnapshotMinIntervalMs: config.yjsSnapshotMinIntervalMs,
    maxAwarenessClientsPerConn: config.maxAwarenessClientsPerConn,
    maxAwarenessStateBytes: config.maxAwarenessStateBytes,
    maxRoomAwarenessBytes: config.maxRoomAwarenessBytes,
    maxVaultDocuments: config.maxVaultDocuments,
    maxVaultAssets: config.maxVaultAssets,
    maxVaultDirectories: config.maxVaultDirectories,
    maxVaultTotalBytes: config.maxVaultTotalBytes,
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
    close: async () => {
      await collab.close()
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
        if (
          "closeAllConnections" in server &&
          typeof server.closeAllConnections === "function"
        ) {
          server.closeAllConnections()
        }
      })
      await db.closeAsync()
    },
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
  let shuttingDown = false
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`Received ${signal}, shutting down gracefully...`)
    const forceExitTimer = setTimeout(() => {
      console.error("Forced exit after shutdown timeout")
      process.exit(1)
    }, 5000)
    forceExitTimer.unref()
    void instance.close().then(
      () => {
        clearTimeout(forceExitTimer)
        process.exit(0)
      },
      (err) => {
        clearTimeout(forceExitTimer)
        console.error("Failed to shut down gracefully:", err)
        process.exit(1)
      }
    )
  }
  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
}
