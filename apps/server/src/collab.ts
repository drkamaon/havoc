import { lstat } from "node:fs/promises"
import type { IncomingMessage } from "node:http"
import path from "node:path"
import type { Duplex } from "node:stream"
import { fileURLToPath } from "node:url"
import { Worker } from "node:worker_threads"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import { normalizeNewlines } from "@havoc/shared"
import { WebSocket, WebSocketServer } from "ws"
import * as awarenessProtocol from "y-protocols/awareness"
import * as syncProtocol from "y-protocols/sync"
import * as Y from "yjs"
import {
  applyMinimalYTextDiff,
  COLLAB_CONTROL_BUFFER_BYTES,
  COLLAB_CONTROL_DB_OPEN_IDX,
  COLLAB_CONTROL_SHUTDOWN_IDX,
  computeMinimalTextDiff,
  createMarkdownOnlyDoc,
  DEFAULT_COLLAB_WORKER_MAX_CACHED_BYTES,
  DEFAULT_COLLAB_WORKER_MAX_CACHED_ROOMS,
  sha256Hex,
  UnsupportedSharedRootError,
  type CollabWorkerCompactAndSaveRequest,
  type CollabWorkerCompactAndSaveResult,
  type CollabWorkerDbFallback,
  type CollabWorkerEncodeSyncStep1Request,
  type CollabWorkerEncodeSyncStep1Result,
  type CollabWorkerEvictRoomRequest,
  type CollabWorkerHydrateRequest,
  type CollabWorkerHydrateResult,
  type CollabWorkerInitData,
  type CollabWorkerProbeExternalRequest,
  type CollabWorkerProbeExternalResult,
  type CollabWorkerProbeSyncRequest,
  type CollabWorkerProbeSyncResult,
  type CollabWorkerRequest,
  type CollabWorkerResponse,
  type CollabWorkerSyncRoomRequest,
} from "./collabWorker.js"
import { YjsSnapshotQuotaError, type HavocDatabase } from "./db.js"
import { isSqliteBusyError } from "./yjsSnapshotStore.js"
import { DEFAULT_ALLOWED_ORIGINS, isOriginAllowed } from "./config.js"
import {
  readVaultDocumentAsync,
  requireMarkdownPath,
  resolveVaultPathAsync,
  VaultError,
  writeVaultDocumentWithQuotaAsync,
  type VaultQuotaLimits,
} from "./vault.js"

export { applyMinimalYTextDiff }

/**
 * Performs a 3-way line merge using `base` (the last text read from or written
 * to disk) as the common ancestor. Non-overlapping edits to separate regions
 * and deletions are applied cleanly without duplicating lines. When both sides
 * modify the same region differently, both external and local lines are kept.
 */
export function threeWayMergeLines(
  base: string | null,
  localMarkdown: string,
  externalMarkdown: string
): string {
  const local = normalizeNewlines(localMarkdown)
  const external = normalizeNewlines(externalMarkdown)
  if (local === external) return local
  if (base === null) {
    // No common base known; avoid silently dropping either non-empty version.
    if (external.length === 0) return local
    if (local.length === 0) return external
    return `${external}\n${local}`
  }
  const normalizedBase = normalizeNewlines(base)
  if (external === normalizedBase) return local
  if (local === normalizedBase) return external

  const baseLines = normalizedBase.split("\n")
  const localLines = local.split("\n")
  const extLines = external.split("\n")

  type EditHunk = { start: number; end: number; replacement: string[] }

  const computeLcsHunks = (src: string[], dst: string[]): EditHunk[] => {
    const n = src.length
    const m = dst.length
    // Trim common prefix and suffix first for speed and minimal DP size.
    let prefix = 0
    while (prefix < n && prefix < m && src[prefix] === dst[prefix]) {
      prefix++
    }
    let srcEnd = n
    let dstEnd = m
    while (srcEnd > prefix && dstEnd > prefix && src[srcEnd - 1] === dst[dstEnd - 1]) {
      srcEnd--
      dstEnd--
    }
    const a = src.slice(prefix, srcEnd)
    const b = dst.slice(prefix, dstEnd)
    if (a.length === 0 && b.length === 0) return []
    if (a.length === 0 || b.length === 0 || a.length * b.length > 250_000) {
      return [{ start: prefix, end: srcEnd, replacement: b }]
    }

    const dp: Int32Array[] = Array.from(
      { length: a.length + 1 },
      () => new Int32Array(b.length + 1)
    )
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        if (a[i] === b[j]) {
          dp[i]![j] = dp[i + 1]![j + 1]! + 1
        } else {
          dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
        }
      }
    }

    const hunks: EditHunk[] = []
    let i = 0
    let j = 0
    let curStart = -1
    let curEnd = -1
    let curRep: string[] = []
    const flush = () => {
      if (curStart !== -1) {
        hunks.push({ start: prefix + curStart, end: prefix + curEnd, replacement: curRep })
        curStart = -1
        curEnd = -1
        curRep = []
      }
    }

    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        flush()
        i++
        j++
      } else if (i < a.length && (j === b.length || dp[i + 1]![j]! >= dp[i]![j + 1]!)) {
        if (curStart === -1) {
          curStart = i
          curEnd = i
        }
        curEnd = i + 1
        i++
      } else {
        if (curStart === -1) {
          curStart = i
          curEnd = i
        }
        curRep.push(b[j]!)
        j++
      }
    }
    flush()
    return hunks
  }

  const localHunks = computeLcsHunks(baseLines, localLines)
  const extHunks = computeLcsHunks(baseLines, extLines)

  if (localHunks.length === 0) return external
  if (extHunks.length === 0) return local

  // Merge sorted hunk lists from both sides.
  const out: string[] = []
  let basePos = 0
  let li = 0
  let ei = 0

  while (li < localHunks.length || ei < extHunks.length) {
    const lh = localHunks[li]
    const eh = extHunks[ei]
    if (!lh) {
      out.push(...baseLines.slice(basePos, eh!.start), ...eh!.replacement)
      basePos = eh!.end
      ei++
      continue
    }
    if (!eh) {
      out.push(...baseLines.slice(basePos, lh.start), ...lh.replacement)
      basePos = lh.end
      li++
      continue
    }
    if (lh.end <= eh.start) {
      out.push(...baseLines.slice(basePos, lh.start), ...lh.replacement)
      basePos = lh.end
      li++
      continue
    }
    if (eh.end <= lh.start) {
      out.push(...baseLines.slice(basePos, eh.start), ...eh.replacement)
      basePos = eh.end
      ei++
      continue
    }

    // Overlapping hunks: keep both sides' changed lines unless identical.
    const start = Math.min(lh.start, eh.start)
    const end = Math.max(lh.end, eh.end)
    out.push(...baseLines.slice(basePos, start))
    const extMerged = [
      ...baseLines.slice(start, eh.start),
      ...eh.replacement,
      ...baseLines.slice(eh.end, end),
    ]
    const localMerged = [
      ...baseLines.slice(start, lh.start),
      ...lh.replacement,
      ...baseLines.slice(lh.end, end),
    ]
    if (extMerged.join("\n") === localMerged.join("\n")) {
      out.push(...extMerged)
    } else {
      out.push(...extMerged, ...localMerged)
    }
    basePos = end
    li++
    ei++
  }

  out.push(...baseLines.slice(basePos))
  return out.join("\n")
}

/**
 * Legacy 2-way wrapper retained for compatibility; delegates to
 * `threeWayMergeLines` with `base = null`.
 */
export function mergeExternalDiskContent(
  localMarkdown: string,
  externalMarkdown: string
): string {
  return threeWayMergeLines(null, localMarkdown, externalMarkdown)
}

const MESSAGE_SYNC = 0
const MESSAGE_AWARENESS = 1

const DEFAULT_MAX_COLLAB_ROOMS = 64
const DEFAULT_MAX_CONNECTIONS_PER_ROOM = 16
const DEFAULT_MAX_TOTAL_CONNECTIONS = 128
const DEFAULT_MAX_WS_PAYLOAD_BYTES = 2 * 1024 * 1024
const DEFAULT_MAX_YJS_DOC_BYTES = 4 * 1024 * 1024
const DEFAULT_MAX_SYNC_STEP1_PER_WINDOW = 10
const DEFAULT_MAX_ROOM_SYNC_STEP1_PER_WINDOW = 24
const DEFAULT_MAX_GLOBAL_SYNC_STEP1_PER_WINDOW = 64
const DEFAULT_MAX_ROOM_UPGRADES_PER_WINDOW = 32
const DEFAULT_MAX_GLOBAL_UPGRADES_PER_WINDOW = 120
const DEFAULT_ROOM_UPGRADE_WINDOW_MS = 10_000
const DEFAULT_MAX_ROOM_SYNC_STEP2_BYTES_PER_WINDOW = 16 * 1024 * 1024
const DEFAULT_SYNC_STEP1_WINDOW_MS = 10_000
const DEFAULT_COLLAB_UPDATE_WINDOW_MS = 10_000
const DEFAULT_MAX_UPDATES_PER_CONN_PER_WINDOW = 200
const DEFAULT_MAX_UPDATES_PER_ROOM_PER_WINDOW = 600
const DEFAULT_MAX_UPDATE_BYTES_PER_CONN_PER_WINDOW = 4 * 1024 * 1024
const DEFAULT_MAX_UPDATE_BYTES_PER_ROOM_PER_WINDOW = 12 * 1024 * 1024
const DEFAULT_MAX_AWARENESS_PER_CONN_PER_WINDOW = 100
const DEFAULT_MAX_AWARENESS_PER_ROOM_PER_WINDOW = 300
const DEFAULT_MAX_OUTBOUND_BUFFERED_BYTES = 2 * 1024 * 1024
const DEFAULT_MAX_AWARENESS_CLIENTS_PER_CONN = 4
const DEFAULT_MAX_AWARENESS_STATE_BYTES = 4096
const DEFAULT_MAX_ROOM_AWARENESS_BYTES = 65536
const DEFAULT_MAX_VAULT_DOCUMENTS = 500
const DEFAULT_MAX_VAULT_ASSETS = 500
const DEFAULT_MAX_VAULT_DIRECTORIES = 500
const DEFAULT_MAX_VAULT_TOTAL_BYTES = 256 * 1024 * 1024
const YJS_CAP_PROBE_MARGIN_BYTES = 256
const YJS_FRESH_DOC_FRAMING_MARGIN_BYTES = 64
const YJS_NEAR_CAP_RATIO = 0.9
const YJS_STATE_REFRESH_COOLDOWN_MS = 1000
const YJS_PROBE_RATE_WINDOW_MS = 2000
const YJS_MAX_PROBES_PER_WINDOW = 5
const COLLAB_AUTOSAVE_FTS_DEBOUNCE_MS = 5000
const DEFAULT_YJS_SNAPSHOT_QUIET_MS = 6_000
const DEFAULT_YJS_SNAPSHOT_MAX_AGE_MS = 30_000
const DEFAULT_YJS_SNAPSHOT_MAX_BYTES = 64 * 1024
const DEFAULT_YJS_SNAPSHOT_MIN_INTERVAL_MS = 1_000
export const DEFAULT_YJS_COMPACT_DELTA_BYTES = 256 * 1024
export const DEFAULT_YJS_COMPACT_DELTA_COUNT = 64
const DEFAULT_MAX_ROOM_QUEUE_DEPTH = 64
const DEFAULT_MAX_ROOM_QUEUE_BYTES = 4 * 1024 * 1024
const MAX_WORKER_UNACKED_UPDATES = 64
const MAX_WORKER_UNACKED_BYTES = 256 * 1024

export interface CollabHubOptions {
  maxCollabRooms?: number
  maxConnectionsPerRoom?: number
  maxTotalConnections?: number
  maxWsPayloadBytes?: number
  maxYjsDocBytes?: number
  maxRoomQueueDepth?: number
  maxRoomQueueBytes?: number
  collabWorkerMaxCachedRooms?: number
  collabWorkerMaxCachedBytes?: number
  yjsSnapshotQuietMs?: number
  yjsSnapshotMaxAgeMs?: number
  yjsSnapshotMaxBytes?: number
  yjsSnapshotMinIntervalMs?: number
  yjsCompactDeltaBytes?: number
  yjsCompactDeltaCount?: number
  maxSyncStep1PerWindow?: number
  maxRoomSyncStep1PerWindow?: number
  maxGlobalSyncStep1PerWindow?: number
  maxRoomUpgradesPerWindow?: number
  maxGlobalUpgradesPerWindow?: number
  roomUpgradeWindowMs?: number
  maxRoomSyncStep2BytesPerWindow?: number
  syncStep1WindowMs?: number
  collabUpdateWindowMs?: number
  maxUpdatesPerConnPerWindow?: number
  maxUpdatesPerRoomPerWindow?: number
  maxUpdateBytesPerConnPerWindow?: number
  maxUpdateBytesPerRoomPerWindow?: number
  maxAwarenessPerConnPerWindow?: number
  maxAwarenessPerRoomPerWindow?: number
  maxOutboundBufferedBytes?: number
  maxAwarenessClientsPerConn?: number
  maxAwarenessStateBytes?: number
  maxRoomAwarenessBytes?: number
  maxVaultDocuments?: number
  maxVaultAssets?: number
  maxVaultDirectories?: number
  maxVaultTotalBytes?: number
  allowedOrigins?: readonly string[]
}

type QueuedRoomWork =
  | {
      kind: "sync-update"
      ws: WebSocket
      update: Uint8Array
      bytes: number
    }
  | {
      kind: "sync-step1"
      ws: WebSocket
      payload: Uint8Array
      syncStep1Times: number[]
      bytes: number
    }
  | {
      kind: "external-content"
      normalized: string
      bytes: number
      resolve: () => void
      reject: (err: unknown) => void
    }

interface PendingCollabWorkerJob {
  readonly id: number
  readonly worker: Worker
  readonly cancelView: Int32Array
  resolve: (res: CollabWorkerResponse) => void
  reject: (err: Error) => void
}

class CollabWorkerCrashError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "CollabWorkerCrashError"
  }
}

class CollabWorkerClosedError extends Error {
  constructor(message = "Collab worker closed") {
    super(message)
    this.name = "CollabWorkerClosedError"
  }
}

interface RoomState {
  docPath: string
  doc: Y.Doc
  awareness: awarenessProtocol.Awareness
  conns: Map<WebSocket, Set<number>>
  connReleasers: Map<WebSocket, () => void>
  connProbeWindows: Map<WebSocket, { windowStart: number; count: number }>
  awarenessStateBytes: Map<number, number>
  awarenessOwners: Map<number, WebSocket>
  awarenessTotalBytes: number
  saveTimer: NodeJS.Timeout | null
  snapshotTimer: NodeJS.Timeout | null
  snapshotDirty: boolean
  snapshotDirtySince: number | null
  snapshotDirtyBytes: number
  lastSnapshotPersistedAt: number
  pendingSnapshotUpdates: Uint8Array[]
  pendingSnapshotUpdateBytes: number
  hasPersistedBase: boolean
  persistedBaseBytes: number
  uncompactedDeltaBytes: number
  uncompactedDeltaCount: number
  lastPersistedDeltaId: number
  needsCompaction: boolean
  compactionPromise: Promise<boolean> | null
  activeCompactionCancelView: Int32Array | null
  compactionPending: boolean
  compactionPendingAllowClose: boolean
  deltaAppendGeneration: number
  persistPromise: Promise<void> | null
  persistPending: boolean
  persistAllowClose: boolean
  persistTeardown: boolean
  persistFlushSnapshot: boolean
  destroyed: boolean
  discarded: boolean
  lastAutoRevisionAt: number
  textBytes: number
  textBytesDirty: boolean
  encodedStateBytes: number
  pendingUpdateBytes: number
  lastEncodedRefreshAt: number
  lastPersistedMarkdownHash: string | null
  lastDiskHash: string | null
  lastDiskContent: string | null
  lastPersistedDocSeq: number | null
  lastPersistedTextBytes: number | null
  lastPersistedStateVector: Uint8Array | null
  workerEpoch: number
  docSeq: number
  workerAckedSeq: number | null
  workerUnackedUpdates: Array<{ seq: number; update: Uint8Array }>
  workerUnackedBytes: number
  pendingFrames: QueuedRoomWork[]
  pendingFrameBytes: number
  drainingQueue: boolean
  queueDrainPromise: Promise<void> | null
  activeProbeCancelView: Int32Array | null
}

export class CollabDocTooLargeError extends Error {
  readonly code = "DOCUMENT_TOO_LARGE"
  readonly status = 413

  constructor(message: string) {
    super(message)
    this.name = "CollabDocTooLargeError"
  }
}

/**
 * Checks whether `normalizedMarkdown` exceeds `maxYjsDocBytes`, accounting for
 * Yjs document framing overhead when near the cap without allocating on normal writes.
 */
export function exceedsMaxYjsDocBytes(
  normalizedMarkdown: string,
  maxYjsDocBytes: number
): boolean {
  const textBytes = Buffer.byteLength(normalizedMarkdown, "utf8")
  if (textBytes > maxYjsDocBytes) return true
  if (textBytes + YJS_FRESH_DOC_FRAMING_MARGIN_BYTES <= maxYjsDocBytes) {
    return false
  }
  const probe = createMarkdownOnlyDoc()
  try {
    // Use worst-case 32-bit clientID so varuint framing overhead is maximal.
    probe.clientID = 0xffffffff
    probe.transact(() => {
      if (normalizedMarkdown.length > 0) {
        probe.getText("markdown").insert(0, normalizedMarkdown)
      }
    }, "bootstrap")
    return Y.encodeStateAsUpdate(probe).byteLength > maxYjsDocBytes
  } finally {
    probe.destroy()
  }
}

function uint8ArrayEquals(
  a: Uint8Array | null,
  b: Uint8Array | null
): boolean {
  if (a === b) return true
  if (!a || !b || a.byteLength !== b.byteLength) return false
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export class CollabHub {
  private readonly wss: WebSocketServer
  private readonly rooms = new Map<string, RoomState>()
  private readonly openingRooms = new Map<string, Promise<RoomState>>()
  private readonly closingPersists = new Map<string, Promise<void>>()
  private readonly inflightPersists = new Set<Promise<void>>()
  private readonly pendingUpgrades = new Map<string, number>()
  private readonly roomGenerations = new Map<string, number>()
  private readonly discardingPaths = new Map<string, number>()
  private readonly roomConnections = new Map<string, number>()
  private readonly roomSyncStep1Times = new Map<string, number[]>()
  private readonly roomUpgradeTimes = new Map<string, number[]>()
  private readonly roomSyncStep2Bytes = new Map<
    string,
    Array<{ ts: number; bytes: number }>
  >()
  private readonly roomUpdateEntries = new Map<
    string,
    Array<{ ts: number; bytes: number }>
  >()
  private readonly roomAwarenessTimes = new Map<string, number[]>()
  private readonly globalSyncStep1Times: number[] = []
  private readonly globalUpgradeTimes: number[] = []
  private lastRateLimitPruneAt = 0
  private totalConnections = 0
  private readonly maxCollabRooms: number
  private readonly maxRoomUpgradeEntries: number
  private readonly maxConnectionsPerRoom: number
  private readonly maxTotalConnections: number
  private readonly maxYjsDocBytes: number
  private readonly maxYjsSnapshotTotalBytes: number
  private readonly maxRoomQueueDepth: number
  private readonly maxRoomQueueBytes: number
  private readonly collabWorkerMaxCachedRooms: number
  private readonly collabWorkerMaxCachedBytes: number
  private readonly yjsSnapshotQuietMs: number
  private readonly yjsSnapshotMaxAgeMs: number
  private readonly yjsSnapshotMaxBytes: number
  private readonly yjsSnapshotMinIntervalMs: number
  private readonly yjsCompactDeltaBytes: number
  private readonly yjsCompactDeltaCount: number
  private yjsFullSnapshotEncodeCountValue = 0
  private persistRoomMainThreadHashCountValue = 0
  private persistRoomSkippedUnchangedCountValue = 0
  private collabWorker: Worker | null = null
  private collabWorkerControl: Int32Array | null = null
  private collabWorkerUnavailable = false
  private collabWorkerNextId = 1
  private nextWorkerRoomEpoch = 1
  private readonly pendingWorkerJobs = new Map<number, PendingCollabWorkerJob>()
  private readonly openingHydrateCancels = new Map<string, Set<Int32Array>>()
  private readonly inflightCompactions = new Map<string, Set<Promise<boolean>>>()
  private readonly activeCompactionCancels = new Map<string, Set<Int32Array>>()
  private collabWorkerHydrationCountValue = 0
  private collabWorkerSyncProbeCountValue = 0
  private collabWorkerExternalProbeCountValue = 0
  private collabWorkerCompactionCountValue = 0
  private collabWorkerSyncStep1CountValue = 0
  private collabWorkerTerminatePromise: Promise<number> | null = null
  private workerShutdownPromise: Promise<void> | null = null
  private readonly maxSyncStep1PerWindow: number
  private readonly maxRoomSyncStep1PerWindow: number
  private readonly maxGlobalSyncStep1PerWindow: number
  private readonly maxRoomUpgradesPerWindow: number
  private readonly maxGlobalUpgradesPerWindow: number
  private readonly roomUpgradeWindowMs: number
  private readonly maxRoomSyncStep2BytesPerWindow: number
  private readonly syncStep1WindowMs: number
  private readonly collabUpdateWindowMs: number
  private readonly maxUpdatesPerConnPerWindow: number
  private readonly maxUpdatesPerRoomPerWindow: number
  private readonly maxUpdateBytesPerConnPerWindow: number
  private readonly maxUpdateBytesPerRoomPerWindow: number
  private readonly maxAwarenessPerConnPerWindow: number
  private readonly maxAwarenessPerRoomPerWindow: number
  private readonly maxOutboundBufferedBytes: number
  private readonly maxAwarenessClientsPerConn: number
  private readonly maxAwarenessStateBytes: number
  private readonly maxRoomAwarenessBytes: number
  private readonly vaultQuotas: VaultQuotaLimits
  private readonly allowedOrigins: readonly string[]
  private closed = false

  constructor(
    private readonly vaultDir: string,
    private readonly db: HavocDatabase,
    options: CollabHubOptions = {}
  ) {
    this.maxCollabRooms =
      options.maxCollabRooms !== undefined && options.maxCollabRooms > 0
        ? options.maxCollabRooms
        : DEFAULT_MAX_COLLAB_ROOMS
    this.maxRoomUpgradeEntries = Math.max(this.maxCollabRooms * 4, 64)
    this.maxConnectionsPerRoom =
      options.maxConnectionsPerRoom !== undefined &&
      options.maxConnectionsPerRoom > 0
        ? options.maxConnectionsPerRoom
        : DEFAULT_MAX_CONNECTIONS_PER_ROOM
    this.maxTotalConnections =
      options.maxTotalConnections !== undefined &&
      options.maxTotalConnections > 0
        ? options.maxTotalConnections
        : DEFAULT_MAX_TOTAL_CONNECTIONS
    this.maxSyncStep1PerWindow =
      options.maxSyncStep1PerWindow !== undefined && options.maxSyncStep1PerWindow > 0
        ? options.maxSyncStep1PerWindow
        : DEFAULT_MAX_SYNC_STEP1_PER_WINDOW
    this.maxRoomSyncStep1PerWindow =
      options.maxRoomSyncStep1PerWindow !== undefined &&
      options.maxRoomSyncStep1PerWindow > 0
        ? options.maxRoomSyncStep1PerWindow
        : DEFAULT_MAX_ROOM_SYNC_STEP1_PER_WINDOW
    this.maxGlobalSyncStep1PerWindow =
      options.maxGlobalSyncStep1PerWindow !== undefined &&
      options.maxGlobalSyncStep1PerWindow > 0
        ? options.maxGlobalSyncStep1PerWindow
        : DEFAULT_MAX_GLOBAL_SYNC_STEP1_PER_WINDOW
    this.maxRoomUpgradesPerWindow =
      options.maxRoomUpgradesPerWindow !== undefined &&
      options.maxRoomUpgradesPerWindow > 0
        ? options.maxRoomUpgradesPerWindow
        : DEFAULT_MAX_ROOM_UPGRADES_PER_WINDOW
    this.maxGlobalUpgradesPerWindow =
      options.maxGlobalUpgradesPerWindow !== undefined &&
      options.maxGlobalUpgradesPerWindow > 0
        ? options.maxGlobalUpgradesPerWindow
        : DEFAULT_MAX_GLOBAL_UPGRADES_PER_WINDOW
    this.roomUpgradeWindowMs =
      options.roomUpgradeWindowMs !== undefined &&
      options.roomUpgradeWindowMs > 0
        ? options.roomUpgradeWindowMs
        : DEFAULT_ROOM_UPGRADE_WINDOW_MS
    this.maxRoomSyncStep2BytesPerWindow =
      options.maxRoomSyncStep2BytesPerWindow !== undefined &&
      options.maxRoomSyncStep2BytesPerWindow > 0
        ? options.maxRoomSyncStep2BytesPerWindow
        : DEFAULT_MAX_ROOM_SYNC_STEP2_BYTES_PER_WINDOW
    this.syncStep1WindowMs =
      options.syncStep1WindowMs !== undefined && options.syncStep1WindowMs > 0
        ? options.syncStep1WindowMs
        : DEFAULT_SYNC_STEP1_WINDOW_MS
    this.collabUpdateWindowMs =
      options.collabUpdateWindowMs !== undefined && options.collabUpdateWindowMs > 0
        ? options.collabUpdateWindowMs
        : DEFAULT_COLLAB_UPDATE_WINDOW_MS
    this.maxUpdatesPerConnPerWindow =
      options.maxUpdatesPerConnPerWindow !== undefined &&
      options.maxUpdatesPerConnPerWindow > 0
        ? options.maxUpdatesPerConnPerWindow
        : DEFAULT_MAX_UPDATES_PER_CONN_PER_WINDOW
    this.maxUpdatesPerRoomPerWindow =
      options.maxUpdatesPerRoomPerWindow !== undefined &&
      options.maxUpdatesPerRoomPerWindow > 0
        ? options.maxUpdatesPerRoomPerWindow
        : DEFAULT_MAX_UPDATES_PER_ROOM_PER_WINDOW
    this.maxUpdateBytesPerConnPerWindow =
      options.maxUpdateBytesPerConnPerWindow !== undefined &&
      options.maxUpdateBytesPerConnPerWindow > 0
        ? options.maxUpdateBytesPerConnPerWindow
        : DEFAULT_MAX_UPDATE_BYTES_PER_CONN_PER_WINDOW
    this.maxUpdateBytesPerRoomPerWindow =
      options.maxUpdateBytesPerRoomPerWindow !== undefined &&
      options.maxUpdateBytesPerRoomPerWindow > 0
        ? options.maxUpdateBytesPerRoomPerWindow
        : DEFAULT_MAX_UPDATE_BYTES_PER_ROOM_PER_WINDOW
    this.maxAwarenessPerConnPerWindow =
      options.maxAwarenessPerConnPerWindow !== undefined &&
      options.maxAwarenessPerConnPerWindow > 0
        ? options.maxAwarenessPerConnPerWindow
        : DEFAULT_MAX_AWARENESS_PER_CONN_PER_WINDOW
    this.maxAwarenessPerRoomPerWindow =
      options.maxAwarenessPerRoomPerWindow !== undefined &&
      options.maxAwarenessPerRoomPerWindow > 0
        ? options.maxAwarenessPerRoomPerWindow
        : DEFAULT_MAX_AWARENESS_PER_ROOM_PER_WINDOW
    this.maxOutboundBufferedBytes =
      options.maxOutboundBufferedBytes !== undefined && options.maxOutboundBufferedBytes > 0
        ? options.maxOutboundBufferedBytes
        : DEFAULT_MAX_OUTBOUND_BUFFERED_BYTES
    this.maxAwarenessClientsPerConn =
      options.maxAwarenessClientsPerConn !== undefined &&
      options.maxAwarenessClientsPerConn > 0
        ? options.maxAwarenessClientsPerConn
        : DEFAULT_MAX_AWARENESS_CLIENTS_PER_CONN
    this.maxAwarenessStateBytes =
      options.maxAwarenessStateBytes !== undefined &&
      options.maxAwarenessStateBytes > 0
        ? options.maxAwarenessStateBytes
        : DEFAULT_MAX_AWARENESS_STATE_BYTES
    this.maxRoomAwarenessBytes =
      options.maxRoomAwarenessBytes !== undefined &&
      options.maxRoomAwarenessBytes > 0
        ? options.maxRoomAwarenessBytes
        : DEFAULT_MAX_ROOM_AWARENESS_BYTES
    this.vaultQuotas = {
      maxVaultDocuments:
        options.maxVaultDocuments !== undefined && options.maxVaultDocuments > 0
          ? options.maxVaultDocuments
          : DEFAULT_MAX_VAULT_DOCUMENTS,
      maxVaultAssets:
        options.maxVaultAssets !== undefined && options.maxVaultAssets > 0
          ? options.maxVaultAssets
          : DEFAULT_MAX_VAULT_ASSETS,
      maxVaultDirectories:
        options.maxVaultDirectories !== undefined &&
        options.maxVaultDirectories > 0
          ? options.maxVaultDirectories
          : DEFAULT_MAX_VAULT_DIRECTORIES,
      maxVaultTotalBytes:
        options.maxVaultTotalBytes !== undefined &&
        options.maxVaultTotalBytes > 0
          ? options.maxVaultTotalBytes
          : DEFAULT_MAX_VAULT_TOTAL_BYTES,
    }
    this.maxYjsDocBytes = Math.min(
      options.maxYjsDocBytes !== undefined && options.maxYjsDocBytes > 0
        ? options.maxYjsDocBytes
        : DEFAULT_MAX_YJS_DOC_BYTES,
      this.vaultQuotas.maxVaultTotalBytes
    )
    this.maxYjsSnapshotTotalBytes = Math.min(
      db.maxYjsSnapshotTotalBytes,
      this.vaultQuotas.maxVaultTotalBytes
    )
    this.maxRoomQueueDepth =
      options.maxRoomQueueDepth !== undefined && options.maxRoomQueueDepth > 0
        ? Math.floor(options.maxRoomQueueDepth)
        : DEFAULT_MAX_ROOM_QUEUE_DEPTH
    this.maxRoomQueueBytes =
      options.maxRoomQueueBytes !== undefined && options.maxRoomQueueBytes > 0
        ? Math.floor(options.maxRoomQueueBytes)
        : Math.min(
            DEFAULT_MAX_ROOM_QUEUE_BYTES,
            Math.max(this.maxYjsDocBytes * 2, 256 * 1024)
          )
    this.collabWorkerMaxCachedRooms =
      options.collabWorkerMaxCachedRooms !== undefined &&
      options.collabWorkerMaxCachedRooms > 0
        ? Math.floor(options.collabWorkerMaxCachedRooms)
        : Math.min(this.maxCollabRooms, DEFAULT_COLLAB_WORKER_MAX_CACHED_ROOMS)
    this.collabWorkerMaxCachedBytes =
      options.collabWorkerMaxCachedBytes !== undefined &&
      options.collabWorkerMaxCachedBytes > 0
        ? Math.floor(options.collabWorkerMaxCachedBytes)
        : DEFAULT_COLLAB_WORKER_MAX_CACHED_BYTES
    this.yjsSnapshotQuietMs =
      options.yjsSnapshotQuietMs !== undefined && options.yjsSnapshotQuietMs > 0
        ? Math.floor(options.yjsSnapshotQuietMs)
        : DEFAULT_YJS_SNAPSHOT_QUIET_MS
    this.yjsSnapshotMaxAgeMs =
      options.yjsSnapshotMaxAgeMs !== undefined && options.yjsSnapshotMaxAgeMs > 0
        ? Math.floor(options.yjsSnapshotMaxAgeMs)
        : DEFAULT_YJS_SNAPSHOT_MAX_AGE_MS
    this.yjsSnapshotMaxBytes =
      options.yjsSnapshotMaxBytes !== undefined && options.yjsSnapshotMaxBytes > 0
        ? Math.floor(options.yjsSnapshotMaxBytes)
        : DEFAULT_YJS_SNAPSHOT_MAX_BYTES
    this.yjsSnapshotMinIntervalMs =
      options.yjsSnapshotMinIntervalMs !== undefined &&
      options.yjsSnapshotMinIntervalMs >= 0
        ? Math.floor(options.yjsSnapshotMinIntervalMs)
        : DEFAULT_YJS_SNAPSHOT_MIN_INTERVAL_MS
    this.yjsCompactDeltaBytes =
      options.yjsCompactDeltaBytes !== undefined &&
      options.yjsCompactDeltaBytes > 0
        ? Math.floor(options.yjsCompactDeltaBytes)
        : DEFAULT_YJS_COMPACT_DELTA_BYTES
    this.yjsCompactDeltaCount =
      options.yjsCompactDeltaCount !== undefined &&
      options.yjsCompactDeltaCount > 0
        ? Math.floor(options.yjsCompactDeltaCount)
        : DEFAULT_YJS_COMPACT_DELTA_COUNT
    this.allowedOrigins = options.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS
    const maxPayload =
      options.maxWsPayloadBytes !== undefined && options.maxWsPayloadBytes > 0
        ? options.maxWsPayloadBytes
        : DEFAULT_MAX_WS_PAYLOAD_BYTES
    this.wss = new WebSocketServer({ noServer: true, maxPayload })
    this.wss.on("error", (err) => {
      console.error(`[collab] WebSocket server error: ${err.message}`)
    })
  }

  private rejectUpgrade(
    socket: Duplex,
    status: string,
    extraHeaders?: Record<string, string>
  ): void {
    const headerLines = extraHeaders
      ? Object.entries(extraHeaders)
          .map(([k, v]) => `${k}: ${v}\r\n`)
          .join("")
      : ""
    try {
      if (!socket.destroyed) {
        socket.end(
          `HTTP/1.1 ${status}\r\n${headerLines}Connection: close\r\nContent-Length: 0\r\n\r\n`
        )
        return
      }
    } catch {
      // Fall through to destroy below.
    }
    try {
      socket.destroy()
    } catch {
      // Nothing left to clean up.
    }
  }

  private pruneTimestamps(times: number[], now: number, windowMs: number): void {
    while (times.length > 0 && now - times[0]! >= windowMs) {
      times.shift()
    }
  }

  private pruneByteEntries(
    entries: Array<{ ts: number; bytes: number }>,
    now: number,
    windowMs: number
  ): number {
    while (entries.length > 0 && now - entries[0]!.ts >= windowMs) {
      entries.shift()
    }
    let total = 0
    for (const entry of entries) {
      total += entry.bytes
    }
    return total
  }

  private pruneRateLimitMaps(now: number, force = false): void {
    const pruneInterval = Math.min(
      this.syncStep1WindowMs,
      this.roomUpgradeWindowMs,
      this.collabUpdateWindowMs
    )
    if (!force && now - this.lastRateLimitPruneAt < pruneInterval) {
      return
    }
    this.lastRateLimitPruneAt = now
    this.pruneTimestamps(this.globalSyncStep1Times, now, this.syncStep1WindowMs)
    this.pruneTimestamps(this.globalUpgradeTimes, now, this.roomUpgradeWindowMs)
    for (const [docPath, times] of this.roomSyncStep1Times) {
      this.pruneTimestamps(times, now, this.syncStep1WindowMs)
      if (times.length === 0) this.roomSyncStep1Times.delete(docPath)
    }
    for (const [docPath, times] of this.roomUpgradeTimes) {
      this.pruneTimestamps(times, now, this.roomUpgradeWindowMs)
      if (times.length === 0) this.roomUpgradeTimes.delete(docPath)
    }
    for (const [docPath, entries] of this.roomSyncStep2Bytes) {
      this.pruneByteEntries(entries, now, this.syncStep1WindowMs)
      if (entries.length === 0) this.roomSyncStep2Bytes.delete(docPath)
    }
    for (const [docPath, entries] of this.roomUpdateEntries) {
      this.pruneByteEntries(entries, now, this.collabUpdateWindowMs)
      if (entries.length === 0) this.roomUpdateEntries.delete(docPath)
    }
    for (const [docPath, times] of this.roomAwarenessTimes) {
      this.pruneTimestamps(times, now, this.collabUpdateWindowMs)
      if (times.length === 0) this.roomAwarenessTimes.delete(docPath)
    }
  }

  private consumeGlobalUpgradeBudget(now: number): boolean {
    this.pruneRateLimitMaps(now)
    this.pruneTimestamps(this.globalUpgradeTimes, now, this.roomUpgradeWindowMs)
    if (this.globalUpgradeTimes.length >= this.maxGlobalUpgradesPerWindow) {
      return false
    }
    this.globalUpgradeTimes.push(now)
    return true
  }

  private consumeRoomUpgradeBudget(docPath: string): boolean {
    const now = performance.now()
    this.pruneRateLimitMaps(now)
    let times = this.roomUpgradeTimes.get(docPath)
    if (!times) {
      if (this.roomUpgradeTimes.size >= this.maxRoomUpgradeEntries) {
        this.pruneRateLimitMaps(now, true)
      }
      if (this.roomUpgradeTimes.size >= this.maxRoomUpgradeEntries) {
        return false
      }
      times = []
      this.roomUpgradeTimes.set(docPath, times)
    } else {
      this.pruneTimestamps(times, now, this.roomUpgradeWindowMs)
    }
    if (times.length >= this.maxRoomUpgradesPerWindow) {
      return false
    }
    times.push(now)
    return true
  }

  private async inspectExistingPathAsync(
    absPath: string
  ): Promise<"missing" | "file" | "other" | "inaccessible"> {
    try {
      const st = await lstat(absPath)
      if (st.isSymbolicLink()) return "other"
      return st.isFile() ? "file" : "other"
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === "ENOENT" || code === "ENOTDIR") return "missing"
      return "inaccessible"
    }
  }

  private incrementPendingUpgrade(docPath: string): void {
    this.pendingUpgrades.set(docPath, (this.pendingUpgrades.get(docPath) ?? 0) + 1)
  }

  private decrementPendingUpgrade(docPath: string): void {
    const next = (this.pendingUpgrades.get(docPath) ?? 1) - 1
    if (next <= 0) {
      this.pendingUpgrades.delete(docPath)
    } else {
      this.pendingUpgrades.set(docPath, next)
    }
  }

  private hasPendingUpgrades(docPath: string): boolean {
    return (this.pendingUpgrades.get(docPath) ?? 0) > 0
  }

  private acquireDiscardGuard(docPath: string): void {
    this.discardingPaths.set(
      docPath,
      (this.discardingPaths.get(docPath) ?? 0) + 1
    )
  }

  private releaseDiscardGuard(docPath: string): void {
    const next = (this.discardingPaths.get(docPath) ?? 1) - 1
    if (next <= 0) {
      this.discardingPaths.delete(docPath)
    } else {
      this.discardingPaths.set(docPath, next)
    }
  }

  private isDiscarding(docPath: string): boolean {
    return (this.discardingPaths.get(docPath) ?? 0) > 0
  }

  async withRoomDiscarded<T>(
    docPath: string,
    fn: () => Promise<T>
  ): Promise<T> {
    this.acquireDiscardGuard(docPath)
    try {
      await this.closeRoom(docPath, { discard: true })
      return await fn()
    } finally {
      this.releaseDiscardGuard(docPath)
    }
  }

  private tryReserveConnectionSlot(docPath: string): (() => void) | null {
    const roomCount = this.roomConnections.get(docPath) ?? 0
    if (
      this.totalConnections >= this.maxTotalConnections ||
      roomCount >= this.maxConnectionsPerRoom
    ) {
      return null
    }
    this.totalConnections++
    this.roomConnections.set(docPath, roomCount + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      this.totalConnections = Math.max(0, this.totalConnections - 1)
      const next = (this.roomConnections.get(docPath) ?? 1) - 1
      if (next <= 0) {
        this.roomConnections.delete(docPath)
      } else {
        this.roomConnections.set(docPath, next)
      }
    }
  }

  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    let url: URL
    try {
      url = new URL(request.url ?? "/", "http://127.0.0.1")
    } catch {
      this.rejectUpgrade(socket, "400 Bad Request")
      return true
    }
    if (!url.pathname.startsWith("/collab/")) {
      return false
    }

    if (this.closed) {
      this.rejectUpgrade(socket, "503 Service Unavailable")
      return true
    }

    const originHeader =
      typeof request.headers?.origin === "string"
        ? request.headers.origin
        : undefined
    const hostHeader =
      typeof request.headers?.host === "string"
        ? request.headers.host
        : undefined
    if (!isOriginAllowed(originHeader, hostHeader, this.allowedOrigins)) {
      this.rejectUpgrade(socket, "403 Forbidden")
      return true
    }

    const rawRoom = url.pathname.slice("/collab/".length)

    let docPath: string
    try {
      docPath = requireMarkdownPath(decodeURIComponent(rawRoom))
    } catch {
      this.rejectUpgrade(socket, "400 Bad Request")
      return true
    }

    void this.completeUpgradeAsync(request, socket, head, docPath)
    return true
  }

  private async completeUpgradeAsync(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    docPath: string
  ): Promise<void> {
    if (this.closed || socket.destroyed) {
      this.rejectUpgrade(socket, "503 Service Unavailable")
      return
    }
    if (!this.consumeGlobalUpgradeBudget(performance.now())) {
      this.rejectUpgrade(socket, "429 Too Many Requests", {
        "Retry-After": String(
          Math.max(1, Math.ceil(this.roomUpgradeWindowMs / 1000))
        ),
      })
      return
    }
    if (this.isDiscarding(docPath)) {
      this.rejectUpgrade(socket, "404 Not Found")
      return
    }

    let absPath: string
    try {
      absPath = (await resolveVaultPathAsync(this.vaultDir, docPath)).absPath
    } catch (err) {
      this.rejectUpgrade(
        socket,
        err instanceof VaultError && err.status === 403
          ? "403 Forbidden"
          : "400 Bad Request"
      )
      return
    }

    if (this.closed || socket.destroyed) return
    if (this.isDiscarding(docPath)) {
      this.rejectUpgrade(socket, "404 Not Found")
      return
    }

    const kind = await this.inspectExistingPathAsync(absPath)
    if (this.closed || socket.destroyed) return
    if (this.isDiscarding(docPath)) {
      this.rejectUpgrade(socket, "404 Not Found")
      return
    }

    if (kind === "other") {
      this.rejectUpgrade(socket, "400 Bad Request")
      return
    }
    if (kind === "inaccessible") {
      this.rejectUpgrade(socket, "403 Forbidden")
      return
    }
    if (
      kind === "missing" &&
      !this.rooms.has(docPath) &&
      !this.openingRooms.has(docPath)
    ) {
      this.rejectUpgrade(socket, "404 Not Found")
      return
    }
    if (!this.consumeRoomUpgradeBudget(docPath)) {
      this.rejectUpgrade(socket, "429 Too Many Requests", {
        "Retry-After": String(
          Math.max(1, Math.ceil(this.roomUpgradeWindowMs / 1000))
        ),
      })
      return
    }
    if (
      !this.rooms.has(docPath) &&
      !this.openingRooms.has(docPath) &&
      this.rooms.size + this.openingRooms.size >= this.maxCollabRooms
    ) {
      this.rejectUpgrade(socket, "503 Service Unavailable")
      return
    }

    // Reserve connection slot atomically before yielding to async room open / upgrade.
    const releaseSlot = this.tryReserveConnectionSlot(docPath)
    if (!releaseSlot) {
      this.rejectUpgrade(socket, "503 Service Unavailable")
      return
    }

    this.incrementPendingUpgrade(docPath)
    let decremented = false
    const releasePending = () => {
      if (!decremented) {
        decremented = true
        this.decrementPendingUpgrade(docPath)
      }
    }

    let room: RoomState
    try {
      room = await this.getOrCreateRoomAsync(docPath)
    } catch (err) {
      releasePending()
      releaseSlot()
      if (err instanceof CollabDocTooLargeError) {
        this.rejectUpgrade(socket, "413 Payload Too Large")
        return
      }
      const isDiscarded =
        this.isDiscarding(docPath) ||
        (err instanceof Error && err.message === "Room discarded")
      if (!isDiscarded) {
        console.error(
          `[collab] Failed to open room ${docPath}: ${err instanceof Error ? err.message : String(err)}`
        )
      }
      this.rejectUpgrade(
        socket,
        isDiscarded ? "404 Not Found" : "503 Service Unavailable"
      )
      return
    }

    if (
      this.closed ||
      socket.destroyed ||
      room.destroyed ||
      room.discarded ||
      this.isDiscarding(docPath)
    ) {
      releasePending()
      releaseSlot()
      if (!socket.destroyed) {
        this.rejectUpgrade(
          socket,
          room.discarded || this.isDiscarding(docPath)
            ? "404 Not Found"
            : "503 Service Unavailable"
        )
      }
      this.maybeReleaseEmptyRoom(room)
      return
    }

    let handedOff = false
    const onSocketCloseBeforeUpgrade = () => {
      if (!handedOff) {
        handedOff = true
        releasePending()
        releaseSlot()
        this.maybeReleaseEmptyRoom(room)
      }
    }
    socket.once("close", onSocketCloseBeforeUpgrade)

    try {
      this.wss.handleUpgrade(request, socket, head, (ws) => {
        handedOff = true
        socket.off("close", onSocketCloseBeforeUpgrade)
        releasePending()
        if (
          this.closed ||
          room.destroyed ||
          room.discarded ||
          this.isDiscarding(docPath)
        ) {
          releaseSlot()
          try {
            if (room.discarded || this.isDiscarding(docPath)) {
              ws.close(1001, "Document deleted")
            } else {
              ws.terminate()
            }
          } catch {
            // Already closed.
          }
          return
        }
        this.onConnection(ws, room, releaseSlot)
      })
    } catch (err) {
      handedOff = true
      socket.off("close", onSocketCloseBeforeUpgrade)
      releasePending()
      releaseSlot()
      this.maybeReleaseEmptyRoom(room)
      console.error(
        `[collab] WebSocket upgrade failed: ${err instanceof Error ? err.message : String(err)}`
      )
      this.rejectUpgrade(socket, "400 Bad Request")
    }
  }

  private safeSend(ws: WebSocket, payload: Uint8Array): void {
    if (ws.readyState !== WebSocket.OPEN) return
    try {
      if (ws.bufferedAmount + payload.byteLength > this.maxOutboundBufferedBytes) {
        ws.close(1008, "Outbound buffer limit exceeded")
        return
      }
      ws.send(payload)
    } catch (err) {
      console.error(
        `[collab] Failed to send message: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  get yjsFullSnapshotEncodeCount(): number {
    return this.yjsFullSnapshotEncodeCountValue
  }

  get persistRoomMainThreadHashCount(): number {
    return this.persistRoomMainThreadHashCountValue
  }

  get persistRoomSkippedUnchangedCount(): number {
    return this.persistRoomSkippedUnchangedCountValue
  }

  get collabWorkerHydrationCount(): number {
    return this.collabWorkerHydrationCountValue
  }

  get collabWorkerSyncProbeCount(): number {
    return this.collabWorkerSyncProbeCountValue
  }

  get collabWorkerExternalProbeCount(): number {
    return this.collabWorkerExternalProbeCountValue
  }

  get collabWorkerCompactionCount(): number {
    return this.collabWorkerCompactionCountValue
  }

  get collabWorkerSyncStep1Count(): number {
    return this.collabWorkerSyncStep1CountValue
  }

  get hasActiveCollabWorker(): boolean {
    return this.collabWorker !== null
  }

  get pendingCollabWorkerJobCount(): number {
    return this.pendingWorkerJobs.size
  }

  private canUseWorkerSqlite(): boolean {
    return (
      !this.closed &&
      !this.collabWorkerUnavailable &&
      this.db.isWalModeEnabled &&
      this.db.dbPath.length > 0 &&
      this.db.dbPath !== ":memory:" &&
      !this.db.dbPath.startsWith("file::memory:")
    )
  }

  private invalidateAllRoomWorkerCaches(): void {
    for (const room of this.rooms.values()) {
      room.workerAckedSeq = null
      room.workerUnackedUpdates.length = 0
      room.workerUnackedBytes = 0
    }
  }

  private registerOpeningHydrateCancel(
    docPath: string,
    cancelView: Int32Array
  ): void {
    let set = this.openingHydrateCancels.get(docPath)
    if (!set) {
      set = new Set()
      this.openingHydrateCancels.set(docPath, set)
    }
    set.add(cancelView)
  }

  private unregisterOpeningHydrateCancel(
    docPath: string,
    cancelView: Int32Array
  ): void {
    const set = this.openingHydrateCancels.get(docPath)
    if (!set) return
    set.delete(cancelView)
    if (set.size === 0) {
      this.openingHydrateCancels.delete(docPath)
    }
  }

  private cancelOpeningHydrations(docPath: string): void {
    const set = this.openingHydrateCancels.get(docPath)
    if (!set) return
    for (const view of set) {
      Atomics.store(view, 0, 1)
    }
  }

  private registerCompactionCancel(
    docPath: string,
    cancelView: Int32Array
  ): void {
    let set = this.activeCompactionCancels.get(docPath)
    if (!set) {
      set = new Set()
      this.activeCompactionCancels.set(docPath, set)
    }
    set.add(cancelView)
  }

  private unregisterCompactionCancel(
    docPath: string,
    cancelView: Int32Array
  ): void {
    const set = this.activeCompactionCancels.get(docPath)
    if (!set) return
    set.delete(cancelView)
    if (set.size === 0) {
      this.activeCompactionCancels.delete(docPath)
    }
  }

  private cancelInflightCompactions(docPath: string): void {
    const set = this.activeCompactionCancels.get(docPath)
    if (!set) return
    for (const view of set) {
      Atomics.store(view, 0, 1)
    }
  }

  private cancelAllInflightCompactions(): void {
    for (const set of this.activeCompactionCancels.values()) {
      for (const view of set) {
        Atomics.store(view, 0, 1)
      }
    }
  }

  private trackInflightCompaction(
    docPath: string,
    promise: Promise<boolean>
  ): void {
    let set = this.inflightCompactions.get(docPath)
    if (!set) {
      set = new Set()
      this.inflightCompactions.set(docPath, set)
    }
    set.add(promise)
  }

  private untrackInflightCompaction(
    docPath: string,
    promise: Promise<boolean>
  ): void {
    const set = this.inflightCompactions.get(docPath)
    if (!set) return
    set.delete(promise)
    if (set.size === 0) {
      this.inflightCompactions.delete(docPath)
    }
  }

  private async awaitInflightCompactions(docPath: string): Promise<void> {
    while (true) {
      const set = this.inflightCompactions.get(docPath)
      if (!set || set.size === 0) return
      const pending = Array.from(set)
      await Promise.allSettled(pending)
    }
  }

  private ensureCollabWorker(): Worker | null {
    if (this.closed || this.collabWorkerUnavailable) return null
    if (this.collabWorker) return this.collabWorker

    const currentPath = fileURLToPath(import.meta.url)
    const currentExt = path.extname(currentPath)
    const isTsRuntime = currentExt === ".ts" || currentExt === ".mts"
    const workerUrl = new URL(
      isTsRuntime ? "./collabWorker.ts" : "./collabWorker.js",
      import.meta.url
    )
    const hasNativeTs = Boolean(
      (process.features as { typescript?: string | boolean }).typescript
    )
    const execArgv = isTsRuntime
      ? hasNativeTs
        ? []
        : ["--experimental-strip-types"]
      : []

    const controlBuffer = new SharedArrayBuffer(COLLAB_CONTROL_BUFFER_BYTES)
    const controlView = new Int32Array(controlBuffer)
    const workerData: CollabWorkerInitData = {
      dbPath: this.canUseWorkerSqlite() ? this.db.dbPath : null,
      controlBuffer,
      maxCachedRooms: this.collabWorkerMaxCachedRooms,
      maxCachedBytes: this.collabWorkerMaxCachedBytes,
      sqliteSynchronous: this.db.sqliteSynchronous,
    }

    let worker: Worker
    try {
      worker = new Worker(workerUrl, {
        workerData,
        execArgv,
      })
    } catch {
      this.collabWorkerUnavailable = true
      return null
    }

    worker.unref()
    this.collabWorker = worker
    this.collabWorkerControl = controlView

    worker.on("message", (msg: CollabWorkerResponse) => {
      if (this.collabWorker !== worker) return
      const job = this.pendingWorkerJobs.get(msg.id)
      if (!job) return
      this.pendingWorkerJobs.delete(msg.id)
      if (this.pendingWorkerJobs.size === 0 && this.collabWorker === worker) {
        worker.unref()
      }
      if (msg.type === "error") {
        job.reject(new CollabWorkerCrashError(msg.message))
        return
      }
      job.resolve(msg)
    })

    const handleWorkerFailure = (reason: string): void => {
      if (this.collabWorker !== worker) return
      this.collabWorker = null
      this.collabWorkerControl = null
      this.invalidateAllRoomWorkerCaches()
      for (const job of Array.from(this.pendingWorkerJobs.values())) {
        if (job.worker !== worker) continue
        this.pendingWorkerJobs.delete(job.id)
        job.reject(
          this.closed
            ? new CollabWorkerClosedError()
            : new CollabWorkerCrashError(reason)
        )
      }
    }

    worker.on("error", (err) => {
      handleWorkerFailure(err instanceof Error ? err.message : String(err))
    })

    worker.on("exit", (code) => {
      if (this.collabWorker === worker) {
        handleWorkerFailure(`Collab worker exited with code ${code}`)
      }
    })

    return worker
  }

  private postWorkerEvictRoom(docPath: string, epoch?: number): void {
    const worker = this.collabWorker
    if (!worker || this.closed) return
    try {
      const req: CollabWorkerEvictRoomRequest = {
        type: "evict-room",
        docPath,
        epoch,
      }
      worker.postMessage(req)
    } catch {
      // Worker may already be exiting.
    }
  }

  private runCollabWorkerRequest<TRes extends CollabWorkerResponse>(
    buildReq: (id: number, cancelBuffer: SharedArrayBuffer) => CollabWorkerRequest,
    onCancelView?: (cancelView: Int32Array) => void
  ): { promise: Promise<TRes>; cancelView: Int32Array } | null {
    const worker = this.ensureCollabWorker()
    if (!worker) return null

    const id = this.collabWorkerNextId++
    const cancelBuffer = new SharedArrayBuffer(4)
    const cancelView = new Int32Array(cancelBuffer)
    const req = buildReq(id, cancelBuffer)

    if (onCancelView) {
      onCancelView(cancelView)
    }

    const promise = new Promise<TRes>((resolve, reject) => {
      if (this.closed || this.collabWorker !== worker) {
        Atomics.store(cancelView, 0, 1)
        reject(
          this.closed
            ? new CollabWorkerClosedError()
            : new CollabWorkerCrashError("Collab worker is not active")
        )
        return
      }
      const job: PendingCollabWorkerJob = {
        id,
        worker,
        cancelView,
        resolve: (res) => resolve(res as TRes),
        reject,
      }
      this.pendingWorkerJobs.set(id, job)
      if (this.pendingWorkerJobs.size === 1 && this.collabWorker === worker) {
        worker.ref()
      }
      try {
        worker.postMessage(req)
      } catch (err) {
        this.pendingWorkerJobs.delete(id)
        if (this.pendingWorkerJobs.size === 0 && this.collabWorker === worker) {
          worker.unref()
        }
        reject(
          new CollabWorkerCrashError(
            err instanceof Error ? err.message : String(err)
          )
        )
      }
    })

    return { promise, cancelView }
  }

  private shutdownCollabWorker(): Promise<void> {
    if (this.workerShutdownPromise) {
      return this.workerShutdownPromise
    }

    const run = (async () => {
      for (const set of this.openingHydrateCancels.values()) {
        for (const view of set) {
          Atomics.store(view, 0, 1)
        }
      }
      this.openingHydrateCancels.clear()
      this.cancelAllInflightCompactions()

      const worker = this.collabWorker
      const control = this.collabWorkerControl
      this.collabWorker = null
      this.collabWorkerControl = null

      for (const job of Array.from(this.pendingWorkerJobs.values())) {
        this.pendingWorkerJobs.delete(job.id)
        Atomics.store(job.cancelView, 0, 1)
        job.reject(new CollabWorkerClosedError())
      }

      if (control) {
        Atomics.store(control, COLLAB_CONTROL_SHUTDOWN_IDX, 1)
      }

      if (worker) {
        try {
          const closeMsg: CollabWorkerRequest = { type: "close" }
          worker.postMessage(closeMsg)
        } catch {
          // Worker may already be exiting.
        }

        if (
          control &&
          Atomics.load(control, COLLAB_CONTROL_DB_OPEN_IDX) !== 0
        ) {
          try {
            Atomics.wait(control, COLLAB_CONTROL_DB_OPEN_IDX, 1, 1500)
          } catch {
            // Non-fatal: proceed to terminate worker.
          }
        }

        worker.unref()
        this.collabWorkerTerminatePromise = worker.terminate().catch(() => 0)
      }

      if (this.collabWorkerTerminatePromise) {
        await this.collabWorkerTerminatePromise
        this.collabWorkerTerminatePromise = null
      }
    })()

    this.workerShutdownPromise = run
    return run
  }

  private recordRoomWorkerUpdate(room: RoomState, update: Uint8Array): void {
    room.docSeq++
    if (room.workerAckedSeq === null) {
      return
    }
    if (
      room.workerUnackedUpdates.length < MAX_WORKER_UNACKED_UPDATES &&
      room.workerUnackedBytes + update.byteLength <= MAX_WORKER_UNACKED_BYTES
    ) {
      room.workerUnackedUpdates.push({
        seq: room.docSeq,
        update: update.slice(),
      })
      room.workerUnackedBytes += update.byteLength
      return
    }

    // Bound main-thread unacked update memory strictly.
    // Never post a racing `sync-room` while an async compaction is in flight.
    if (
      room.compactionPromise !== null ||
      (!room.needsCompaction && this.canUseWorkerSqlite())
    ) {
      room.workerUnackedUpdates.length = 0
      room.workerUnackedBytes = 0
      room.workerAckedSeq = null
      return
    }

    const worker = this.collabWorker
    if (worker && !this.closed) {
      const incrementalUpdates = room.workerUnackedUpdates.map((u) => u.update)
      incrementalUpdates.push(update.slice())
      const baseSeq = room.workerAckedSeq
      try {
        const msg: CollabWorkerSyncRoomRequest = {
          type: "sync-room",
          docPath: room.docPath,
          epoch: room.workerEpoch,
          baseSeq,
          targetSeq: room.docSeq,
          incrementalUpdates,
        }
        worker.postMessage(msg)
        room.workerUnackedUpdates.length = 0
        room.workerUnackedBytes = 0
        room.workerAckedSeq = room.docSeq
        return
      } catch {
        // Fall through to invalidate worker cache.
      }
    }
    room.workerUnackedUpdates.length = 0
    room.workerUnackedBytes = 0
    room.workerAckedSeq = null
  }

  private ackRoomWorkerSeq(room: RoomState, syncedSeq: number): void {
    if (room.workerAckedSeq !== null && syncedSeq < room.workerAckedSeq) {
      return
    }
    if (room.workerUnackedUpdates.length > 0) {
      let keepFrom = 0
      while (
        keepFrom < room.workerUnackedUpdates.length &&
        room.workerUnackedUpdates[keepFrom]!.seq <= syncedSeq
      ) {
        room.workerUnackedBytes = Math.max(
          0,
          room.workerUnackedBytes -
            room.workerUnackedUpdates[keepFrom]!.update.byteLength
        )
        keepFrom++
      }
      if (keepFrom > 0) {
        room.workerUnackedUpdates.splice(0, keepFrom)
      }
    }

    if (syncedSeq === room.docSeq) {
      room.workerAckedSeq = syncedSeq
      room.workerUnackedUpdates.length = 0
      room.workerUnackedBytes = 0
      return
    }

    const first = room.workerUnackedUpdates[0]
    const last = room.workerUnackedUpdates[room.workerUnackedUpdates.length - 1]
    if (first && last && first.seq === syncedSeq + 1 && last.seq === room.docSeq) {
      room.workerAckedSeq = syncedSeq
    } else {
      room.workerAckedSeq = null
      room.workerUnackedUpdates.length = 0
      room.workerUnackedBytes = 0
    }
  }

  private buildWorkerDbFallback(
    room: RoomState,
    overridePendingUpdates?: Uint8Array[]
  ): CollabWorkerDbFallback | undefined {
    if (room.needsCompaction || !this.canUseWorkerSqlite()) {
      return undefined
    }
    if (overridePendingUpdates === undefined && room.compactionPromise !== null) {
      return undefined
    }
    return {
      hasPersistedBase: room.hasPersistedBase,
      persistedBaseBytes: room.persistedBaseBytes,
      minDeltaCount: room.uncompactedDeltaCount,
      pendingSnapshotUpdates: overridePendingUpdates ?? room.pendingSnapshotUpdates,
    }
  }

  private clearRoomQueue(room: RoomState): void {
    if (room.activeProbeCancelView) {
      Atomics.store(room.activeProbeCancelView, 0, 1)
    }
    if (room.pendingFrames.length === 0) {
      room.pendingFrameBytes = 0
      return
    }
    const items = room.pendingFrames.splice(0, room.pendingFrames.length)
    room.pendingFrameBytes = 0
    for (const item of items) {
      if (item.kind === "external-content") {
        item.resolve()
      }
    }
  }

  private removeQueuedFramesForSocket(room: RoomState, ws: WebSocket): void {
    if (room.pendingFrames.length === 0) return
    let writeIdx = 0
    for (let i = 0; i < room.pendingFrames.length; i++) {
      const item = room.pendingFrames[i]!
      if (item.kind !== "external-content" && item.ws === ws) {
        room.pendingFrameBytes = Math.max(0, room.pendingFrameBytes - item.bytes)
        continue
      }
      room.pendingFrames[writeIdx++] = item
    }
    room.pendingFrames.length = writeIdx
  }

  private saveRoomSnapshot(docPath: string, snapshot: Uint8Array): boolean {
    try {
      if (snapshot.byteLength > this.maxYjsDocBytes) {
        throw new YjsSnapshotQuotaError(
          `Yjs snapshot size (${snapshot.byteLength} bytes) exceeds document size limit (${this.maxYjsDocBytes} bytes)`
        )
      }
      if (snapshot.byteLength > this.maxYjsSnapshotTotalBytes) {
        throw new YjsSnapshotQuotaError(
          `Yjs snapshot size (${snapshot.byteLength} bytes) exceeds snapshot storage quota (${this.maxYjsSnapshotTotalBytes} bytes)`
        )
      }
      this.db.saveYjsSnapshot(docPath, snapshot)
      return true
    } catch (err) {
      if (!(err instanceof YjsSnapshotQuotaError)) throw err
      console.error(`[collab] Refused to persist Yjs snapshot for ${docPath}: ${err.message}`)
      return false
    }
  }

  private attachDocListeners(room: RoomState): void {
    const yText = room.doc.getText("markdown")
    yText.observe((event) => {
      for (const op of event.delta) {
        if (typeof op.insert === "string") {
          room.textBytes += Buffer.byteLength(op.insert, "utf8")
        } else if (op.delete !== undefined || op.insert !== undefined) {
          // Keep the previous upper bound until persistence or a cap check.
          room.textBytesDirty = true
        }
      }
    })

    room.doc.on("update", (update: Uint8Array, origin: unknown) => {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, MESSAGE_SYNC)
      syncProtocol.writeUpdate(encoder, update)
      const payload = encoding.toUint8Array(encoder)

      for (const conn of room.conns.keys()) {
        if (conn !== origin && conn.readyState === WebSocket.OPEN) {
          this.safeSend(conn, payload)
        }
      }

      if (origin !== "bootstrap") {
        this.recordRoomWorkerUpdate(room, update)
        if (origin === "server-sync") {
          room.pendingUpdateBytes += update.byteLength
        } else {
          this.schedulePersist(room)
        }
        this.markSnapshotDirty(room, update)
      }
    })
  }

  private attachAwarenessListener(room: RoomState): void {
    const awareness = room.awareness
    awareness.on(
      "update",
      (
        {
          added,
          updated,
          removed,
        }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown
      ) => {
        const changedClients = added.concat(updated, removed)
        if (origin instanceof WebSocket) {
          const controlled = room.conns.get(origin)
          if (controlled) {
            for (const id of added) {
              controlled.add(id)
              room.awarenessOwners.set(id, origin)
            }
          }
        }
        for (const id of removed) {
          this.clearAwarenessClientAccounting(room, id)
        }
        if (changedClients.length === 0) return

        let hasRecipient = false
        for (const conn of room.conns.keys()) {
          if (conn !== origin && conn.readyState === WebSocket.OPEN) {
            hasRecipient = true
            break
          }
        }
        if (!hasRecipient) return

        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, MESSAGE_AWARENESS)
        encoding.writeVarUint8Array(
          encoder,
          awarenessProtocol.encodeAwarenessUpdate(awareness, changedClients)
        )
        const payload = encoding.toUint8Array(encoder)

        for (const conn of room.conns.keys()) {
          if (conn !== origin && conn.readyState === WebSocket.OPEN) {
            this.safeSend(conn, payload)
          }
        }
      }
    )
  }

  private getOrCreateRoomAsync(docPath: string): Promise<RoomState> {
    const existing = this.rooms.get(docPath)
    if (existing && !existing.destroyed && !existing.discarded) {
      return Promise.resolve(existing)
    }

    const opening = this.openingRooms.get(docPath)
    if (opening) return opening

    const openPromise = this.loadRoomAsync(docPath).finally(() => {
      if (this.openingRooms.get(docPath) === openPromise) {
        this.openingRooms.delete(docPath)
        this.roomGenerations.delete(docPath)
      }
    })
    this.openingRooms.set(docPath, openPromise)
    return openPromise
  }

  private createRoomState(params: {
    docPath: string
    doc: Y.Doc
    snapshotPersisted: boolean
    hasPersistedBase: boolean
    persistedBaseBytes: number
    uncompactedDeltaBytes: number
    uncompactedDeltaCount: number
    lastPersistedDeltaId: number
    needsCompaction: boolean
    textBytes: number
    encodedStateBytes: number
    lastPersistedMarkdownHash: string | null
    lastDiskHash?: string | null
    lastDiskContent?: string | null
    lastPersistedStateVector: Uint8Array | null
    workerEpoch: number
    workerAckedSeq: number | null
  }): RoomState {
    const awareness = new awarenessProtocol.Awareness(params.doc)
    const room: RoomState = {
      docPath: params.docPath,
      doc: params.doc,
      awareness,
      conns: new Map(),
      connReleasers: new Map(),
      connProbeWindows: new Map(),
      awarenessStateBytes: new Map(),
      awarenessOwners: new Map(),
      awarenessTotalBytes: 0,
      saveTimer: null,
      snapshotTimer: null,
      snapshotDirty: false,
      snapshotDirtySince: null,
      snapshotDirtyBytes: 0,
      lastSnapshotPersistedAt: params.snapshotPersisted ? Date.now() : 0,
      pendingSnapshotUpdates: [],
      pendingSnapshotUpdateBytes: 0,
      hasPersistedBase: params.hasPersistedBase,
      persistedBaseBytes: params.persistedBaseBytes,
      uncompactedDeltaBytes: params.uncompactedDeltaBytes,
      uncompactedDeltaCount: params.uncompactedDeltaCount,
      lastPersistedDeltaId: params.lastPersistedDeltaId,
      needsCompaction: params.needsCompaction,
      compactionPromise: null,
      activeCompactionCancelView: null,
      compactionPending: false,
      compactionPendingAllowClose: false,
      deltaAppendGeneration: 0,
      persistPromise: null,
      persistPending: false,
      persistAllowClose: false,
      persistTeardown: false,
      persistFlushSnapshot: false,
      destroyed: false,
      discarded: false,
      lastAutoRevisionAt: Date.now(),
      textBytes: params.textBytes,
      textBytesDirty: false,
      encodedStateBytes: params.encodedStateBytes,
      pendingUpdateBytes: 0,
      lastEncodedRefreshAt: 0,
      lastPersistedMarkdownHash: params.lastPersistedMarkdownHash,
      lastDiskHash: params.lastDiskHash ?? null,
      lastDiskContent: params.lastDiskContent ?? null,
      lastPersistedDocSeq:
        params.lastPersistedMarkdownHash !== null ? 0 : null,
      lastPersistedTextBytes:
        params.lastPersistedMarkdownHash !== null ? params.textBytes : null,
      lastPersistedStateVector: params.lastPersistedStateVector,
      workerEpoch: params.workerEpoch,
      docSeq: 0,
      workerAckedSeq: params.workerAckedSeq,
      workerUnackedUpdates: [],
      workerUnackedBytes: 0,
      pendingFrames: [],
      pendingFrameBytes: 0,
      drainingQueue: false,
      queueDrainPromise: null,
      activeProbeCancelView: null,
    }
    this.attachDocListeners(room)
    this.attachAwarenessListener(room)
    this.rooms.set(params.docPath, room)
    return room
  }

  private async runWorkerHydrateOnce(
    docPath: string,
    reqFields: Omit<CollabWorkerHydrateRequest, "type" | "id" | "cancelBuffer">
  ): Promise<CollabWorkerHydrateResult | null> {
    let trackedCancelView: Int32Array | null = null
    const handle = this.runCollabWorkerRequest<CollabWorkerHydrateResult>(
      (id, cancelBuffer) => ({
        type: "hydrate",
        id,
        ...reqFields,
        cancelBuffer,
      }),
      (cancelView) => {
        trackedCancelView = cancelView
        this.registerOpeningHydrateCancel(docPath, cancelView)
      }
    )
    if (!handle) return null
    try {
      return await handle.promise
    } finally {
      if (trackedCancelView) {
        this.unregisterOpeningHydrateCancel(docPath, trackedCancelView)
      }
    }
  }

  private async loadRoomMainThreadAsync(
    docPath: string,
    isCancelled: () => boolean
  ): Promise<RoomState> {
    let doc = createMarkdownOnlyDoc()
    let yText = doc.getText("markdown")
    let loadedLatestUpdatedAt: number | null = null
    let initialEncodedBytes: number | undefined
    let snapshotPersisted = false
    let hasPersistedBase = false
    let persistedBaseBytes = 0
    let uncompactedDeltaBytes = 0
    let uncompactedDeltaCount = 0
    let lastPersistedDeltaId = 0
    let needsCompaction = false
    try {
      const persisted = this.db.getYjsSnapshotWithUpdates(docPath)
      if (persisted) {
        const baseBytes = persisted.baseSnapshot?.byteLength ?? 0
        const combinedBytes = baseBytes + persisted.deltaBytes
        if (baseBytes <= this.maxYjsDocBytes) {
          if (persisted.baseSnapshot) {
            Y.applyUpdate(doc, persisted.baseSnapshot, "bootstrap")
            hasPersistedBase = true
            persistedBaseBytes = baseBytes
          }
          for (const delta of persisted.updates) {
            Y.applyUpdate(doc, delta, "bootstrap")
          }
          uncompactedDeltaBytes = persisted.deltaBytes
          uncompactedDeltaCount = persisted.updates.length
          lastPersistedDeltaId = persisted.maxDeltaId
          loadedLatestUpdatedAt = persisted.latestUpdatedAt
          snapshotPersisted = true
          if (persisted.updates.length === 0 && persisted.baseSnapshot) {
            initialEncodedBytes = persisted.baseSnapshot.byteLength
          } else if (combinedBytes <= this.maxYjsDocBytes) {
            initialEncodedBytes = combinedBytes
          } else {
            const actualBytes = Y.encodeStateAsUpdate(doc).byteLength
            if (actualBytes > this.maxYjsDocBytes) {
              doc.destroy()
              doc = createMarkdownOnlyDoc()
              yText = doc.getText("markdown")
              loadedLatestUpdatedAt = null
              initialEncodedBytes = undefined
              snapshotPersisted = false
              hasPersistedBase = false
              persistedBaseBytes = 0
              uncompactedDeltaBytes = 0
              uncompactedDeltaCount = 0
              lastPersistedDeltaId = 0
            } else {
              initialEncodedBytes = actualBytes
            }
          }
        }
      }
    } catch (err) {
      console.error(
        `[collab] Failed to load Yjs snapshot for ${docPath}: ${err instanceof Error ? err.message : String(err)}`
      )
      doc.destroy()
      doc = createMarkdownOnlyDoc()
      yText = doc.getText("markdown")
      loadedLatestUpdatedAt = null
      initialEncodedBytes = undefined
      snapshotPersisted = false
      hasPersistedBase = false
      persistedBaseBytes = 0
      uncompactedDeltaBytes = 0
      uncompactedDeltaCount = 0
      lastPersistedDeltaId = 0
    }
    let diskSynced = false
    try {
      const resolved = await resolveVaultPathAsync(this.vaultDir, docPath)
      const st = await lstat(resolved.absPath)
      if (!st.isSymbolicLink() && st.isFile()) {
        const docRow = this.db.getDocument(docPath)
        const diskIsNewer =
          loadedLatestUpdatedAt === null ||
          st.mtimeMs > loadedLatestUpdatedAt ||
          (docRow !== undefined && docRow.updated_at > loadedLatestUpdatedAt)
        if (diskIsNewer) {
          const diskDoc = await readVaultDocumentAsync(this.vaultDir, docPath)
          if (isCancelled()) {
            doc.destroy()
            throw new Error(this.closed ? "CollabHub is closed" : "Room discarded")
          }
          const diskBytes = Buffer.byteLength(diskDoc.content, "utf8")
          if (diskBytes > this.maxYjsDocBytes) {
            doc.destroy()
            throw new CollabDocTooLargeError(
              `Document ${docPath} (${diskBytes} bytes) exceeds maxYjsDocBytes (${this.maxYjsDocBytes})`
            )
          }
          if (diskDoc.content !== yText.toString()) {
            doc.transact(() => {
              applyMinimalYTextDiff(yText, diskDoc.content)
            }, "bootstrap")
            let reconciledState = Y.encodeStateAsUpdate(doc)
            if (reconciledState.byteLength > this.maxYjsDocBytes) {
              const freshDoc = createMarkdownOnlyDoc()
              freshDoc.transact(() => {
                if (diskDoc.content.length > 0) {
                  freshDoc.getText("markdown").insert(0, diskDoc.content)
                }
              }, "bootstrap")
              const freshState = Y.encodeStateAsUpdate(freshDoc)
              if (freshState.byteLength > this.maxYjsDocBytes) {
                freshDoc.destroy()
                doc.destroy()
                throw new CollabDocTooLargeError(
                  `Document ${docPath} encoded Yjs state (${freshState.byteLength} bytes) exceeds maxYjsDocBytes (${this.maxYjsDocBytes})`
                )
              }
              doc.destroy()
              doc = freshDoc
              yText = doc.getText("markdown")
              reconciledState = freshState
            }
            initialEncodedBytes = reconciledState.byteLength
            if (!isCancelled()) {
              snapshotPersisted = this.saveRoomSnapshot(docPath, reconciledState)
              if (snapshotPersisted) {
                hasPersistedBase = true
                persistedBaseBytes = reconciledState.byteLength
                uncompactedDeltaBytes = 0
                uncompactedDeltaCount = 0
                lastPersistedDeltaId = 0
                needsCompaction = false
              } else {
                needsCompaction = true
              }
            }
          }
        }
        diskSynced = true
      }
    } catch (err) {
      if (
        err instanceof CollabDocTooLargeError ||
        (err instanceof Error &&
          (err.message === "CollabHub is closed" || err.message === "Room discarded"))
      ) {
        throw err
      }
      // Keep snapshot state if disk file cannot be read.
    }

    if (isCancelled()) {
      doc.destroy()
      throw new Error(this.closed ? "CollabHub is closed" : "Room discarded")
    }

    const initialMarkdown = yText.toString()
    const initialTextBytes = Buffer.byteLength(initialMarkdown, "utf8")
    const resolvedInitialEncodedBytes =
      initialEncodedBytes ?? Y.encodeStateAsUpdate(doc).byteLength
    if (
      initialTextBytes > this.maxYjsDocBytes ||
      resolvedInitialEncodedBytes > this.maxYjsDocBytes
    ) {
      doc.destroy()
      throw new CollabDocTooLargeError(
        `Document ${docPath} exceeds maxYjsDocBytes (${this.maxYjsDocBytes})`
      )
    }

    return this.createRoomState({
      docPath,
      doc,
      snapshotPersisted,
      hasPersistedBase,
      persistedBaseBytes,
      uncompactedDeltaBytes,
      uncompactedDeltaCount,
      lastPersistedDeltaId,
      needsCompaction,
      textBytes: initialTextBytes,
      encodedStateBytes: resolvedInitialEncodedBytes,
      lastPersistedMarkdownHash: diskSynced ? sha256Hex(normalizeNewlines(initialMarkdown)) : null,
      lastDiskHash: diskSynced ? sha256Hex(normalizeNewlines(initialMarkdown)) : null,
      lastDiskContent: diskSynced ? normalizeNewlines(initialMarkdown) : null,
      lastPersistedStateVector:
        snapshotPersisted && uncompactedDeltaCount === 0 && hasPersistedBase
          ? Y.encodeStateVector(doc)
          : null,
      workerEpoch: this.nextWorkerRoomEpoch++,
      workerAckedSeq: null,
    })
  }

  private async loadRoomAsync(docPath: string): Promise<RoomState> {
    const gen = this.roomGenerations.get(docPath) ?? 0
    const isCancelled = (): boolean =>
      this.closed ||
      this.isDiscarding(docPath) ||
      (this.roomGenerations.get(docPath) ?? 0) !== gen

    const pendingClose = this.closingPersists.get(docPath)
    if (pendingClose) {
      await pendingClose.catch(() => undefined)
    }

    if (isCancelled()) {
      throw new Error(this.closed ? "CollabHub is closed" : "Room discarded")
    }
    const existing = this.rooms.get(docPath)
    if (existing && !existing.destroyed && !existing.discarded) return existing

    if (!this.canUseWorkerSqlite()) {
      return await this.loadRoomMainThreadAsync(docPath, isCancelled)
    }

    // Lightweight disk metadata check + async disk read only when disk looks newer than persisted snapshot.
    let diskExists = false
    let diskMtimeMs: number | undefined
    let docRowUpdatedAt: number | undefined
    let diskContent: string | undefined

    try {
      const resolved = await resolveVaultPathAsync(this.vaultDir, docPath)
      const st = await lstat(resolved.absPath)
      if (isCancelled()) {
        throw new Error(this.closed ? "CollabHub is closed" : "Room discarded")
      }
      if (!st.isSymbolicLink() && st.isFile()) {
        diskExists = true
        diskMtimeMs = st.mtimeMs
        const docRow = this.db.getDocument(docPath)
        docRowUpdatedAt = docRow?.updated_at
        const snapMeta = this.db.getYjsSnapshotLatestMeta(docPath)
        const diskLooksNewer =
          snapMeta === null ||
          snapMeta.latestUpdatedAt === null ||
          snapMeta.baseBytes > this.maxYjsDocBytes ||
          st.mtimeMs > snapMeta.latestUpdatedAt ||
          (docRowUpdatedAt !== undefined &&
            docRowUpdatedAt > snapMeta.latestUpdatedAt)
        if (diskLooksNewer) {
          const diskDoc = await readVaultDocumentAsync(this.vaultDir, docPath)
          if (isCancelled()) {
            throw new Error(
              this.closed ? "CollabHub is closed" : "Room discarded"
            )
          }
          const diskBytes = Buffer.byteLength(diskDoc.content, "utf8")
          if (diskBytes > this.maxYjsDocBytes) {
            throw new CollabDocTooLargeError(
              `Document ${docPath} (${diskBytes} bytes) exceeds maxYjsDocBytes (${this.maxYjsDocBytes})`
            )
          }
          diskContent = diskDoc.content
        }
      }
    } catch (err) {
      if (
        err instanceof CollabDocTooLargeError ||
        (err instanceof Error &&
          (err.message === "CollabHub is closed" || err.message === "Room discarded"))
      ) {
        throw err
      }
      // Keep snapshot state if disk file cannot be read.
      diskExists = false
      diskMtimeMs = undefined
      docRowUpdatedAt = undefined
      diskContent = undefined
    }

    if (isCancelled()) {
      throw new Error(this.closed ? "CollabHub is closed" : "Room discarded")
    }

    const epoch = this.nextWorkerRoomEpoch++
    let workerResult: CollabWorkerHydrateResult | null
    try {
      workerResult = await this.runWorkerHydrateOnce(docPath, {
        docPath,
        epoch,
        maxYjsDocBytes: this.maxYjsDocBytes,
        diskExists,
        diskContent,
        diskMtimeMs,
        docRowUpdatedAt,
      })

      if (workerResult && workerResult.status === "need-disk") {
        if (isCancelled()) {
          throw new Error(
            this.closed ? "CollabHub is closed" : "Room discarded"
          )
        }
        let fallbackDiskExists = false
        let fallbackDiskContent: string | undefined
        try {
          const diskDoc = await readVaultDocumentAsync(this.vaultDir, docPath)
          if (isCancelled()) {
            throw new Error(
              this.closed ? "CollabHub is closed" : "Room discarded"
            )
          }
          const diskBytes = Buffer.byteLength(diskDoc.content, "utf8")
          if (diskBytes > this.maxYjsDocBytes) {
            throw new CollabDocTooLargeError(
              `Document ${docPath} (${diskBytes} bytes) exceeds maxYjsDocBytes (${this.maxYjsDocBytes})`
            )
          }
          fallbackDiskExists = true
          fallbackDiskContent = diskDoc.content
        } catch (err) {
          if (
            err instanceof CollabDocTooLargeError ||
            (err instanceof Error &&
              (err.message === "CollabHub is closed" ||
                err.message === "Room discarded"))
          ) {
            throw err
          }
        }
        workerResult = await this.runWorkerHydrateOnce(docPath, {
          docPath,
          epoch,
          maxYjsDocBytes: this.maxYjsDocBytes,
          diskExists: fallbackDiskExists,
          diskContent: fallbackDiskContent,
          diskMtimeMs,
          docRowUpdatedAt,
          skipSnapshot: true,
        })
      }
    } catch (err) {
      if (err instanceof CollabWorkerClosedError) {
        throw new Error(this.closed ? "CollabHub is closed" : "Room discarded")
      }
      if (err instanceof CollabWorkerCrashError) {
        if (isCancelled()) {
          throw new Error(
            this.closed ? "CollabHub is closed" : "Room discarded"
          )
        }
        return await this.loadRoomMainThreadAsync(docPath, isCancelled)
      }
      throw err
    }

    if (!workerResult) {
      if (isCancelled()) {
        throw new Error(this.closed ? "CollabHub is closed" : "Room discarded")
      }
      return await this.loadRoomMainThreadAsync(docPath, isCancelled)
    }

    if (workerResult.status === "aborted") {
      this.postWorkerEvictRoom(docPath, epoch)
      throw new Error(this.closed ? "CollabHub is closed" : "Room discarded")
    }
    if (workerResult.status === "doc-too-large") {
      throw new CollabDocTooLargeError(workerResult.message)
    }
    if (workerResult.status !== "ok") {
      return await this.loadRoomMainThreadAsync(docPath, isCancelled)
    }

    this.collabWorkerHydrationCountValue++

    if (isCancelled()) {
      this.postWorkerEvictRoom(docPath, epoch)
      throw new Error(this.closed ? "CollabHub is closed" : "Room discarded")
    }

    const doc = createMarkdownOnlyDoc()
    if (workerResult.compactedState.byteLength > 0) {
      Y.applyUpdate(doc, workerResult.compactedState, "bootstrap")
    }

    let snapshotPersisted = workerResult.snapshotPersisted
    let hasPersistedBase = workerResult.hasPersistedBase
    let persistedBaseBytes = workerResult.persistedBaseBytes
    let uncompactedDeltaBytes = workerResult.uncompactedDeltaBytes
    let uncompactedDeltaCount = workerResult.uncompactedDeltaCount
    let lastPersistedDeltaId = workerResult.maxDeltaId
    let needsCompaction = workerResult.needsCompaction
    let lastPersistedStateVector = workerResult.stateVector

    if (workerResult.reconciledFromDisk && !isCancelled()) {
      snapshotPersisted = this.saveRoomSnapshot(
        docPath,
        workerResult.compactedState
      )
      if (snapshotPersisted) {
        hasPersistedBase = true
        persistedBaseBytes = workerResult.compactedState.byteLength
        uncompactedDeltaBytes = 0
        uncompactedDeltaCount = 0
        lastPersistedDeltaId = 0
        needsCompaction = false
        lastPersistedStateVector = Y.encodeStateVector(doc)
      } else {
        needsCompaction = true
        lastPersistedStateVector = null
      }
    }

    if (isCancelled()) {
      doc.destroy()
      this.postWorkerEvictRoom(docPath, epoch)
      throw new Error(this.closed ? "CollabHub is closed" : "Room discarded")
    }

    return this.createRoomState({
      docPath,
      doc,
      snapshotPersisted,
      hasPersistedBase,
      persistedBaseBytes,
      uncompactedDeltaBytes,
      uncompactedDeltaCount,
      lastPersistedDeltaId,
      needsCompaction,
      textBytes: workerResult.textBytes,
      encodedStateBytes: workerResult.encodedBytes,
      lastPersistedMarkdownHash: workerResult.stateHash,
      lastPersistedStateVector,
      workerEpoch: epoch,
      workerAckedSeq: 0,
    })
  }

  private consumeProbeBudget(
    room: RoomState,
    origin: WebSocket,
    now: number
  ): boolean {
    const prev = room.connProbeWindows.get(origin)
    if (!prev || now - prev.windowStart >= YJS_PROBE_RATE_WINDOW_MS) {
      room.connProbeWindows.set(origin, { windowStart: now, count: 1 })
      return true
    }
    if (prev.count >= YJS_MAX_PROBES_PER_WINDOW) {
      return false
    }
    prev.count++
    return true
  }

  private tryApplyIncomingSyncUpdateFastPath(
    room: RoomState,
    update: Uint8Array,
    origin: WebSocket
  ):
    | { status: "applied" }
    | { status: "needs-probe" }
    | { status: "rejected"; closeCode: 1008 | 1009; reason: string } {
    if (update.byteLength > this.maxYjsDocBytes) {
      return {
        status: "rejected",
        closeCode: 1009,
        reason: "Document size limit exceeded",
      }
    }

    const estimatedEncoded =
      room.encodedStateBytes + room.pendingUpdateBytes + update.byteLength
    const estimatedText = room.textBytes + update.byteLength
    const nearCapThreshold = Math.floor(
      this.maxYjsDocBytes * YJS_NEAR_CAP_RATIO
    )
    const approachMargin =
      estimatedEncoded > nearCapThreshold || estimatedText > nearCapThreshold
        ? YJS_CAP_PROBE_MARGIN_BYTES
        : 0

    if (
      estimatedEncoded + approachMargin <= this.maxYjsDocBytes &&
      estimatedText + approachMargin <= this.maxYjsDocBytes
    ) {
      try {
        Y.applyUpdate(room.doc, update, origin)
      } catch (err) {
        if (err instanceof UnsupportedSharedRootError) {
          return {
            status: "rejected",
            closeCode: 1008,
            reason: "Unsupported shared type",
          }
        }
        throw err
      }
      room.pendingUpdateBytes += update.byteLength
      return { status: "applied" }
    }

    return { status: "needs-probe" }
  }

  private applyIncomingSyncUpdateMainThreadFallback(
    room: RoomState,
    update: Uint8Array,
    origin: WebSocket,
    now: number
  ): { ok: true } | { ok: false; closeCode: 1008 | 1009; reason: string } {
    if (
      room.textBytesDirty &&
      now - room.lastEncodedRefreshAt >= YJS_STATE_REFRESH_COOLDOWN_MS
    ) {
      room.textBytes = Buffer.byteLength(
        room.doc.getText("markdown").toString(),
        "utf8"
      )
      room.textBytesDirty = false
    }
    const currentState = Y.encodeStateAsUpdate(room.doc)
    room.encodedStateBytes = currentState.byteLength
    room.pendingUpdateBytes = 0
    room.lastEncodedRefreshAt = now
    if (
      room.encodedStateBytes + update.byteLength <= this.maxYjsDocBytes &&
      room.textBytes + update.byteLength <= this.maxYjsDocBytes
    ) {
      try {
        Y.applyUpdate(room.doc, update, origin)
      } catch (err) {
        if (err instanceof UnsupportedSharedRootError) {
          return { ok: false, closeCode: 1008, reason: "Unsupported shared type" }
        }
        throw err
      }
      room.pendingUpdateBytes += update.byteLength
      return { ok: true }
    }

    const probe = createMarkdownOnlyDoc()
    const probeText = probe.getText("markdown")
    let nextStateBytes: number
    let nextTextBytes: number
    try {
      Y.applyUpdate(probe, currentState)
      Y.applyUpdate(probe, update)
      nextStateBytes = Y.encodeStateAsUpdate(probe).byteLength
      nextTextBytes = Buffer.byteLength(probeText.toString(), "utf8")
      if (
        nextStateBytes > this.maxYjsDocBytes ||
        nextTextBytes > this.maxYjsDocBytes
      ) {
        return {
          ok: false,
          closeCode: 1009,
          reason: "Document size limit exceeded",
        }
      }
    } catch (err) {
      if (err instanceof UnsupportedSharedRootError) {
        return { ok: false, closeCode: 1008, reason: "Unsupported shared type" }
      }
      throw err
    } finally {
      probe.destroy()
    }

    Y.applyUpdate(room.doc, update, origin)
    room.encodedStateBytes = nextStateBytes
    room.textBytes = nextTextBytes
    room.textBytesDirty = false
    room.pendingUpdateBytes = 0
    return { ok: true }
  }

  private async runWorkerProbeSyncOnce(
    room: RoomState,
    update: Uint8Array,
    fullState?: Uint8Array
  ): Promise<CollabWorkerProbeSyncResult | null> {
    const baseSeq = fullState ? null : room.workerAckedSeq
    const incrementalUpdates =
      baseSeq !== null
        ? room.workerUnackedUpdates.map((u) => u.update)
        : undefined
    const dbFallback = fullState ? undefined : this.buildWorkerDbFallback(room)
    const targetSeq = room.docSeq
    const epoch = room.workerEpoch

    let activeCancelView: Int32Array | null = null
    const handle = this.runCollabWorkerRequest<CollabWorkerProbeSyncResult>(
      (id, cancelBuffer) => ({
        type: "probe-sync-update",
        id,
        docPath: room.docPath,
        epoch,
        targetSeq,
        baseSeq,
        incrementalUpdates,
        dbFallback,
        fullState,
        incomingUpdate: update,
        maxYjsDocBytes: this.maxYjsDocBytes,
        cancelBuffer,
      }),
      (cancelView) => {
        activeCancelView = cancelView
        room.activeProbeCancelView = cancelView
      }
    )
    if (!handle) return null
    try {
      return await handle.promise
    } finally {
      if (room.activeProbeCancelView === activeCancelView) {
        room.activeProbeCancelView = null
      }
    }
  }

  private async applyIncomingSyncUpdateAsync(
    room: RoomState,
    update: Uint8Array,
    origin: WebSocket
  ): Promise<
    { ok: true } | { ok: false; closeCode: 1008 | 1009 | 1011; reason: string }
  > {
    const fast = this.tryApplyIncomingSyncUpdateFastPath(room, update, origin)
    if (fast.status === "applied") {
      return { ok: true }
    }
    if (fast.status === "rejected") {
      return {
        ok: false,
        closeCode: fast.closeCode,
        reason: fast.reason,
      }
    }

    const now = Date.now()
    // Charge the refresh even when it lets us skip the cloned-doc probe.
    if (!this.consumeProbeBudget(room, origin, now)) {
      return {
        ok: false,
        closeCode: 1008,
        reason: "Rate limit exceeded",
      }
    }

    if (this.collabWorkerUnavailable) {
      return this.applyIncomingSyncUpdateMainThreadFallback(
        room,
        update,
        origin,
        now
      )
    }

    let workerRes: CollabWorkerProbeSyncResult | null
    try {
      workerRes = await this.runWorkerProbeSyncOnce(room, update)
      if (
        workerRes &&
        workerRes.status === "need-state" &&
        !this.closed &&
        !room.destroyed &&
        !room.discarded &&
        room.conns.has(origin)
      ) {
        const fullState = Y.encodeStateAsUpdate(room.doc)
        workerRes = await this.runWorkerProbeSyncOnce(room, update, fullState)
      }
    } catch (err) {
      if (err instanceof CollabWorkerClosedError) {
        return { ok: true }
      }
      // Fail closed on unexpected worker crash rather than bypassing maxYjsDocBytes.
      return {
        ok: false,
        closeCode: 1011,
        reason: "Cap verification failed",
      }
    }

    if (!workerRes) {
      return this.applyIncomingSyncUpdateMainThreadFallback(
        room,
        update,
        origin,
        now
      )
    }

    if (
      this.closed ||
      room.destroyed ||
      room.discarded ||
      !room.conns.has(origin) ||
      workerRes.status === "aborted"
    ) {
      return { ok: true }
    }

    if (workerRes.status === "need-state") {
      return {
        ok: false,
        closeCode: 1011,
        reason: "Cap verification failed",
      }
    }

    this.collabWorkerSyncProbeCountValue++
    this.ackRoomWorkerSeq(room, workerRes.syncedSeq)

    if (workerRes.status === "unsupported-root") {
      return { ok: false, closeCode: 1008, reason: "Unsupported shared type" }
    }
    if (workerRes.status === "doc-too-large") {
      return {
        ok: false,
        closeCode: 1009,
        reason: "Document size limit exceeded",
      }
    }

    if (workerRes.mode === "refresh-only") {
      room.encodedStateBytes = workerRes.encodedBytes
      room.textBytes = workerRes.textBytes
      room.textBytesDirty = false
      room.pendingUpdateBytes = 0
      room.lastEncodedRefreshAt = now
      try {
        Y.applyUpdate(room.doc, update, origin)
      } catch (err) {
        if (err instanceof UnsupportedSharedRootError) {
          return {
            ok: false,
            closeCode: 1008,
            reason: "Unsupported shared type",
          }
        }
        throw err
      }
      room.pendingUpdateBytes += update.byteLength
      return { ok: true }
    }

    try {
      Y.applyUpdate(room.doc, update, origin)
    } catch (err) {
      if (err instanceof UnsupportedSharedRootError) {
        return {
          ok: false,
          closeCode: 1008,
          reason: "Unsupported shared type",
        }
      }
      throw err
    }
    room.encodedStateBytes = workerRes.encodedBytes
    room.textBytes = workerRes.textBytes
    room.textBytesDirty = false
    room.pendingUpdateBytes = 0
    room.lastEncodedRefreshAt = now
    return { ok: true }
  }

  private async runWorkerEncodeSyncStep1Once(
    room: RoomState,
    payload: Uint8Array,
    fullState?: Uint8Array
  ): Promise<CollabWorkerEncodeSyncStep1Result | null> {
    const baseSeq = fullState ? null : room.workerAckedSeq
    const incrementalUpdates =
      baseSeq !== null
        ? room.workerUnackedUpdates.map((u) => u.update)
        : undefined
    const dbFallback = fullState ? undefined : this.buildWorkerDbFallback(room)
    const targetSeq = room.docSeq
    const epoch = room.workerEpoch

    let activeCancelView: Int32Array | null = null
    const handle = this.runCollabWorkerRequest<CollabWorkerEncodeSyncStep1Result>(
      (id, cancelBuffer) => ({
        type: "encode-sync-step1",
        id,
        docPath: room.docPath,
        epoch,
        targetSeq,
        baseSeq,
        incrementalUpdates,
        dbFallback,
        fullState,
        payload,
        cancelBuffer,
      }),
      (cancelView) => {
        activeCancelView = cancelView
        room.activeProbeCancelView = cancelView
      }
    )
    if (!handle) return null
    try {
      return await handle.promise
    } finally {
      if (room.activeProbeCancelView === activeCancelView) {
        room.activeProbeCancelView = null
      }
    }
  }

  private checkSyncStep1PreLimits(
    room: RoomState,
    ws: WebSocket,
    syncStep1Times: number[]
  ): { ok: true; now: number } | { ok: false } {
    const { docPath } = room
    const now = performance.now()
    this.pruneRateLimitMaps(now)
    this.pruneTimestamps(syncStep1Times, now, this.syncStep1WindowMs)
    let roomTimes = this.roomSyncStep1Times.get(docPath)
    if (!roomTimes) {
      roomTimes = []
      this.roomSyncStep1Times.set(docPath, roomTimes)
    } else {
      this.pruneTimestamps(roomTimes, now, this.syncStep1WindowMs)
    }
    this.pruneTimestamps(
      this.globalSyncStep1Times,
      now,
      this.syncStep1WindowMs
    )
    let roomByteEntries = this.roomSyncStep2Bytes.get(docPath)
    let roomBytesInWindow = 0
    if (roomByteEntries) {
      roomBytesInWindow = this.pruneByteEntries(
        roomByteEntries,
        now,
        this.syncStep1WindowMs
      )
      if (roomByteEntries.length === 0) {
        this.roomSyncStep2Bytes.delete(docPath)
        roomByteEntries = undefined
      }
    }
    if (
      syncStep1Times.length >= this.maxSyncStep1PerWindow ||
      roomTimes.length >= this.maxRoomSyncStep1PerWindow ||
      this.globalSyncStep1Times.length >= this.maxGlobalSyncStep1PerWindow ||
      roomBytesInWindow >= this.maxRoomSyncStep2BytesPerWindow
    ) {
      this.removeQueuedFramesForSocket(room, ws)
      ws.close(1008, "Sync rate limit exceeded")
      return { ok: false }
    }
    syncStep1Times.push(now)
    roomTimes.push(now)
    this.globalSyncStep1Times.push(now)
    return { ok: true, now }
  }

  private sendSyncStep1Reply(
    room: RoomState,
    ws: WebSocket,
    reply: Uint8Array,
    now: number
  ): void {
    const replyBytes = reply.byteLength
    if (replyBytes <= 1) return
    const { docPath } = room
    let roomByteEntries = this.roomSyncStep2Bytes.get(docPath)
    let roomBytesInWindow = 0
    if (roomByteEntries) {
      roomBytesInWindow = this.pruneByteEntries(
        roomByteEntries,
        now,
        this.syncStep1WindowMs
      )
    } else {
      roomByteEntries = []
      this.roomSyncStep2Bytes.set(docPath, roomByteEntries)
    }
    roomByteEntries.push({ ts: now, bytes: replyBytes })
    if (roomBytesInWindow + replyBytes > this.maxRoomSyncStep2BytesPerWindow) {
      this.removeQueuedFramesForSocket(room, ws)
      ws.close(1008, "Sync rate limit exceeded")
      return
    }
    this.safeSend(ws, reply)
  }

  private encodeSyncStep1ReplyMainThread(
    room: RoomState,
    payload: Uint8Array
  ): Uint8Array {
    const decoder = decoding.createDecoder(payload)
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MESSAGE_SYNC)
    syncProtocol.readSyncStep1(decoder, encoder, room.doc)
    return encoding.toUint8Array(encoder)
  }

  private handleSyncStep1Payload(
    room: RoomState,
    ws: WebSocket,
    payload: Uint8Array,
    syncStep1Times: number[]
  ): void {
    const pre = this.checkSyncStep1PreLimits(room, ws, syncStep1Times)
    if (!pre.ok) return
    const reply = this.encodeSyncStep1ReplyMainThread(room, payload)
    this.sendSyncStep1Reply(room, ws, reply, pre.now)
  }

  private async handleSyncStep1PayloadAsync(
    room: RoomState,
    ws: WebSocket,
    payload: Uint8Array,
    syncStep1Times: number[]
  ): Promise<void> {
    const pre = this.checkSyncStep1PreLimits(room, ws, syncStep1Times)
    if (!pre.ok) return

    if (!this.canUseWorkerSqlite()) {
      const reply = this.encodeSyncStep1ReplyMainThread(room, payload)
      this.sendSyncStep1Reply(room, ws, reply, pre.now)
      return
    }

    let workerRes: CollabWorkerEncodeSyncStep1Result | null = null
    try {
      workerRes = await this.runWorkerEncodeSyncStep1Once(room, payload)
      if (
        workerRes &&
        workerRes.status === "need-state" &&
        !this.closed &&
        !room.destroyed &&
        !room.discarded &&
        ws.readyState === WebSocket.OPEN &&
        room.conns.has(ws)
      ) {
        const fullState = Y.encodeStateAsUpdate(room.doc)
        workerRes = await this.runWorkerEncodeSyncStep1Once(
          room,
          payload,
          fullState
        )
      }
    } catch (err) {
      if (err instanceof CollabWorkerClosedError) {
        return
      }
      workerRes = null
    }

    if (
      this.closed ||
      room.destroyed ||
      room.discarded ||
      ws.readyState !== WebSocket.OPEN ||
      !room.conns.has(ws)
    ) {
      return
    }

    if (!workerRes || workerRes.status === "need-state") {
      const reply = this.encodeSyncStep1ReplyMainThread(room, payload)
      this.sendSyncStep1Reply(room, ws, reply, performance.now())
      return
    }

    if (workerRes.status === "aborted") {
      return
    }

    if (workerRes.status === "malformed") {
      this.ackRoomWorkerSeq(room, workerRes.syncedSeq)
      throw new Error(workerRes.message)
    }

    this.collabWorkerSyncStep1CountValue++
    this.ackRoomWorkerSeq(room, workerRes.syncedSeq)
    this.sendSyncStep1Reply(room, ws, workerRes.reply, performance.now())
  }

  private enqueueRoomWork(room: RoomState, item: QueuedRoomWork): boolean {
    if (this.closed || room.destroyed || room.discarded) {
      if (item.kind === "external-content") {
        item.resolve()
      }
      return false
    }
    if (item.kind !== "external-content") {
      if (
        room.pendingFrames.length >= this.maxRoomQueueDepth ||
        room.pendingFrameBytes + item.bytes > this.maxRoomQueueBytes
      ) {
        return false
      }
    }
    room.pendingFrames.push(item)
    room.pendingFrameBytes += item.bytes
    if (!room.drainingQueue) {
      const drain = this.drainRoomQueue(room).finally(() => {
        if (room.queueDrainPromise === drain) {
          room.queueDrainPromise = null
        }
      })
      room.queueDrainPromise = drain
    }
    return true
  }

  private async drainRoomQueue(room: RoomState): Promise<void> {
    if (room.drainingQueue) return
    room.drainingQueue = true
    try {
      while (room.pendingFrames.length > 0) {
        if (this.closed || room.destroyed || room.discarded) {
          this.clearRoomQueue(room)
          return
        }
        const item = room.pendingFrames.shift()!
        room.pendingFrameBytes = Math.max(0, room.pendingFrameBytes - item.bytes)

        if (item.kind === "sync-update") {
          if (item.ws.readyState !== WebSocket.OPEN || !room.conns.has(item.ws)) {
            continue
          }
          try {
            const result = await this.applyIncomingSyncUpdateAsync(
              room,
              item.update,
              item.ws
            )
            if (this.closed || room.destroyed || room.discarded) {
              this.clearRoomQueue(room)
              return
            }
            if (!result.ok) {
              this.removeQueuedFramesForSocket(room, item.ws)
              try {
                item.ws.close(result.closeCode, result.reason)
              } catch {
                item.ws.terminate()
              }
            }
          } catch (err) {
            console.error(
              `[collab] Malformed message on ${room.docPath}: ${err instanceof Error ? err.message : String(err)}`
            )
            this.removeQueuedFramesForSocket(room, item.ws)
            try {
              item.ws.close(1003, "Malformed message")
            } catch {
              item.ws.terminate()
            }
          }
        } else if (item.kind === "sync-step1") {
          if (item.ws.readyState !== WebSocket.OPEN || !room.conns.has(item.ws)) {
            continue
          }
          try {
            await this.handleSyncStep1PayloadAsync(
              room,
              item.ws,
              item.payload,
              item.syncStep1Times
            )
            if (this.closed || room.destroyed || room.discarded) {
              this.clearRoomQueue(room)
              return
            }
          } catch (err) {
            console.error(
              `[collab] Malformed message on ${room.docPath}: ${err instanceof Error ? err.message : String(err)}`
            )
            this.removeQueuedFramesForSocket(room, item.ws)
            try {
              item.ws.close(1003, "Malformed message")
            } catch {
              item.ws.terminate()
            }
          }
        } else if (item.kind === "external-content") {
          try {
            await this.applyExternalContentInQueueAsync(room, item.normalized)
            item.resolve()
          } catch (err) {
            item.reject(err)
          }
        }
      }
    } finally {
      room.drainingQueue = false
      if (this.closed || room.destroyed || room.discarded) {
        this.clearRoomQueue(room)
      } else if (room.pendingFrames.length > 0) {
        const drain = this.drainRoomQueue(room).finally(() => {
          if (room.queueDrainPromise === drain) {
            room.queueDrainPromise = null
          }
        })
        room.queueDrainPromise = drain
      }
    }
  }

  private clearAwarenessClientAccounting(
    room: RoomState,
    clientID: number
  ): void {
    const prevBytes = room.awarenessStateBytes.get(clientID)
    if (prevBytes !== undefined) {
      room.awarenessStateBytes.delete(clientID)
      room.awarenessTotalBytes = Math.max(0, room.awarenessTotalBytes - prevBytes)
    }
    const owner = room.awarenessOwners.get(clientID)
    if (owner) {
      room.awarenessOwners.delete(clientID)
      room.conns.get(owner)?.delete(clientID)
    }
  }

  private setAwarenessClientAccounting(
    room: RoomState,
    clientID: number,
    ws: WebSocket,
    stateBytes: number
  ): void {
    const controlled = room.conns.get(ws)
    if (!controlled) {
      this.clearAwarenessClientAccounting(room, clientID)
      return
    }
    const prevBytes = room.awarenessStateBytes.get(clientID) ?? 0
    room.awarenessStateBytes.set(clientID, stateBytes)
    room.awarenessTotalBytes = Math.max(
      0,
      room.awarenessTotalBytes - prevBytes + stateBytes
    )
    const prevOwner = room.awarenessOwners.get(clientID)
    if (prevOwner && prevOwner !== ws) {
      room.conns.get(prevOwner)?.delete(clientID)
    }
    room.awarenessOwners.set(clientID, ws)
    controlled.add(clientID)
  }

  private resetRoomAwarenessAccounting(room: RoomState): void {
    room.awarenessStateBytes.clear()
    room.awarenessOwners.clear()
    room.awarenessTotalBytes = 0
  }

  private applyIncomingAwarenessUpdate(
    room: RoomState,
    update: Uint8Array,
    ws: WebSocket
  ): { ok: true } | { ok: false; closeCode: 1003 | 1008 | 1009; reason: string } {
    type ParsedEntry = {
      clientID: number
      clock: number
      stateBytes: number
      stateStr: string
      isNull: boolean
    }
    const entries: ParsedEntry[] = []

    try {
      const dec = decoding.createDecoder(update)
      const count = decoding.readVarUint(dec)
      const maxRawEntries = Math.max(
        this.maxAwarenessClientsPerConn * 4,
        room.conns.size * this.maxAwarenessClientsPerConn,
        64
      )
      if (count > maxRawEntries) {
        return {
          ok: false,
          closeCode: 1008,
          reason: "Too many awareness clients",
        }
      }

      for (let i = 0; i < count; i++) {
        const clientID = decoding.readVarUint(dec)
        const clock = decoding.readVarUint(dec)
        const stateStr = decoding.readVarString(dec)
        if (!Number.isSafeInteger(clientID) || !Number.isSafeInteger(clock)) {
          return {
            ok: false,
            closeCode: 1003,
            reason: "Malformed awareness update",
          }
        }
        const stateBytes = Buffer.byteLength(stateStr, "utf8")
        if (stateBytes > this.maxAwarenessStateBytes) {
          return {
            ok: false,
            closeCode: 1009,
            reason: "Awareness state size limit exceeded",
          }
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(stateStr)
        } catch {
          return {
            ok: false,
            closeCode: 1003,
            reason: "Malformed awareness state JSON",
          }
        }
        entries.push({
          clientID,
          clock,
          stateBytes,
          stateStr,
          isNull: parsed === null,
        })
      }

      if (decoding.hasContent(dec)) {
        return {
          ok: false,
          closeCode: 1003,
          reason: "Malformed awareness update",
        }
      }
    } catch {
      return {
        ok: false,
        closeCode: 1003,
        reason: "Malformed awareness update",
      }
    }

    const allowedEntries = entries.filter((entry) => {
      const owner = room.awarenessOwners.get(entry.clientID)
      return owner === undefined || owner === ws
    })
    if (allowedEntries.length === 0) {
      return { ok: true }
    }
    if (allowedEntries.length > this.maxAwarenessClientsPerConn) {
      return {
        ok: false,
        closeCode: 1008,
        reason: "Too many awareness clients",
      }
    }
    let filteredUpdate = update
    if (allowedEntries.length !== entries.length) {
      const enc = encoding.createEncoder()
      encoding.writeVarUint(enc, allowedEntries.length)
      for (const entry of allowedEntries) {
        encoding.writeVarUint(enc, entry.clientID)
        encoding.writeVarUint(enc, entry.clock)
        encoding.writeVarString(enc, entry.stateStr)
      }
      filteredUpdate = encoding.toUint8Array(enc)
    }

    const ownedClients = room.conns.get(ws)
    let projectedOwnedCount = ownedClients ? ownedClients.size : 0
    let projectedTotalBytes = room.awarenessTotalBytes
    const frameOwned = new Map<number, boolean>()
    const frameBytes = new Map<number, number>()

    for (const entry of allowedEntries) {
      const wasOwned =
        frameOwned.get(entry.clientID) ??
        (ownedClients?.has(entry.clientID) ?? false)
      const prevBytes =
        frameBytes.get(entry.clientID) ??
        (room.awarenessStateBytes.get(entry.clientID) ?? 0)

      if (entry.isNull) {
        if (wasOwned) {
          projectedOwnedCount--
        }
        projectedTotalBytes -= prevBytes
        frameOwned.set(entry.clientID, false)
        frameBytes.set(entry.clientID, 0)
      } else {
        if (!wasOwned) {
          projectedOwnedCount++
          if (projectedOwnedCount > this.maxAwarenessClientsPerConn) {
            return {
              ok: false,
              closeCode: 1008,
              reason: "Too many awareness clients",
            }
          }
        }
        projectedTotalBytes = projectedTotalBytes - prevBytes + entry.stateBytes
        frameOwned.set(entry.clientID, true)
        frameBytes.set(entry.clientID, entry.stateBytes)
      }
    }

    if (projectedTotalBytes > this.maxRoomAwarenessBytes) {
      return {
        ok: false,
        closeCode: 1009,
        reason: "Room awareness size limit exceeded",
      }
    }

    const liveStatesBefore = room.awareness.getStates()
    const simulatedClocks = new Map<number, number>()
    const simulatedLive = new Map<number, boolean>()
    const acceptedStateBytes = new Map<number, number | null>()

    for (const entry of allowedEntries) {
      const currClock =
        simulatedClocks.get(entry.clientID) ??
        (room.awareness.meta.get(entry.clientID)?.clock ?? 0)
      const currLive =
        simulatedLive.get(entry.clientID) ?? liveStatesBefore.has(entry.clientID)
      if (
        currClock < entry.clock ||
        (currClock === entry.clock && entry.isNull && currLive)
      ) {
        simulatedClocks.set(entry.clientID, entry.clock)
        simulatedLive.set(entry.clientID, !entry.isNull)
        acceptedStateBytes.set(
          entry.clientID,
          entry.isNull ? null : entry.stateBytes
        )
      }
    }

    awarenessProtocol.applyAwarenessUpdate(room.awareness, filteredUpdate, ws)

    const liveStatesAfter = room.awareness.getStates()
    for (const [clientID, acceptedBytes] of acceptedStateBytes) {
      if (!liveStatesAfter.has(clientID) || acceptedBytes === null) {
        this.clearAwarenessClientAccounting(room, clientID)
      } else {
        this.setAwarenessClientAccounting(room, clientID, ws, acceptedBytes)
      }
    }

    return { ok: true }
  }

  private clearSnapshotTimer(room: RoomState): void {
    if (room.snapshotTimer) {
      clearTimeout(room.snapshotTimer)
      room.snapshotTimer = null
    }
  }

  private scheduleDeferredSnapshot(
    room: RoomState,
    delayOverrideMs?: number
  ): void {
    if (
      this.closed ||
      room.destroyed ||
      room.discarded ||
      this.isDiscarding(room.docPath)
    ) {
      return
    }
    this.clearSnapshotTimer(room)
    const now = Date.now()
    const dirtySince = room.snapshotDirtySince ?? now
    const remainingMaxAgeMs = Math.max(
      0,
      this.yjsSnapshotMaxAgeMs - (now - dirtySince)
    )
    const delayMs =
      delayOverrideMs !== undefined
        ? Math.max(0, delayOverrideMs)
        : Math.min(this.yjsSnapshotQuietMs, remainingMaxAgeMs)
    room.snapshotTimer = setTimeout(() => {
      room.snapshotTimer = null
      void this.flushRoomSnapshotAsync(room)
    }, delayMs)
    room.snapshotTimer.unref?.()
  }

  private markSnapshotDirty(
    room: RoomState,
    updateOrBytes: Uint8Array | number
  ): void {
    if (
      this.closed ||
      room.destroyed ||
      room.discarded ||
      this.isDiscarding(room.docPath)
    ) {
      return
    }
    const updateBytes =
      updateOrBytes instanceof Uint8Array
        ? updateOrBytes.byteLength
        : updateOrBytes
    if (
      updateOrBytes instanceof Uint8Array &&
      updateOrBytes.byteLength > 0 &&
      !room.needsCompaction
    ) {
      room.pendingSnapshotUpdates.push(updateOrBytes.slice())
      room.pendingSnapshotUpdateBytes += updateOrBytes.byteLength
    }

    const now = Date.now()
    room.snapshotDirty = true
    if (room.snapshotDirtySince === null) {
      room.snapshotDirtySince = now
    }
    room.snapshotDirtyBytes += Math.max(0, updateBytes)

    const dirtyAgeMs = now - room.snapshotDirtySince
    if (
      room.snapshotDirtyBytes >= this.yjsSnapshotMaxBytes ||
      dirtyAgeMs >= this.yjsSnapshotMaxAgeMs
    ) {
      const elapsed = now - room.lastSnapshotPersistedAt
      if (
        this.yjsSnapshotMinIntervalMs > 0 &&
        room.lastSnapshotPersistedAt > 0 &&
        elapsed < this.yjsSnapshotMinIntervalMs
      ) {
        this.scheduleDeferredSnapshot(
          room,
          this.yjsSnapshotMinIntervalMs - elapsed
        )
        return
      }
      void this.flushRoomSnapshotAsync(room)
      return
    }
    this.scheduleDeferredSnapshot(room)
  }

  private compactRoomSnapshotSync(
    room: RoomState,
    precomputedStateVector?: Uint8Array
  ): boolean {
    if (
      room.destroyed ||
      room.discarded ||
      this.isDiscarding(room.docPath) ||
      this.db.isClosed()
    ) {
      return false
    }
    const stateVector = precomputedStateVector ?? Y.encodeStateVector(room.doc)
    this.yjsFullSnapshotEncodeCountValue++
    const state = Y.encodeStateAsUpdate(room.doc)
    const now = Date.now()
    room.encodedStateBytes = state.byteLength
    room.pendingUpdateBytes = 0
    room.lastEncodedRefreshAt = now

    let saved: boolean
    try {
      saved = this.saveRoomSnapshot(room.docPath, state)
    } catch (err) {
      if (isSqliteBusyError(err)) {
        room.needsCompaction = true
        room.snapshotDirty = true
        if (room.snapshotDirtySince === null) {
          room.snapshotDirtySince = now
        }
        this.scheduleDeferredSnapshot(
          room,
          Math.max(50, Math.min(this.yjsSnapshotQuietMs, 250))
        )
        return false
      }
      throw err
    }

    room.snapshotDirty = false
    room.snapshotDirtySince = null
    room.snapshotDirtyBytes = 0
    room.pendingSnapshotUpdates.length = 0
    room.pendingSnapshotUpdateBytes = 0
    if (saved) {
      room.lastPersistedStateVector = stateVector
      room.lastSnapshotPersistedAt = now
      room.hasPersistedBase = true
      room.persistedBaseBytes = state.byteLength
      room.uncompactedDeltaBytes = 0
      room.uncompactedDeltaCount = 0
      room.lastPersistedDeltaId = 0
      room.needsCompaction = false
    } else {
      room.needsCompaction = true
    }
    return saved
  }

  private async runWorkerCompactAndSaveOnce(
    room: RoomState,
    params: {
      epoch: number
      targetSeq: number
      maxDeltaId: number
      updatedAt: number
      persistToSqlite: boolean
      pendingBatch: Uint8Array[]
      fullState?: Uint8Array
    }
  ): Promise<CollabWorkerCompactAndSaveResult | null> {
    const baseSeq = params.fullState ? null : room.workerAckedSeq
    const incrementalUpdates =
      baseSeq !== null
        ? room.workerUnackedUpdates.map((u) => u.update)
        : undefined
    const dbFallback = params.fullState
      ? undefined
      : this.buildWorkerDbFallback(room, params.pendingBatch)

    let activeCancelView: Int32Array | null = null
    const handle =
      this.runCollabWorkerRequest<CollabWorkerCompactAndSaveResult>(
        (id, cancelBuffer) => ({
          type: "compact-and-save-room",
          id,
          docPath: room.docPath,
          epoch: params.epoch,
          targetSeq: params.targetSeq,
          baseSeq,
          incrementalUpdates,
          dbFallback,
          fullState: params.fullState,
          maxDocBytes: this.maxYjsDocBytes,
          maxTotalBytes: this.maxYjsSnapshotTotalBytes,
          updatedAt: params.updatedAt,
          maxDeltaId: params.maxDeltaId,
          persistToSqlite: params.persistToSqlite,
          cancelBuffer,
        }),
        (cancelView) => {
          activeCancelView = cancelView
          room.activeCompactionCancelView = cancelView
          this.registerCompactionCancel(room.docPath, cancelView)
        }
      )
    if (!handle) return null
    try {
      return await handle.promise
    } finally {
      if (activeCancelView) {
        this.unregisterCompactionCancel(room.docPath, activeCancelView)
        if (room.activeCompactionCancelView === activeCancelView) {
          room.activeCompactionCancelView = null
        }
      }
    }
  }

  private compactRoomSnapshotAsync(
    room: RoomState,
    options?: {
      allowDuringClose?: boolean
      precomputedStateVector?: Uint8Array
    }
  ): Promise<boolean> {
    if (options?.allowDuringClose) {
      room.compactionPendingAllowClose = true
    }
    if (
      (this.closed && !room.compactionPendingAllowClose) ||
      room.destroyed ||
      room.discarded ||
      this.isDiscarding(room.docPath)
    ) {
      return room.compactionPromise ?? Promise.resolve(false)
    }
    if (room.compactionPromise) {
      room.compactionPending = true
      return room.compactionPromise
    }

    const run = (async (): Promise<boolean> => {
      let lastSaved = false
      let initialPrecomputedStateVector = options?.precomputedStateVector
      do {
        room.compactionPending = false
        const allowDuringClose = Boolean(
          options?.allowDuringClose || room.compactionPendingAllowClose
        )
        const precomputedStateVector = initialPrecomputedStateVector
        initialPrecomputedStateVector = undefined

        if (
          (this.closed && !allowDuringClose) ||
          room.destroyed ||
          room.discarded ||
          this.isDiscarding(room.docPath) ||
          this.db.isClosed()
        ) {
          break
        }

        if (!this.canUseWorkerSqlite()) {
          if (this.workerShutdownPromise) {
            await this.workerShutdownPromise.catch(() => undefined)
          }
          if (
            room.destroyed ||
            room.discarded ||
            this.isDiscarding(room.docPath) ||
            this.db.isClosed()
          ) {
            break
          }
          lastSaved = this.compactRoomSnapshotSync(room, precomputedStateVector)
          continue
        }

        const epoch = room.workerEpoch
        let targetSeq = room.docSeq
        const wasNeedsCompaction = room.needsCompaction
        let maxDeltaId = room.lastPersistedDeltaId
        let startDeltaAppendGen = room.deltaAppendGeneration
        const pendingBatch = room.pendingSnapshotUpdates.splice(
          0,
          room.pendingSnapshotUpdates.length
        )
        let pendingBatchBytes = room.pendingSnapshotUpdateBytes
        room.pendingSnapshotUpdateBytes = 0
        room.snapshotDirty = false
        room.snapshotDirtySince = null
        room.snapshotDirtyBytes = 0
        let updatedAt = Date.now()

        const restorePendingBatch = (): void => {
          if (
            pendingBatch.length > 0 &&
            !wasNeedsCompaction &&
            room.workerEpoch === epoch &&
            !room.destroyed &&
            !room.discarded
          ) {
            room.pendingSnapshotUpdates.unshift(...pendingBatch)
            room.pendingSnapshotUpdateBytes += pendingBatchBytes
          }
        }

        let workerRes: CollabWorkerCompactAndSaveResult | null = null
        try {
          workerRes = await this.runWorkerCompactAndSaveOnce(room, {
            epoch,
            targetSeq,
            maxDeltaId,
            updatedAt,
            persistToSqlite: true,
            pendingBatch,
          })

          if (
            workerRes &&
            workerRes.status === "need-state" &&
            !this.closed &&
            !room.destroyed &&
            !room.discarded &&
            !this.isDiscarding(room.docPath) &&
            room.workerEpoch === epoch
          ) {
            if (room.pendingSnapshotUpdates.length > 0) {
              const extra = room.pendingSnapshotUpdates.splice(
                0,
                room.pendingSnapshotUpdates.length
              )
              pendingBatch.push(...extra)
              pendingBatchBytes += room.pendingSnapshotUpdateBytes
              room.pendingSnapshotUpdateBytes = 0
            }
            targetSeq = room.docSeq
            maxDeltaId = room.lastPersistedDeltaId
            startDeltaAppendGen = room.deltaAppendGeneration
            updatedAt = Date.now()
            const fullState = Y.encodeStateAsUpdate(room.doc)
            workerRes = await this.runWorkerCompactAndSaveOnce(room, {
              epoch,
              targetSeq,
              maxDeltaId,
              updatedAt,
              persistToSqlite: true,
              pendingBatch,
              fullState,
            })
          }
        } catch (err) {
          restorePendingBatch()
          if (err instanceof CollabWorkerClosedError) {
            if (
              allowDuringClose &&
              !room.destroyed &&
              !room.discarded &&
              !this.isDiscarding(room.docPath) &&
              !this.db.isClosed()
            ) {
              if (this.workerShutdownPromise) {
                await this.workerShutdownPromise.catch(() => undefined)
              }
              if (
                !room.destroyed &&
                !room.discarded &&
                !this.isDiscarding(room.docPath) &&
                !this.db.isClosed()
              ) {
                lastSaved = this.compactRoomSnapshotSync(room)
              }
            }
            break
          }
          // Worker crashed or errored unexpectedly: fall back to main-thread compaction.
          if (
            !room.destroyed &&
            !room.discarded &&
            !this.isDiscarding(room.docPath) &&
            !this.db.isClosed()
          ) {
            lastSaved = this.compactRoomSnapshotSync(room)
          }
          break
        }

        if (room.discarded || this.isDiscarding(room.docPath)) {
          if (
            workerRes &&
            workerRes.status === "ok" &&
            !workerRes.quotaExceeded &&
            !workerRes.busy &&
            !this.db.isClosed()
          ) {
            try {
              this.db.deleteYjsSnapshot(room.docPath)
            } catch {
              // Discard cleanup will also delete any residual rows.
            }
          }
          lastSaved = false
          break
        }

        if (room.workerEpoch !== epoch) {
          if (
            workerRes &&
            workerRes.status === "ok" &&
            !workerRes.quotaExceeded &&
            !workerRes.busy &&
            !room.destroyed &&
            !room.discarded &&
            !this.isDiscarding(room.docPath)
          ) {
            room.needsCompaction = true
            room.lastPersistedStateVector = null
            room.snapshotDirty = true
            if (room.snapshotDirtySince === null) {
              room.snapshotDirtySince = Date.now()
            }
            this.scheduleDeferredSnapshot(room, 0)
          }
          lastSaved = false
          break
        }

        if (!workerRes || workerRes.status === "need-state") {
          restorePendingBatch()
          if (!room.destroyed && !room.discarded && !this.db.isClosed()) {
            lastSaved = this.compactRoomSnapshotSync(room)
          }
          break
        }

        if (workerRes.status === "aborted") {
          restorePendingBatch()
          if (
            allowDuringClose &&
            this.closed &&
            !room.destroyed &&
            !room.discarded &&
            !this.isDiscarding(room.docPath) &&
            !this.db.isClosed()
          ) {
            if (this.workerShutdownPromise) {
              await this.workerShutdownPromise.catch(() => undefined)
            }
            if (
              !room.destroyed &&
              !room.discarded &&
              !this.isDiscarding(room.docPath) &&
              !this.db.isClosed()
            ) {
              lastSaved = this.compactRoomSnapshotSync(room)
            }
          } else if (!room.destroyed && !room.discarded) {
            room.needsCompaction = true
            room.snapshotDirty = true
            if (room.snapshotDirtySince === null) {
              room.snapshotDirtySince = Date.now()
            }
            lastSaved = false
          }
          break
        }

        // workerRes.status === "ok"
        this.collabWorkerCompactionCountValue++
        this.yjsFullSnapshotEncodeCountValue++
        this.ackRoomWorkerSeq(room, workerRes.syncedSeq)
        room.encodedStateBytes = workerRes.bytes
        if (room.docSeq === workerRes.syncedSeq) {
          room.pendingUpdateBytes = 0
        }
        room.lastEncodedRefreshAt = workerRes.updatedAt

        if (workerRes.busy) {
          restorePendingBatch()
          room.needsCompaction = true
          room.snapshotDirty = true
          if (room.snapshotDirtySince === null) {
            room.snapshotDirtySince = Date.now()
          }
          this.scheduleDeferredSnapshot(
            room,
            Math.max(50, Math.min(this.yjsSnapshotQuietMs, 250))
          )
          lastSaved = false
          break
        }

        if (workerRes.quotaExceeded) {
          console.error(
            `[collab] Refused to persist Yjs snapshot for ${room.docPath}: ${workerRes.quotaMessage ?? "Yjs snapshot storage quota exceeded"}`
          )
          room.needsCompaction = true
          lastSaved = false
          break
        }

        lastSaved = true
        room.lastPersistedStateVector = workerRes.stateVector
        room.lastSnapshotPersistedAt = workerRes.updatedAt
        room.hasPersistedBase = true
        room.persistedBaseBytes = workerRes.bytes

        if (room.deltaAppendGeneration !== startDeltaAppendGen) {
          const stats = this.db.isClosed()
            ? null
            : this.db.getYjsSnapshotStats(room.docPath)
          room.uncompactedDeltaCount =
            stats?.deltaCount ?? workerRes.remainingDeltaCount
          room.uncompactedDeltaBytes =
            stats?.deltaBytes ?? workerRes.remainingDeltaBytes
        } else {
          room.uncompactedDeltaCount = workerRes.remainingDeltaCount
          room.uncompactedDeltaBytes = workerRes.remainingDeltaBytes
          if (
            workerRes.remainingDeltaCount === 0 &&
            room.lastPersistedDeltaId === maxDeltaId
          ) {
            room.lastPersistedDeltaId = 0
          }
        }

        const missedEditsWhileNeedsCompaction =
          wasNeedsCompaction && room.docSeq !== workerRes.syncedSeq
        if (missedEditsWhileNeedsCompaction) {
          room.needsCompaction = true
          room.snapshotDirty = true
          if (room.snapshotDirtySince === null) {
            room.snapshotDirtySince = Date.now()
          }
          if (!room.compactionPending) {
            this.scheduleDeferredSnapshot(room)
          }
        } else {
          room.needsCompaction = false
          if (room.pendingSnapshotUpdates.length > 0) {
            room.snapshotDirty = true
            if (room.snapshotDirtySince === null) {
              room.snapshotDirtySince = Date.now()
            }
            if (!room.compactionPending) {
              this.scheduleDeferredSnapshot(room)
            }
          }
        }

        if (
          room.compactionPending &&
          room.docSeq === workerRes.syncedSeq &&
          room.uncompactedDeltaCount === 0 &&
          room.pendingSnapshotUpdates.length === 0 &&
          !room.needsCompaction
        ) {
          room.compactionPending = false
        }
      } while (
        room.compactionPending &&
        (!this.closed || room.compactionPendingAllowClose) &&
        !room.destroyed &&
        !room.discarded &&
        !this.isDiscarding(room.docPath)
      )
      return lastSaved
    })().finally(() => {
      if (room.compactionPromise === run) {
        room.compactionPromise = null
        room.compactionPendingAllowClose = false
      }
      this.untrackInflightCompaction(room.docPath, run)
    })

    room.compactionPromise = run
    this.trackInflightCompaction(room.docPath, run)
    return run
  }

  private async appendRoomSnapshotUpdates(room: RoomState): Promise<boolean> {
    if (
      room.destroyed ||
      room.discarded ||
      this.isDiscarding(room.docPath) ||
      this.db.isClosed()
    ) {
      return false
    }
    const now = Date.now()
    try {
      const result = this.db.appendYjsSnapshotUpdates(
        room.docPath,
        room.pendingSnapshotUpdates,
        {
          updatedAt: now,
          maxDocBytes: this.maxYjsDocBytes,
          maxTotalBytes: this.maxYjsSnapshotTotalBytes,
          requireBase: room.hasPersistedBase,
          minExistingDeltaCount: room.compactionPromise
            ? undefined
            : room.uncompactedDeltaCount,
        }
      )
      if (result.baseEvicted) {
        return await this.compactRoomSnapshotAsync(room)
      }
      room.deltaAppendGeneration++
      if (result.lastInsertedId > room.lastPersistedDeltaId) {
        room.lastPersistedDeltaId = result.lastInsertedId
      }
      room.pendingSnapshotUpdates.length = 0
      room.pendingSnapshotUpdateBytes = 0
      room.snapshotDirty = false
      room.snapshotDirtySince = null
      room.snapshotDirtyBytes = 0
      room.lastSnapshotPersistedAt = now
      room.persistedBaseBytes = result.baseBytes
      room.uncompactedDeltaBytes = result.totalDeltaBytes
      room.uncompactedDeltaCount = result.deltaCount
      return true
    } catch (err) {
      if (isSqliteBusyError(err)) {
        room.snapshotDirty = true
        if (room.snapshotDirtySince === null) {
          room.snapshotDirtySince = now
        }
        this.scheduleDeferredSnapshot(
          room,
          Math.max(50, Math.min(this.yjsSnapshotQuietMs, 250))
        )
        return false
      }
      if (!(err instanceof YjsSnapshotQuotaError)) throw err
      // Base + uncompacted deltas exceeded quota; attempt compaction so
      // tombstoned/overwritten edits can still fit, or refuse cleanly if truly over quota.
      return await this.compactRoomSnapshotAsync(room)
    }
  }

  private async flushRoomSnapshotAsync(
    room: RoomState,
    options?: { allowDuringClose?: boolean; mode?: "delta" | "compact" }
  ): Promise<boolean> {
    this.clearSnapshotTimer(room)
    if (
      (this.closed && !options?.allowDuringClose) ||
      room.destroyed ||
      room.discarded ||
      this.isDiscarding(room.docPath)
    ) {
      return false
    }

    const mode = options?.mode ?? "delta"
    if (mode === "compact") {
      if (room.compactionPromise) {
        return await this.compactRoomSnapshotAsync(room, {
          allowDuringClose: options?.allowDuringClose,
        })
      }
      const stateVector = Y.encodeStateVector(room.doc)
      const stateChanged = !uint8ArrayEquals(
        stateVector,
        room.lastPersistedStateVector
      )
      if (
        !stateChanged &&
        room.uncompactedDeltaCount === 0 &&
        room.pendingSnapshotUpdates.length === 0 &&
        !room.needsCompaction &&
        room.hasPersistedBase
      ) {
        room.snapshotDirty = false
        room.snapshotDirtySince = null
        room.snapshotDirtyBytes = 0
        return false
      }
      return await this.compactRoomSnapshotAsync(room, {
        allowDuringClose: options?.allowDuringClose,
        precomputedStateVector: stateVector,
      })
    }

    if (room.needsCompaction) {
      return await this.compactRoomSnapshotAsync(room, {
        allowDuringClose: options?.allowDuringClose,
      })
    }

    if (room.pendingSnapshotUpdates.length === 0) {
      room.snapshotDirty = false
      room.snapshotDirtySince = null
      room.snapshotDirtyBytes = 0
      if (
        room.uncompactedDeltaBytes >= this.yjsCompactDeltaBytes ||
        room.uncompactedDeltaCount >= this.yjsCompactDeltaCount
      ) {
        return await this.compactRoomSnapshotAsync(room, {
          allowDuringClose: options?.allowDuringClose,
        })
      }
      return false
    }

    if (room.compactionPromise) {
      if (
        room.pendingSnapshotUpdateBytes >= this.yjsCompactDeltaBytes ||
        room.pendingSnapshotUpdates.length >= this.yjsCompactDeltaCount
      ) {
        return await this.compactRoomSnapshotAsync(room, {
          allowDuringClose: options?.allowDuringClose,
        })
      }
      return await this.appendRoomSnapshotUpdates(room)
    }

    const projectedDeltaBytes =
      room.uncompactedDeltaBytes + room.pendingSnapshotUpdateBytes
    const projectedDeltaCount =
      room.uncompactedDeltaCount + room.pendingSnapshotUpdates.length
    if (
      projectedDeltaBytes >= this.yjsCompactDeltaBytes ||
      projectedDeltaCount >= this.yjsCompactDeltaCount
    ) {
      return await this.compactRoomSnapshotAsync(room, {
        allowDuringClose: options?.allowDuringClose,
      })
    }

    return await this.appendRoomSnapshotUpdates(room)
  }

  private schedulePersist(room: RoomState): void {
    if (
      this.closed ||
      room.destroyed ||
      room.discarded ||
      this.isDiscarding(room.docPath)
    ) {
      return
    }
    if (room.saveTimer) clearTimeout(room.saveTimer)
    room.saveTimer = setTimeout(() => {
      room.saveTimer = null
      void this.persistRoomAsync(room)
    }, 600)
  }

  private persistRoomAsync(
    room: RoomState,
    options?: {
      allowDuringClose?: boolean
      isTeardown?: boolean
      flushSnapshot?: boolean
    }
  ): Promise<void> {
    if (options?.allowDuringClose) room.persistAllowClose = true
    if (options?.isTeardown) room.persistTeardown = true
    if (options?.flushSnapshot) room.persistFlushSnapshot = true
    if (
      (this.closed && !room.persistAllowClose) ||
      room.destroyed ||
      room.discarded ||
      this.isDiscarding(room.docPath)
    ) {
      return room.persistPromise ?? Promise.resolve()
    }
    if (room.persistPromise) {
      room.persistPending = true
      return room.persistPromise
    }

    const run = (async () => {
      do {
        room.persistPending = false
        if (
          (this.closed && !room.persistAllowClose) ||
          room.destroyed ||
          room.discarded ||
          this.isDiscarding(room.docPath)
        ) {
          break
        }
        try {
          const seqAtStart = room.docSeq
          const docAtStart = room.doc
          const epochAtStart = room.workerEpoch
          const docUnchangedSincePersist =
            room.lastPersistedDocSeq !== null &&
            room.lastPersistedDocSeq === seqAtStart

          if (docUnchangedSincePersist) {
            this.persistRoomSkippedUnchangedCountValue++
          } else {
            const markdown = room.doc.getText("markdown").toString()
            const nextTextBytes = Buffer.byteLength(markdown, "utf8")

            // Refresh before awaiting disk I/O so newer edits cannot be overwritten.
            room.textBytes = nextTextBytes
            room.textBytesDirty = false

            let markdownHash: string | undefined
            let markdownChanged: boolean
            if (
              room.lastPersistedTextBytes !== null &&
              nextTextBytes !== room.lastPersistedTextBytes
            ) {
              // Byte length changed, so content definitely differs from the last
              // persisted version; let persistWorker hash off-thread.
              markdownChanged = true
            } else if (room.lastPersistedMarkdownHash === null) {
              markdownChanged = true
            } else {
              this.persistRoomMainThreadHashCountValue++
              markdownHash = sha256Hex(markdown)
              markdownChanged = markdownHash !== room.lastPersistedMarkdownHash
            }

            if (markdownChanged && markdown.length > 0) {
              // Persist the Yjs delta/snapshot before writing Markdown so a hard kill
              // or restart can never load a stale snapshot alongside newer disk text.
              try {
                await this.flushRoomSnapshotAsync(room, {
                  allowDuringClose: room.persistAllowClose,
                  mode: room.persistTeardown ? "compact" : "delta",
                })
              } catch (err) {
                console.error(
                  `[collab] Failed to flush Yjs snapshot before persisting ${room.docPath}: ${err instanceof Error ? err.message : String(err)}`
                )
              }
              if (
                room.destroyed ||
                room.discarded ||
                this.isDiscarding(room.docPath) ||
                room.doc !== docAtStart ||
                room.workerEpoch !== epochAtStart
              ) {
                continue
              }
              const isStale = () =>
                room.destroyed ||
                room.discarded ||
                this.isDiscarding(room.docPath) ||
                room.doc !== docAtStart ||
                room.workerEpoch !== epochAtStart

              const now = Date.now()
              const shouldSnapshot = now - room.lastAutoRevisionAt > 60_000
              const normalizedMarkdown = normalizeNewlines(markdown)
              const normalizedMarkdownHash =
                markdownHash !== undefined && normalizedMarkdown === markdown
                  ? markdownHash
                  : sha256Hex(normalizedMarkdown)

              const MAX_EXTERNAL_CONFLICT_RETRIES = 3
              let attempt = 0
              let writeContent = normalizedMarkdown
              let writeHash = normalizedMarkdownHash
              let writeSeq = seqAtStart
              let writeBytes = Buffer.byteLength(writeContent, "utf8")
              let expectedDiskHash = room.lastDiskHash
              let wroteToDisk = false

              while (attempt <= MAX_EXTERNAL_CONFLICT_RETRIES) {
                if (isStale()) break
                const persisted = await writeVaultDocumentWithQuotaAsync(
                  this.vaultDir,
                  this.db,
                  room.docPath,
                  writeContent,
                  this.vaultQuotas,
                  {
                    author: "collab",
                    snapshotMessage:
                      attempt > 0
                        ? "Merged external disk edit"
                        : shouldSnapshot
                          ? "Auto-checkpoint"
                          : undefined,
                    ftsQuietDebounceMs: room.persistTeardown
                      ? undefined
                      : COLLAB_AUTOSAVE_FTS_DEBOUNCE_MS,
                    contentHash: writeHash,
                    returnContentHash: false,
                    expectedDiskHash,
                    onDiskHashWritten: (writtenHash, writtenContent) => {
                      if (
                        !room.destroyed &&
                        room.doc === docAtStart &&
                        room.workerEpoch === epochAtStart
                      ) {
                        room.lastDiskHash = writtenHash
                        room.lastDiskContent = writtenContent
                      }
                    },
                  }
                )
                if (isStale()) break

                if (persisted.invalidEncoding) {
                  console.error(
                    `[collab] Refusing to overwrite non-UTF-8 file ${room.docPath}; keeping user edits in Yjs snapshot.`
                  )
                  break
                }

                if (!persisted.externalConflict) {
                  wroteToDisk = true
                  if (
                    !isStale() &&
                    (room.lastPersistedDocSeq === null ||
                      writeSeq >= room.lastPersistedDocSeq)
                  ) {
                    const resolvedHash = persisted.contentHash ?? writeHash
                    room.lastPersistedMarkdownHash = resolvedHash
                    room.lastDiskHash = resolvedHash
                    room.lastDiskContent = writeContent
                    room.lastPersistedDocSeq = writeSeq
                    room.lastPersistedTextBytes = writeBytes
                  }
                  if (shouldSnapshot) {
                    room.lastAutoRevisionAt = now
                  }
                  break
                }

                const { diskContent, diskHash } = persisted.externalConflict
                // Preserve the external disk version as a revision in history.
                try {
                  this.db.createRevision({
                    docPath: room.docPath,
                    message: "External disk edit",
                    author: "disk",
                    content: diskContent,
                    contentHash: diskHash,
                    force: true,
                    includeContent: false,
                  })
                } catch (err) {
                  console.error(
                    `[collab] Could not save External disk edit revision for ${room.docPath}: ${err instanceof Error ? err.message : String(err)}`
                  )
                }

                // Re-read live room text synchronously with NO await before transact.
                const liveMarkdown = normalizeNewlines(
                  room.doc.getText("markdown").toString()
                )
                const merged = threeWayMergeLines(
                  room.lastDiskContent,
                  liveMarkdown,
                  diskContent
                )
                const mergedBytes = Buffer.byteLength(merged, "utf8")

                // Enforce maxYjsDocBytes before mutating the room.
                if (mergedBytes > this.maxYjsDocBytes) {
                  console.error(
                    `[collab] Merged content for ${room.docPath} (${mergedBytes} bytes) exceeds maxYjsDocBytes (${this.maxYjsDocBytes}); leaving room unmerged.`
                  )
                  break
                }
                const probeDoc = createMarkdownOnlyDoc()
                probeDoc.transact(() => {
                  if (merged.length > 0) {
                    probeDoc.getText("markdown").insert(0, merged)
                  }
                }, "probe")
                const probeBytes = Y.encodeStateAsUpdate(probeDoc).byteLength
                probeDoc.destroy()
                if (probeBytes > this.maxYjsDocBytes) {
                  console.error(
                    `[collab] Merged Yjs state for ${room.docPath} (${probeBytes} bytes) exceeds maxYjsDocBytes (${this.maxYjsDocBytes}); leaving room unmerged.`
                  )
                  break
                }

                if (merged !== liveMarkdown) {
                  room.doc.transact(() => {
                    applyMinimalYTextDiff(room.doc.getText("markdown"), merged)
                  }, "external-merge")
                  room.textBytes = mergedBytes
                  room.textBytesDirty = false
                }
                // Capture mergedSeq right after transact, before any awaited flush.
                writeSeq = room.docSeq
                writeContent = merged
                writeBytes = mergedBytes
                writeHash = sha256Hex(merged)
                expectedDiskHash = diskHash
                room.lastDiskHash = diskHash
                room.lastDiskContent = diskContent

                try {
                  await this.flushRoomSnapshotAsync(room, {
                    allowDuringClose: room.persistAllowClose,
                    mode: room.persistTeardown ? "compact" : "delta",
                  })
                } catch (err) {
                  console.error(
                    `[collab] Failed to flush Yjs snapshot after external merge for ${room.docPath}: ${err instanceof Error ? err.message : String(err)}`
                  )
                }
                if (isStale()) break

                attempt++
                if (attempt <= MAX_EXTERNAL_CONFLICT_RETRIES && attempt > 1) {
                  await new Promise((resolve) => setTimeout(resolve, 25))
                }
              }

              if (!wroteToDisk && !isStale() && attempt > MAX_EXTERNAL_CONFLICT_RETRIES) {
                this.schedulePersist(room)
              }
            } else if (!markdownChanged) {
              if (
                room.doc === docAtStart &&
                room.workerEpoch === epochAtStart &&
                (room.lastPersistedDocSeq === null ||
                  seqAtStart >= room.lastPersistedDocSeq)
              ) {
                room.lastPersistedDocSeq = seqAtStart
                room.lastPersistedTextBytes = nextTextBytes
              }
            }
          }

          if (room.discarded || this.isDiscarding(room.docPath)) break
          if (room.persistTeardown || room.persistFlushSnapshot) {
            room.persistFlushSnapshot = false
            await this.flushRoomSnapshotAsync(room, {
              allowDuringClose: room.persistAllowClose,
              mode: "compact",
            })
          }
        } catch (err) {
          if (err instanceof VaultError && err.code === "VAULT_QUOTA_EXCEEDED") {
            console.error(
              `[collab] Refused to persist room ${room.docPath}: ${err.message} (${err.code})`
            )
          } else {
            console.error(
              `[collab] Failed to persist room ${room.docPath}: ${err instanceof Error ? err.message : String(err)}`
            )
          }
        }
      } while (
        room.persistPending &&
        (!this.closed || room.persistAllowClose) &&
        !room.destroyed &&
        !room.discarded &&
        !this.isDiscarding(room.docPath)
      )

      if (
        room.persistTeardown &&
        !room.discarded &&
        !this.isDiscarding(room.docPath)
      ) {
        this.db.promotePendingFtsPath(room.docPath)
      }
    })().finally(() => {
      room.persistPromise = null
      this.inflightPersists.delete(run)
    })

    room.persistPromise = run
    this.inflightPersists.add(run)
    return run
  }

  private maybeReleaseEmptyRoom(room: RoomState): void {
    if (room.destroyed || room.discarded) return
    if (room.conns.size > 0 || this.hasPendingUpgrades(room.docPath)) return
    if (room.saveTimer) {
      clearTimeout(room.saveTimer)
      room.saveTimer = null
    }
    this.clearSnapshotTimer(room)
    this.clearRoomQueue(room)
    if (this.rooms.get(room.docPath) === room) {
      this.rooms.delete(room.docPath)
    }

    const drainWait = room.queueDrainPromise
      ? room.queueDrainPromise.catch(() => undefined)
      : Promise.resolve()

    const flush = drainWait
      .then(() =>
        this.persistRoomAsync(room, {
          allowDuringClose: true,
          isTeardown: true,
        })
      )
      .finally(() => {
        if (!room.destroyed) {
          room.destroyed = true
          this.clearRoomQueue(room)
          this.resetRoomAwarenessAccounting(room)
          room.awareness.destroy()
          room.doc.destroy()
          this.postWorkerEvictRoom(room.docPath, room.workerEpoch)
        }
        if (this.closingPersists.get(room.docPath) === flush) {
          this.closingPersists.delete(room.docPath)
        }
        this.pruneRateLimitMaps(performance.now(), true)
      })
    this.closingPersists.set(room.docPath, flush)
  }

  async closeRoom(
    docPath: string,
    options?: { discard?: boolean }
  ): Promise<void> {
    const discard = options?.discard ?? false
    if (this.openingRooms.has(docPath)) {
      this.roomGenerations.set(
        docPath,
        (this.roomGenerations.get(docPath) ?? 0) + 1
      )
    }
    this.cancelOpeningHydrations(docPath)
    if (discard) {
      this.acquireDiscardGuard(docPath)
      this.cancelInflightCompactions(docPath)
    }

    const teardownRoom = async (room: RoomState): Promise<void> => {
      if (room.saveTimer) {
        clearTimeout(room.saveTimer)
        room.saveTimer = null
      }
      this.clearSnapshotTimer(room)
      if (this.rooms.get(docPath) === room) {
        this.rooms.delete(docPath)
      }
      if (discard) {
        room.discarded = true
        room.persistPending = false
        room.compactionPending = false
        if (room.activeCompactionCancelView) {
          Atomics.store(room.activeCompactionCancelView, 0, 1)
        }
      }
      this.clearRoomQueue(room)

      const sockets = Array.from(room.conns.keys())
      room.conns.clear()
      room.connProbeWindows.clear()
      this.resetRoomAwarenessAccounting(room)
      for (const ws of sockets) {
        const release = room.connReleasers.get(ws)
        if (release) {
          room.connReleasers.delete(ws)
          release()
        }
        try {
          ws.close(1001, discard ? "Document deleted" : "Room closed")
        } catch {
          try {
            ws.terminate()
          } catch {
            // Socket already gone.
          }
        }
      }

      if (room.queueDrainPromise) {
        await room.queueDrainPromise.catch(() => undefined)
      }

      if (discard) {
        if (room.compactionPromise) {
          await room.compactionPromise.catch(() => undefined)
        }
        if (room.persistPromise) {
          await room.persistPromise.catch(() => undefined)
        }
      } else if (!room.destroyed) {
        await this.persistRoomAsync(room, {
          allowDuringClose: true,
          isTeardown: true,
        }).catch(() => undefined)
      }

      if (!room.destroyed) {
        room.destroyed = true
        this.clearRoomQueue(room)
        this.resetRoomAwarenessAccounting(room)
        room.awareness.destroy()
        room.doc.destroy()
        this.postWorkerEvictRoom(room.docPath, room.workerEpoch)
      }
    }

    try {
      const active = this.rooms.get(docPath)
      if (active) {
        await teardownRoom(active)
      }

      const opening = this.openingRooms.get(docPath)
      if (opening) {
        this.roomGenerations.set(
          docPath,
          (this.roomGenerations.get(docPath) ?? 0) + 1
        )
        this.cancelOpeningHydrations(docPath)
        const openedRoom = await opening.catch(() => null)
        if (openedRoom && !openedRoom.destroyed) {
          await teardownRoom(openedRoom)
        }
      }

      const closing = this.closingPersists.get(docPath)
      if (closing) {
        await closing.catch(() => undefined)
      }

      const leftover = this.rooms.get(docPath)
      if (leftover && !leftover.destroyed) {
        await teardownRoom(leftover)
      }
      await this.awaitInflightCompactions(docPath)
      if (discard && !this.db.isClosed()) {
        this.db.deleteYjsSnapshot(docPath)
      }
      this.postWorkerEvictRoom(docPath)
    } finally {
      if (!this.openingRooms.has(docPath)) {
        this.roomGenerations.delete(docPath)
      }
      if (discard) {
        this.releaseDiscardGuard(docPath)
      }
      this.pruneRateLimitMaps(performance.now(), true)
    }
  }

  private applyRebuildDocToRoom(
    room: RoomState,
    freshDoc: Y.Doc,
    freshState: Uint8Array,
    nextTextBytes: number,
    stateHash: string,
    nextWorkerEpoch: number,
    workerSynced: boolean
  ): void {
    const oldDoc = room.doc
    if (room.activeCompactionCancelView) {
      Atomics.store(room.activeCompactionCancelView, 0, 1)
    }
    const nextAwareness = new awarenessProtocol.Awareness(freshDoc)
    this.resetRoomAwarenessAccounting(room)
    for (const controlled of room.conns.values()) {
      controlled.clear()
    }
    room.doc = freshDoc
    room.awareness = nextAwareness
    room.workerEpoch = nextWorkerEpoch
    room.docSeq = 0
    room.workerAckedSeq = workerSynced ? 0 : null
    room.workerUnackedUpdates.length = 0
    room.workerUnackedBytes = 0
    this.attachDocListeners(room)
    this.attachAwarenessListener(room)
    oldDoc.destroy()

    const now = Date.now()
    room.encodedStateBytes = freshState.byteLength
    room.pendingUpdateBytes = 0
    room.textBytes = nextTextBytes
    room.textBytesDirty = false
    room.lastEncodedRefreshAt = now
    room.lastPersistedMarkdownHash = stateHash
    room.lastPersistedDocSeq = 0
    room.lastPersistedTextBytes = nextTextBytes
    room.lastPersistedStateVector = null
    room.pendingSnapshotUpdates.length = 0
    room.pendingSnapshotUpdateBytes = 0
    this.clearSnapshotTimer(room)
    if (this.saveRoomSnapshot(room.docPath, freshState)) {
      room.lastPersistedStateVector = Y.encodeStateVector(freshDoc)
      room.lastSnapshotPersistedAt = now
      room.snapshotDirty = false
      room.snapshotDirtySince = null
      room.snapshotDirtyBytes = 0
      room.hasPersistedBase = true
      room.persistedBaseBytes = freshState.byteLength
      room.uncompactedDeltaBytes = 0
      room.uncompactedDeltaCount = 0
      room.lastPersistedDeltaId = 0
      room.needsCompaction = false
    } else {
      room.needsCompaction = true
      this.markSnapshotDirty(room, freshState.byteLength)
    }

    for (const ws of Array.from(room.conns.keys())) {
      try {
        ws.close(1012, "Document compacted")
      } catch {
        try {
          ws.terminate()
        } catch {
          // Socket already gone.
        }
      }
    }
  }

  private applyExternalContentMainThreadFallback(
    room: RoomState,
    normalized: string,
    nextTextBytes: number
  ): void {
    const yText = room.doc.getText("markdown")
    const currentState = Y.encodeStateAsUpdate(room.doc)
    room.encodedStateBytes = currentState.byteLength
    room.pendingUpdateBytes = 0
    room.lastEncodedRefreshAt = Date.now()

    let probeEncodedBytes: number
    const probe = createMarkdownOnlyDoc()
    try {
      Y.applyUpdate(probe, currentState, "bootstrap")
      probe.transact(() => {
        applyMinimalYTextDiff(probe.getText("markdown"), normalized)
      }, "server-sync")
      probeEncodedBytes = Y.encodeStateAsUpdate(probe).byteLength
    } finally {
      probe.destroy()
    }

    if (probeEncodedBytes <= this.maxYjsDocBytes) {
      room.doc.transact(
        () => applyMinimalYTextDiff(yText, normalized),
        "server-sync"
      )
      room.encodedStateBytes = probeEncodedBytes
      room.pendingUpdateBytes = 0
      room.textBytes = nextTextBytes
      room.textBytesDirty = false
      room.lastPersistedMarkdownHash = sha256Hex(normalized)
      room.lastPersistedDocSeq = room.docSeq
      room.lastPersistedTextBytes = nextTextBytes
      return
    }

    const freshDoc = createMarkdownOnlyDoc()
    freshDoc.transact(() => {
      if (normalized.length > 0) {
        freshDoc.getText("markdown").insert(0, normalized)
      }
    }, "bootstrap")
    const freshState = Y.encodeStateAsUpdate(freshDoc)
    if (freshState.byteLength > this.maxYjsDocBytes) {
      freshDoc.destroy()
      console.error(
        `[collab] Refused external content for ${room.docPath}: encoded Yjs state (${freshState.byteLength} bytes) exceeds maxYjsDocBytes (${this.maxYjsDocBytes})`
      )
      return
    }

    this.applyRebuildDocToRoom(
      room,
      freshDoc,
      freshState,
      nextTextBytes,
      sha256Hex(normalized),
      this.nextWorkerRoomEpoch++,
      false
    )
  }

  private async runWorkerProbeExternalOnce(
    room: RoomState,
    normalized: string,
    rebuildEpoch: number,
    fullState?: Uint8Array
  ): Promise<CollabWorkerProbeExternalResult | null> {
    const baseSeq = fullState ? null : room.workerAckedSeq
    const incrementalUpdates =
      baseSeq !== null
        ? room.workerUnackedUpdates.map((u) => u.update)
        : undefined
    const dbFallback = fullState ? undefined : this.buildWorkerDbFallback(room)
    const targetSeq = room.docSeq
    const epoch = room.workerEpoch

    let activeCancelView: Int32Array | null = null
    const handle = this.runCollabWorkerRequest<CollabWorkerProbeExternalResult>(
      (id, cancelBuffer) => ({
        type: "probe-external-content",
        id,
        docPath: room.docPath,
        epoch,
        rebuildEpoch,
        targetSeq,
        baseSeq,
        incrementalUpdates,
        dbFallback,
        fullState,
        normalizedMarkdown: normalized,
        maxYjsDocBytes: this.maxYjsDocBytes,
        cancelBuffer,
      }),
      (cancelView) => {
        activeCancelView = cancelView
        room.activeProbeCancelView = cancelView
      }
    )
    if (!handle) return null
    try {
      return await handle.promise
    } finally {
      if (room.activeProbeCancelView === activeCancelView) {
        room.activeProbeCancelView = null
      }
    }
  }

  private async applyExternalContentInQueueAsync(
    room: RoomState,
    normalized: string
  ): Promise<void> {
    if (this.closed || room.destroyed || room.discarded) return
    try {
      const nextTextBytes = Buffer.byteLength(normalized, "utf8")
      if (nextTextBytes > this.maxYjsDocBytes) {
        console.error(
          `[collab] Refused external content for ${room.docPath}: content (${nextTextBytes} bytes) exceeds maxYjsDocBytes (${this.maxYjsDocBytes})`
        )
        return
      }

      const yText = room.doc.getText("markdown")
      const diff = computeMinimalTextDiff(yText.toString(), normalized)
      if (!diff.changed) {
        const syncedHash = sha256Hex(normalized)
        room.textBytes = nextTextBytes
        room.textBytesDirty = false
        room.lastPersistedMarkdownHash = syncedHash
        room.lastDiskHash = syncedHash
        room.lastDiskContent = normalized
        room.lastPersistedDocSeq = room.docSeq
        room.lastPersistedTextBytes = nextTextBytes
        return
      }

      const estimatedEncoded =
        room.encodedStateBytes +
        room.pendingUpdateBytes +
        diff.estimatedDeltaBytes +
        YJS_CAP_PROBE_MARGIN_BYTES

      if (estimatedEncoded <= this.maxYjsDocBytes) {
        room.doc.transact(() => {
          if (diff.deleteCount > 0) {
            yText.delete(diff.prefix, diff.deleteCount)
          }
          if (diff.insertText.length > 0) {
            yText.insert(diff.prefix, diff.insertText)
          }
        }, "server-sync")
        const syncedHash = sha256Hex(normalized)
        room.textBytes = nextTextBytes
        room.textBytesDirty = false
        room.lastPersistedMarkdownHash = syncedHash
        room.lastDiskHash = syncedHash
        room.lastDiskContent = normalized
        room.lastPersistedDocSeq = room.docSeq
        room.lastPersistedTextBytes = nextTextBytes
        return
      }

      if (this.collabWorkerUnavailable) {
        this.applyExternalContentMainThreadFallback(
          room,
          normalized,
          nextTextBytes
        )
        return
      }

      const rebuildEpoch = this.nextWorkerRoomEpoch++
      let workerRes: CollabWorkerProbeExternalResult | null
      try {
        workerRes = await this.runWorkerProbeExternalOnce(
          room,
          normalized,
          rebuildEpoch
        )
        if (
          workerRes &&
          workerRes.status === "need-state" &&
          !this.closed &&
          !room.destroyed &&
          !room.discarded
        ) {
          const fullState = Y.encodeStateAsUpdate(room.doc)
          workerRes = await this.runWorkerProbeExternalOnce(
            room,
            normalized,
            rebuildEpoch,
            fullState
          )
        }
      } catch (err) {
        if (err instanceof CollabWorkerClosedError) {
          return
        }
        // Fail closed on unexpected worker crash without mutating room.doc.
        console.error(
          `[collab] Refused external content for ${room.docPath}: worker cap probe failed (${err instanceof Error ? err.message : String(err)})`
        )
        return
      }

      if (!workerRes) {
        this.applyExternalContentMainThreadFallback(
          room,
          normalized,
          nextTextBytes
        )
        return
      }

      if (
        this.closed ||
        room.destroyed ||
        room.discarded ||
        workerRes.status === "aborted"
      ) {
        if (workerRes.status === "ok" && workerRes.mode === "rebuild") {
          this.postWorkerEvictRoom(room.docPath, rebuildEpoch)
        }
        return
      }

      if (workerRes.status === "need-state") {
        console.error(
          `[collab] Refused external content for ${room.docPath}: worker could not reconstruct room state`
        )
        return
      }

      this.collabWorkerExternalProbeCountValue++

      if (workerRes.status === "doc-too-large") {
        this.ackRoomWorkerSeq(room, workerRes.syncedSeq)
        console.error(
          `[collab] Refused external content for ${room.docPath}: encoded Yjs state (${workerRes.encodedBytes} bytes) exceeds maxYjsDocBytes (${this.maxYjsDocBytes})`
        )
        return
      }

      if (workerRes.mode === "diff") {
        this.ackRoomWorkerSeq(room, workerRes.syncedSeq)
        room.doc.transact(() => {
          applyMinimalYTextDiff(room.doc.getText("markdown"), normalized)
        }, "server-sync")
        room.encodedStateBytes = workerRes.encodedBytes
        room.pendingUpdateBytes = 0
        room.textBytes = workerRes.textBytes
        room.textBytesDirty = false
        room.lastEncodedRefreshAt = Date.now()
        room.lastPersistedMarkdownHash = workerRes.stateHash
        room.lastPersistedDocSeq = room.docSeq
        room.lastPersistedTextBytes = workerRes.textBytes
        return
      }

      if (!workerRes.compactedState) {
        console.error(
          `[collab] Refused external content for ${room.docPath}: missing rebuilt state from worker`
        )
        return
      }

      const freshDoc = createMarkdownOnlyDoc()
      if (workerRes.compactedState.byteLength > 0) {
        Y.applyUpdate(freshDoc, workerRes.compactedState, "bootstrap")
      }
      this.applyRebuildDocToRoom(
        room,
        freshDoc,
        workerRes.compactedState,
        workerRes.textBytes,
        workerRes.stateHash,
        rebuildEpoch,
        true
      )
    } catch (err) {
      console.error(
        `[collab] Failed to push external content for ${room.docPath}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  /**
   * Records a write performed by Havoc itself while holding the vault path lock
   * so autosave never treats Havoc's own API PUT or revision restore as an
   * external disk edit.
   */
  recordDiskWrite(docPath: string, hash: string, content: string): void {
    const room = this.rooms.get(docPath)
    if (!room || room.destroyed || room.discarded) return
    room.lastDiskHash = hash
    room.lastDiskContent = content
  }

  async pushExternalContent(docPath: string, markdown: string): Promise<void> {
    const room = this.rooms.get(docPath)
    if (!room || room.destroyed || room.discarded) {
      // Lazy disk reconciliation: avoid allocating a temporary Y.Doc or writing
      // SQLite when no collaborative room is open. The next getOrCreateRoomAsync()
      // reconciles against disk mtime/content.
      return
    }

    const normalized = normalizeNewlines(markdown)
    const nextTextBytes = Buffer.byteLength(normalized, "utf8")
    if (nextTextBytes > this.maxYjsDocBytes) {
      console.error(
        `[collab] Refused external content for ${docPath}: content (${nextTextBytes} bytes) exceeds maxYjsDocBytes (${this.maxYjsDocBytes})`
      )
      return
    }

    // Fast path when no per-room async queue work is active and minimal diff fits comfortably under cap.
    if (!room.drainingQueue && room.pendingFrames.length === 0) {
      try {
        const yText = room.doc.getText("markdown")
        const diff = computeMinimalTextDiff(yText.toString(), normalized)
        if (!diff.changed) {
          room.textBytes = nextTextBytes
          room.textBytesDirty = false
          room.lastPersistedMarkdownHash = sha256Hex(normalized)
          room.lastPersistedDocSeq = room.docSeq
          room.lastPersistedTextBytes = nextTextBytes
          return
        }

        const estimatedEncoded =
          room.encodedStateBytes +
          room.pendingUpdateBytes +
          diff.estimatedDeltaBytes +
          YJS_CAP_PROBE_MARGIN_BYTES

        if (estimatedEncoded <= this.maxYjsDocBytes) {
          room.doc.transact(() => {
            if (diff.deleteCount > 0) {
              yText.delete(diff.prefix, diff.deleteCount)
            }
            if (diff.insertText.length > 0) {
              yText.insert(diff.prefix, diff.insertText)
            }
          }, "server-sync")
          room.textBytes = nextTextBytes
          room.textBytesDirty = false
          room.lastPersistedMarkdownHash = sha256Hex(normalized)
          room.lastPersistedDocSeq = room.docSeq
          room.lastPersistedTextBytes = nextTextBytes
          return
        }
      } catch (err) {
        console.error(
          `[collab] Failed to push external content for ${docPath}: ${err instanceof Error ? err.message : String(err)}`
        )
        return
      }
    }

    await new Promise<void>((resolve, reject) => {
      this.enqueueRoomWork(room, {
        kind: "external-content",
        normalized,
        bytes: 0,
        resolve,
        reject,
      })
    })
  }

  private onConnection(
    ws: WebSocket,
    room: RoomState,
    releaseSlot: () => void
  ): void {
    const { docPath } = room
    ws.on("error", (err) => {
      console.error(`[collab] WebSocket error for ${docPath}: ${err.message}`)
    })

    room.conns.set(ws, new Set())
    room.connReleasers.set(ws, releaseSlot)

    const syncEncoder = encoding.createEncoder()
    encoding.writeVarUint(syncEncoder, MESSAGE_SYNC)
    syncProtocol.writeSyncStep1(syncEncoder, room.doc)
    this.safeSend(ws, encoding.toUint8Array(syncEncoder))

    const awarenessStates = room.awareness.getStates()
    if (awarenessStates.size > 0) {
      const awarenessEncoder = encoding.createEncoder()
      encoding.writeVarUint(awarenessEncoder, MESSAGE_AWARENESS)
      encoding.writeVarUint8Array(
        awarenessEncoder,
        awarenessProtocol.encodeAwarenessUpdate(
          room.awareness,
          Array.from(awarenessStates.keys())
        )
      )
      this.safeSend(ws, encoding.toUint8Array(awarenessEncoder))
    }

    const syncStep1Times: number[] = []
    const updateEntries: Array<{ ts: number; bytes: number }> = []
    const awarenessTimes: number[] = []
    ws.on("message", (data: Buffer | ArrayBuffer | Buffer[]) => {
      if (ws.readyState !== WebSocket.OPEN || room.destroyed || room.discarded) return
      try {
        const bytes = Array.isArray(data)
          ? Buffer.concat(data)
          : data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : new Uint8Array(data)

        const decoder = decoding.createDecoder(bytes)
        const messageType = decoding.readVarUint(decoder)

        if (messageType === MESSAGE_SYNC) {
          const syncMessageType = decoding.readVarUint(decoder)
          if (syncMessageType === syncProtocol.messageYjsSyncStep1) {
            const payload = bytes.slice(decoder.pos)
            if (
              this.canUseWorkerSqlite() ||
              room.drainingQueue ||
              room.pendingFrames.length > 0
            ) {
              const queued = this.enqueueRoomWork(room, {
                kind: "sync-step1",
                ws,
                payload,
                syncStep1Times,
                bytes: payload.byteLength,
              })
              if (!queued) {
                try {
                  ws.close(1009, "Update queue limit exceeded")
                } catch {
                  ws.terminate()
                }
              }
            } else {
              this.handleSyncStep1Payload(room, ws, payload, syncStep1Times)
            }
          } else if (
            syncMessageType === syncProtocol.messageYjsSyncStep2 ||
            syncMessageType === syncProtocol.messageYjsUpdate
          ) {
            const update = decoding.readVarUint8Array(decoder)
            const now = performance.now()
            this.pruneRateLimitMaps(now)
            const connUpdateBytes = this.pruneByteEntries(
              updateEntries,
              now,
              this.collabUpdateWindowMs
            )
            let roomUpdates = this.roomUpdateEntries.get(docPath)
            let roomUpdateBytes = 0
            if (roomUpdates) {
              roomUpdateBytes = this.pruneByteEntries(
                roomUpdates,
                now,
                this.collabUpdateWindowMs
              )
              if (roomUpdates.length === 0) {
                this.roomUpdateEntries.delete(docPath)
                roomUpdates = undefined
              }
            }
            const updateBytes = update.byteLength
            if (
              updateEntries.length >= this.maxUpdatesPerConnPerWindow ||
              connUpdateBytes + updateBytes >
                this.maxUpdateBytesPerConnPerWindow ||
              (roomUpdates !== undefined &&
                roomUpdates.length >= this.maxUpdatesPerRoomPerWindow) ||
              roomUpdateBytes + updateBytes >
                this.maxUpdateBytesPerRoomPerWindow
            ) {
              try {
                ws.close(1008, "Rate limit exceeded")
              } catch {
                ws.terminate()
              }
              return
            }
            updateEntries.push({ ts: now, bytes: updateBytes })
            if (!roomUpdates) {
              roomUpdates = []
              this.roomUpdateEntries.set(docPath, roomUpdates)
            }
            roomUpdates.push({ ts: now, bytes: updateBytes })

            if (!room.drainingQueue && room.pendingFrames.length === 0) {
              const fast = this.tryApplyIncomingSyncUpdateFastPath(
                room,
                update,
                ws
              )
              if (fast.status === "applied") {
                return
              }
              if (fast.status === "rejected") {
                try {
                  ws.close(fast.closeCode, fast.reason)
                } catch {
                  ws.terminate()
                }
                return
              }
            }

            const queued = this.enqueueRoomWork(room, {
              kind: "sync-update",
              ws,
              update: update.slice(),
              bytes: update.byteLength,
            })
            if (!queued) {
              try {
                ws.close(1009, "Update queue limit exceeded")
              } catch {
                ws.terminate()
              }
              return
            }
          } else {
            throw new Error(`Unknown sync message type: ${syncMessageType}`)
          }
        } else if (messageType === MESSAGE_AWARENESS) {
          const update = decoding.readVarUint8Array(decoder)
          const now = performance.now()
          this.pruneRateLimitMaps(now)
          this.pruneTimestamps(awarenessTimes, now, this.collabUpdateWindowMs)
          let roomAwareness = this.roomAwarenessTimes.get(docPath)
          if (roomAwareness) {
            this.pruneTimestamps(roomAwareness, now, this.collabUpdateWindowMs)
            if (roomAwareness.length === 0) {
              this.roomAwarenessTimes.delete(docPath)
              roomAwareness = undefined
            }
          }
          if (
            awarenessTimes.length >= this.maxAwarenessPerConnPerWindow ||
            (roomAwareness !== undefined &&
              roomAwareness.length >= this.maxAwarenessPerRoomPerWindow)
          ) {
            try {
              ws.close(1008, "Rate limit exceeded")
            } catch {
              ws.terminate()
            }
            return
          }
          awarenessTimes.push(now)
          if (!roomAwareness) {
            roomAwareness = []
            this.roomAwarenessTimes.set(docPath, roomAwareness)
          }
          roomAwareness.push(now)

          const result = this.applyIncomingAwarenessUpdate(room, update, ws)
          if (!result.ok) {
            try {
              ws.close(result.closeCode, result.reason)
            } catch {
              ws.terminate()
            }
            return
          }
        }
      } catch (err) {
        // Only the offending socket is closed; the room and other clients stay up.
        console.error(
          `[collab] Malformed message on ${docPath}: ${err instanceof Error ? err.message : String(err)}`
        )
        try {
          ws.close(1003, "Malformed message")
        } catch {
          ws.terminate()
        }
      }
    })

    ws.on("close", () => {
      syncStep1Times.length = 0
      updateEntries.length = 0
      awarenessTimes.length = 0
      this.removeQueuedFramesForSocket(room, ws)
      const controlled = room.conns.get(ws)
      room.conns.delete(ws)
      room.connProbeWindows.delete(ws)
      const release = room.connReleasers.get(ws)
      if (release) {
        room.connReleasers.delete(ws)
        release()
      } else {
        releaseSlot()
      }
      if (controlled && controlled.size > 0) {
        const clientIds = Array.from(controlled)
        if (!room.discarded && !room.destroyed) {
          try {
            awarenessProtocol.removeAwarenessStates(
              room.awareness,
              clientIds,
              null
            )
          } catch (err) {
            console.error(
              `[collab] Error removing awareness state on ${docPath}: ${err instanceof Error ? err.message : String(err)}`
            )
          }
        }
        for (const id of clientIds) {
          this.clearAwarenessClientAccounting(room, id)
        }
      }
      if (room.discarded) return
      try {
        this.maybeReleaseEmptyRoom(room)
      } catch (err) {
        console.error(
          `[collab] Error closing connection on ${docPath}: ${err instanceof Error ? err.message : String(err)}`
        )
      }
    })
  }

  async close(): Promise<void> {
    this.closed = true
    for (const docPath of Array.from(this.openingHydrateCancels.keys())) {
      this.cancelOpeningHydrations(docPath)
    }
    this.cancelAllInflightCompactions()

    const activeRooms = Array.from(this.rooms.values())
    this.rooms.clear()

    const flushPromises: Array<Promise<void>> = []
    for (const room of activeRooms) {
      if (room.saveTimer) {
        clearTimeout(room.saveTimer)
        room.saveTimer = null
      }
      this.clearSnapshotTimer(room)
      this.clearRoomQueue(room)
      for (const ws of room.conns.keys()) {
        const release = room.connReleasers.get(ws)
        if (release) {
          room.connReleasers.delete(ws)
          release()
        }
        try {
          ws.terminate()
        } catch {
          // Socket already gone.
        }
      }
      room.conns.clear()
      room.connReleasers.clear()
      room.connProbeWindows.clear()
      this.resetRoomAwarenessAccounting(room)
    }

    // Attach rejection handlers to in-flight openings/persists BEFORE shutting down
    // the worker, because shutdownCollabWorker() synchronously rejects pending jobs.
    for (const opening of this.openingRooms.values()) {
      flushPromises.push(opening.then(() => undefined, () => undefined))
    }
    for (const inflight of this.inflightPersists) {
      flushPromises.push(inflight.catch(() => undefined))
    }
    for (const closing of this.closingPersists.values()) {
      flushPromises.push(closing.catch(() => undefined))
    }

    // Cancel and shut down the collab worker BEFORE main-thread teardown flushes
    // so the worker releases its read-write SQLite handle and in-flight worker
    // compactions settle cleanly without lock contention.
    const workerShutdown = this.shutdownCollabWorker()
    const wssClose = new Promise<void>((resolve) => {
      this.wss.close(() => resolve())
    })
    await workerShutdown
    const preTeardownCompactions: Array<Promise<boolean>> = []
    for (const set of this.inflightCompactions.values()) {
      for (const p of set) {
        preTeardownCompactions.push(p)
      }
    }
    if (preTeardownCompactions.length > 0) {
      await Promise.allSettled(preTeardownCompactions)
    }

    for (const room of activeRooms) {
      const drainWait = room.queueDrainPromise
        ? room.queueDrainPromise.catch(() => undefined)
        : Promise.resolve()
      if (!room.destroyed && !room.discarded) {
        flushPromises.push(
          drainWait
            .then(() =>
              this.persistRoomAsync(room, {
                allowDuringClose: true,
                isTeardown: true,
              })
            )
            .finally(() => {
              if (!room.destroyed) {
                room.destroyed = true
                this.clearRoomQueue(room)
                this.resetRoomAwarenessAccounting(room)
                room.awareness.destroy()
                room.doc.destroy()
              }
            })
        )
      } else if (!room.destroyed) {
        flushPromises.push(
          drainWait.finally(() => {
            if (!room.destroyed) {
              room.destroyed = true
              this.clearRoomQueue(room)
              this.resetRoomAwarenessAccounting(room)
              room.awareness.destroy()
              room.doc.destroy()
            }
          })
        )
      }
    }

    await wssClose
    await Promise.allSettled(flushPromises)
    this.openingRooms.clear()
    this.openingHydrateCancels.clear()
    this.inflightCompactions.clear()
    this.activeCompactionCancels.clear()
    this.roomGenerations.clear()
    this.closingPersists.clear()
    this.pendingUpgrades.clear()
    this.roomConnections.clear()
    this.discardingPaths.clear()
    this.roomSyncStep1Times.clear()
    this.roomUpgradeTimes.clear()
    this.roomSyncStep2Bytes.clear()
    this.roomUpdateEntries.clear()
    this.roomAwarenessTimes.clear()
    this.globalSyncStep1Times.length = 0
    this.globalUpgradeTimes.length = 0
    this.totalConnections = 0
  }
}
