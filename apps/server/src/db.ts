import { createHash } from "node:crypto"
import { mkdirSync } from "node:fs"
import path from "node:path"
import { DatabaseSync, type StatementSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { Worker } from "node:worker_threads"
import {
  MAX_TYPER_PROFILE_ID_BYTES,
  MAX_TYPER_PROFILE_NAME_BYTES,
  parseTyperExport,
} from "@havoc/shared"
import {
  FTS_CHUNK_CHARS,
  FTS_CHUNK_OVERLAP_CHARS,
  FTS_CONTROL_BUFFER_BYTES,
  FTS_CONTROL_BUSY_IDX,
  FTS_CONTROL_CANCEL_GEN_IDX,
  FTS_CONTROL_DB_OPEN_IDX,
  FTS_CONTROL_SHUTDOWN_IDX,
  splitContentIntoFtsChunks,
  type FtsContentChunk,
  type FtsWorkerCancelRequest,
  type FtsWorkerDeleteOrphansRequest,
  type FtsWorkerFlushRequest,
  type FtsWorkerIndexRequest,
  type FtsWorkerInitData,
  type FtsWorkerRequest,
  type FtsWorkerResponse,
} from "./ftsWorker.js"
import {
  PERSIST_CONTROL_BUFFER_BYTES,
  PERSIST_CONTROL_BUSY_IDX,
  PERSIST_CONTROL_CANCEL_GEN_IDX,
  PERSIST_CONTROL_DB_OPEN_IDX,
  PERSIST_CONTROL_SHUTDOWN_IDX,
  type PersistWorkerErrorPayload,
  type PersistWorkerFlushRequest,
  type PersistWorkerInitData,
  type PersistWorkerRequest,
  type PersistWorkerResponse,
  type PersistWorkerSaveRequest,
} from "./persistWorker.js"
import {
  DEFAULT_SEARCH_MAX_MATCHES,
  extractMatchesFromContent,
  type SearchLineMatch,
  type SearchMatchRow,
} from "./searchMatches.js"
import {
  CONTROL_BUFFER_BYTES,
  CONTROL_DB_OPEN_IDX,
  CONTROL_SHUTDOWN_IDX,
  DEFAULT_FTS_BATCH_SIZE,
  classifySqlFilterMode,
  fetchCleanBodiesBatch,
  fetchDirtyBodiesBatch,
  fetchFtsCandidatesPage,
  getSearchScanPageSql,
  type FtsCandidateRow,
  type FtsCleanBodyRow,
  type FtsDirtyBodyRow,
  type SearchScanPageRow,
  type SearchWorkerBatchResult,
  type SearchWorkerCancelRequest,
  type SearchWorkerDoneResult,
  type SearchWorkerFtsRequest,
  type SearchWorkerInitData,
  type SearchWorkerNextRequest,
  type SearchWorkerRequest,
  type SearchWorkerResponse,
  type SearchWorkerResponseMode,
  type SearchWorkerScanRequest,
  type SqlFilterMode,
} from "./searchWorker.js"
import {
  evictOldestYjsDocsInTx,
  getMaxYjsSnapshotUpdateId,
  getOtherYjsStoredBytes,
  saveYjsSnapshotInTx,
  YjsSnapshotQuotaError,
  type SaveYjsSnapshotInTxResult,
} from "./yjsSnapshotStore.js"

export {
  FTS_CHUNK_CHARS,
  FTS_CHUNK_OVERLAP_CHARS,
  splitContentIntoFtsChunks,
  YjsSnapshotQuotaError,
  type FtsContentChunk,
  type SaveYjsSnapshotInTxResult,
}
export type { SearchLineMatch, SearchMatchRow }

const DEFAULT_MAX_REVISIONS_PER_DOC = 100
const DEFAULT_MAX_TOTAL_REVISIONS = 2000
const DEFAULT_MAX_REVISION_TOTAL_BYTES = 64 * 1024 * 1024
const DEFAULT_MAX_YJS_SNAPSHOT_TOTAL_BYTES = 64 * 1024 * 1024
const DEFAULT_MAX_TYPER_PROFILE_TOTAL_BYTES = 4 * 1024 * 1024
export const MAX_AUTHOR_BYTES = 128
export const MAX_REVISION_MESSAGE_BYTES = 512
export const DEFAULT_SEARCH_MAX_DOCS = 50
export const DEFAULT_SEARCH_MAX_SCAN_BYTES = 4 * 1024 * 1024
const MAX_SEARCH_LIMIT = 500
const FTS_DRAIN_DELAY_MS = 20
const FTS_QUIET_DEBOUNCE_MS = 150
const FTS_DRAIN_BUDGET_MS = 4
const FTS_HYDRATION_CHUNK_SIZE = 20
const SEARCH_SCAN_PAGE_SIZE = 32
const SEARCH_SCAN_UNICODE_PAGE_SIZE = 16
const SEARCH_SCAN_SLICE_BUDGET_MS = 4
export const MAX_PENDING_FTS_PATHS = 32
export const CURRENT_SCHEMA_VERSION = 2

export class ValidationError extends Error {
  readonly status = 400
  readonly code: string

  constructor(message: string, code = "VALIDATION_ERROR") {
    super(message)
    this.name = "ValidationError"
    this.code = code
  }
}

export class RevisionQuotaError extends Error {
  readonly status = 507
  readonly code = "REVISION_QUOTA_EXCEEDED"

  constructor(message = "Revision storage quota exceeded") {
    super(message)
    this.name = "RevisionQuotaError"
  }
}

export class TyperProfileQuotaError extends Error {
  readonly status = 507
  readonly code = "TYPER_PROFILE_QUOTA_EXCEEDED"

  constructor(message = "TypeR profile storage quota exceeded") {
    super(message)
    this.name = "TyperProfileQuotaError"
  }
}

export function assertValidAuthor(author: unknown): void {
  if (author === undefined || author === null) return
  if (typeof author !== "string") {
    throw new ValidationError("Author must be a string", "INVALID_AUTHOR")
  }
  if (Buffer.byteLength(author, "utf8") > MAX_AUTHOR_BYTES) {
    throw new ValidationError(
      `Author exceeds maximum length of ${MAX_AUTHOR_BYTES} bytes`,
      "AUTHOR_TOO_LONG"
    )
  }
}

export function assertValidRevisionMessage(message: unknown): void {
  if (message === undefined || message === null) return
  if (typeof message !== "string") {
    throw new ValidationError(
      "Revision message must be a string",
      "INVALID_REVISION_MESSAGE"
    )
  }
  if (Buffer.byteLength(message, "utf8") > MAX_REVISION_MESSAGE_BYTES) {
    throw new ValidationError(
      `Revision message exceeds maximum length of ${MAX_REVISION_MESSAGE_BYTES} bytes`,
      "REVISION_MESSAGE_TOO_LONG"
    )
  }
}

export function clampUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ""
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text
  let bytes = 0
  let out = ""
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8")
    if (bytes + chBytes > maxBytes) break
    out += ch
    bytes += chBytes
  }
  return out
}

export function computeRevisionEntryBytes(input: {
  docPath: string
  message: string
  author: string
  content: string
}): number {
  return (
    Buffer.byteLength(input.content, "utf8") +
    Buffer.byteLength(input.message, "utf8") +
    Buffer.byteLength(input.author, "utf8") +
    Buffer.byteLength(input.docPath, "utf8")
  )
}

export function computeTyperProfileStoredBytes(input: {
  id: string
  name: string
  jsonData: string
  summaryJson: string
}): number {
  return (
    Buffer.byteLength(input.id, "utf8") +
    Buffer.byteLength(input.name, "utf8") +
    Buffer.byteLength(input.jsonData, "utf8") +
    Buffer.byteLength(input.summaryJson, "utf8")
  )
}

export type DocumentKind = "script" | "note"

export type SqliteSynchronousMode = "NORMAL" | "FULL"

export interface HavocDatabaseOptions {
  maxRevisionsPerDoc?: number
  maxTotalRevisions?: number
  maxRevisionTotalBytes?: number
  maxYjsSnapshotTotalBytes?: number
  maxTyperProfileTotalBytes?: number
  sqliteSynchronous?: SqliteSynchronousMode
}

export interface SearchQueryOptions {
  caseSensitive?: boolean
  limit?: number
  maxScanBytes?: number
  signal?: AbortSignal
  scanChunkSize?: number
}

export interface SearchMatchQueryOptions extends SearchQueryOptions {
  maxResults?: number
  streamBatchRows?: number
  streamBatchBytes?: number
}

interface FtsDocSyncProgress {
  docRowid: number
  chunks: FtsContentChunk[]
  existingByIndex: Map<number, { ftsRowid: number; chunkHash: string }>
  nextChunkIdx: number
  contentVersion: number
}

interface FtsDrainSliceContext {
  deadlineMs: number
  ensureInTransaction: () => void
  hasProcessedUnit: boolean
  chunkWrites: number
  chunkDeletes: number
  touchedDocs: Set<string>
  finishedDocs: Set<string>
}

export interface DocumentRow {
  path: string
  title: string
  kind: DocumentKind
  frontmatter_json: string | null
  updated_at: number
  last_author: string | null
}

export interface UpsertDocumentInput {
  path: string
  title: string
  kind: DocumentKind
  frontmatterJson: string | null
  author?: string | null
}

export interface PersistDocumentSaveRevisionInput {
  message: string
  author: string
  content?: string
  contentHash?: string
  force?: boolean
  maxRevisionTotalBytes?: number
  isolateQuotaError?: boolean
}

export interface PersistDocumentSaveInput {
  document: UpsertDocumentInput
  mtimeMs: number
  content: string
  ftsQuietDebounceMs?: number
  returnContentHash?: boolean
  /** Store the hash of `diskHash` (or `content`) as the last bytes Havoc wrote to the file. */
  recordDiskHash?: boolean
  /** SHA-256 hex of the exact bytes written to disk (BOM/EOL included). */
  diskHash?: string
  revision?: PersistDocumentSaveRevisionInput
}

export interface PersistDocumentSaveResult {
  revision: RevisionSummaryRow | null
  revisionQuotaExceeded: boolean
  contentHash?: string
}

export interface CreateRevisionInput {
  docPath: string
  message: string
  author: string
  content: string
  contentHash?: string
  force?: boolean
  maxRevisionTotalBytes?: number
  includeContent?: boolean
}

interface LatestRevisionMetaRow {
  id: number
  doc_path: string
  content_hash: string
  message: string
  author: string
  created_at: number
  bytes: number
  lines: number
}

export interface SearchContentEntry {
  path: string
  mtimeMs: number
  content: string
}

export interface SearchCandidateRow {
  path: string
  content: string
}

export interface RevisionRow {
  id: number
  doc_path: string
  message: string
  author: string
  content: string
  content_hash: string
  created_at: number
  bytes: number
  lines: number
}

export interface RevisionSummaryRow {
  id: number
  doc_path: string
  message: string
  author: string
  created_at: number
  bytes: number
  lines: number
}

export interface TyperProfileRow {
  id: string
  name: string
  json_data: string
  summary_json: string | null
  active: number
  updated_at: number
}

export interface TyperProfileSummaryRow {
  id: string
  name: string
  summary_json: string | null
  active: number
  updated_at: number
}

export interface YjsSnapshotRow {
  state: Uint8Array
  updated_at: number
}

export interface YjsSnapshotWithUpdates {
  baseSnapshot: Uint8Array | null
  baseUpdatedAt: number | null
  updates: Uint8Array[]
  deltaBytes: number
  latestUpdatedAt: number | null
  maxDeltaId: number
}

export interface SaveYjsSnapshotOptions {
  updatedAt?: number
  maxTotalBytes?: number
  maxDeltaId?: number
}

export interface AppendYjsSnapshotUpdatesOptions {
  updatedAt?: number
  maxDocBytes?: number
  maxTotalBytes?: number
  requireBase?: boolean
  minExistingDeltaCount?: number
}

export interface AppendYjsSnapshotUpdatesResult {
  appendedCount: number
  appendedBytes: number
  baseBytes: number
  hasBase: boolean
  previousDeltaCount: number
  totalDeltaBytes: number
  deltaCount: number
  totalDocBytes: number
  totalBytes: number
  baseEvicted: boolean
  lastInsertedId: number
}

export interface YjsSnapshotStats {
  snapshotBytes: number
  deltaBytes: number
  totalBytes: number
  snapshotCount: number
  deltaCount: number
}

export interface PluginConfigRow {
  plugin_id: string
  enabled: number
  settings_json: string
}

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex")
}

class SearchWorkerFallbackError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SearchWorkerFallbackError"
  }
}

class SearchWorkerFtsQueryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SearchWorkerFtsQueryError"
  }
}

type WorkerStreamMessage = SearchWorkerBatchResult | SearchWorkerDoneResult

interface WorkerStreamExtraOptions {
  responseMode?: SearchWorkerResponseMode
  maxResults?: number
  streamBatchRows?: number
  streamBatchBytes?: number
}

interface PendingWorkerStream {
  readonly id: number
  readonly kind: "scan" | "fts-search"
  readonly worker: Worker
  readonly cancelView: Int32Array
  closed: boolean
  statsRecorded: boolean
  transferredRows: number
  batchCount: number
  lastPageQueries: number
  lastFtsCandidateCount?: number
  waitingResolve: ((msg: WorkerStreamMessage) => void) | null
  waitingReject: ((err: Error) => void) | null
  queuedMessages: WorkerStreamMessage[]
  terminalError: Error | null
  cleanupAbort?: () => void
}

interface PendingPersistSaveJob {
  id: number
  readonly opSeq: number
  readonly docPath: string
  readonly contentVersion: number
  readonly debounceMs: number
  readonly requestBase: Omit<PersistWorkerSaveRequest, "id" | "cancelGen">
  readonly originalInput: PersistDocumentSaveInput
  readonly settledPromise: Promise<void>
  resolveSettled: () => void
  resolve: (res: PersistDocumentSaveResult) => void
  reject: (err: Error) => void
}

export function countLines(content: string): number {
  let lines = 1
  let idx = content.indexOf("\n")
  while (idx !== -1) {
    lines += 1
    idx = content.indexOf("\n", idx + 1)
  }
  return lines
}

function computeRevisionMetrics(input: {
  docPath: string
  message: string
  author: string
  content: string
}): {
  bytes: number
  lines: number
} {
  return {
    bytes: computeRevisionEntryBytes(input),
    lines: countLines(input.content),
  }
}

function buildTyperSummaryJson(
  id: string,
  name: string,
  jsonData: string
): string {
  const parsed = parseTyperExport(jsonData, name)
  return JSON.stringify({
    ...parsed,
    id,
    name,
  })
}

export class HavocDatabase {
  readonly db: DatabaseSync
  readonly dbPath: string
  readonly sqliteSynchronous: SqliteSynchronousMode
  readonly maxRevisionsPerDoc: number
  readonly maxTotalRevisions: number
  readonly maxRevisionTotalBytes: number
  readonly maxYjsSnapshotTotalBytes: number
  readonly maxTyperProfileTotalBytes: number
  private fts5TrigramEnabled = false
  private readonly stmtCache = new Map<string, StatementSync>()
  private readonly pendingFtsPaths = new Map<string, number>()
  private readonly pendingFtsVersions = new Map<string, number>()
  private readonly ftsChunkProgress = new Map<string, FtsDocSyncProgress>()
  private ftsDrainTimer: NodeJS.Timeout | null = null
  private ftsDrainTargetAt = 0
  private ftsVersionSeq = 0
  private ftsRebuildCount = 0
  private ftsChunkWriteCountValue = 0
  private ftsChunkDeleteCountValue = 0
  private ftsWorker: Worker | null = null
  private ftsWorkerControl: Int32Array | null = null
  private ftsWorkerUnavailable = false
  private ftsWorkerEverSucceeded = false
  private ftsWorkerIndexCountValue = 0
  private ftsWorkerDeleteCountValue = 0
  private readonly ftsWorkerDispatchedVersions = new Map<string, number>()
  private ftsWorkerFlushNextId = 1
  private readonly pendingFtsFlushes = new Map<
    number,
    { resolve: () => void; reject: (err: Error) => void }
  >()
  private ftsWorkerTerminatePromise: Promise<number> | null = null
  private pendingFtsOrphanCleanup = false
  private persistWorker: Worker | null = null
  private persistWorkerControl: Int32Array | null = null
  private persistWorkerUnavailable = false
  private persistWorkerEverSucceeded = false
  private persistWorkerSaveCountValue = 0
  private persistWorkerNextId = 1
  private persistOpSeq = 0
  private readonly pendingPersistSaves = new Map<
    number,
    PendingPersistSaveJob
  >()
  private readonly inFlightPersistByPath = new Map<
    string,
    Set<PendingPersistSaveJob>
  >()
  private readonly persistPathFenceSeq = new Map<string, number>()
  private readonly pendingPersistFlushes = new Map<
    number,
    { resolve: () => void; reject: (err: Error) => void }
  >()
  private persistWorkerTerminatePromise: Promise<number> | null = null
  private walModeEnabled = false
  private searchWorker: Worker | null = null
  private searchWorkerControl: Int32Array | null = null
  private searchWorkerUnavailable = false
  private searchWorkerEverSucceeded = false
  private searchWorkerNextId = 1
  private searchWorkerScanCountValue = 0
  private searchWorkerFtsSearchCountValue = 0
  private searchWorkerAbortedScanCountValue = 0
  private lastSearchWorkerQueryCountValue = 0
  private lastSearchWorkerFtsCandidateCountValue = 0
  private lastSearchWorkerTransferredRowsValue = 0
  private lastSearchWorkerBatchCountValue = 0
  private readonly pendingWorkerScans = new Map<number, PendingWorkerStream>()
  private workerTerminatePromise: Promise<number> | null = null
  private closing = false
  private closeAsyncPromise: Promise<void> | null = null
  private closed = false

  constructor(vaultDir: string, options: HavocDatabaseOptions = {}) {
    this.sqliteSynchronous =
      options.sqliteSynchronous === "FULL" ? "FULL" : "NORMAL"
    this.maxRevisionsPerDoc =
      options.maxRevisionsPerDoc !== undefined && options.maxRevisionsPerDoc > 0
        ? Math.floor(options.maxRevisionsPerDoc)
        : DEFAULT_MAX_REVISIONS_PER_DOC
    this.maxTotalRevisions =
      options.maxTotalRevisions !== undefined && options.maxTotalRevisions > 0
        ? Math.floor(options.maxTotalRevisions)
        : DEFAULT_MAX_TOTAL_REVISIONS
    this.maxRevisionTotalBytes =
      options.maxRevisionTotalBytes !== undefined &&
      options.maxRevisionTotalBytes > 0
        ? Math.floor(options.maxRevisionTotalBytes)
        : DEFAULT_MAX_REVISION_TOTAL_BYTES
    const snapshotQuota = options.maxYjsSnapshotTotalBytes
    this.maxYjsSnapshotTotalBytes =
      snapshotQuota !== undefined && Number.isFinite(snapshotQuota) && snapshotQuota >= 0
        ? Math.floor(snapshotQuota)
        : DEFAULT_MAX_YJS_SNAPSHOT_TOTAL_BYTES
    const typerQuota = options.maxTyperProfileTotalBytes
    this.maxTyperProfileTotalBytes =
      typerQuota !== undefined && Number.isFinite(typerQuota) && typerQuota >= 0
        ? Math.floor(typerQuota)
        : DEFAULT_MAX_TYPER_PROFILE_TOTAL_BYTES

    if (vaultDir === ":memory:") {
      this.dbPath = ":memory:"
      this.db = new DatabaseSync(":memory:", { timeout: 5000 })
    } else {
      const metaDir = path.join(vaultDir, ".havoc")
      mkdirSync(metaDir, { recursive: true })
      this.dbPath = path.join(metaDir, "havoc.db")
      this.db = new DatabaseSync(this.dbPath, { timeout: 5000 })
    }
    this.db.exec("PRAGMA busy_timeout = 5000;")
    const journalRow = this.db
      .prepare("PRAGMA journal_mode = WAL;")
      .get() as { journal_mode?: string } | undefined
    this.walModeEnabled =
      typeof journalRow?.journal_mode === "string" &&
      journalRow.journal_mode.toLowerCase() === "wal"
    this.db.exec(`PRAGMA synchronous = ${this.sqliteSynchronous};`)
    try {
      this.migrate()
    } catch (err) {
      try {
        this.db.close()
      } catch {
        // Ignore close errors after migration failure.
      }
      throw err
    }
  }

  private readSchemaVersion(): number {
    const row = this.db
      .prepare("PRAGMA user_version")
      .get() as { user_version?: number } | undefined
    return Number(row?.user_version ?? 0)
  }

  private migrate(): void {
    const initialVersion = this.readSchemaVersion()
    let needsFtsBackfill = false

    if (initialVersion < CURRENT_SCHEMA_VERSION) {
      this.db.exec("BEGIN IMMEDIATE")
      let committed = false
      try {
        const lockedVersion = this.readSchemaVersion()
        if (lockedVersion < CURRENT_SCHEMA_VERSION) {
          if (lockedVersion < 1) {
            needsFtsBackfill = this.applySchemaMigrationsLocked()
          }
          if (lockedVersion < 2) {
            // Keep the startup MAX query off pages containing document bodies.
            this.db.exec(`
              CREATE INDEX IF NOT EXISTS idx_search_content_version
              ON document_search_content(content_version)
            `)
          }
          this.db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`)
        }
        this.db.exec("COMMIT")
        committed = true
      } catch (err) {
        if (!committed) {
          try {
            this.db.exec("ROLLBACK")
          } catch {
            // Transaction may already be rolled back by SQLite.
          }
        }
        throw err
      }
    }

    this.initializeRuntimeState(
      needsFtsBackfill,
      initialVersion >= 1 && initialVersion <= CURRENT_SCHEMA_VERSION
    )
  }

  private applySchemaMigrationsLocked(): boolean {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        path TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        kind TEXT NOT NULL,
        frontmatter_json TEXT,
        updated_at INTEGER NOT NULL,
        last_author TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_documents_path_kind
        ON documents (path, kind);

      CREATE TABLE IF NOT EXISTS document_search_content (
        path TEXT PRIMARY KEY,
        mtime_ms INTEGER NOT NULL,
        content TEXT NOT NULL,
        content_bytes INTEGER NOT NULL DEFAULT 0,
        content_version INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_search_content_path_mtime
        ON document_search_content (path, mtime_ms);

      CREATE TABLE IF NOT EXISTS document_search_fts_chunks (
        fts_rowid INTEGER PRIMARY KEY,
        doc_rowid INTEGER NOT NULL,
        chunk_index INTEGER NOT NULL,
        chunk_hash TEXT NOT NULL,
        UNIQUE(doc_rowid, chunk_index)
      );

      CREATE INDEX IF NOT EXISTS idx_fts_chunks_doc_rowid
        ON document_search_fts_chunks (doc_rowid, chunk_index);

      CREATE TABLE IF NOT EXISTS document_search_fts_orphans (
        fts_rowid INTEGER PRIMARY KEY
      );

      CREATE TABLE IF NOT EXISTS revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        doc_path TEXT NOT NULL,
        message TEXT NOT NULL,
        author TEXT NOT NULL,
        content TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        bytes INTEGER NOT NULL DEFAULT 0,
        lines INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_revisions_doc_path
        ON revisions (doc_path, id DESC);

      CREATE TABLE IF NOT EXISTS yjs_snapshots (
        doc_path TEXT PRIMARY KEY,
        state BLOB NOT NULL,
        updated_at INTEGER NOT NULL,
        bytes INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS yjs_snapshot_updates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        doc_path TEXT NOT NULL,
        update_blob BLOB NOT NULL,
        bytes INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_yjs_snapshot_updates_doc_path_id
        ON yjs_snapshot_updates (doc_path, id ASC);

      CREATE INDEX IF NOT EXISTS idx_yjs_snapshot_updates_doc_stats
        ON yjs_snapshot_updates (doc_path, created_at, bytes);

      CREATE TABLE IF NOT EXISTS typer_profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        json_data TEXT NOT NULL,
        summary_json TEXT,
        active INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS plugin_configs (
        plugin_id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 1,
        settings_json TEXT NOT NULL DEFAULT '{}'
      );
    `)

    const searchContentColumns = new Set(
      (
        this.db
          .prepare(`PRAGMA table_info(document_search_content)`)
          .all() as Array<{ name: string }>
      ).map((col) => col.name)
    )
    if (!searchContentColumns.has("content_bytes")) {
      this.db.exec(
        `ALTER TABLE document_search_content ADD COLUMN content_bytes INTEGER NOT NULL DEFAULT 0;`
      )
      this.db.exec(
        `UPDATE document_search_content SET content_bytes = OCTET_LENGTH(content) WHERE content_bytes = 0 AND content != '';`
      )
    }
    if (!searchContentColumns.has("content_version")) {
      this.db.exec(
        `ALTER TABLE document_search_content ADD COLUMN content_version INTEGER NOT NULL DEFAULT 0;`
      )
    }

    let needsFtsBackfill = false
    this.db.exec("SAVEPOINT fts5_migration")
    try {
      const existingFtsCols = new Set(
        (
          this.db
            .prepare(`PRAGMA table_info(document_search_fts)`)
            .all() as Array<{ name: string }>
        ).map((col) => col.name)
      )
      const hasChunkedSchema =
        existingFtsCols.size > 0 &&
        existingFtsCols.has("doc_rowid") &&
        existingFtsCols.has("chunk_index") &&
        existingFtsCols.has("chunk_hash") &&
        existingFtsCols.has("content") &&
        !existingFtsCols.has("path")
      if (existingFtsCols.size > 0 && !hasChunkedSchema) {
        this.db.exec(`
          DROP TABLE IF EXISTS document_search_fts;
          DELETE FROM document_search_fts_chunks;
          DELETE FROM document_search_fts_orphans;
        `)
        needsFtsBackfill = true
      } else if (existingFtsCols.size === 0) {
        needsFtsBackfill = true
      }
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS document_search_fts
        USING fts5(doc_rowid UNINDEXED, chunk_index UNINDEXED, chunk_hash UNINDEXED, content, tokenize='trigram');
      `)
      this.db.exec("RELEASE SAVEPOINT fts5_migration")
    } catch {
      needsFtsBackfill = false
      try {
        this.db.exec("ROLLBACK TO SAVEPOINT fts5_migration")
        this.db.exec("RELEASE SAVEPOINT fts5_migration")
      } catch {
        // Savepoint may already be released or rolled back.
      }
    }

    const revisionColumns = new Set(
      (
        this.db.prepare(`PRAGMA table_info(revisions)`).all() as Array<{
          name: string
        }>
      ).map((col) => col.name)
    )
    if (!revisionColumns.has("bytes")) {
      this.db.exec(`ALTER TABLE revisions ADD COLUMN bytes INTEGER NOT NULL DEFAULT 0;`)
    }
    if (!revisionColumns.has("lines")) {
      this.db.exec(`ALTER TABLE revisions ADD COLUMN lines INTEGER;`)
    }

    const typerColumns = new Set(
      (
        this.db.prepare(`PRAGMA table_info(typer_profiles)`).all() as Array<{
          name: string
        }>
      ).map((col) => col.name)
    )
    if (!typerColumns.has("summary_json")) {
      this.db.exec(`ALTER TABLE typer_profiles ADD COLUMN summary_json TEXT;`)
    }

    const snapshotColumns = this.db.prepare(`PRAGMA table_info(yjs_snapshots)`).all()
    if (!snapshotColumns.some((col) => col.name === "bytes")) {
      this.db.exec(`ALTER TABLE yjs_snapshots ADD COLUMN bytes INTEGER NOT NULL DEFAULT 0;`)
    }

    this.db.exec(`
      UPDATE revisions
        SET bytes = OCTET_LENGTH(content) + OCTET_LENGTH(message) + OCTET_LENGTH(author) + OCTET_LENGTH(doc_path)
        WHERE bytes IS NULL
           OR bytes < OCTET_LENGTH(content) + OCTET_LENGTH(message) + OCTET_LENGTH(author) + OCTET_LENGTH(doc_path);
      UPDATE yjs_snapshots SET bytes = LENGTH(state)
        WHERE bytes IS NULL OR (bytes = 0 AND LENGTH(state) > 0);
      CREATE INDEX IF NOT EXISTS idx_revisions_fifo_bytes
        ON revisions (created_at ASC, id ASC, bytes);
      DROP INDEX IF EXISTS idx_revisions_fifo;
      CREATE INDEX IF NOT EXISTS idx_yjs_snapshots_fifo_bytes
        ON yjs_snapshots (updated_at ASC, doc_path ASC, bytes);
      CREATE INDEX IF NOT EXISTS idx_revisions_doc_summary
        ON revisions (doc_path, created_at DESC, id, author, message, bytes, lines);
      CREATE INDEX IF NOT EXISTS idx_revisions_doc_latest_meta
        ON revisions (doc_path, id DESC, content_hash, message, author, created_at, bytes, lines);
    `)

    const pendingBackfill = this.db
      .prepare(`SELECT id, content FROM revisions WHERE lines IS NULL`)
      .all() as Array<{ id: number; content: string }>
    if (pendingBackfill.length > 0) {
      const updateStmt = this.db.prepare(`UPDATE revisions SET lines = ? WHERE id = ?`)
      for (const row of pendingBackfill) {
        updateStmt.run(countLines(row.content), row.id)
      }
    }

    return needsFtsBackfill
  }

  private initializeRuntimeState(
    needsFtsBackfill: boolean,
    allowLazyCreateFts: boolean
  ): void {
    const maxVerRow = this.db
      .prepare(
        `SELECT COALESCE(MAX(content_version), 0) AS max_ver FROM document_search_content`
      )
      .get() as { max_ver: number | null } | undefined
    this.ftsVersionSeq = Number(maxVerRow?.max_ver ?? 0)

    const hasFtsTable = Boolean(
      this.db
        .prepare(
          `SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'document_search_fts' LIMIT 1`
        )
        .get()
    )
    if (hasFtsTable) {
      try {
        this.db.prepare(`SELECT 1 FROM document_search_fts LIMIT 1`).get()
        this.fts5TrigramEnabled = true
      } catch {
        this.fts5TrigramEnabled = false
      }
    } else if (allowLazyCreateFts) {
      try {
        this.db.exec(`
          CREATE VIRTUAL TABLE IF NOT EXISTS document_search_fts
          USING fts5(doc_rowid UNINDEXED, chunk_index UNINDEXED, chunk_hash UNINDEXED, content, tokenize='trigram');
        `)
        this.fts5TrigramEnabled = true
        needsFtsBackfill = true
      } catch {
        this.fts5TrigramEnabled = false
      }
    } else {
      this.fts5TrigramEnabled = false
    }

    if (this.fts5TrigramEnabled && needsFtsBackfill) {
      const existingPaths = this.db
        .prepare(`SELECT path, content_version FROM document_search_content`)
        .all() as Array<{ path: string; content_version: number }>
      if (existingPaths.length > 0) {
        const now = Date.now()
        for (const row of existingPaths) {
          this.pendingFtsPaths.set(row.path, now)
          this.pendingFtsVersions.set(row.path, Number(row.content_version))
        }
        this.scheduleFtsDrain(now)
      }
    }

    if (this.fts5TrigramEnabled) {
      const hasOrphans = this.db
        .prepare(`SELECT 1 AS found FROM document_search_fts_orphans LIMIT 1`)
        .get() as { found: number } | undefined
      if (hasOrphans) {
        this.pendingFtsOrphanCleanup = true
        this.scheduleFtsDrain(Date.now())
      }
    }
  }

  private stmt(sql: string): StatementSync {
    let cached = this.stmtCache.get(sql)
    if (!cached) {
      cached = this.db.prepare(sql)
      this.stmtCache.set(sql, cached)
    }
    return cached
  }

  get hasFts5Trigram(): boolean {
    return this.fts5TrigramEnabled
  }

  get pendingFtsCount(): number {
    return this.pendingFtsPaths.size
  }

  get ftsIndexRebuildCount(): number {
    return this.ftsRebuildCount
  }

  get ftsChunkWriteCount(): number {
    return this.ftsChunkWriteCountValue
  }

  get ftsChunkDeleteCount(): number {
    return this.ftsChunkDeleteCountValue
  }

  get hasActiveFtsWorker(): boolean {
    return this.ftsWorker !== null
  }

  get ftsWorkerIndexCount(): number {
    return this.ftsWorkerIndexCountValue
  }

  get ftsWorkerDeleteCount(): number {
    return this.ftsWorkerDeleteCountValue
  }

  get hasActivePersistWorker(): boolean {
    return this.persistWorker !== null
  }

  get persistWorkerSaveCount(): number {
    return this.persistWorkerSaveCountValue
  }

  get pendingPersistSaveCount(): number {
    return this.pendingPersistSaves.size
  }

  get pendingFtsOrphanCount(): number {
    if (this.closed || !this.fts5TrigramEnabled) return 0
    const row = this.stmt(
      `SELECT COUNT(*) AS total FROM document_search_fts_orphans`
    ).get() as { total: number } | undefined
    return Number(row?.total ?? 0)
  }

  get hasActiveSearchWorker(): boolean {
    return this.searchWorker !== null
  }

  get searchWorkerScanCount(): number {
    return this.searchWorkerScanCountValue
  }

  get isWalModeEnabled(): boolean {
    return this.walModeEnabled
  }

  get searchWorkerFtsSearchCount(): number {
    return this.searchWorkerFtsSearchCountValue
  }

  get searchWorkerAbortedScanCount(): number {
    return this.searchWorkerAbortedScanCountValue
  }

  get lastSearchWorkerQueryCount(): number {
    return this.lastSearchWorkerQueryCountValue
  }

  get lastSearchWorkerFtsCandidateCount(): number {
    return this.lastSearchWorkerFtsCandidateCountValue
  }

  get pendingWorkerScanCount(): number {
    return this.pendingWorkerScans.size
  }

  get lastSearchWorkerTransferredRows(): number {
    return this.lastSearchWorkerTransferredRowsValue
  }

  get lastSearchWorkerBatchCount(): number {
    return this.lastSearchWorkerBatchCountValue
  }

  private canUseSearchWorker(): boolean {
    return (
      !this.closed &&
      !this.searchWorkerUnavailable &&
      this.walModeEnabled &&
      this.dbPath.length > 0 &&
      this.dbPath !== ":memory:" &&
      !this.dbPath.startsWith("file::memory:")
    )
  }

  private registerPendingStream(stream: PendingWorkerStream): void {
    this.pendingWorkerScans.set(stream.id, stream)
    if (this.pendingWorkerScans.size === 1 && this.searchWorker === stream.worker) {
      stream.worker.ref()
    }
  }

  private removePendingStream(stream: PendingWorkerStream): void {
    const removed = this.pendingWorkerScans.delete(stream.id)
    stream.cleanupAbort?.()
    stream.cleanupAbort = undefined
    if (
      removed &&
      this.pendingWorkerScans.size === 0 &&
      this.searchWorker === stream.worker
    ) {
      stream.worker.unref()
    }
  }

  private recordStreamStats(
    stream: PendingWorkerStream,
    aborted: boolean
  ): void {
    if (stream.statsRecorded) return
    stream.statsRecorded = true
    this.searchWorkerScanCountValue++
    if (stream.kind === "fts-search") {
      this.searchWorkerFtsSearchCountValue++
    }
    if (aborted) {
      this.searchWorkerAbortedScanCountValue++
    }
    this.lastSearchWorkerQueryCountValue = stream.lastPageQueries
    if (stream.lastFtsCandidateCount !== undefined) {
      this.lastSearchWorkerFtsCandidateCountValue = stream.lastFtsCandidateCount
    }
    this.lastSearchWorkerTransferredRowsValue = stream.transferredRows
    this.lastSearchWorkerBatchCountValue = stream.batchCount
  }

  private cancelWorkerStream(
    stream: PendingWorkerStream,
    aborted: boolean
  ): void {
    if (stream.closed) return
    stream.closed = true
    Atomics.store(stream.cancelView, 0, 1)
    this.removePendingStream(stream)
    this.recordStreamStats(stream, aborted)

    if (this.searchWorker === stream.worker && !this.closed) {
      try {
        const cancelMsg: SearchWorkerCancelRequest = {
          type: "cancel",
          id: stream.id,
        }
        stream.worker.postMessage(cancelMsg)
      } catch {
        // Worker may already be exiting.
      }
    }

    const resolve = stream.waitingResolve
    stream.waitingResolve = null
    stream.waitingReject = null
    if (resolve) {
      resolve({
        type: "done",
        id: stream.id,
        rows: [],
        scannedBytes: 0,
        budgetExhausted: false,
        aborted: true,
        scannedRows: 0,
        pageQueries: stream.lastPageQueries,
        ftsCandidateCount: stream.lastFtsCandidateCount,
      })
    }
  }

  private nextWorkerStreamMessage(
    stream: PendingWorkerStream
  ): Promise<WorkerStreamMessage> {
    if (stream.queuedMessages.length > 0) {
      return Promise.resolve(stream.queuedMessages.shift()!)
    }
    if (stream.terminalError) {
      return Promise.reject(stream.terminalError)
    }
    if (stream.closed) {
      return Promise.resolve({
        type: "done",
        id: stream.id,
        rows: [],
        scannedBytes: 0,
        budgetExhausted: false,
        aborted: true,
        scannedRows: 0,
        pageQueries: stream.lastPageQueries,
        ftsCandidateCount: stream.lastFtsCandidateCount,
      })
    }
    return new Promise<WorkerStreamMessage>((resolve, reject) => {
      stream.waitingResolve = resolve
      stream.waitingReject = reject
    })
  }

  private requestNextWorkerBatch(stream: PendingWorkerStream): void {
    if (stream.closed) return
    if (this.searchWorker !== stream.worker) {
      stream.closed = true
      this.removePendingStream(stream)
      throw new SearchWorkerFallbackError("Search worker is no longer active")
    }
    try {
      const nextMsg: SearchWorkerNextRequest = {
        type: "next",
        id: stream.id,
      }
      stream.worker.postMessage(nextMsg)
    } catch (err) {
      stream.closed = true
      this.removePendingStream(stream)
      throw new SearchWorkerFallbackError(
        err instanceof Error ? err.message : String(err)
      )
    }
  }

  private ensureSearchWorker(): Worker | null {
    if (!this.canUseSearchWorker()) return null
    if (this.searchWorker) return this.searchWorker

    const currentPath = fileURLToPath(import.meta.url)
    const currentExt = path.extname(currentPath)
    const isTsRuntime = currentExt === ".ts" || currentExt === ".mts"
    const workerUrl = new URL(
      isTsRuntime ? "./searchWorker.ts" : "./searchWorker.js",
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

    const controlBuffer = new SharedArrayBuffer(CONTROL_BUFFER_BYTES)
    const controlView = new Int32Array(controlBuffer)
    const workerData: SearchWorkerInitData = {
      dbPath: this.dbPath,
      controlBuffer,
    }

    let worker: Worker
    try {
      worker = new Worker(workerUrl, {
        workerData,
        execArgv,
      })
    } catch {
      this.searchWorkerUnavailable = true
      return null
    }

    worker.unref()
    this.searchWorker = worker
    this.searchWorkerControl = controlView

    worker.on("message", (msg: SearchWorkerResponse) => {
      if (this.searchWorker !== worker) return
      const stream = this.pendingWorkerScans.get(msg.id)
      if (!stream || stream.closed) {
        return
      }

      if (msg.type === "batch") {
        this.searchWorkerEverSucceeded = true
        stream.batchCount++
        stream.transferredRows += msg.matches
          ? msg.matches.length
          : msg.rows.length
        stream.lastPageQueries = msg.pageQueries
        if (msg.ftsCandidateCount !== undefined) {
          stream.lastFtsCandidateCount = msg.ftsCandidateCount
        }
        const resolve = stream.waitingResolve
        if (resolve) {
          stream.waitingResolve = null
          stream.waitingReject = null
          resolve(msg)
        } else {
          stream.queuedMessages.push(msg)
        }
        return
      }

      if (msg.type === "done") {
        this.searchWorkerEverSucceeded = true
        stream.closed = true
        const itemCount = msg.matches ? msg.matches.length : msg.rows.length
        if (itemCount > 0 || stream.batchCount === 0) {
          stream.batchCount++
        }
        stream.transferredRows += itemCount
        stream.lastPageQueries = msg.pageQueries
        if (msg.ftsCandidateCount !== undefined) {
          stream.lastFtsCandidateCount = msg.ftsCandidateCount
        }
        this.removePendingStream(stream)
        this.recordStreamStats(stream, msg.aborted)
        const resolve = stream.waitingResolve
        if (resolve) {
          stream.waitingResolve = null
          stream.waitingReject = null
          resolve(msg)
        } else {
          stream.queuedMessages.push(msg)
        }
        return
      }

      stream.closed = true
      this.removePendingStream(stream)
      const err =
        msg.code === "FTS_ERROR"
          ? new SearchWorkerFtsQueryError(msg.message)
          : new SearchWorkerFallbackError(msg.message)
      const reject = stream.waitingReject
      if (reject) {
        stream.waitingResolve = null
        stream.waitingReject = null
        reject(err)
      } else {
        stream.terminalError = err
      }
    })

    const handleWorkerFailure = (reason: string): void => {
      if (this.searchWorker !== worker) return
      this.searchWorker = null
      this.searchWorkerControl = null
      if (!this.closed && !this.searchWorkerEverSucceeded) {
        this.searchWorkerUnavailable = true
      }
      for (const stream of Array.from(this.pendingWorkerScans.values())) {
        stream.closed = true
        this.removePendingStream(stream)
        const resolve = stream.waitingResolve
        const reject = stream.waitingReject
        stream.waitingResolve = null
        stream.waitingReject = null
        if (this.closed) {
          const doneMsg: SearchWorkerDoneResult = {
            type: "done",
            id: stream.id,
            rows: [],
            scannedBytes: 0,
            budgetExhausted: false,
            aborted: true,
            scannedRows: 0,
            pageQueries: stream.lastPageQueries,
            ftsCandidateCount: stream.lastFtsCandidateCount,
          }
          if (resolve) {
            resolve(doneMsg)
          } else {
            stream.queuedMessages.push(doneMsg)
          }
        } else {
          const err = new SearchWorkerFallbackError(reason)
          if (reject) {
            reject(err)
          } else {
            stream.terminalError = err
          }
        }
      }
    }

    worker.on("error", (err) => {
      handleWorkerFailure(err instanceof Error ? err.message : String(err))
    })

    worker.on("exit", (code) => {
      if (this.searchWorker === worker) {
        handleWorkerFailure(`Search worker exited with code ${code}`)
      }
    })

    return worker
  }

  private shutdownSearchWorker(): void {
    const worker = this.searchWorker
    const control = this.searchWorkerControl
    this.searchWorker = null
    this.searchWorkerControl = null

    for (const stream of Array.from(this.pendingWorkerScans.values())) {
      stream.closed = true
      Atomics.store(stream.cancelView, 0, 1)
      this.removePendingStream(stream)
      const resolve = stream.waitingResolve
      stream.waitingResolve = null
      stream.waitingReject = null
      const doneMsg: SearchWorkerDoneResult = {
        type: "done",
        id: stream.id,
        rows: [],
        scannedBytes: 0,
        budgetExhausted: false,
        aborted: true,
        scannedRows: 0,
        pageQueries: stream.lastPageQueries,
        ftsCandidateCount: stream.lastFtsCandidateCount,
      }
      if (resolve) {
        resolve(doneMsg)
      } else {
        stream.queuedMessages.push(doneMsg)
      }
    }

    if (control) {
      Atomics.store(control, CONTROL_SHUTDOWN_IDX, 1)
    }

    if (!worker) return

    try {
      const closeMsg: SearchWorkerRequest = { type: "close" }
      worker.postMessage(closeMsg)
    } catch {
      // Worker may already be exiting.
    }

    if (control && Atomics.load(control, CONTROL_DB_OPEN_IDX) !== 0) {
      try {
        Atomics.wait(control, CONTROL_DB_OPEN_IDX, 1, 500)
      } catch {
        // Non-fatal: proceed to terminate worker.
      }
    }

    worker.unref()
    this.workerTerminatePromise = worker.terminate().catch(() => 0)
  }

  private openWorkerSearchStream(
    buildReq: (
      id: number,
      cancelBuffer: SharedArrayBuffer
    ) => SearchWorkerScanRequest | SearchWorkerFtsRequest,
    signal?: AbortSignal
  ): PendingWorkerStream | null {
    const worker = this.ensureSearchWorker()
    if (!worker) return null

    const id = this.searchWorkerNextId++
    const cancelBuffer = new SharedArrayBuffer(4)
    const cancelView = new Int32Array(cancelBuffer)
    const req = buildReq(id, cancelBuffer)

    const stream: PendingWorkerStream = {
      id,
      kind: req.type,
      worker,
      cancelView,
      closed: false,
      statsRecorded: false,
      transferredRows: 0,
      batchCount: 0,
      lastPageQueries: 0,
      waitingResolve: null,
      waitingReject: null,
      queuedMessages: [],
      terminalError: null,
    }

    if (this.closed || signal?.aborted) {
      stream.closed = true
      Atomics.store(cancelView, 0, 1)
      return stream
    }

    if (signal) {
      const onAbort = (): void => {
        this.cancelWorkerStream(stream, true)
      }
      signal.addEventListener("abort", onAbort, { once: true })
      stream.cleanupAbort = () => {
        signal.removeEventListener("abort", onAbort)
      }
    }

    this.registerPendingStream(stream)

    try {
      worker.postMessage(req)
    } catch (err) {
      stream.closed = true
      this.removePendingStream(stream)
      stream.terminalError = new SearchWorkerFallbackError(
        err instanceof Error ? err.message : String(err)
      )
    }

    return stream
  }

  private openWorkerFallbackScanStream(
    trimmed: string,
    caseSensitive: boolean,
    sqlFilterMode: SqlFilterMode,
    limit: number,
    maxScanBytes: number,
    pageSize: number,
    signal?: AbortSignal,
    extra?: WorkerStreamExtraOptions
  ): PendingWorkerStream | null {
    return this.openWorkerSearchStream(
      (id, cancelBuffer): SearchWorkerScanRequest => ({
        type: "scan",
        id,
        trimmed,
        caseSensitive,
        sqlFilterMode,
        limit,
        maxScanBytes,
        pageSize,
        ...(extra?.streamBatchRows !== undefined
          ? { streamBatchRows: extra.streamBatchRows }
          : {}),
        ...(extra?.streamBatchBytes !== undefined
          ? { streamBatchBytes: extra.streamBatchBytes }
          : {}),
        ...(extra?.responseMode !== undefined
          ? { responseMode: extra.responseMode }
          : {}),
        ...(extra?.maxResults !== undefined
          ? { maxResults: extra.maxResults }
          : {}),
        cancelBuffer,
      }),
      signal
    )
  }

  private openWorkerFtsSearchStream(
    ftsQuery: string,
    trimmed: string,
    dirtyPaths: string[],
    caseSensitive: boolean,
    sqlFilterMode: SqlFilterMode,
    limit: number,
    maxScanBytes: number,
    batchSize: number,
    signal?: AbortSignal,
    extra?: WorkerStreamExtraOptions
  ): PendingWorkerStream | null {
    return this.openWorkerSearchStream(
      (id, cancelBuffer): SearchWorkerFtsRequest => ({
        type: "fts-search",
        id,
        ftsQuery,
        trimmed,
        dirtyPaths,
        caseSensitive,
        sqlFilterMode,
        limit,
        maxScanBytes,
        batchSize,
        ...(extra?.streamBatchRows !== undefined
          ? { streamBatchRows: extra.streamBatchRows }
          : {}),
        ...(extra?.streamBatchBytes !== undefined
          ? { streamBatchBytes: extra.streamBatchBytes }
          : {}),
        ...(extra?.responseMode !== undefined
          ? { responseMode: extra.responseMode }
          : {}),
        ...(extra?.maxResults !== undefined
          ? { maxResults: extra.maxResults }
          : {}),
        cancelBuffer,
      }),
      signal
    )
  }

  private async consumeWorkerSearchStream<T>(
    stream: PendingWorkerStream,
    signal: AbortSignal | undefined,
    extractItems: (msg: WorkerStreamMessage) => readonly T[],
    visitor: (row: T) => boolean | void
  ): Promise<{
    scannedBytes: number
    budgetExhausted: boolean
    aborted: boolean
  }> {
    let scannedBytes = 0
    let budgetExhausted = false

    try {
      for (;;) {
        const msg = await this.nextWorkerStreamMessage(stream)
        if (msg.type === "done" && msg.aborted) {
          return {
            scannedBytes: msg.scannedBytes > 0 ? msg.scannedBytes : scannedBytes,
            budgetExhausted: msg.budgetExhausted || budgetExhausted,
            aborted: true,
          }
        }

        scannedBytes = msg.scannedBytes
        if (msg.type === "done") {
          budgetExhausted = msg.budgetExhausted
        }

        if (this.closed || signal?.aborted) {
          this.cancelWorkerStream(stream, true)
          return {
            scannedBytes,
            budgetExhausted,
            aborted: true,
          }
        }

        let stoppedByVisitor = false
        for (const row of extractItems(msg)) {
          if (this.closed || signal?.aborted) {
            this.cancelWorkerStream(stream, true)
            return {
              scannedBytes,
              budgetExhausted,
              aborted: true,
            }
          }
          if (visitor(row) === false) {
            stoppedByVisitor = true
            break
          }
          if (this.closed || signal?.aborted) {
            this.cancelWorkerStream(stream, true)
            return {
              scannedBytes,
              budgetExhausted,
              aborted: true,
            }
          }
        }

        if (stoppedByVisitor) {
          if (msg.type !== "done") {
            this.cancelWorkerStream(stream, false)
          }
          return {
            scannedBytes,
            budgetExhausted,
            aborted: Boolean(signal?.aborted),
          }
        }

        if (msg.type === "done") {
          return {
            scannedBytes,
            budgetExhausted,
            aborted: Boolean(signal?.aborted),
          }
        }

        await new Promise<void>((resolve) => setImmediate(resolve))

        if (stream.terminalError) {
          throw stream.terminalError
        }
        if (this.closed || signal?.aborted) {
          this.cancelWorkerStream(stream, true)
          return {
            scannedBytes,
            budgetExhausted,
            aborted: true,
          }
        }
        if (stream.closed) {
          return {
            scannedBytes,
            budgetExhausted,
            aborted: true,
          }
        }

        this.requestNextWorkerBatch(stream)
      }
    } catch (err) {
      if (!stream.closed) {
        this.cancelWorkerStream(stream, Boolean(signal?.aborted) || this.closed)
      }
      throw err
    }
  }

  countFtsChunks(docPath?: string): number {
    if (!this.fts5TrigramEnabled) return 0
    if (docPath !== undefined) {
      const row = this.stmt(
        `SELECT COUNT(*) AS total
         FROM document_search_fts_chunks fc
         JOIN document_search_content c ON c.rowid = fc.doc_rowid
         WHERE c.path = ?`
      ).get(docPath) as { total: number } | undefined
      return Number(row?.total ?? 0)
    }
    const row = this.stmt(
      `SELECT COUNT(*) AS total FROM document_search_fts_chunks`
    ).get() as { total: number } | undefined
    return Number(row?.total ?? 0)
  }

  private canUseFtsWorker(): boolean {
    return (
      !this.closed &&
      !this.closing &&
      !this.ftsWorkerUnavailable &&
      this.fts5TrigramEnabled &&
      this.walModeEnabled &&
      this.dbPath.length > 0 &&
      this.dbPath !== ":memory:" &&
      !this.dbPath.startsWith("file::memory:")
    )
  }

  private ensureFtsWorker(): Worker | null {
    if (!this.canUseFtsWorker()) return null
    if (this.ftsWorker) return this.ftsWorker

    const currentPath = fileURLToPath(import.meta.url)
    const currentExt = path.extname(currentPath)
    const isTsRuntime = currentExt === ".ts" || currentExt === ".mts"
    const workerUrl = new URL(
      isTsRuntime ? "./ftsWorker.ts" : "./ftsWorker.js",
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

    const controlBuffer = new SharedArrayBuffer(FTS_CONTROL_BUFFER_BYTES)
    const controlView = new Int32Array(controlBuffer)
    const workerData: FtsWorkerInitData = {
      dbPath: this.dbPath,
      controlBuffer,
      sqliteSynchronous: this.sqliteSynchronous,
    }

    let worker: Worker
    try {
      worker = new Worker(workerUrl, {
        workerData,
        execArgv,
      })
    } catch {
      this.ftsWorkerUnavailable = true
      return null
    }

    worker.unref()
    this.ftsWorker = worker
    this.ftsWorkerControl = controlView

    worker.on("message", (msg: FtsWorkerResponse) => {
      if (this.ftsWorker !== worker) return
      if (msg.type === "indexed") {
        this.ftsWorkerEverSucceeded = true
        this.ftsChunkWriteCountValue += msg.chunkWrites
        this.ftsRebuildCount += msg.chunkWrites
        this.ftsChunkDeleteCountValue += msg.chunkDeletes
        if (
          this.ftsWorkerDispatchedVersions.get(msg.path) === msg.contentVersion
        ) {
          this.ftsWorkerDispatchedVersions.delete(msg.path)
        }
        if (msg.status === "done") {
          this.ftsWorkerIndexCountValue++
          if (this.pendingFtsVersions.get(msg.path) === msg.contentVersion) {
            this.pendingFtsPaths.delete(msg.path)
            this.pendingFtsVersions.delete(msg.path)
            this.ftsChunkProgress.delete(msg.path)
          }
        } else if (msg.status === "missing") {
          if (this.pendingFtsVersions.get(msg.path) === msg.contentVersion) {
            this.pendingFtsPaths.delete(msg.path)
            this.pendingFtsVersions.delete(msg.path)
            this.ftsChunkProgress.delete(msg.path)
          }
        } else if (
          !this.closed &&
          !this.closing &&
          this.pendingFtsPaths.has(msg.path)
        ) {
          this.scheduleFtsDrain(Date.now())
        }
        return
      }

      if (msg.type === "orphans-deleted") {
        this.ftsWorkerEverSucceeded = true
        this.ftsChunkDeleteCountValue += msg.deletedCount
        this.ftsWorkerDeleteCountValue += msg.deletedCount
        if (!msg.remaining && !this.closed) {
          const remainingRow = this.stmt(
            `SELECT 1 FROM document_search_fts_orphans LIMIT 1`
          ).get()
          if (!remainingRow) {
            this.pendingFtsOrphanCleanup = false
          }
        }
        return
      }

      if (msg.type === "flushed") {
        this.ftsWorkerEverSucceeded = true
        const pending = this.pendingFtsFlushes.get(msg.id)
        if (pending) {
          this.pendingFtsFlushes.delete(msg.id)
          if (this.pendingFtsFlushes.size === 0 && this.ftsWorker === worker) {
            worker.unref()
          }
          pending.resolve()
        }
        return
      }

      if (msg.type === "error") {
        if (
          msg.path !== undefined &&
          this.ftsWorkerDispatchedVersions.get(msg.path) === msg.contentVersion
        ) {
          this.ftsWorkerDispatchedVersions.delete(msg.path)
        }
        console.error(`[db] FTS5 background worker error: ${msg.message}`)
      }
    })

    const handleWorkerFailure = (reason: string): void => {
      if (this.ftsWorker !== worker) return
      this.ftsWorker = null
      this.ftsWorkerControl = null
      this.ftsWorkerDispatchedVersions.clear()
      if (!this.closed && !this.closing && !this.ftsWorkerEverSucceeded) {
        this.ftsWorkerUnavailable = true
      }
      for (const [id, pending] of Array.from(this.pendingFtsFlushes)) {
        this.pendingFtsFlushes.delete(id)
        if (this.closed || this.closing) {
          pending.resolve()
        } else {
          pending.reject(new Error(reason))
        }
      }
      if (
        !this.closed &&
        !this.closing &&
        (this.pendingFtsPaths.size > 0 || this.pendingFtsOrphanCleanup)
      ) {
        this.scheduleFtsDrain(Date.now())
      }
    }

    worker.on("error", (err) => {
      handleWorkerFailure(err instanceof Error ? err.message : String(err))
    })

    worker.on("exit", (code) => {
      if (this.ftsWorker === worker) {
        handleWorkerFailure(`FTS worker exited with code ${code}`)
      }
    })

    return worker
  }

  private pauseAndCancelFtsWorkerSync(): void {
    const control = this.ftsWorkerControl
    if (control) {
      Atomics.add(control, FTS_CONTROL_CANCEL_GEN_IDX, 1)
      if (Atomics.load(control, FTS_CONTROL_BUSY_IDX) !== 0) {
        try {
          Atomics.wait(control, FTS_CONTROL_BUSY_IDX, 1, 1000)
        } catch {
          // Non-fatal: SQLite busy_timeout still protects the transaction.
        }
      }
    }
    this.ftsWorkerDispatchedVersions.clear()
  }

  private shutdownFtsWorker(): void {
    const worker = this.ftsWorker
    const control = this.ftsWorkerControl
    this.ftsWorker = null
    this.ftsWorkerControl = null
    this.ftsWorkerDispatchedVersions.clear()

    for (const [id, pending] of Array.from(this.pendingFtsFlushes)) {
      this.pendingFtsFlushes.delete(id)
      pending.resolve()
    }

    if (control) {
      Atomics.store(control, FTS_CONTROL_SHUTDOWN_IDX, 1)
      Atomics.add(control, FTS_CONTROL_CANCEL_GEN_IDX, 1)
    }

    if (!worker) return

    try {
      const closeMsg: FtsWorkerRequest = { type: "close" }
      worker.postMessage(closeMsg)
    } catch {
      // Worker may already be exiting.
    }

    if (control && Atomics.load(control, FTS_CONTROL_DB_OPEN_IDX) !== 0) {
      try {
        Atomics.wait(control, FTS_CONTROL_DB_OPEN_IDX, 1, 1500)
      } catch {
        // Non-fatal: proceed to terminate worker.
      }
    }

    worker.unref()
    this.ftsWorkerTerminatePromise = worker.terminate().catch(() => 0)
  }

  private canUsePersistWorker(): boolean {
    return (
      !this.closed &&
      !this.closing &&
      !this.persistWorkerUnavailable &&
      this.walModeEnabled &&
      this.dbPath.length > 0 &&
      this.dbPath !== ":memory:" &&
      !this.dbPath.startsWith("file::memory:")
    )
  }

  private updatePersistWorkerRef(): void {
    const worker = this.persistWorker
    if (!worker) return
    if (
      this.pendingPersistSaves.size > 0 ||
      this.pendingPersistFlushes.size > 0
    ) {
      worker.ref()
    } else {
      worker.unref()
    }
  }

  private removePendingPersistJob(job: PendingPersistSaveJob): void {
    this.pendingPersistSaves.delete(job.id)
    const byPath = this.inFlightPersistByPath.get(job.docPath)
    if (byPath) {
      byPath.delete(job)
      if (byPath.size === 0) {
        this.inFlightPersistByPath.delete(job.docPath)
        this.persistPathFenceSeq.delete(job.docPath)
      }
    }
    this.updatePersistWorkerRef()
  }

  private reconstructPersistWorkerError(
    payload: PersistWorkerErrorPayload
  ): Error {
    if (payload.kind === "revision-quota") {
      return new RevisionQuotaError(payload.message)
    }
    const err = new Error(payload.message) as Error & {
      errcode?: number
      errstr?: string
    }
    if (payload.errcode !== undefined) {
      err.errcode = payload.errcode
    }
    if (payload.errstr !== undefined) {
      err.errstr = payload.errstr
    }
    return err
  }

  private dispatchPersistJobToWorker(job: PendingPersistSaveJob): boolean {
    const worker = this.ensurePersistWorker()
    const control = this.persistWorkerControl
    if (!worker || !control) return false

    const cancelGen = Atomics.load(control, PERSIST_CONTROL_CANCEL_GEN_IDX)
    const msg: PersistWorkerSaveRequest = {
      ...job.requestBase,
      id: job.id,
      cancelGen,
    }
    this.updatePersistWorkerRef()
    try {
      worker.postMessage(msg)
      return true
    } catch {
      return false
    }
  }

  private ensurePersistWorker(): Worker | null {
    if (!this.canUsePersistWorker()) return null
    if (this.persistWorker) return this.persistWorker

    const currentPath = fileURLToPath(import.meta.url)
    const currentExt = path.extname(currentPath)
    const isTsRuntime = currentExt === ".ts" || currentExt === ".mts"
    const workerUrl = new URL(
      isTsRuntime ? "./persistWorker.ts" : "./persistWorker.js",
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

    const controlBuffer = new SharedArrayBuffer(PERSIST_CONTROL_BUFFER_BYTES)
    const controlView = new Int32Array(controlBuffer)
    const workerData: PersistWorkerInitData = {
      dbPath: this.dbPath,
      controlBuffer,
      sqliteSynchronous: this.sqliteSynchronous,
      maxRevisionsPerDoc: this.maxRevisionsPerDoc,
      maxTotalRevisions: this.maxTotalRevisions,
      maxRevisionTotalBytes: this.maxRevisionTotalBytes,
    }

    let worker: Worker
    try {
      worker = new Worker(workerUrl, {
        workerData,
        execArgv,
      })
    } catch {
      this.persistWorkerUnavailable = true
      return null
    }

    worker.unref()
    this.persistWorker = worker
    this.persistWorkerControl = controlView

    worker.on("message", (msg: PersistWorkerResponse) => {
      if (this.persistWorker !== worker) return

      if (msg.type === "flushed") {
        this.persistWorkerEverSucceeded = true
        const pending = this.pendingPersistFlushes.get(msg.id)
        if (pending) {
          this.pendingPersistFlushes.delete(msg.id)
          this.updatePersistWorkerRef()
          pending.resolve()
        }
        return
      }

      if (msg.type === "save-result") {
        const job = this.pendingPersistSaves.get(msg.id)
        if (!job) return

        if (msg.status === "fenced") {
          const fenceSeq = this.persistPathFenceSeq.get(job.docPath) ?? 0
          if (this.closed || this.closing) {
            this.removePendingPersistJob(job)
            job.reject(new Error("Database is closed"))
            job.resolveSettled()
            return
          }
          if (job.opSeq < fenceSeq) {
            this.removePendingPersistJob(job)
            job.resolve({ revision: null, revisionQuotaExceeded: false })
            job.resolveSettled()
            return
          }
          // Collateral fence from a sync write/delete on another path: retry on
          // the worker with the updated cancel generation.
          this.pendingPersistSaves.delete(job.id)
          const nextId = ++this.persistWorkerNextId
          job.id = nextId
          this.pendingPersistSaves.set(nextId, job)
          if (!this.dispatchPersistJobToWorker(job)) {
            this.removePendingPersistJob(job)
            try {
              const fallbackRes = this.persistDocumentSave(job.originalInput)
              job.resolve(fallbackRes)
            } catch (err) {
              job.reject(err instanceof Error ? err : new Error(String(err)))
            } finally {
              job.resolveSettled()
            }
          }
          return
        }

        const isFenced =
          job.opSeq < (this.persistPathFenceSeq.get(job.docPath) ?? 0)
        this.removePendingPersistJob(job)

        if (msg.status === "error") {
          job.reject(this.reconstructPersistWorkerError(msg.error))
          job.resolveSettled()
          return
        }

        this.persistWorkerEverSucceeded = true
        this.persistWorkerSaveCountValue++

        if (!this.closed && !this.closing && !isFenced) {
          const prevVersion = this.pendingFtsVersions.get(job.docPath) ?? 0
          if (job.contentVersion >= prevVersion) {
            const now = Date.now()
            this.markSearchContentDirty(
              job.docPath,
              now + job.debounceMs,
              job.contentVersion
            )
            this.scheduleFtsDrain(now)
          }
        }

        job.resolve({
          revision: msg.revision,
          revisionQuotaExceeded: msg.revisionQuotaExceeded,
          ...(msg.contentHash !== undefined
            ? { contentHash: msg.contentHash }
            : {}),
        })
        job.resolveSettled()
      }
    })

    const handleWorkerFailure = (reason: string): void => {
      if (this.persistWorker !== worker) return
      this.persistWorker = null
      this.persistWorkerControl = null
      if (!this.closed && !this.closing && !this.persistWorkerEverSucceeded) {
        this.persistWorkerUnavailable = true
      }

      for (const [id, pending] of Array.from(this.pendingPersistFlushes)) {
        this.pendingPersistFlushes.delete(id)
        if (this.closed || this.closing) {
          pending.resolve()
        } else {
          pending.reject(new Error(reason))
        }
      }

      const jobs = Array.from(this.pendingPersistSaves.values())
      for (const job of jobs) {
        const isFenced =
          job.opSeq < (this.persistPathFenceSeq.get(job.docPath) ?? 0)
        this.removePendingPersistJob(job)
        if (this.closed || this.closing) {
          job.reject(new Error("Database is closed"))
          job.resolveSettled()
          continue
        }
        if (isFenced) {
          job.resolve({ revision: null, revisionQuotaExceeded: false })
          job.resolveSettled()
          continue
        }
        try {
          const fallbackRes = this.persistDocumentSave(job.originalInput)
          job.resolve(fallbackRes)
        } catch (err) {
          job.reject(err instanceof Error ? err : new Error(String(err)))
        } finally {
          job.resolveSettled()
        }
      }
    }

    worker.on("error", (err) => {
      handleWorkerFailure(err instanceof Error ? err.message : String(err))
    })

    worker.on("exit", (code) => {
      if (this.persistWorker === worker) {
        handleWorkerFailure(`Persist worker exited with code ${code}`)
      }
    })

    return worker
  }

  private pauseAndFencePersistWorkerSync(): void {
    const control = this.persistWorkerControl
    if (!control) return
    Atomics.add(control, PERSIST_CONTROL_CANCEL_GEN_IDX, 1)
    if (Atomics.load(control, PERSIST_CONTROL_BUSY_IDX) !== 0) {
      try {
        Atomics.wait(control, PERSIST_CONTROL_BUSY_IDX, 1, 2000)
      } catch {
        // Non-fatal: SQLite busy_timeout still protects the transaction.
      }
    }
  }

  private fencePersistPathSync(docPath: string): void {
    if (!this.inFlightPersistByPath.has(docPath)) return
    this.persistPathFenceSeq.set(docPath, ++this.persistOpSeq)
    this.pauseAndFencePersistWorkerSync()
  }

  private fencePersistPathsSync(docPaths: readonly string[]): void {
    let anyInFlight = false
    for (const docPath of docPaths) {
      if (this.inFlightPersistByPath.has(docPath)) {
        this.persistPathFenceSeq.set(docPath, ++this.persistOpSeq)
        anyInFlight = true
      }
    }
    if (anyInFlight) {
      this.pauseAndFencePersistWorkerSync()
    }
  }

  private shutdownPersistWorker(): void {
    const worker = this.persistWorker
    const control = this.persistWorkerControl
    this.persistWorker = null
    this.persistWorkerControl = null

    for (const [id, pending] of Array.from(this.pendingPersistFlushes)) {
      this.pendingPersistFlushes.delete(id)
      pending.resolve()
    }

    for (const job of Array.from(this.pendingPersistSaves.values())) {
      this.pendingPersistSaves.delete(job.id)
      job.reject(new Error("Database is closed"))
      job.resolveSettled()
    }
    this.inFlightPersistByPath.clear()
    this.persistPathFenceSeq.clear()

    if (control) {
      Atomics.store(control, PERSIST_CONTROL_SHUTDOWN_IDX, 1)
      Atomics.add(control, PERSIST_CONTROL_CANCEL_GEN_IDX, 1)
    }

    if (!worker) return

    try {
      const closeMsg: PersistWorkerRequest = { type: "close" }
      worker.postMessage(closeMsg)
    } catch {
      // Worker may already be exiting.
    }

    if (control && Atomics.load(control, PERSIST_CONTROL_DB_OPEN_IDX) !== 0) {
      try {
        Atomics.wait(control, PERSIST_CONTROL_DB_OPEN_IDX, 1, 1500)
      } catch {
        // Non-fatal: proceed to terminate worker.
      }
    }

    worker.unref()
    this.persistWorkerTerminatePromise = worker.terminate().catch(() => 0)
  }

  async flushPersistWorkerAsync(docPath?: string): Promise<void> {
    if (docPath !== undefined) {
      const jobs = Array.from(this.inFlightPersistByPath.get(docPath) ?? [])
      if (jobs.length > 0) {
        await Promise.all(jobs.map((job) => job.settledPromise))
      }
      return
    }

    const jobs = Array.from(this.pendingPersistSaves.values())
    if (jobs.length > 0) {
      await Promise.all(jobs.map((job) => job.settledPromise))
    }

    const worker = this.persistWorker
    if (!worker || this.closed) return

    const id = ++this.persistWorkerNextId
    const flushPromise = new Promise<void>((resolve, reject) => {
      this.pendingPersistFlushes.set(id, { resolve, reject })
    })
    this.updatePersistWorkerRef()
    try {
      const msg: PersistWorkerFlushRequest = { type: "flush", id }
      worker.postMessage(msg)
    } catch {
      this.pendingPersistFlushes.delete(id)
      this.updatePersistWorkerRef()
      return
    }
    try {
      await flushPromise
    } catch {
      // Worker exited or failed; any in-flight saves already fell back or settled.
    }
  }

  private dispatchReadyFtsToWorker(now: number, forceAll = false): boolean {
    if (!this.canUseFtsWorker()) return false

    const readyPaths: string[] = []
    let hasFuturePending = false
    for (const [docPath, readyAt] of this.pendingFtsPaths) {
      const targetVersion = this.pendingFtsVersions.get(docPath)
      if (targetVersion === undefined) continue
      const dispatchedVersion = this.ftsWorkerDispatchedVersions.get(docPath)
      if (dispatchedVersion === targetVersion && !forceAll) {
        continue
      }
      if (forceAll || readyAt <= now) {
        readyPaths.push(docPath)
      } else {
        hasFuturePending = true
      }
    }

    const needOrphans = this.pendingFtsOrphanCleanup
    if (readyPaths.length === 0 && !needOrphans) {
      if (hasFuturePending && !forceAll) {
        this.scheduleFtsDrain(now)
      }
      return true
    }

    const worker = this.ensureFtsWorker()
    const control = this.ftsWorkerControl
    if (!worker || !control) {
      return false
    }

    const cancelGen = Atomics.load(control, FTS_CONTROL_CANCEL_GEN_IDX)
    for (const docPath of readyPaths) {
      const contentVersion = this.pendingFtsVersions.get(docPath)
      if (contentVersion === undefined) continue
      this.ftsWorkerDispatchedVersions.set(docPath, contentVersion)
      const msg: FtsWorkerIndexRequest = {
        type: "index",
        path: docPath,
        contentVersion,
        cancelGen,
        urgent: forceAll,
      }
      try {
        worker.postMessage(msg)
      } catch {
        this.ftsWorkerDispatchedVersions.delete(docPath)
        return false
      }
    }

    if (needOrphans) {
      const orphanMsg: FtsWorkerDeleteOrphansRequest = {
        type: "delete-orphans",
        cancelGen,
        urgent: forceAll,
      }
      try {
        worker.postMessage(orphanMsg)
      } catch {
        return false
      }
    }

    if (hasFuturePending && !forceAll) {
      this.scheduleFtsDrain(now)
    }

    return true
  }

  private notifyFtsWorkerOrphans(urgent = false): void {
    if (this.closed || this.closing || !this.fts5TrigramEnabled) return
    this.pendingFtsOrphanCleanup = true
    if (!this.canUseFtsWorker()) {
      this.scheduleFtsDrain(Date.now())
      return
    }
    const worker = this.ensureFtsWorker()
    const control = this.ftsWorkerControl
    if (!worker || !control) {
      this.scheduleFtsDrain(Date.now())
      return
    }
    const cancelGen = Atomics.load(control, FTS_CONTROL_CANCEL_GEN_IDX)
    const msg: FtsWorkerDeleteOrphansRequest = {
      type: "delete-orphans",
      cancelGen,
      urgent,
    }
    try {
      worker.postMessage(msg)
    } catch {
      this.scheduleFtsDrain(Date.now())
    }
  }

  private cancelFtsWorkerPath(docPath: string, minVersion?: number): void {
    const dispatched = this.ftsWorkerDispatchedVersions.get(docPath)
    if (
      dispatched === undefined ||
      (minVersion !== undefined && dispatched >= minVersion)
    ) {
      return
    }
    this.ftsWorkerDispatchedVersions.delete(docPath)
    if (!this.ftsWorker) return
    const msg: FtsWorkerCancelRequest = {
      type: "cancel",
      path: docPath,
      ...(minVersion !== undefined ? { minVersion } : {}),
    }
    try {
      this.ftsWorker.postMessage(msg)
    } catch {
      // Worker may already be exiting.
    }
  }

  private scheduleFtsDrain(now = Date.now()): void {
    if (
      this.closed ||
      this.closing ||
      !this.fts5TrigramEnabled ||
      (this.pendingFtsPaths.size === 0 && !this.pendingFtsOrphanCleanup)
    ) {
      return
    }
    const needOrphanSchedule =
      this.pendingFtsOrphanCleanup &&
      (!this.canUseFtsWorker() || this.ftsWorker === null)
    let minReadyAt = needOrphanSchedule ? now : Infinity
    for (const [docPath, readyAt] of this.pendingFtsPaths) {
      if (
        this.ftsWorker !== null &&
        this.ftsWorkerDispatchedVersions.get(docPath) ===
          this.pendingFtsVersions.get(docPath)
      ) {
        continue
      }
      if (readyAt <= now) {
        minReadyAt = now
        break
      }
      if (readyAt < minReadyAt) {
        minReadyAt = readyAt
      }
    }
    if (minReadyAt === Infinity) {
      return
    }
    const delayMs =
      minReadyAt <= now
        ? FTS_DRAIN_DELAY_MS
        : Math.max(FTS_DRAIN_DELAY_MS, Math.ceil(minReadyAt - now))
    const targetAt = now + delayMs
    if (this.ftsDrainTimer !== null) {
      if (targetAt >= this.ftsDrainTargetAt) {
        return
      }
      clearTimeout(this.ftsDrainTimer)
      this.ftsDrainTimer = null
    }
    this.ftsDrainTargetAt = targetAt
    this.ftsDrainTimer = setTimeout(() => {
      this.ftsDrainTimer = null
      this.ftsDrainTargetAt = 0
      if (this.canUseFtsWorker()) {
        if (!this.dispatchReadyFtsToWorker(Date.now(), false)) {
          this.drainFtsSlice()
        }
      } else {
        this.drainFtsSlice()
      }
    }, delayMs)
    this.ftsDrainTimer.unref?.()
  }

  private drainFtsOrphansInProcess(limit?: number): number {
    if (!this.fts5TrigramEnabled || this.closed) return 0
    const rows = (
      limit !== undefined
        ? this.stmt(
            `SELECT fts_rowid FROM document_search_fts_orphans ORDER BY fts_rowid ASC LIMIT ?`
          ).all(limit)
        : this.stmt(
            `SELECT fts_rowid FROM document_search_fts_orphans ORDER BY fts_rowid ASC`
          ).all()
    ) as Array<{ fts_rowid: number }>
    if (rows.length === 0) {
      this.pendingFtsOrphanCleanup = false
      return 0
    }
    const delFts = this.stmt(`DELETE FROM document_search_fts WHERE rowid = ?`)
    const delOrphan = this.stmt(
      `DELETE FROM document_search_fts_orphans WHERE fts_rowid = ?`
    )
    this.db.exec("BEGIN IMMEDIATE")
    try {
      for (const row of rows) {
        const ftsRowid = Number(row.fts_rowid)
        delFts.run(ftsRowid)
        delOrphan.run(ftsRowid)
      }
      this.db.exec("COMMIT")
    } catch (err) {
      try {
        this.db.exec("ROLLBACK")
      } catch {
        // Transaction may already be rolled back by SQLite.
      }
      throw err
    }
    this.ftsChunkDeleteCountValue += rows.length
    if (limit === undefined || rows.length < limit) {
      this.pendingFtsOrphanCleanup = false
    }
    return rows.length
  }

  private deleteFtsChunksForDocRowid(docRowid: number): number {
    if (!this.fts5TrigramEnabled) return 0
    const rows = this.stmt(
      `SELECT fts_rowid FROM document_search_fts_chunks WHERE doc_rowid = ?`
    ).all(docRowid) as Array<{ fts_rowid: number }>
    if (rows.length === 0) return 0
    const delFts = this.stmt(`DELETE FROM document_search_fts WHERE rowid = ?`)
    const delMeta = this.stmt(
      `DELETE FROM document_search_fts_chunks WHERE fts_rowid = ?`
    )
    for (const row of rows) {
      delFts.run(row.fts_rowid)
      delMeta.run(row.fts_rowid)
    }
    this.ftsChunkDeleteCountValue += rows.length
    return rows.length
  }

  private getOrInitFtsDocProgress(docPath: string): FtsDocSyncProgress | null {
    const contentVersion = this.pendingFtsVersions.get(docPath) ?? 0
    const existingProgress = this.ftsChunkProgress.get(docPath)
    if (existingProgress && existingProgress.contentVersion === contentVersion) {
      return existingProgress
    }
    const row = this.stmt(
      `SELECT rowid, content FROM document_search_content WHERE path = ?`
    ).get(docPath) as { rowid: number; content: string } | undefined
    if (!row) {
      return null
    }
    const docRowid = Number(row.rowid)
    const chunks = splitContentIntoFtsChunks(row.content)
    const existingRows = this.stmt(
      `SELECT fts_rowid, chunk_index, chunk_hash
       FROM document_search_fts_chunks
       WHERE doc_rowid = ?
       ORDER BY chunk_index ASC`
    ).all(docRowid) as Array<{
      fts_rowid: number
      chunk_index: number
      chunk_hash: string
    }>
    const existingByIndex = new Map<
      number,
      { ftsRowid: number; chunkHash: string }
    >()
    for (const r of existingRows) {
      existingByIndex.set(Number(r.chunk_index), {
        ftsRowid: Number(r.fts_rowid),
        chunkHash: r.chunk_hash,
      })
    }
    const progress: FtsDocSyncProgress = {
      docRowid,
      chunks,
      existingByIndex,
      nextChunkIdx: 0,
      contentVersion,
    }
    this.ftsChunkProgress.set(docPath, progress)
    return progress
  }

  private syncDocFtsStep(
    docPath: string,
    syncAll: boolean,
    slice?: FtsDrainSliceContext
  ): { didWork: boolean; docFinished: boolean } {
    if (this.closed || !this.fts5TrigramEnabled) {
      return { didWork: false, docFinished: true }
    }

    const finishDoc = (): void => {
      if (slice) {
        slice.finishedDocs.add(docPath)
        return
      }
      this.pendingFtsPaths.delete(docPath)
      this.ftsChunkProgress.delete(docPath)
      this.pendingFtsVersions.delete(docPath)
    }

    const progress = this.getOrInitFtsDocProgress(docPath)
    if (!progress) {
      finishDoc()
      return { didWork: false, docFinished: true }
    }
    slice?.touchedDocs.add(docPath)

    const delFts = this.stmt(`DELETE FROM document_search_fts WHERE rowid = ?`)
    const delMeta = this.stmt(
      `DELETE FROM document_search_fts_chunks WHERE fts_rowid = ?`
    )
    const insFts = this.stmt(
      `INSERT INTO document_search_fts (doc_rowid, chunk_index, chunk_hash, content) VALUES (?, ?, ?, ?)`
    )
    const insMeta = this.stmt(
      `INSERT INTO document_search_fts_chunks (fts_rowid, doc_rowid, chunk_index, chunk_hash) VALUES (?, ?, ?, ?)`
    )

    const advancePastUnchanged = (): void => {
      while (progress.nextChunkIdx < progress.chunks.length) {
        const chunk = progress.chunks[progress.nextChunkIdx]!
        const existing = progress.existingByIndex.get(chunk.chunkIndex)
        if (existing && existing.chunkHash === chunk.chunkHash) {
          progress.nextChunkIdx++
        } else {
          break
        }
      }
    }

    const collectTrailingStale = (): Array<{
      chunkIndex: number
      ftsRowid: number
    }> => {
      const stale: Array<{ chunkIndex: number; ftsRowid: number }> = []
      for (const [idx, info] of progress.existingByIndex) {
        if (idx >= progress.chunks.length) {
          stale.push({ chunkIndex: idx, ftsRowid: info.ftsRowid })
        }
      }
      stale.sort((a, b) => a.chunkIndex - b.chunkIndex)
      return stale
    }

    const writeChunk = (
      chunk: FtsContentChunk,
      onWrite: () => void
    ): void => {
      const prev = progress.existingByIndex.get(chunk.chunkIndex)
      if (prev) {
        delFts.run(prev.ftsRowid)
        delMeta.run(prev.ftsRowid)
      }
      const res = insFts.run(
        progress.docRowid,
        chunk.chunkIndex,
        chunk.chunkHash,
        chunk.content
      )
      const ftsRowid = Number(res.lastInsertRowid)
      insMeta.run(ftsRowid, progress.docRowid, chunk.chunkIndex, chunk.chunkHash)
      progress.existingByIndex.set(chunk.chunkIndex, {
        ftsRowid,
        chunkHash: chunk.chunkHash,
      })
      onWrite()
    }

    if (syncAll) {
      let mutated = false
      let localWrites = 0
      let localDeletes = 0
      this.db.exec("BEGIN IMMEDIATE")
      try {
        for (;;) {
          advancePastUnchanged()
          if (progress.nextChunkIdx >= progress.chunks.length) break
          const chunk = progress.chunks[progress.nextChunkIdx]!
          writeChunk(chunk, () => {
            localWrites++
          })
          progress.nextChunkIdx++
          mutated = true
        }
        const trailing = collectTrailingStale()
        for (const stale of trailing) {
          delFts.run(stale.ftsRowid)
          delMeta.run(stale.ftsRowid)
          progress.existingByIndex.delete(stale.chunkIndex)
          localDeletes++
          mutated = true
        }
        this.db.exec("COMMIT")
      } catch (err) {
        try {
          this.db.exec("ROLLBACK")
        } catch {
          // Transaction may already be rolled back by SQLite.
        }
        this.ftsChunkProgress.delete(docPath)
        throw err
      }
      this.ftsChunkWriteCountValue += localWrites
      this.ftsRebuildCount += localWrites
      this.ftsChunkDeleteCountValue += localDeletes
      finishDoc()
      return { didWork: mutated, docFinished: true }
    }

    // Incremental tick: process changed chunks and trailing stale deletions
    // until either the document finishes or the slice deadline is reached,
    // always processing at least one chunk per slice when ready work exists.
    const ownTx = !slice
    let localInTx = false
    let localWrites = 0
    let localDeletes = 0
    const deadlineMs =
      slice?.deadlineMs ?? performance.now() + FTS_DRAIN_BUDGET_MS
    let localHasProcessedUnit = slice?.hasProcessedUnit ?? false

    const ensureInTx = (): void => {
      if (slice) {
        slice.ensureInTransaction()
        return
      }
      if (!localInTx) {
        this.db.exec("BEGIN IMMEDIATE")
        localInTx = true
      }
    }

    const hasBudgetForMore = (): boolean =>
      !localHasProcessedUnit || performance.now() < deadlineMs

    let didWork = false
    let docFinished = false

    try {
      for (;;) {
        advancePastUnchanged()
        if (progress.nextChunkIdx >= progress.chunks.length) {
          break
        }
        if (!hasBudgetForMore()) {
          break
        }
        const chunk = progress.chunks[progress.nextChunkIdx]!
        ensureInTx()
        writeChunk(chunk, () => {
          if (slice) {
            slice.chunkWrites++
          } else {
            localWrites++
          }
        })
        progress.nextChunkIdx++
        didWork = true
        localHasProcessedUnit = true
        if (slice) {
          slice.hasProcessedUnit = true
        }
      }

      advancePastUnchanged()
      if (progress.nextChunkIdx >= progress.chunks.length) {
        const trailing = collectTrailingStale()
        if (trailing.length === 0) {
          docFinished = true
        } else {
          let deletedCount = 0
          for (const stale of trailing) {
            if (!hasBudgetForMore()) {
              break
            }
            ensureInTx()
            delFts.run(stale.ftsRowid)
            delMeta.run(stale.ftsRowid)
            progress.existingByIndex.delete(stale.chunkIndex)
            if (slice) {
              slice.chunkDeletes++
            } else {
              localDeletes++
            }
            deletedCount++
            didWork = true
            localHasProcessedUnit = true
            if (slice) {
              slice.hasProcessedUnit = true
            }
          }
          if (deletedCount >= trailing.length) {
            docFinished = true
          }
        }
      }

      if (ownTx && localInTx) {
        this.db.exec("COMMIT")
      }
    } catch (err) {
      if (ownTx) {
        if (localInTx) {
          try {
            this.db.exec("ROLLBACK")
          } catch {
            // Transaction may already be rolled back by SQLite.
          }
        }
        this.ftsChunkProgress.delete(docPath)
      }
      throw err
    }

    if (ownTx) {
      this.ftsChunkWriteCountValue += localWrites
      this.ftsRebuildCount += localWrites
      this.ftsChunkDeleteCountValue += localDeletes
    }

    if (docFinished) {
      finishDoc()
    }
    return { didWork, docFinished }
  }

  private drainFtsSlice(): void {
    if (this.closed || !this.fts5TrigramEnabled) {
      return
    }
    if (this.pendingFtsPaths.size === 0) {
      if (this.pendingFtsOrphanCleanup) {
        try {
          this.drainFtsOrphansInProcess(8)
        } catch (err) {
          console.error(
            `[db] Failed to drain FTS5 orphan rows: ${err instanceof Error ? err.message : String(err)}`
          )
          return
        }
        if (this.pendingFtsOrphanCleanup && !this.closed) {
          this.scheduleFtsDrain(Date.now())
        }
      }
      return
    }
    const startMs = performance.now()
    const deadlineMs = startMs + FTS_DRAIN_BUDGET_MS
    const now = Date.now()

    let inTransaction = false
    const slice: FtsDrainSliceContext = {
      deadlineMs,
      ensureInTransaction: () => {
        if (!inTransaction) {
          this.db.exec("BEGIN IMMEDIATE")
          inTransaction = true
        }
      },
      hasProcessedUnit: false,
      chunkWrites: 0,
      chunkDeletes: 0,
      touchedDocs: new Set<string>(),
      finishedDocs: new Set<string>(),
    }

    try {
      for (const [docPath, readyAt] of Array.from(this.pendingFtsPaths)) {
        if (readyAt > now) {
          if (performance.now() >= deadlineMs) break
          continue
        }
        const { docFinished } = this.syncDocFtsStep(docPath, false, slice)
        if (!docFinished || performance.now() >= deadlineMs) {
          break
        }
      }
      if (inTransaction) {
        this.db.exec("COMMIT")
      }
    } catch (err) {
      if (inTransaction) {
        try {
          this.db.exec("ROLLBACK")
        } catch {
          // Transaction may already be rolled back by SQLite.
        }
      }
      for (const touchedPath of slice.touchedDocs) {
        this.ftsChunkProgress.delete(touchedPath)
      }
      console.error(
        `[db] Failed to drain FTS5 search index slice: ${err instanceof Error ? err.message : String(err)}`
      )
      return
    }

    this.ftsChunkWriteCountValue += slice.chunkWrites
    this.ftsRebuildCount += slice.chunkWrites
    this.ftsChunkDeleteCountValue += slice.chunkDeletes
    for (const finishedPath of slice.finishedDocs) {
      this.pendingFtsPaths.delete(finishedPath)
      this.ftsChunkProgress.delete(finishedPath)
      this.pendingFtsVersions.delete(finishedPath)
    }

    if (
      (this.pendingFtsPaths.size > 0 || this.pendingFtsOrphanCleanup) &&
      !this.closed
    ) {
      this.scheduleFtsDrain(Date.now())
    }
  }

  /** Synchronously drains all queued FTS5 trigram index updates and orphan deletes. */
  flushSearchIndex(): void {
    if (this.ftsDrainTimer) {
      clearTimeout(this.ftsDrainTimer)
      this.ftsDrainTimer = null
    }
    this.ftsDrainTargetAt = 0
    if (this.closed || !this.fts5TrigramEnabled) {
      return
    }
    const hasOrphans =
      this.pendingFtsOrphanCleanup || this.pendingFtsOrphanCount > 0
    if (
      this.pendingFtsPaths.size === 0 &&
      !hasOrphans &&
      this.ftsWorkerDispatchedVersions.size === 0
    ) {
      return
    }
    if (this.ftsWorker !== null) {
      this.pauseAndCancelFtsWorkerSync()
    }
    const remaining = Array.from(this.pendingFtsPaths.keys())
    for (const docPath of remaining) {
      this.syncDocFtsStep(docPath, true)
    }
    if (hasOrphans) {
      this.drainFtsOrphansInProcess()
    }
  }

  /**
   * Asynchronously drains all queued FTS5 trigram index updates and orphan
   * deletes via the background FTS5 worker when available, falling back to
   * synchronous in-process draining otherwise.
   */
  async flushSearchIndexAsync(): Promise<void> {
    if (this.pendingPersistSaves.size > 0) {
      await this.flushPersistWorkerAsync()
    }
    if (this.ftsDrainTimer) {
      clearTimeout(this.ftsDrainTimer)
      this.ftsDrainTimer = null
    }
    this.ftsDrainTargetAt = 0
    if (this.closed || !this.fts5TrigramEnabled) {
      return
    }
    const hasOrphans =
      this.pendingFtsOrphanCleanup || this.pendingFtsOrphanCount > 0
    if (hasOrphans) {
      this.pendingFtsOrphanCleanup = true
    }
    if (
      this.pendingFtsPaths.size === 0 &&
      !hasOrphans &&
      this.ftsWorkerDispatchedVersions.size === 0
    ) {
      return
    }

    if (!this.canUseFtsWorker()) {
      this.flushSearchIndex()
      return
    }

    const sendFlush = async (): Promise<boolean> => {
      if (!this.dispatchReadyFtsToWorker(Date.now(), true)) {
        return false
      }
      const worker = this.ftsWorker
      if (!worker) {
        return false
      }
      const id = ++this.ftsWorkerFlushNextId
      const flushPromise = new Promise<void>((resolve, reject) => {
        this.pendingFtsFlushes.set(id, { resolve, reject })
      })
      worker.ref()
      try {
        const msg: FtsWorkerFlushRequest = { type: "flush", id }
        worker.postMessage(msg)
      } catch {
        this.pendingFtsFlushes.delete(id)
        if (this.pendingFtsFlushes.size === 0 && this.ftsWorker === worker) {
          worker.unref()
        }
        return false
      }
      try {
        await flushPromise
        return true
      } catch {
        return false
      }
    }

    const flushed = await sendFlush()
    if (!flushed) {
      if (!this.closed) {
        this.flushSearchIndex()
      }
      return
    }

    if (
      !this.closed &&
      !this.closing &&
      (this.pendingFtsPaths.size > 0 || this.pendingFtsOrphanCount > 0)
    ) {
      if (this.pendingFtsOrphanCount > 0) {
        this.pendingFtsOrphanCleanup = true
      }
      const retryFlushed = this.canUseFtsWorker() ? await sendFlush() : false
      if (!retryFlushed && !this.closed) {
        this.flushSearchIndex()
      }
    }
  }

  isClosed(): boolean {
    return this.closed
  }

  close(): void {
    if (this.closed) return
    this.closing = true
    if (this.ftsDrainTimer) {
      clearTimeout(this.ftsDrainTimer)
      this.ftsDrainTimer = null
    }
    this.ftsDrainTargetAt = 0
    // Shut down the persistence and FTS5 workers first so their SQLite handles
    // are closed before the final in-process flush and WAL truncate checkpoint.
    this.shutdownPersistWorker()
    this.shutdownFtsWorker()
    try {
      this.flushSearchIndex()
    } catch {
      // Best-effort flush on shutdown.
    }
    this.closed = true
    this.shutdownSearchWorker()
    this.pendingFtsPaths.clear()
    this.pendingFtsVersions.clear()
    this.ftsChunkProgress.clear()
    this.ftsWorkerDispatchedVersions.clear()
    this.pendingFtsOrphanCleanup = false
    this.stmtCache.clear()
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);")
    } catch {
      // Best-effort WAL truncate checkpoint on shutdown.
    }
    this.db.close()
  }

  async closeAsync(): Promise<void> {
    if (this.closeAsyncPromise) {
      await this.closeAsyncPromise
      return
    }
    this.closeAsyncPromise = (async () => {
      if (!this.closed && !this.closing) {
        if (this.persistWorker !== null || this.pendingPersistSaves.size > 0) {
          try {
            await this.flushPersistWorkerAsync()
          } catch {
            // Best-effort flush before terminating the persistence worker.
          }
        }
        if (
          this.ftsWorker !== null &&
          (this.pendingFtsPaths.size > 0 ||
            this.pendingFtsOrphanCleanup ||
            this.ftsWorkerDispatchedVersions.size > 0)
        ) {
          try {
            await this.flushSearchIndexAsync()
          } catch {
            // Best-effort async flush before terminating the worker.
          }
        }
        this.closing = true
        if (this.ftsDrainTimer) {
          clearTimeout(this.ftsDrainTimer)
          this.ftsDrainTimer = null
        }
        this.ftsDrainTargetAt = 0
        this.shutdownPersistWorker()
        if (this.persistWorkerTerminatePromise) {
          await this.persistWorkerTerminatePromise
          this.persistWorkerTerminatePromise = null
        }
        this.shutdownFtsWorker()
        if (this.ftsWorkerTerminatePromise) {
          await this.ftsWorkerTerminatePromise
          this.ftsWorkerTerminatePromise = null
        }
        try {
          this.flushSearchIndex()
        } catch {
          // Best-effort fallback flush on shutdown.
        }
        this.closed = true
        this.shutdownSearchWorker()
        if (this.workerTerminatePromise) {
          await this.workerTerminatePromise
          this.workerTerminatePromise = null
        }
        this.pendingFtsPaths.clear()
        this.pendingFtsVersions.clear()
        this.ftsChunkProgress.clear()
        this.ftsWorkerDispatchedVersions.clear()
        this.pendingFtsOrphanCleanup = false
        this.stmtCache.clear()
        try {
          this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);")
        } catch {
          // Best-effort WAL truncate checkpoint on shutdown.
        }
        this.db.close()
        return
      }
      if (this.persistWorkerTerminatePromise) {
        await this.persistWorkerTerminatePromise
        this.persistWorkerTerminatePromise = null
      }
      if (this.ftsWorkerTerminatePromise) {
        await this.ftsWorkerTerminatePromise
        this.ftsWorkerTerminatePromise = null
      }
      if (this.workerTerminatePromise) {
        await this.workerTerminatePromise
        this.workerTerminatePromise = null
      }
    })()
    await this.closeAsyncPromise
  }

  private upsertDocumentRow(input: UpsertDocumentInput, updatedAt: number): void {
    const stmt = this.stmt(`
      INSERT INTO documents (path, title, kind, frontmatter_json, updated_at, last_author)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        title = excluded.title,
        kind = excluded.kind,
        frontmatter_json = excluded.frontmatter_json,
        updated_at = excluded.updated_at,
        last_author = COALESCE(excluded.last_author, documents.last_author)
    `)
    stmt.run(
      input.path,
      input.title,
      input.kind,
      input.frontmatterJson,
      updatedAt,
      input.author ?? null
    )
  }

  upsertDocument(input: UpsertDocumentInput): void {
    assertValidAuthor(input.author)
    this.fencePersistPathSync(input.path)
    this.upsertDocumentRow(input, Date.now())
  }

  upsertDocumentsBatch(items: UpsertDocumentInput[]): void {
    if (items.length === 0) return
    for (const input of items) {
      assertValidAuthor(input.author)
    }
    this.fencePersistPathsSync(items.map((item) => item.path))
    const stmt = this.stmt(`
      INSERT INTO documents (path, title, kind, frontmatter_json, updated_at, last_author)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        title = excluded.title,
        kind = excluded.kind,
        frontmatter_json = excluded.frontmatter_json,
        updated_at = excluded.updated_at,
        last_author = COALESCE(excluded.last_author, documents.last_author)
    `)
    const now = Date.now()
    this.db.exec("BEGIN IMMEDIATE")
    try {
      for (const input of items) {
        stmt.run(
          input.path,
          input.title,
          input.kind,
          input.frontmatterJson,
          now,
          input.author ?? null
        )
      }
      this.db.exec("COMMIT")
    } catch (err) {
      this.db.exec("ROLLBACK")
      throw err
    }
  }

  listDocuments(): DocumentRow[] {
    return this.stmt(`SELECT * FROM documents`).all() as unknown as DocumentRow[]
  }

  listDocumentKinds(): Map<string, DocumentKind> {
    const rows = this.stmt(`SELECT path, kind FROM documents`).all() as Array<{
      path: string
      kind: DocumentKind
    }>
    const kinds = new Map<string, DocumentKind>()
    for (const row of rows) {
      kinds.set(row.path, row.kind)
    }
    return kinds
  }

  getDocument(docPath: string): DocumentRow | undefined {
    return this.stmt(`SELECT * FROM documents WHERE path = ?`).get(docPath) as
      | DocumentRow
      | undefined
  }

  /** Hash of the last content Havoc itself wrote to the file, if known. */
  getDiskWriteHash(docPath: string): string | undefined {
    try {
      const row = this.stmt(
        `SELECT hash FROM document_disk_hash WHERE path = ?`
      ).get(docPath) as { hash: string } | undefined
      return row?.hash
    } catch {
      return undefined // table not created yet: no save recorded a hash
    }
  }

  setDiskWriteHashIfUnset(docPath: string, hash: string): void {
    if (!this.diskHashTableReady) {
      this.db.exec(
        `CREATE TABLE IF NOT EXISTS document_disk_hash (
          path TEXT PRIMARY KEY,
          hash TEXT NOT NULL
        )`
      )
      this.diskHashTableReady = true
    }
    this.stmt(
      `INSERT OR IGNORE INTO document_disk_hash (path, hash) VALUES (?, ?)`
    ).run(docPath, hash)
  }

  private diskHashTableReady = false

  deleteDocument(docPath: string): void {
    this.fencePersistPathSync(docPath)
    const deferFtsDelete = this.canUseFtsWorker()
    let queuedOrphans = false
    this.db.exec("BEGIN IMMEDIATE")
    try {
      this.stmt(`DELETE FROM documents WHERE path = ?`).run(docPath)
      if (this.diskHashTableReady || this.getDiskWriteHash(docPath) !== undefined) {
        this.stmt(`DELETE FROM document_disk_hash WHERE path = ?`).run(docPath)
      }
      this.stmt(`DELETE FROM yjs_snapshots WHERE doc_path = ?`).run(docPath)
      this.stmt(`DELETE FROM yjs_snapshot_updates WHERE doc_path = ?`).run(docPath)
      this.stmt(`DELETE FROM revisions WHERE doc_path = ?`).run(docPath)
      const res = this.deleteSearchContentRow(docPath, deferFtsDelete)
      queuedOrphans = res.queuedOrphans
      this.db.exec("COMMIT")
    } catch (err) {
      try {
        this.db.exec("ROLLBACK")
      } catch {
        // Transaction may already be rolled back by SQLite.
      }
      throw err
    }
    this.cancelFtsWorkerPath(docPath)
    if (queuedOrphans) {
      this.notifyFtsWorkerOrphans()
    }
  }

  async deleteDocumentAsync(docPath: string): Promise<void> {
    if (this.closed) return
    await this.flushPersistWorkerAsync(docPath)
    if (this.closed) return
    this.deleteDocument(docPath)
  }

  private deleteSearchContentRow(
    docPath: string,
    deferFtsDelete: boolean
  ): { queuedOrphans: boolean } {
    this.pendingFtsPaths.delete(docPath)
    this.pendingFtsVersions.delete(docPath)
    this.ftsChunkProgress.delete(docPath)
    const existing = this.stmt(
      `SELECT rowid FROM document_search_content WHERE path = ?`
    ).get(docPath) as { rowid: number } | undefined
    if (!existing) return { queuedOrphans: false }
    let queuedOrphans = false
    if (this.fts5TrigramEnabled) {
      if (deferFtsDelete) {
        const inserted = this.stmt(
          `INSERT OR IGNORE INTO document_search_fts_orphans (fts_rowid)
           SELECT fts_rowid FROM document_search_fts_chunks WHERE doc_rowid = ?`
        ).run(existing.rowid)
        this.stmt(
          `DELETE FROM document_search_fts_chunks WHERE doc_rowid = ?`
        ).run(existing.rowid)
        queuedOrphans = Number(inserted.changes ?? 0) > 0
      } else {
        this.deleteFtsChunksForDocRowid(existing.rowid)
      }
    }
    this.stmt(`DELETE FROM document_search_content WHERE path = ?`).run(docPath)
    return { queuedOrphans }
  }

  private resolveFtsQuietDebounceMs(ftsQuietDebounceMs?: number): number {
    return ftsQuietDebounceMs !== undefined &&
      Number.isFinite(ftsQuietDebounceMs) &&
      ftsQuietDebounceMs >= 0
      ? Math.floor(ftsQuietDebounceMs)
      : FTS_QUIET_DEBOUNCE_MS
  }

  private upsertSearchContentSql(
    entry: SearchContentEntry,
    contentVersion: number
  ): void {
    const mtimeMs = Math.trunc(entry.mtimeMs)
    const contentBytes = Buffer.byteLength(entry.content, "utf8")
    this.stmt(`
      INSERT INTO document_search_content (path, mtime_ms, content, content_bytes, content_version)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        mtime_ms = excluded.mtime_ms,
        content = excluded.content,
        content_bytes = excluded.content_bytes,
        content_version = excluded.content_version
    `).run(entry.path, mtimeMs, entry.content, contentBytes, contentVersion)
  }

  private markSearchContentDirty(
    docPath: string,
    readyAt: number,
    contentVersion: number
  ): void {
    if (this.fts5TrigramEnabled) {
      this.pendingFtsPaths.delete(docPath)
      this.pendingFtsPaths.set(docPath, readyAt)
      this.pendingFtsVersions.set(docPath, contentVersion)
      this.ftsChunkProgress.delete(docPath)
      this.cancelFtsWorkerPath(docPath, contentVersion)
    }
  }

  promotePendingFtsPath(
    docPath: string,
    debounceMs = FTS_QUIET_DEBOUNCE_MS
  ): void {
    if (this.closed || !this.fts5TrigramEnabled) return
    const existing = this.pendingFtsPaths.get(docPath)
    if (existing === undefined) return
    const now = Date.now()
    const safeDebounce = this.resolveFtsQuietDebounceMs(debounceMs)
    const promotedReadyAt = Math.min(existing, now + safeDebounce)
    if (promotedReadyAt < existing) {
      this.pendingFtsPaths.set(docPath, promotedReadyAt)
    }
    this.scheduleFtsDrain(now)
  }

  upsertSearchContent(
    docPath: string,
    mtimeMs: number,
    content: string,
    options?: { ftsQuietDebounceMs?: number }
  ): void {
    this.fencePersistPathSync(docPath)
    const now = Date.now()
    const debounceMs = this.resolveFtsQuietDebounceMs(
      options?.ftsQuietDebounceMs
    )
    const contentVersion = ++this.ftsVersionSeq
    this.upsertSearchContentSql(
      { path: docPath, mtimeMs, content },
      contentVersion
    )
    this.markSearchContentDirty(docPath, now + debounceMs, contentVersion)
    this.scheduleFtsDrain(now)
  }

  persistDocumentSave(
    input: PersistDocumentSaveInput
  ): PersistDocumentSaveResult {
    assertValidAuthor(input.document.author)
    if (input.revision) {
      assertValidAuthor(input.revision.author)
      assertValidRevisionMessage(input.revision.message)
    }

    this.fencePersistPathSync(input.document.path)

    const now = Date.now()
    const debounceMs = this.resolveFtsQuietDebounceMs(input.ftsQuietDebounceMs)
    const contentVersion = ++this.ftsVersionSeq
    let revision: RevisionSummaryRow | null = null
    let revisionQuotaExceeded = false

    let revHash: string | undefined
    let docContentHash: string | undefined
    let recordedDiskHash: string | undefined
    if (input.recordDiskHash) {
      recordedDiskHash = input.diskHash ?? sha256(input.content)
    }
    if (input.revision) {
      const revContent = input.revision.content ?? input.content
      revHash = input.revision.contentHash ?? sha256(revContent)
      if (input.returnContentHash) {
        docContentHash =
          revContent === input.content ? revHash : sha256(input.content)
      }
    } else if (input.returnContentHash) {
      docContentHash = sha256(input.content)
    }

    if (input.recordDiskHash && !this.diskHashTableReady) {
      // Created lazily (first save, outside the transaction) so reopening a
      // v1 database runs no DDL.
      this.db.exec(
        `CREATE TABLE IF NOT EXISTS document_disk_hash (path TEXT PRIMARY KEY, hash TEXT NOT NULL)`
      )
      this.diskHashTableReady = true
    }
    this.db.exec("BEGIN IMMEDIATE")
    try {
      this.upsertDocumentRow(input.document, now)
      if (input.recordDiskHash && recordedDiskHash !== undefined) {
        this.stmt(
          `INSERT INTO document_disk_hash (path, hash) VALUES (?, ?)
           ON CONFLICT(path) DO UPDATE SET hash = excluded.hash`
        ).run(input.document.path, recordedDiskHash)
      }
      this.upsertSearchContentSql(
        {
          path: input.document.path,
          mtimeMs: input.mtimeMs,
          content: input.content,
        },
        contentVersion
      )

      if (input.revision) {
        const isolateQuota = input.revision.isolateQuotaError !== false
        const revisionInput: CreateRevisionInput & { includeContent: false } = {
          docPath: input.document.path,
          message: input.revision.message,
          author: input.revision.author,
          content: input.revision.content ?? input.content,
          contentHash: revHash,
          force: input.revision.force,
          maxRevisionTotalBytes: input.revision.maxRevisionTotalBytes,
          includeContent: false,
        }
        if (isolateQuota) {
          this.db.exec("SAVEPOINT persist_doc_save_revision")
          try {
            revision = this.createRevisionInTx(revisionInput, now)
            this.db.exec("RELEASE SAVEPOINT persist_doc_save_revision")
          } catch (err) {
            if (err instanceof RevisionQuotaError) {
              this.db.exec("ROLLBACK TO SAVEPOINT persist_doc_save_revision")
              this.db.exec("RELEASE SAVEPOINT persist_doc_save_revision")
              revisionQuotaExceeded = true
            } else {
              throw err
            }
          }
        } else {
          revision = this.createRevisionInTx(revisionInput, now)
        }
      }

      this.db.exec("COMMIT")
    } catch (err) {
      try {
        this.db.exec("ROLLBACK")
      } catch {
        // Transaction may already be rolled back by SQLite.
      }
      throw err
    }

    this.markSearchContentDirty(
      input.document.path,
      now + debounceMs,
      contentVersion
    )
    this.scheduleFtsDrain(now)

    return {
      revision,
      revisionQuotaExceeded,
      ...(docContentHash !== undefined ? { contentHash: docContentHash } : {}),
    }
  }

  async persistDocumentSaveAsync(
    input: PersistDocumentSaveInput
  ): Promise<PersistDocumentSaveResult> {
    if (this.closed || this.closing) {
      throw new Error("Database is closed")
    }
    assertValidAuthor(input.document.author)
    if (input.revision) {
      assertValidAuthor(input.revision.author)
      assertValidRevisionMessage(input.revision.message)
    }

    if (!this.canUsePersistWorker()) {
      return this.persistDocumentSave(input)
    }

    const now = Date.now()
    const debounceMs = this.resolveFtsQuietDebounceMs(input.ftsQuietDebounceMs)
    const contentVersion = ++this.ftsVersionSeq
    const opSeq = ++this.persistOpSeq
    const id = ++this.persistWorkerNextId

    const requestBase: Omit<PersistWorkerSaveRequest, "id" | "cancelGen"> = {
      type: "save",
      now,
      contentVersion,
      document: {
        path: input.document.path,
        title: input.document.title,
        kind: input.document.kind,
        frontmatterJson: input.document.frontmatterJson,
        author: input.document.author ?? null,
      },
      mtimeMs: input.mtimeMs,
      content: input.content,
      ...(input.returnContentHash ? { returnContentHash: true } : {}),
      ...(input.recordDiskHash ? { recordDiskHash: true } : {}),
      ...(input.diskHash !== undefined ? { diskHash: input.diskHash } : {}),
      ...(input.revision
        ? {
            revision: {
              message: input.revision.message,
              author: input.revision.author,
              ...(input.revision.content !== undefined &&
              input.revision.content !== input.content
                ? { content: input.revision.content }
                : {}),
              ...(input.revision.contentHash !== undefined
                ? { contentHash: input.revision.contentHash }
                : {}),
              ...(input.revision.force ? { force: true } : {}),
              ...(input.revision.maxRevisionTotalBytes !== undefined
                ? {
                    maxRevisionTotalBytes: input.revision.maxRevisionTotalBytes,
                  }
                : {}),
              ...(input.revision.isolateQuotaError === false
                ? { isolateQuotaError: false }
                : {}),
            },
          }
        : {}),
    }

    let resolveSettled!: () => void
    const settledPromise = new Promise<void>((r) => {
      resolveSettled = r
    })

    return new Promise<PersistDocumentSaveResult>((resolve, reject) => {
      const job: PendingPersistSaveJob = {
        id,
        opSeq,
        docPath: input.document.path,
        contentVersion,
        debounceMs,
        requestBase,
        originalInput: input,
        settledPromise,
        resolveSettled,
        resolve,
        reject,
      }

      this.pendingPersistSaves.set(id, job)
      let byPath = this.inFlightPersistByPath.get(job.docPath)
      if (!byPath) {
        byPath = new Set()
        this.inFlightPersistByPath.set(job.docPath, byPath)
      }
      byPath.add(job)

      if (!this.dispatchPersistJobToWorker(job)) {
        this.removePendingPersistJob(job)
        try {
          resolve(this.persistDocumentSave(input))
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)))
        } finally {
          resolveSettled()
        }
      }
    })
  }

  upsertSearchContentsBatch(entries: readonly SearchContentEntry[]): void {
    if (entries.length === 0 || this.closed) return
    this.fencePersistPathsSync(entries.map((entry) => entry.path))
    const now = Date.now()
    const versions: Array<{ path: string; contentVersion: number }> = []
    this.db.exec("BEGIN IMMEDIATE")
    try {
      for (const entry of entries) {
        const contentVersion = ++this.ftsVersionSeq
        this.upsertSearchContentSql(entry, contentVersion)
        versions.push({ path: entry.path, contentVersion })
      }
      this.db.exec("COMMIT")
    } catch (err) {
      try {
        this.db.exec("ROLLBACK")
      } catch {
        // Transaction may already be rolled back by SQLite.
      }
      throw err
    }
    for (const item of versions) {
      this.markSearchContentDirty(item.path, now, item.contentVersion)
    }
    this.scheduleFtsDrain(now)
  }

  async upsertSearchContentsChunkedAsync(
    entries: readonly SearchContentEntry[],
    options?: { chunkSize?: number }
  ): Promise<void> {
    if (entries.length === 0 || this.closed) return
    const chunkSize =
      options?.chunkSize !== undefined && options.chunkSize > 0
        ? Math.floor(options.chunkSize)
        : FTS_HYDRATION_CHUNK_SIZE
    for (let i = 0; i < entries.length; i += chunkSize) {
      if (this.closed) return
      this.upsertSearchContentsBatch(entries.slice(i, i + chunkSize))
      if (i + chunkSize < entries.length) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
    }
  }

  deleteSearchContent(docPath: string): void {
    if (this.closed) return
    this.fencePersistPathSync(docPath)
    const deferFtsDelete = this.canUseFtsWorker()
    let queuedOrphans = false
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const res = this.deleteSearchContentRow(docPath, deferFtsDelete)
      queuedOrphans = res.queuedOrphans
      this.db.exec("COMMIT")
    } catch (err) {
      try {
        this.db.exec("ROLLBACK")
      } catch {
        // Transaction may already be rolled back by SQLite.
      }
      throw err
    }
    this.cancelFtsWorkerPath(docPath)
    if (queuedOrphans) {
      this.notifyFtsWorkerOrphans()
    }
  }

  deleteSearchContentsBatch(docPaths: readonly string[]): void {
    if (docPaths.length === 0 || this.closed) return
    this.fencePersistPathsSync(docPaths)
    const deferFtsDelete = this.canUseFtsWorker()
    let anyQueuedOrphans = false
    this.db.exec("BEGIN IMMEDIATE")
    try {
      for (const docPath of docPaths) {
        const res = this.deleteSearchContentRow(docPath, deferFtsDelete)
        if (res.queuedOrphans) anyQueuedOrphans = true
      }
      this.db.exec("COMMIT")
    } catch (err) {
      try {
        this.db.exec("ROLLBACK")
      } catch {
        // Transaction may already be rolled back by SQLite.
      }
      throw err
    }
    for (const docPath of docPaths) {
      this.cancelFtsWorkerPath(docPath)
    }
    if (anyQueuedOrphans) {
      this.notifyFtsWorkerOrphans()
    }
  }

  listSearchIndexMeta(): Map<string, number> {
    if (this.closed) return new Map()
    const rows = this.stmt(
      `SELECT path, mtime_ms FROM document_search_content`
    ).all() as Array<{ path: string; mtime_ms: number }>
    const map = new Map<string, number>()
    for (const row of rows) {
      map.set(row.path, Number(row.mtime_ms))
    }
    return map
  }

  countSearchIndexRows(): number {
    if (this.closed) return 0
    const row = this.stmt(
      `SELECT COUNT(*) AS total FROM document_search_content`
    ).get() as { total: number } | undefined
    return Number(row?.total ?? 0)
  }

  private iterateSearchScanPage(
    sqlFilterMode: SqlFilterMode,
    trimmed: string,
    afterPath: string | null,
    remainingBudget: number,
    pageSize: number
  ): IterableIterator<SearchScanPageRow> {
    const stmt = this.stmt(
      getSearchScanPageSql(sqlFilterMode, afterPath !== null)
    )
    return (
      sqlFilterMode === "js-unicode-lower"
        ? afterPath === null
          ? stmt.iterate(remainingBudget, pageSize)
          : stmt.iterate(remainingBudget, afterPath, pageSize)
        : afterPath === null
          ? stmt.iterate(remainingBudget, trimmed, pageSize)
          : stmt.iterate(remainingBudget, trimmed, afterPath, pageSize)
    ) as unknown as IterableIterator<SearchScanPageRow>
  }

  private async runInProcessFallbackScanAsync(
    sqlFilterMode: SqlFilterMode,
    trimmed: string,
    needleCmp: string,
    caseSensitive: boolean,
    safeLimit: number,
    maxScanBytes: number,
    pageSize: number,
    signal: AbortSignal | undefined,
    visitor: (row: SearchCandidateRow) => boolean | "skip" | void
  ): Promise<{ scannedBytes: number; budgetExhausted: boolean; aborted: boolean }> {
    const matchesContent = (content: string): boolean =>
      caseSensitive
        ? content.includes(needleCmp)
        : content.toLowerCase().includes(needleCmp)

    let scannedBytes = 0
    let emitted = 0
    let budgetExhausted = false
    let lastPath: string | null = null
    let stopped = false

    while (!stopped && !budgetExhausted && emitted < safeLimit) {
      if (this.closed || signal?.aborted) {
        return {
          scannedBytes,
          budgetExhausted,
          aborted: Boolean(signal?.aborted),
        }
      }

      const remainingBudget = Math.max(0, maxScanBytes - scannedBytes)
      const iter = this.iterateSearchScanPage(
        sqlFilterMode,
        trimmed,
        lastPath,
        remainingBudget,
        pageSize
      )

      let fetchedInPage = 0
      try {
        for (const row of iter) {
          if (this.closed || signal?.aborted) {
            return {
              scannedBytes,
              budgetExhausted,
              aborted: Boolean(signal?.aborted),
            }
          }
          fetchedInPage++
          lastPath = row.path
          const rowBytes = Number(row.content_bytes)
          if (scannedBytes + rowBytes > maxScanBytes) {
            budgetExhausted = true
            break
          }
          scannedBytes += rowBytes
          if (
            row.matched_content !== null &&
            (sqlFilterMode !== "js-unicode-lower" ||
              matchesContent(row.matched_content))
          ) {
            const outcome = visitor({
              path: row.path,
              content: row.matched_content,
            })
            if (outcome !== "skip") {
              emitted++
              if (outcome === false) {
                stopped = true
                break
              }
              if (emitted >= safeLimit) {
                break
              }
            }
          }
        }
      } finally {
        iter.return?.()
      }

      if (
        stopped ||
        budgetExhausted ||
        emitted >= safeLimit ||
        fetchedInPage < pageSize ||
        this.closed ||
        signal?.aborted
      ) {
        break
      }

      await new Promise<void>((resolve) => setImmediate(resolve))
    }

    return {
      scannedBytes,
      budgetExhausted,
      aborted: Boolean(signal?.aborted),
    }
  }

  private runInProcessFtsSearchSync(
    ftsQuery: string,
    trimmed: string,
    dirtyPaths: string[],
    caseSensitive: boolean,
    sqlFilterMode: SqlFilterMode,
    safeLimit: number,
    maxScanBytes: number,
    batchSize: number,
    visitor: (row: SearchCandidateRow) => boolean | void
  ): { scannedBytes: number; budgetExhausted: boolean; ftsFailed: boolean } {
    const getStmt = (sql: string): StatementSync => this.stmt(sql)
    const dirtyPathSet = dirtyPaths.length > 0 ? new Set(dirtyPaths) : null
    const pendingJson =
      dirtyPaths.length > 0 ? JSON.stringify(dirtyPaths) : null
    const needleCmp = caseSensitive ? trimmed : trimmed.toLowerCase()
    const matchesContent = (content: string): boolean =>
      caseSensitive
        ? content.includes(needleCmp)
        : content.toLowerCase().includes(needleCmp)

    let scannedBytes = 0
    let emitted = 0
    let budgetExhausted = false
    let stopped = false
    const seenPaths = new Set<string>()

    let ftsPage: FtsCandidateRow[] = []
    let ftsPageIdx = 0
    let ftsAfterPath: string | null = null
    let ftsExhausted = false
    const cleanBodyMap = new Map<number, FtsCleanBodyRow>()
    let cleanFetchedEnd = 0

    let dirtyIdx = 0
    const dirtyBodyMap = new Map<string, FtsDirtyBodyRow>()
    let dirtyFetchedEnd = 0

    const loadNextFtsPage = (): boolean => {
      const pageLimit = caseSensitive ? batchSize : safeLimit
      let page: FtsCandidateRow[]
      try {
        page = fetchFtsCandidatesPage(
          getStmt,
          ftsQuery,
          pendingJson,
          caseSensitive ? ftsAfterPath : null,
          pageLimit
        )
      } catch {
        if (emitted === 0) {
          return false
        }
        throw new Error("FTS5 candidate page fetch failed after partial emit")
      }
      ftsPage = page
      ftsPageIdx = 0
      cleanFetchedEnd = 0
      cleanBodyMap.clear()
      if (!caseSensitive) {
        ftsExhausted = true
      } else {
        if (page.length > 0) {
          ftsAfterPath = page[page.length - 1]!.path
        }
        if (page.length < pageLimit) {
          ftsExhausted = true
        }
      }
      return true
    }

    const nextCleanCandidate = (): {
      candidate: FtsCandidateRow | null
      ftsFailed: boolean
    } => {
      for (;;) {
        while (ftsPageIdx < ftsPage.length) {
          const candidate = ftsPage[ftsPageIdx]!
          if (
            dirtyPathSet?.has(candidate.path) ||
            seenPaths.has(candidate.path)
          ) {
            ftsPageIdx++
            continue
          }
          return { candidate, ftsFailed: false }
        }
        if (ftsExhausted) return { candidate: null, ftsFailed: false }
        if (!loadNextFtsPage()) {
          return { candidate: null, ftsFailed: true }
        }
      }
    }

    const ensureCleanBodyBatch = (): void => {
      if (ftsPageIdx < cleanFetchedEnd) return
      const remainingNeeded = caseSensitive
        ? batchSize
        : Math.max(1, Math.min(batchSize, safeLimit - emitted))
      const batchEnd = Math.min(ftsPage.length, ftsPageIdx + remainingNeeded)
      const rowids: number[] = []
      for (let i = ftsPageIdx; i < batchEnd; i++) {
        const candidate = ftsPage[i]!
        if (
          !dirtyPathSet?.has(candidate.path) &&
          !seenPaths.has(candidate.path)
        ) {
          rowids.push(Number(candidate.doc_rowid))
        }
      }
      cleanBodyMap.clear()
      cleanFetchedEnd = batchEnd
      if (rowids.length === 0) return
      const remainingBudget = Math.max(0, maxScanBytes - scannedBytes)
      const fetched = fetchCleanBodiesBatch(
        getStmt,
        caseSensitive,
        trimmed,
        remainingBudget,
        rowids
      )
      for (const body of fetched) {
        cleanBodyMap.set(Number(body.doc_rowid), body)
      }
    }

    const ensureDirtyBodyBatch = (): void => {
      if (dirtyIdx < dirtyFetchedEnd) return
      const batchEnd = Math.min(dirtyPaths.length, dirtyIdx + batchSize)
      const slice: string[] = []
      for (let i = dirtyIdx; i < batchEnd; i++) {
        const p = dirtyPaths[i]!
        if (!seenPaths.has(p)) {
          slice.push(p)
        }
      }
      dirtyBodyMap.clear()
      dirtyFetchedEnd = batchEnd
      if (slice.length === 0) return
      const remainingBudget = Math.max(0, maxScanBytes - scannedBytes)
      const fetched = fetchDirtyBodiesBatch(
        getStmt,
        sqlFilterMode,
        trimmed,
        remainingBudget,
        slice
      )
      for (const body of fetched) {
        dirtyBodyMap.set(body.path, body)
      }
    }

    try {
      while (!stopped && !budgetExhausted && emitted < safeLimit) {
        if (this.closed) break

        while (
          dirtyIdx < dirtyPaths.length &&
          seenPaths.has(dirtyPaths[dirtyIdx]!)
        ) {
          dirtyIdx++
        }

        const nextClean = nextCleanCandidate()
        if (nextClean.ftsFailed) {
          return { scannedBytes: 0, budgetExhausted: false, ftsFailed: true }
        }
        const headFts = nextClean.candidate
        const headDirtyPath =
          dirtyIdx < dirtyPaths.length ? dirtyPaths[dirtyIdx]! : null

        if (!headFts && headDirtyPath === null) break

        if (
          headFts &&
          (headDirtyPath === null || headFts.path <= headDirtyPath)
        ) {
          ensureCleanBodyBatch()
          ftsPageIdx++
          const body = cleanBodyMap.get(Number(headFts.doc_rowid))
          if (body) {
            const rowBytes = Number(body.byte_len)
            if (scannedBytes + rowBytes > maxScanBytes) {
              budgetExhausted = true
              break
            }
            scannedBytes += rowBytes
            if (body.matched_content !== null) {
              seenPaths.add(headFts.path)
              emitted++
              if (
                visitor({
                  path: headFts.path,
                  content: body.matched_content,
                }) === false
              ) {
                stopped = true
                break
              }
            }
          }
        } else if (headDirtyPath !== null) {
          ensureDirtyBodyBatch()
          dirtyIdx++
          const body = dirtyBodyMap.get(headDirtyPath)
          if (body) {
            const rowBytes = Number(body.byte_len)
            if (scannedBytes + rowBytes > maxScanBytes) {
              budgetExhausted = true
              break
            }
            scannedBytes += rowBytes
            if (
              body.matched_content !== null &&
              (sqlFilterMode !== "js-unicode-lower" ||
                matchesContent(body.matched_content))
            ) {
              seenPaths.add(headDirtyPath)
              emitted++
              if (
                visitor({
                  path: headDirtyPath,
                  content: body.matched_content,
                }) === false
              ) {
                stopped = true
                break
              }
            }
          }
        }
      }
    } catch {
      if (emitted === 0) {
        return { scannedBytes: 0, budgetExhausted: false, ftsFailed: true }
      }
      throw new Error("FTS5 search failed during execution")
    }

    return { scannedBytes, budgetExhausted, ftsFailed: false }
  }

  private async runInProcessFtsSearchAsync(
    ftsQuery: string,
    trimmed: string,
    dirtyPaths: string[],
    caseSensitive: boolean,
    sqlFilterMode: SqlFilterMode,
    safeLimit: number,
    maxScanBytes: number,
    batchSize: number,
    yieldChunkSize: number,
    signal: AbortSignal | undefined,
    visitor: (row: SearchCandidateRow) => boolean | "skip" | void
  ): Promise<{
    scannedBytes: number
    budgetExhausted: boolean
    aborted: boolean
    ftsFailed: boolean
  }> {
    const getStmt = (sql: string): StatementSync => this.stmt(sql)
    const dirtyPathSet = dirtyPaths.length > 0 ? new Set(dirtyPaths) : null
    const pendingJson =
      dirtyPaths.length > 0 ? JSON.stringify(dirtyPaths) : null
    const needleCmp = caseSensitive ? trimmed : trimmed.toLowerCase()
    const matchesContent = (content: string): boolean =>
      caseSensitive
        ? content.includes(needleCmp)
        : content.toLowerCase().includes(needleCmp)

    let scannedBytes = 0
    let emitted = 0
    let budgetExhausted = false
    let stopped = false
    const seenPaths = new Set<string>()

    let ftsPage: FtsCandidateRow[] = []
    let ftsPageIdx = 0
    let ftsAfterPath: string | null = null
    let ftsExhausted = false
    const cleanBodyMap = new Map<number, FtsCleanBodyRow>()
    let cleanFetchedEnd = 0

    let dirtyIdx = 0
    const dirtyBodyMap = new Map<string, FtsDirtyBodyRow>()
    let dirtyFetchedEnd = 0

    let sliceStart = performance.now()
    let sliceDocsScanned = 0

    const loadNextFtsPage = (): boolean => {
      const pageLimit = caseSensitive ? batchSize : safeLimit
      let page: FtsCandidateRow[]
      try {
        page = fetchFtsCandidatesPage(
          getStmt,
          ftsQuery,
          pendingJson,
          caseSensitive ? ftsAfterPath : null,
          pageLimit
        )
      } catch {
        if (this.closed || signal?.aborted) {
          return true
        }
        if (emitted === 0) {
          return false
        }
        throw new Error("FTS5 candidate page fetch failed after partial emit")
      }
      ftsPage = page
      ftsPageIdx = 0
      cleanFetchedEnd = 0
      cleanBodyMap.clear()
      if (!caseSensitive) {
        ftsExhausted = true
      } else {
        if (page.length > 0) {
          ftsAfterPath = page[page.length - 1]!.path
        }
        if (page.length < pageLimit) {
          ftsExhausted = true
        }
      }
      return true
    }

    const nextCleanCandidate = (): {
      candidate: FtsCandidateRow | null
      ftsFailed: boolean
    } => {
      for (;;) {
        if (this.closed || signal?.aborted) {
          return { candidate: null, ftsFailed: false }
        }
        while (ftsPageIdx < ftsPage.length) {
          const candidate = ftsPage[ftsPageIdx]!
          if (
            dirtyPathSet?.has(candidate.path) ||
            seenPaths.has(candidate.path)
          ) {
            ftsPageIdx++
            continue
          }
          return { candidate, ftsFailed: false }
        }
        if (ftsExhausted) return { candidate: null, ftsFailed: false }
        if (!loadNextFtsPage()) {
          return { candidate: null, ftsFailed: true }
        }
      }
    }

    const ensureCleanBodyBatch = (): void => {
      if (ftsPageIdx < cleanFetchedEnd) return
      if (this.closed || signal?.aborted) return
      const remainingNeeded = caseSensitive
        ? batchSize
        : Math.max(1, Math.min(batchSize, safeLimit - emitted))
      const batchEnd = Math.min(ftsPage.length, ftsPageIdx + remainingNeeded)
      const rowids: number[] = []
      for (let i = ftsPageIdx; i < batchEnd; i++) {
        const candidate = ftsPage[i]!
        if (
          !dirtyPathSet?.has(candidate.path) &&
          !seenPaths.has(candidate.path)
        ) {
          rowids.push(Number(candidate.doc_rowid))
        }
      }
      cleanBodyMap.clear()
      cleanFetchedEnd = batchEnd
      if (rowids.length === 0) return
      const remainingBudget = Math.max(0, maxScanBytes - scannedBytes)
      const fetched = fetchCleanBodiesBatch(
        getStmt,
        caseSensitive,
        trimmed,
        remainingBudget,
        rowids
      )
      for (const body of fetched) {
        cleanBodyMap.set(Number(body.doc_rowid), body)
      }
    }

    const ensureDirtyBodyBatch = (): void => {
      if (dirtyIdx < dirtyFetchedEnd) return
      if (this.closed || signal?.aborted) return
      const batchEnd = Math.min(dirtyPaths.length, dirtyIdx + batchSize)
      const slice: string[] = []
      for (let i = dirtyIdx; i < batchEnd; i++) {
        const p = dirtyPaths[i]!
        if (!seenPaths.has(p)) {
          slice.push(p)
        }
      }
      dirtyBodyMap.clear()
      dirtyFetchedEnd = batchEnd
      if (slice.length === 0) return
      const remainingBudget = Math.max(0, maxScanBytes - scannedBytes)
      const fetched = fetchDirtyBodiesBatch(
        getStmt,
        sqlFilterMode,
        trimmed,
        remainingBudget,
        slice
      )
      for (const body of fetched) {
        dirtyBodyMap.set(body.path, body)
      }
    }

    while (!stopped && !budgetExhausted && emitted < safeLimit) {
      if (this.closed || signal?.aborted) {
        return {
          scannedBytes,
          budgetExhausted,
          aborted: Boolean(signal?.aborted),
          ftsFailed: false,
        }
      }

      while (
        dirtyIdx < dirtyPaths.length &&
        seenPaths.has(dirtyPaths[dirtyIdx]!)
      ) {
        dirtyIdx++
      }

      const nextClean = nextCleanCandidate()
      if (this.closed || signal?.aborted) {
        return {
          scannedBytes,
          budgetExhausted,
          aborted: Boolean(signal?.aborted),
          ftsFailed: false,
        }
      }
      if (nextClean.ftsFailed) {
        return {
          scannedBytes: 0,
          budgetExhausted: false,
          aborted: false,
          ftsFailed: true,
        }
      }
      const headFts = nextClean.candidate
      const headDirtyPath =
        dirtyIdx < dirtyPaths.length ? dirtyPaths[dirtyIdx]! : null

      if (!headFts && headDirtyPath === null) break

      if (
        headFts &&
        (headDirtyPath === null || headFts.path <= headDirtyPath)
      ) {
        ensureCleanBodyBatch()
        if (this.closed || signal?.aborted) {
          return {
            scannedBytes,
            budgetExhausted,
            aborted: Boolean(signal?.aborted),
            ftsFailed: false,
          }
        }
        ftsPageIdx++
        const body = cleanBodyMap.get(Number(headFts.doc_rowid))
        sliceDocsScanned++
        if (body) {
          const rowBytes = Number(body.byte_len)
          if (scannedBytes + rowBytes > maxScanBytes) {
            budgetExhausted = true
            break
          }
          scannedBytes += rowBytes
          if (body.matched_content !== null) {
            const outcome = visitor({
              path: headFts.path,
              content: body.matched_content,
            })
            if (outcome !== "skip") {
              seenPaths.add(headFts.path)
              emitted++
              if (outcome === false) {
                stopped = true
                break
              }
            }
          }
        }
      } else if (headDirtyPath !== null) {
        ensureDirtyBodyBatch()
        if (this.closed || signal?.aborted) {
          return {
            scannedBytes,
            budgetExhausted,
            aborted: Boolean(signal?.aborted),
            ftsFailed: false,
          }
        }
        dirtyIdx++
        const body = dirtyBodyMap.get(headDirtyPath)
        sliceDocsScanned++
        if (body) {
          const rowBytes = Number(body.byte_len)
          if (scannedBytes + rowBytes > maxScanBytes) {
            budgetExhausted = true
            break
          }
          scannedBytes += rowBytes
          if (
            body.matched_content !== null &&
            (sqlFilterMode !== "js-unicode-lower" ||
              matchesContent(body.matched_content))
          ) {
            const outcome = visitor({
              path: headDirtyPath,
              content: body.matched_content,
            })
            if (outcome !== "skip") {
              seenPaths.add(headDirtyPath)
              emitted++
              if (outcome === false) {
                stopped = true
                break
              }
            }
          }
        }
      }

      if (
        stopped ||
        budgetExhausted ||
        emitted >= safeLimit ||
        this.closed ||
        signal?.aborted
      ) {
        break
      }

      if (
        (yieldChunkSize > 0 && sliceDocsScanned >= yieldChunkSize) ||
        performance.now() - sliceStart >= SEARCH_SCAN_SLICE_BUDGET_MS
      ) {
        await new Promise<void>((resolve) => setImmediate(resolve))
        if (this.closed || signal?.aborted) {
          return {
            scannedBytes,
            budgetExhausted,
            aborted: Boolean(signal?.aborted),
            ftsFailed: false,
          }
        }
        sliceStart = performance.now()
        sliceDocsScanned = 0
      }
    }

    return {
      scannedBytes,
      budgetExhausted,
      aborted: Boolean(signal?.aborted),
      ftsFailed: false,
    }
  }

  forEachSearchCandidate(
    needle: string,
    options: SearchQueryOptions | undefined,
    visitor: (row: SearchCandidateRow) => boolean | void
  ): { scannedBytes: number; budgetExhausted: boolean } {
    if (this.closed) return { scannedBytes: 0, budgetExhausted: false }
    const trimmed = needle.trim()
    if (!trimmed) return { scannedBytes: 0, budgetExhausted: false }
    const rawLimit = options?.limit ?? DEFAULT_SEARCH_MAX_DOCS
    if (rawLimit <= 0) return { scannedBytes: 0, budgetExhausted: false }
    const safeLimit = Math.min(Math.floor(rawLimit), MAX_SEARCH_LIMIT)
    const maxScanBytes =
      options?.maxScanBytes !== undefined && options.maxScanBytes > 0
        ? Math.floor(options.maxScanBytes)
        : DEFAULT_SEARCH_MAX_SCAN_BYTES
    const caseSensitive = options?.caseSensitive ?? false
    const needleCmp = caseSensitive ? trimmed : trimmed.toLowerCase()
    const codePointCount = Array.from(trimmed).length
    const sqlFilterMode = classifySqlFilterMode(trimmed, caseSensitive)

    const matchesContent = (content: string): boolean =>
      caseSensitive
        ? content.includes(needleCmp)
        : content.toLowerCase().includes(needleCmp)

    let scannedBytes = 0
    let emitted = 0
    let budgetExhausted = false

    const canUseFts5 =
      this.fts5TrigramEnabled &&
      codePointCount >= 3 &&
      trimmed.length <= FTS_CHUNK_OVERLAP_CHARS &&
      this.pendingFtsPaths.size <= MAX_PENDING_FTS_PATHS

    if (canUseFts5) {
      const ftsQuery = `"${trimmed.replace(/"/g, '""')}"`
      const dirtyPaths =
        this.pendingFtsPaths.size > 0
          ? Array.from(this.pendingFtsPaths.keys()).sort()
          : []
      const ftsBatchSize =
        options?.scanChunkSize !== undefined && options.scanChunkSize > 0
          ? Math.min(Math.floor(options.scanChunkSize), MAX_SEARCH_LIMIT)
          : DEFAULT_FTS_BATCH_SIZE

      const ftsRes = this.runInProcessFtsSearchSync(
        ftsQuery,
        trimmed,
        dirtyPaths,
        caseSensitive,
        sqlFilterMode,
        safeLimit,
        maxScanBytes,
        ftsBatchSize,
        visitor
      )
      if (!ftsRes.ftsFailed) {
        return {
          scannedBytes: ftsRes.scannedBytes,
          budgetExhausted: ftsRes.budgetExhausted,
        }
      }
    }

    const pageSize =
      options?.scanChunkSize !== undefined && options.scanChunkSize > 0
        ? Math.floor(options.scanChunkSize)
        : sqlFilterMode === "js-unicode-lower"
          ? SEARCH_SCAN_UNICODE_PAGE_SIZE
          : SEARCH_SCAN_PAGE_SIZE

    let lastPath: string | null = null
    let stopped = false
    while (!stopped && !budgetExhausted && emitted < safeLimit) {
      if (this.closed) break
      const remainingBudget = Math.max(0, maxScanBytes - scannedBytes)
      const iter = this.iterateSearchScanPage(
        sqlFilterMode,
        trimmed,
        lastPath,
        remainingBudget,
        pageSize
      )
      let fetchedInPage = 0
      try {
        for (const row of iter) {
          if (this.closed || emitted >= safeLimit) {
            stopped = true
            break
          }
          fetchedInPage++
          lastPath = row.path
          const actualBytes = Number(row.content_bytes)
          if (scannedBytes + actualBytes > maxScanBytes) {
            budgetExhausted = true
            break
          }
          scannedBytes += actualBytes
          if (
            row.matched_content !== null &&
            (sqlFilterMode !== "js-unicode-lower" ||
              matchesContent(row.matched_content))
          ) {
            emitted++
            if (
              visitor({ path: row.path, content: row.matched_content }) ===
              false
            ) {
              stopped = true
              break
            }
            if (emitted >= safeLimit) break
          }
        }
      } finally {
        iter.return?.()
      }
      if (fetchedInPage < pageSize) break
    }

    return { scannedBytes, budgetExhausted }
  }

  async forEachSearchCandidateAsync(
    needle: string,
    options: SearchQueryOptions | undefined,
    visitor: (row: SearchCandidateRow) => boolean | void
  ): Promise<{ scannedBytes: number; budgetExhausted: boolean; aborted: boolean }> {
    const signal = options?.signal
    if (signal?.aborted || this.closed) {
      return {
        scannedBytes: 0,
        budgetExhausted: false,
        aborted: Boolean(signal?.aborted),
      }
    }

    const trimmed = needle.trim()
    if (!trimmed) return { scannedBytes: 0, budgetExhausted: false, aborted: false }
    const rawLimit = options?.limit ?? DEFAULT_SEARCH_MAX_DOCS
    if (rawLimit <= 0) {
      return { scannedBytes: 0, budgetExhausted: false, aborted: false }
    }
    const safeLimit = Math.min(Math.floor(rawLimit), MAX_SEARCH_LIMIT)
    const maxScanBytes =
      options?.maxScanBytes !== undefined && options.maxScanBytes > 0
        ? Math.floor(options.maxScanBytes)
        : DEFAULT_SEARCH_MAX_SCAN_BYTES
    const caseSensitive = options?.caseSensitive ?? false
    const needleCmp = caseSensitive ? trimmed : trimmed.toLowerCase()
    const codePointCount = Array.from(trimmed).length
    const sqlFilterMode = classifySqlFilterMode(trimmed, caseSensitive)

    const canUseFts5 =
      this.fts5TrigramEnabled &&
      codePointCount >= 3 &&
      trimmed.length <= FTS_CHUNK_OVERLAP_CHARS &&
      this.pendingFtsPaths.size <= MAX_PENDING_FTS_PATHS

    if (canUseFts5) {
      const ftsQuery = `"${trimmed.replace(/"/g, '""')}"`
      const yieldChunkSize =
        options?.scanChunkSize !== undefined && options.scanChunkSize > 0
          ? Math.floor(options.scanChunkSize)
          : 0
      const ftsBatchSize =
        yieldChunkSize > 0
          ? Math.min(yieldChunkSize, MAX_SEARCH_LIMIT)
          : DEFAULT_FTS_BATCH_SIZE
      const dirtyPaths =
        this.pendingFtsPaths.size > 0
          ? Array.from(this.pendingFtsPaths.keys()).sort()
          : []

      let ftsFailed = false
      const workerFtsStream = this.openWorkerFtsSearchStream(
        ftsQuery,
        trimmed,
        dirtyPaths,
        caseSensitive,
        sqlFilterMode,
        safeLimit,
        maxScanBytes,
        ftsBatchSize,
        signal
      )
      if (workerFtsStream) {
        let workerEmitted = 0
        try {
          return await this.consumeWorkerSearchStream(
            workerFtsStream,
            signal,
            (msg) => msg.rows,
            (row) => {
              workerEmitted++
              return visitor(row)
            }
          )
        } catch (err) {
          if (this.closed || signal?.aborted) {
            return {
              scannedBytes: 0,
              budgetExhausted: false,
              aborted: true,
            }
          }
          if (err instanceof SearchWorkerFtsQueryError && workerEmitted === 0) {
            ftsFailed = true
          } else if (
            !(err instanceof SearchWorkerFallbackError && workerEmitted === 0)
          ) {
            throw err
          }
        }
      }

      if (!ftsFailed) {
        const inProcRes = await this.runInProcessFtsSearchAsync(
          ftsQuery,
          trimmed,
          dirtyPaths,
          caseSensitive,
          sqlFilterMode,
          safeLimit,
          maxScanBytes,
          ftsBatchSize,
          yieldChunkSize,
          signal,
          visitor
        )
        if (!inProcRes.ftsFailed) {
          return {
            scannedBytes: inProcRes.scannedBytes,
            budgetExhausted: inProcRes.budgetExhausted,
            aborted: inProcRes.aborted,
          }
        }
      }
    }

    const pageSize =
      options?.scanChunkSize !== undefined && options.scanChunkSize > 0
        ? Math.floor(options.scanChunkSize)
        : sqlFilterMode === "js-unicode-lower"
          ? SEARCH_SCAN_UNICODE_PAGE_SIZE
          : SEARCH_SCAN_PAGE_SIZE

    const workerScanStream = this.openWorkerFallbackScanStream(
      trimmed,
      caseSensitive,
      sqlFilterMode,
      safeLimit,
      maxScanBytes,
      pageSize,
      signal
    )
    if (workerScanStream) {
      let workerEmitted = 0
      try {
        return await this.consumeWorkerSearchStream(
          workerScanStream,
          signal,
          (msg) => msg.rows,
          (row) => {
            workerEmitted++
            return visitor(row)
          }
        )
      } catch (err) {
        if (this.closed || signal?.aborted) {
          return {
            scannedBytes: 0,
            budgetExhausted: false,
            aborted: true,
          }
        }
        if (
          !(err instanceof SearchWorkerFallbackError && workerEmitted === 0)
        ) {
          throw err
        }
      }
    }

    return this.runInProcessFallbackScanAsync(
      sqlFilterMode,
      trimmed,
      needleCmp,
      caseSensitive,
      safeLimit,
      maxScanBytes,
      pageSize,
      signal,
      visitor
    )
  }

  async forEachSearchMatchResultAsync(
    needle: string,
    options: SearchMatchQueryOptions | undefined,
    visitor: (row: SearchMatchRow) => boolean | void
  ): Promise<{ scannedBytes: number; budgetExhausted: boolean; aborted: boolean }> {
    const signal = options?.signal
    if (signal?.aborted || this.closed) {
      return {
        scannedBytes: 0,
        budgetExhausted: false,
        aborted: Boolean(signal?.aborted),
      }
    }

    const trimmed = needle.trim()
    if (!trimmed) {
      return { scannedBytes: 0, budgetExhausted: false, aborted: false }
    }
    const rawLimit = options?.limit ?? DEFAULT_SEARCH_MAX_DOCS
    if (rawLimit <= 0) {
      return { scannedBytes: 0, budgetExhausted: false, aborted: false }
    }
    const rawMaxResults = options?.maxResults ?? DEFAULT_SEARCH_MAX_MATCHES
    if (rawMaxResults <= 0) {
      return { scannedBytes: 0, budgetExhausted: false, aborted: false }
    }
    const safeLimit = Math.min(Math.floor(rawLimit), MAX_SEARCH_LIMIT)
    const safeMaxResults = Math.floor(rawMaxResults)
    const maxScanBytes =
      options?.maxScanBytes !== undefined && options.maxScanBytes > 0
        ? Math.floor(options.maxScanBytes)
        : DEFAULT_SEARCH_MAX_SCAN_BYTES
    const caseSensitive = options?.caseSensitive ?? false
    const needleCmp = caseSensitive ? trimmed : trimmed.toLowerCase()
    const codePointCount = Array.from(trimmed).length
    const sqlFilterMode = classifySqlFilterMode(trimmed, caseSensitive)

    const workerExtra: WorkerStreamExtraOptions = {
      responseMode: "matches",
      maxResults: safeMaxResults,
      ...(options?.streamBatchRows !== undefined && options.streamBatchRows > 0
        ? { streamBatchRows: Math.floor(options.streamBatchRows) }
        : {}),
      ...(options?.streamBatchBytes !== undefined && options.streamBatchBytes > 0
        ? { streamBatchBytes: Math.floor(options.streamBatchBytes) }
        : {}),
    }

    const createInProcessMatchVisitor = (): ((
      candidate: SearchCandidateRow
    ) => boolean | "skip" | void) => {
      let remainingMatches = safeMaxResults
      return (candidate: SearchCandidateRow): boolean | "skip" | void => {
        if (remainingMatches <= 0) return false
        const matches = extractMatchesFromContent(
          candidate.content,
          trimmed,
          caseSensitive,
          remainingMatches
        )
        if (matches.length === 0) {
          return "skip"
        }
        remainingMatches -= matches.length
        if (visitor({ path: candidate.path, matches }) === false) {
          return false
        }
        return remainingMatches > 0
      }
    }

    const canUseFts5 =
      this.fts5TrigramEnabled &&
      codePointCount >= 3 &&
      trimmed.length <= FTS_CHUNK_OVERLAP_CHARS &&
      this.pendingFtsPaths.size <= MAX_PENDING_FTS_PATHS

    if (canUseFts5) {
      const ftsQuery = `"${trimmed.replace(/"/g, '""')}"`
      const yieldChunkSize =
        options?.scanChunkSize !== undefined && options.scanChunkSize > 0
          ? Math.floor(options.scanChunkSize)
          : 0
      const ftsBatchSize =
        yieldChunkSize > 0
          ? Math.min(yieldChunkSize, MAX_SEARCH_LIMIT)
          : DEFAULT_FTS_BATCH_SIZE
      const dirtyPaths =
        this.pendingFtsPaths.size > 0
          ? Array.from(this.pendingFtsPaths.keys()).sort()
          : []

      let ftsFailed = false
      const workerFtsStream = this.openWorkerFtsSearchStream(
        ftsQuery,
        trimmed,
        dirtyPaths,
        caseSensitive,
        sqlFilterMode,
        safeLimit,
        maxScanBytes,
        ftsBatchSize,
        signal,
        workerExtra
      )
      if (workerFtsStream) {
        let workerEmitted = 0
        try {
          return await this.consumeWorkerSearchStream(
            workerFtsStream,
            signal,
            (msg) => msg.matches ?? [],
            (row) => {
              workerEmitted++
              return visitor(row)
            }
          )
        } catch (err) {
          if (this.closed || signal?.aborted) {
            return {
              scannedBytes: 0,
              budgetExhausted: false,
              aborted: true,
            }
          }
          if (err instanceof SearchWorkerFtsQueryError && workerEmitted === 0) {
            ftsFailed = true
          } else if (
            !(err instanceof SearchWorkerFallbackError && workerEmitted === 0)
          ) {
            throw err
          }
        }
      }

      if (!ftsFailed) {
        const inProcRes = await this.runInProcessFtsSearchAsync(
          ftsQuery,
          trimmed,
          dirtyPaths,
          caseSensitive,
          sqlFilterMode,
          safeLimit,
          maxScanBytes,
          ftsBatchSize,
          yieldChunkSize,
          signal,
          createInProcessMatchVisitor()
        )
        if (!inProcRes.ftsFailed) {
          return {
            scannedBytes: inProcRes.scannedBytes,
            budgetExhausted: inProcRes.budgetExhausted,
            aborted: inProcRes.aborted,
          }
        }
      }
    }

    const pageSize =
      options?.scanChunkSize !== undefined && options.scanChunkSize > 0
        ? Math.floor(options.scanChunkSize)
        : sqlFilterMode === "js-unicode-lower"
          ? SEARCH_SCAN_UNICODE_PAGE_SIZE
          : SEARCH_SCAN_PAGE_SIZE

    const workerScanStream = this.openWorkerFallbackScanStream(
      trimmed,
      caseSensitive,
      sqlFilterMode,
      safeLimit,
      maxScanBytes,
      pageSize,
      signal,
      workerExtra
    )
    if (workerScanStream) {
      let workerEmitted = 0
      try {
        return await this.consumeWorkerSearchStream(
          workerScanStream,
          signal,
          (msg) => msg.matches ?? [],
          (row) => {
            workerEmitted++
            return visitor(row)
          }
        )
      } catch (err) {
        if (this.closed || signal?.aborted) {
          return {
            scannedBytes: 0,
            budgetExhausted: false,
            aborted: true,
          }
        }
        if (
          !(err instanceof SearchWorkerFallbackError && workerEmitted === 0)
        ) {
          throw err
        }
      }
    }

    return this.runInProcessFallbackScanAsync(
      sqlFilterMode,
      trimmed,
      needleCmp,
      caseSensitive,
      safeLimit,
      maxScanBytes,
      pageSize,
      signal,
      createInProcessMatchVisitor()
    )
  }

  querySearchIndex(
    needle: string,
    options?: SearchQueryOptions
  ): SearchCandidateRow[] {
    const rows: SearchCandidateRow[] = []
    this.forEachSearchCandidate(needle, options, (row) => {
      rows.push(row)
    })
    return rows
  }

  async querySearchIndexAsync(
    needle: string,
    options?: SearchQueryOptions
  ): Promise<SearchCandidateRow[]> {
    const rows: SearchCandidateRow[] = []
    await this.forEachSearchCandidateAsync(needle, options, (row) => {
      rows.push(row)
    })
    return rows
  }

  getTotalRevisionBytes(): number {
    const row = this.stmt(
      `SELECT COALESCE(SUM(bytes), 0) AS total_bytes
       FROM revisions INDEXED BY idx_revisions_fifo_bytes`
    ).get() as { total_bytes: number } | undefined
    return Number(row?.total_bytes ?? 0)
  }

  private createRevisionInTx(
    input: CreateRevisionInput & { includeContent: false },
    now: number
  ): RevisionSummaryRow | null
  private createRevisionInTx(
    input: CreateRevisionInput & { includeContent?: true },
    now: number
  ): RevisionRow | null
  private createRevisionInTx(
    input: CreateRevisionInput,
    now: number
  ): RevisionRow | RevisionSummaryRow | null
  private createRevisionInTx(
    input: CreateRevisionInput,
    now: number
  ): RevisionRow | RevisionSummaryRow | null {
    const includeContent = input.includeContent !== false
    const hash = input.contentHash ?? sha256(input.content)
    const metrics = computeRevisionMetrics({
      docPath: input.docPath,
      message: input.message,
      author: input.author,
      content: input.content,
    })
    const byteQuota =
      input.maxRevisionTotalBytes !== undefined &&
      input.maxRevisionTotalBytes > 0
        ? Math.floor(input.maxRevisionTotalBytes)
        : this.maxRevisionTotalBytes

    if (metrics.bytes > byteQuota) {
      throw new RevisionQuotaError(
        `Revision size (${metrics.bytes} bytes) exceeds revision storage quota (${byteQuota} bytes)`
      )
    }

    const latest = this.stmt(
      `SELECT id, doc_path, content_hash, message, author, created_at, bytes, lines
       FROM revisions
       WHERE doc_path = ?
       ORDER BY id DESC
       LIMIT 1`
    ).get(input.docPath) as LatestRevisionMetaRow | undefined

    if (latest && latest.content_hash === hash) {
      if (latest.message === input.message) {
        const latestSummary: RevisionSummaryRow = {
          id: Number(latest.id),
          doc_path: latest.doc_path,
          message: latest.message,
          author: latest.author,
          created_at: Number(latest.created_at),
          bytes: Number(latest.bytes),
          lines: Number(latest.lines),
        }
        if (!includeContent) {
          return latestSummary
        }
        return {
          ...latestSummary,
          content: input.content,
          content_hash: latest.content_hash,
        }
      }
      if (!input.force) {
        return null
      }
    }

    let totalBytes = this.getTotalRevisionBytes()
    if (totalBytes + metrics.bytes > byteQuota) {
      const oldestIter = this.stmt(
        `SELECT id, bytes FROM revisions INDEXED BY idx_revisions_fifo_bytes
         ORDER BY created_at ASC, id ASC`
      ).iterate() as IterableIterator<{ id: number; bytes: number }>
      const idsToDelete: number[] = []
      try {
        for (const oldRow of oldestIter) {
          idsToDelete.push(Number(oldRow.id))
          totalBytes -= Number(oldRow.bytes)
          if (totalBytes + metrics.bytes <= byteQuota) break
        }
      } finally {
        oldestIter.return?.()
      }
      const delById = this.stmt(`DELETE FROM revisions WHERE id = ?`)
      for (const oldId of idsToDelete) {
        delById.run(oldId)
      }
    }

    const res = this.stmt(
      `INSERT INTO revisions (doc_path, message, author, content, content_hash, created_at, bytes, lines)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      input.docPath,
      input.message,
      input.author,
      input.content,
      hash,
      now,
      metrics.bytes,
      metrics.lines
    )

    const insertedId = Number(res.lastInsertRowid)

    const perDocCutoff = this.stmt(
      `SELECT id FROM revisions WHERE doc_path = ? ORDER BY id DESC LIMIT 1 OFFSET ?`
    ).get(input.docPath, this.maxRevisionsPerDoc - 1) as
      | { id: number }
      | undefined
    if (perDocCutoff) {
      this.stmt(`DELETE FROM revisions WHERE doc_path = ? AND id < ?`).run(
        input.docPath,
        perDocCutoff.id
      )
    }

    const totalCutoff = this.stmt(
      `SELECT id FROM revisions ORDER BY id DESC LIMIT 1 OFFSET ?`
    ).get(this.maxTotalRevisions - 1) as { id: number } | undefined
    if (totalCutoff) {
      this.stmt(`DELETE FROM revisions WHERE id < ?`).run(totalCutoff.id)
    }

    const createdSummary: RevisionSummaryRow = {
      id: insertedId,
      doc_path: input.docPath,
      message: input.message,
      author: input.author,
      created_at: now,
      bytes: metrics.bytes,
      lines: metrics.lines,
    }
    if (!includeContent) {
      return createdSummary
    }
    return {
      ...createdSummary,
      content: input.content,
      content_hash: hash,
    }
  }

  createRevision(
    input: CreateRevisionInput & { includeContent: false }
  ): RevisionSummaryRow | null
  createRevision(
    input: CreateRevisionInput & { includeContent?: true }
  ): RevisionRow | null
  createRevision(
    input: CreateRevisionInput
  ): RevisionRow | RevisionSummaryRow | null
  createRevision(
    input: CreateRevisionInput
  ): RevisionRow | RevisionSummaryRow | null {
    assertValidAuthor(input.author)
    assertValidRevisionMessage(input.message)
    const now = Date.now()

    this.db.exec("BEGIN IMMEDIATE")
    try {
      const created = this.createRevisionInTx(input, now)
      this.db.exec("COMMIT")
      return created
    } catch (err) {
      this.db.exec("ROLLBACK")
      throw err
    }
  }

  listRevisions(docPath: string, limit = 50): RevisionSummaryRow[] {
    // Select precomputed metadata only so SQLite satisfies the query from
    // `idx_revisions_doc_summary` without touching the `content` column.
    const rows = this.stmt(
      `SELECT id,
              doc_path,
              author,
              message,
              created_at,
              bytes,
              lines
       FROM revisions
       WHERE doc_path = ?
       ORDER BY created_at DESC, id DESC
       LIMIT ?`
    ).all(docPath, limit) as unknown as RevisionSummaryRow[]

    return rows.map((row) => ({
      id: row.id,
      doc_path: row.doc_path,
      message: row.message,
      author: row.author,
      created_at: row.created_at,
      bytes: Number(row.bytes),
      lines: Number(row.lines),
    }))
  }

  countRevisions(docPath: string): number {
    const row = this.stmt(
      `SELECT COUNT(*) AS count FROM revisions WHERE doc_path = ?`
    ).get(docPath) as { count: number } | undefined
    return Number(row?.count ?? 0)
  }

  getRevision(id: number): RevisionRow | undefined {
    return this.stmt(`SELECT * FROM revisions WHERE id = ?`).get(id) as
      | RevisionRow
      | undefined
  }

  getYjsSnapshotWithMeta(docPath: string): YjsSnapshotRow | undefined {
    const row = this.stmt(
      `SELECT state, updated_at FROM yjs_snapshots WHERE doc_path = ?`
    ).get(docPath) as { state: Uint8Array; updated_at: number } | undefined
    if (!row) return undefined
    const state =
      row.state instanceof Uint8Array ? row.state : new Uint8Array(row.state)
    return { state, updated_at: Number(row.updated_at) }
  }

  getYjsSnapshot(docPath: string): Uint8Array | null {
    return this.getYjsSnapshotWithMeta(docPath)?.state ?? null
  }

  getYjsSnapshotLatestMeta(docPath: string): {
    latestUpdatedAt: number | null
    baseBytes: number
    deltaCount: number
  } | null {
    const baseRow = this.stmt(
      `SELECT updated_at, bytes FROM yjs_snapshots WHERE doc_path = ?`
    ).get(docPath) as { updated_at: number; bytes: number } | undefined
    const deltaRow = this.stmt(
      `SELECT MAX(created_at) AS max_created_at, COUNT(*) AS row_count
       FROM yjs_snapshot_updates INDEXED BY idx_yjs_snapshot_updates_doc_stats
       WHERE doc_path = ?`
    ).get(docPath) as
      | { max_created_at: number | null; row_count: number }
      | undefined
    const deltaCount = Number(deltaRow?.row_count ?? 0)
    if (!baseRow && deltaCount === 0) return null
    const baseUpdatedAt = baseRow ? Number(baseRow.updated_at) : null
    const maxDeltaCreatedAt =
      deltaRow?.max_created_at !== null &&
      deltaRow?.max_created_at !== undefined
        ? Number(deltaRow.max_created_at)
        : null
    let latestUpdatedAt = baseUpdatedAt
    if (
      maxDeltaCreatedAt !== null &&
      (latestUpdatedAt === null || maxDeltaCreatedAt > latestUpdatedAt)
    ) {
      latestUpdatedAt = maxDeltaCreatedAt
    }
    return {
      latestUpdatedAt,
      baseBytes: baseRow ? Number(baseRow.bytes) : 0,
      deltaCount,
    }
  }

  getYjsSnapshotWithUpdates(docPath: string): YjsSnapshotWithUpdates | null {
    const baseRow = this.getYjsSnapshotWithMeta(docPath)
    const updateRows = this.stmt(
      `SELECT id, update_blob, bytes, created_at
       FROM yjs_snapshot_updates
       WHERE doc_path = ?
       ORDER BY id ASC`
    ).all(docPath) as Array<{
      id: number
      update_blob: Uint8Array
      bytes: number
      created_at: number
    }>

    if (!baseRow && updateRows.length === 0) {
      return null
    }

    const updates: Uint8Array[] = []
    let deltaBytes = 0
    let latestUpdatedAt: number | null = baseRow ? baseRow.updated_at : null
    let maxDeltaId = 0
    for (const row of updateRows) {
      const blob =
        row.update_blob instanceof Uint8Array
          ? row.update_blob
          : new Uint8Array(row.update_blob)
      updates.push(blob)
      deltaBytes += blob.byteLength
      const rowId = Number(row.id)
      if (rowId > maxDeltaId) {
        maxDeltaId = rowId
      }
      const createdAt = Number(row.created_at)
      if (latestUpdatedAt === null || createdAt > latestUpdatedAt) {
        latestUpdatedAt = createdAt
      }
    }

    return {
      baseSnapshot: baseRow?.state ?? null,
      baseUpdatedAt: baseRow?.updated_at ?? null,
      updates,
      deltaBytes,
      latestUpdatedAt,
      maxDeltaId,
    }
  }

  getMaxYjsSnapshotUpdateId(docPath: string): number {
    return getMaxYjsSnapshotUpdateId((sql) => this.stmt(sql), docPath)
  }

  deleteYjsSnapshot(docPath: string): void {
    this.db.exec("BEGIN IMMEDIATE")
    try {
      this.stmt(`DELETE FROM yjs_snapshots WHERE doc_path = ?`).run(docPath)
      this.stmt(`DELETE FROM yjs_snapshot_updates WHERE doc_path = ?`).run(
        docPath
      )
      this.db.exec("COMMIT")
    } catch (err) {
      try {
        this.db.exec("ROLLBACK")
      } catch {
        // Transaction may already be rolled back by SQLite.
      }
      throw err
    }
  }

  getYjsSnapshotStats(docPath?: string): YjsSnapshotStats {
    if (docPath !== undefined) {
      const snapRow = this.stmt(
        `SELECT COALESCE(SUM(bytes), 0) AS total_bytes, COUNT(*) AS row_count
         FROM yjs_snapshots
         WHERE doc_path = ?`
      ).get(docPath) as { total_bytes: number; row_count: number } | undefined
      const deltaRow = this.stmt(
        `SELECT COALESCE(SUM(bytes), 0) AS total_bytes, COUNT(*) AS row_count
         FROM yjs_snapshot_updates INDEXED BY idx_yjs_snapshot_updates_doc_stats
         WHERE doc_path = ?`
      ).get(docPath) as { total_bytes: number; row_count: number } | undefined
      const snapshotBytes = Number(snapRow?.total_bytes ?? 0)
      const deltaBytes = Number(deltaRow?.total_bytes ?? 0)
      return {
        snapshotBytes,
        deltaBytes,
        totalBytes: snapshotBytes + deltaBytes,
        snapshotCount: Number(snapRow?.row_count ?? 0),
        deltaCount: Number(deltaRow?.row_count ?? 0),
      }
    }

    const snapRow = this.stmt(
      `SELECT COALESCE(SUM(bytes), 0) AS total_bytes, COUNT(*) AS row_count
       FROM yjs_snapshots INDEXED BY idx_yjs_snapshots_fifo_bytes`
    ).get() as { total_bytes: number; row_count: number } | undefined
    const deltaRow = this.stmt(
      `SELECT COALESCE(SUM(bytes), 0) AS total_bytes, COUNT(*) AS row_count
       FROM yjs_snapshot_updates INDEXED BY idx_yjs_snapshot_updates_doc_stats`
    ).get() as { total_bytes: number; row_count: number } | undefined
    const snapshotBytes = Number(snapRow?.total_bytes ?? 0)
    const deltaBytes = Number(deltaRow?.total_bytes ?? 0)
    return {
      snapshotBytes,
      deltaBytes,
      totalBytes: snapshotBytes + deltaBytes,
      snapshotCount: Number(snapRow?.row_count ?? 0),
      deltaCount: Number(deltaRow?.row_count ?? 0),
    }
  }

  private getOtherYjsStoredBytes(excludeDocPath: string): number {
    return getOtherYjsStoredBytes((sql) => this.stmt(sql), excludeDocPath)
  }

  private evictOldestYjsDocsInTx(
    excludeDocPath: string,
    bytesToFree: number
  ): number {
    return evictOldestYjsDocsInTx(
      (sql) => this.stmt(sql),
      excludeDocPath,
      bytesToFree
    )
  }

  saveYjsSnapshotFenced(
    docPath: string,
    state: Uint8Array,
    options?: SaveYjsSnapshotOptions
  ): SaveYjsSnapshotInTxResult {
    const quota =
      options?.maxTotalBytes !== undefined &&
      Number.isFinite(options.maxTotalBytes) &&
      options.maxTotalBytes >= 0
        ? Math.floor(options.maxTotalBytes)
        : this.maxYjsSnapshotTotalBytes
    const updatedAt =
      options?.updatedAt !== undefined && Number.isFinite(options.updatedAt)
        ? Math.trunc(options.updatedAt)
        : Date.now()

    return saveYjsSnapshotInTx(this.db, (sql) => this.stmt(sql), {
      docPath,
      state,
      quota,
      updatedAt,
      maxDeltaId: options?.maxDeltaId,
    })
  }

  saveYjsSnapshot(
    docPath: string,
    state: Uint8Array,
    options?: SaveYjsSnapshotOptions
  ): void {
    this.saveYjsSnapshotFenced(docPath, state, options)
  }

  appendYjsSnapshotUpdates(
    docPath: string,
    updates: readonly Uint8Array[],
    options?: AppendYjsSnapshotUpdatesOptions
  ): AppendYjsSnapshotUpdatesResult {
    const quota =
      options?.maxTotalBytes !== undefined &&
      Number.isFinite(options.maxTotalBytes) &&
      options.maxTotalBytes >= 0
        ? Math.floor(options.maxTotalBytes)
        : this.maxYjsSnapshotTotalBytes
    const maxDocBytes =
      options?.maxDocBytes !== undefined &&
      Number.isFinite(options.maxDocBytes) &&
      options.maxDocBytes >= 0
        ? Math.floor(options.maxDocBytes)
        : undefined
    const createdAt =
      options?.updatedAt !== undefined && Number.isFinite(options.updatedAt)
        ? Math.trunc(options.updatedAt)
        : Date.now()

    const nonEmpty: Uint8Array[] = []
    let appendedBytes = 0
    for (const update of updates) {
      if (update.byteLength > 0) {
        nonEmpty.push(update)
        appendedBytes += update.byteLength
      }
    }

    if (maxDocBytes !== undefined && appendedBytes > maxDocBytes) {
      throw new YjsSnapshotQuotaError(
        `Yjs update batch size (${appendedBytes} bytes) exceeds document size limit (${maxDocBytes} bytes)`
      )
    }
    if (appendedBytes > quota) {
      throw new YjsSnapshotQuotaError(
        `Yjs update batch size (${appendedBytes} bytes) exceeds snapshot storage quota (${quota} bytes)`
      )
    }

    this.db.exec("BEGIN IMMEDIATE")
    try {
      const baseRow = this.stmt(
        `SELECT bytes FROM yjs_snapshots WHERE doc_path = ?`
      ).get(docPath) as { bytes: number } | undefined
      const hasBase = baseRow !== undefined
      const baseBytes = Number(baseRow?.bytes ?? 0)

      const deltaRow = this.stmt(
        `SELECT COALESCE(SUM(bytes), 0) AS total_bytes, COUNT(*) AS delta_count
         FROM yjs_snapshot_updates INDEXED BY idx_yjs_snapshot_updates_doc_stats
         WHERE doc_path = ?`
      ).get(docPath) as { total_bytes: number; delta_count: number } | undefined
      const existingDeltaBytes = Number(deltaRow?.total_bytes ?? 0)
      const previousDeltaCount = Number(deltaRow?.delta_count ?? 0)

      const otherBytes = this.getOtherYjsStoredBytes(docPath)

      if (
        (options?.requireBase && !hasBase) ||
        (options?.minExistingDeltaCount !== undefined &&
          previousDeltaCount < options.minExistingDeltaCount)
      ) {
        const lastInsertedId = getMaxYjsSnapshotUpdateId(
          (sql) => this.stmt(sql),
          docPath
        )
        this.db.exec("COMMIT")
        const existingDocBytes = baseBytes + existingDeltaBytes
        return {
          appendedCount: 0,
          appendedBytes: 0,
          baseBytes,
          hasBase,
          previousDeltaCount,
          totalDeltaBytes: existingDeltaBytes,
          deltaCount: previousDeltaCount,
          totalDocBytes: existingDocBytes,
          totalBytes: otherBytes + existingDocBytes,
          baseEvicted: true,
          lastInsertedId,
        }
      }

      if (nonEmpty.length === 0) {
        const lastInsertedId = getMaxYjsSnapshotUpdateId(
          (sql) => this.stmt(sql),
          docPath
        )
        this.db.exec("COMMIT")
        const existingDocBytes = baseBytes + existingDeltaBytes
        return {
          appendedCount: 0,
          appendedBytes: 0,
          baseBytes,
          hasBase,
          previousDeltaCount,
          totalDeltaBytes: existingDeltaBytes,
          deltaCount: previousDeltaCount,
          totalDocBytes: existingDocBytes,
          totalBytes: otherBytes + existingDocBytes,
          baseEvicted: false,
          lastInsertedId,
        }
      }

      const nextDeltaBytes = existingDeltaBytes + appendedBytes
      const nextDocBytes = baseBytes + nextDeltaBytes
      if (maxDocBytes !== undefined && nextDocBytes > maxDocBytes) {
        throw new YjsSnapshotQuotaError(
          `Yjs snapshot size (${nextDocBytes} bytes) exceeds document size limit (${maxDocBytes} bytes)`
        )
      }
      if (nextDocBytes > quota) {
        throw new YjsSnapshotQuotaError(
          `Yjs snapshot size (${nextDocBytes} bytes) exceeds snapshot storage quota (${quota} bytes)`
        )
      }

      let totalBytes = otherBytes + nextDocBytes
      if (totalBytes > quota) {
        const freedBytes = this.evictOldestYjsDocsInTx(
          docPath,
          totalBytes - quota
        )
        totalBytes -= freedBytes
      }

      const insertStmt = this.stmt(
        `INSERT INTO yjs_snapshot_updates (doc_path, update_blob, bytes, created_at)
         VALUES (?, ?, ?, ?)`
      )
      let lastInsertedId = 0
      for (const update of nonEmpty) {
        const info = insertStmt.run(docPath, update, update.byteLength, createdAt)
        lastInsertedId = Number(info.lastInsertRowid)
      }

      this.db.exec("COMMIT")
      return {
        appendedCount: nonEmpty.length,
        appendedBytes,
        baseBytes,
        hasBase,
        previousDeltaCount,
        totalDeltaBytes: nextDeltaBytes,
        deltaCount: previousDeltaCount + nonEmpty.length,
        totalDocBytes: nextDocBytes,
        totalBytes,
        baseEvicted: false,
        lastInsertedId,
      }
    } catch (err) {
      try {
        this.db.exec("ROLLBACK")
      } catch {
        // Transaction may already be rolled back by SQLite.
      }
      throw err
    }
  }

  hasTyperProfile(id: string): boolean {
    const row = this.stmt(
      `SELECT 1 AS found FROM typer_profiles WHERE id = ?`
    ).get(id) as { found: number } | undefined
    return Boolean(row)
  }

  countTyperProfiles(): number {
    const row = this.stmt(
      `SELECT COUNT(*) AS total FROM typer_profiles`
    ).get() as { total: number } | undefined
    return Number(row?.total ?? 0)
  }

  listTyperProfiles(): TyperProfileRow[] {
    return this.stmt(
      `SELECT * FROM typer_profiles ORDER BY active DESC, updated_at DESC`
    ).all() as unknown as TyperProfileRow[]
  }

  listTyperProfileSummaries(): TyperProfileSummaryRow[] {
    const rows = this.stmt(
      `SELECT id, name, summary_json, active, updated_at
       FROM typer_profiles
       ORDER BY active DESC, updated_at DESC`
    ).all() as unknown as TyperProfileSummaryRow[]

    const missing = rows.filter((row) => !row.summary_json)
    if (missing.length > 0) {
      const selectRaw = this.db.prepare(
        `SELECT json_data FROM typer_profiles WHERE id = ?`
      )
      const updateSummary = this.db.prepare(
        `UPDATE typer_profiles SET summary_json = ? WHERE id = ?`
      )
      this.db.exec("BEGIN IMMEDIATE")
      try {
        for (const row of missing) {
          const raw = selectRaw.get(row.id) as { json_data: string } | undefined
          if (!raw) continue
          const summaryJson = buildTyperSummaryJson(row.id, row.name, raw.json_data)
          updateSummary.run(summaryJson, row.id)
          row.summary_json = summaryJson
        }
        this.db.exec("COMMIT")
      } catch (err) {
        this.db.exec("ROLLBACK")
        throw err
      }
    }

    return rows
  }

  getTotalTyperProfileBytes(excludeId?: string): number {
    const row = (
      excludeId !== undefined
        ? this.stmt(
            `SELECT COALESCE(
               SUM(
                 OCTET_LENGTH(id) +
                 OCTET_LENGTH(name) +
                 OCTET_LENGTH(json_data) +
                 COALESCE(OCTET_LENGTH(summary_json), 0)
               ),
               0
             ) AS total_bytes
             FROM typer_profiles
             WHERE id <> ?`
          ).get(excludeId)
        : this.stmt(
            `SELECT COALESCE(
               SUM(
                 OCTET_LENGTH(id) +
                 OCTET_LENGTH(name) +
                 OCTET_LENGTH(json_data) +
                 COALESCE(OCTET_LENGTH(summary_json), 0)
               ),
               0
             ) AS total_bytes
             FROM typer_profiles`
          ).get()
    ) as { total_bytes: number } | undefined
    return Number(row?.total_bytes ?? 0)
  }

  upsertTyperProfile(input: {
    id: string
    name: string
    jsonData: string
    summaryJson?: string
    active?: boolean
  }): { active: boolean; updatedAt: number } {
    if (
      typeof input.id !== "string" ||
      input.id.length === 0 ||
      Buffer.byteLength(input.id, "utf8") > MAX_TYPER_PROFILE_ID_BYTES
    ) {
      throw new ValidationError(
        `TypeR profile ID must be between 1 and ${MAX_TYPER_PROFILE_ID_BYTES} bytes`,
        "TYPER_PROFILE_ID_TOO_LONG"
      )
    }
    if (
      typeof input.name !== "string" ||
      Buffer.byteLength(input.name, "utf8") > MAX_TYPER_PROFILE_NAME_BYTES
    ) {
      throw new ValidationError(
        `TypeR profile name exceeds maximum length of ${MAX_TYPER_PROFILE_NAME_BYTES} bytes`,
        "TYPER_PROFILE_NAME_TOO_LONG"
      )
    }
    const summaryJson =
      input.summaryJson ??
      buildTyperSummaryJson(input.id, input.name, input.jsonData)
    const entryBytes = computeTyperProfileStoredBytes({
      id: input.id,
      name: input.name,
      jsonData: input.jsonData,
      summaryJson,
    })
    const quota = this.maxTyperProfileTotalBytes
    if (entryBytes > quota) {
      throw new TyperProfileQuotaError(
        `TypeR profile size (${entryBytes} bytes) exceeds profile storage quota (${quota} bytes)`
      )
    }

    const updatedAt = Date.now()
    let active = Boolean(input.active)
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const otherBytes = this.getTotalTyperProfileBytes(input.id)
      if (otherBytes + entryBytes > quota) {
        throw new TyperProfileQuotaError(
          `TypeR profile storage quota exceeded (${otherBytes + entryBytes} > ${quota} bytes)`
        )
      }
      if (input.active) {
        this.db.exec(`UPDATE typer_profiles SET active = 0`)
      }
      this.stmt(
        `INSERT INTO typer_profiles (id, name, json_data, summary_json, active, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           json_data = excluded.json_data,
           summary_json = excluded.summary_json,
           active = CASE WHEN excluded.active = 1 THEN 1 ELSE typer_profiles.active END,
           updated_at = excluded.updated_at`
      ).run(
        input.id,
        input.name,
        input.jsonData,
        summaryJson,
        input.active ? 1 : 0,
        updatedAt
      )
      if (!active) {
        const stored = this.stmt(
          `SELECT active FROM typer_profiles WHERE id = ?`
        ).get(input.id) as { active: number } | undefined
        active = stored?.active === 1
      }
      this.db.exec("COMMIT")
      return { active, updatedAt }
    } catch (err) {
      this.db.exec("ROLLBACK")
      throw err
    }
  }

  activateTyperProfile(id: string): boolean {
    const existing = this.stmt(
      `SELECT id FROM typer_profiles WHERE id = ?`
    ).get(id) as { id: string } | undefined
    if (!existing) return false
    this.db.exec(`UPDATE typer_profiles SET active = 0`)
    this.stmt(`UPDATE typer_profiles SET active = 1 WHERE id = ?`).run(id)
    return true
  }

  deleteTyperProfile(id: string): void {
    this.stmt(`DELETE FROM typer_profiles WHERE id = ?`).run(id)
  }

  listPluginConfigs(): PluginConfigRow[] {
    return this.stmt(`SELECT * FROM plugin_configs`).all() as unknown as PluginConfigRow[]
  }

  upsertPluginConfig(
    pluginId: string,
    enabled: boolean,
    settingsJson?: string
  ): void {
    this.stmt(
      `INSERT INTO plugin_configs (plugin_id, enabled, settings_json)
       VALUES (?, ?, ?)
       ON CONFLICT(plugin_id) DO UPDATE SET
         enabled = excluded.enabled,
         settings_json = COALESCE(?, plugin_configs.settings_json)`
    ).run(
        pluginId,
        enabled ? 1 : 0,
        settingsJson ?? "{}",
        settingsJson ?? null
      )
  }
}
