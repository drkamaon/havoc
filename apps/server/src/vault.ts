import { createHash, randomUUID } from "node:crypto"
import type { Dirent, Stats } from "node:fs"
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rmdir,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises"
import path from "node:path"
import {
  isComicScript,
  normalizeNewlines,
  parseFrontmatter,
  parseTyperExport,
} from "@havoc/shared"
import {
  assertValidAuthor,
  assertValidRevisionMessage,
  DEFAULT_SEARCH_MAX_DOCS,
  DEFAULT_SEARCH_MAX_SCAN_BYTES,
  TyperProfileQuotaError,
  type DocumentKind,
  type HavocDatabase,
  type RevisionSummaryRow,
  type SearchContentEntry,
  type UpsertDocumentInput,
} from "./db.js"
import {
  decodeDiskTextWithMeta,
  defaultDiskTextFormat,
  detectDiskTextFormat,
  diskBytesSha256,
  serializeDiskText,
  type DiskTextFormat,
} from "./diskFormat.js"

import {
  DEFAULT_SEARCH_MAX_MATCHES,
  extractMatchesFromContent,
  type VaultSearchMatch,
  type VaultSearchResult,
} from "./searchMatches.js"

export type { VaultSearchMatch, VaultSearchResult }

export interface VaultTreeNode {
  name: string
  path: string
  kind: "folder" | "doc" | "asset"
  docKind?: DocumentKind
  children?: VaultTreeNode[]
}

export interface VaultTreeWithMeta {
  tree: VaultTreeNode[]
  etag: string
  version: number
  jsonBuffer: Buffer
}

export interface BuildVaultTreeOptions {
  statTtlMs?: number
  forceStat?: boolean
}

const ASSET_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".svg",
])

const DEFAULT_FS_CONCURRENCY = 8
const DEFAULT_SEARCH_SYNC_TTL_MS = 30_000
const DEFAULT_SEARCH_FULL_STAT_INTERVAL_MS = 5 * 60_000
export const DEFAULT_VAULT_TREE_STAT_TTL_MS = 5_000
export const ASSET_INDEX_WALK_COOLDOWN_MS = 15_000
export const MAX_VAULT_PATH_DEPTH = 12
const DEFAULT_MAX_VAULT_DIRECTORIES = 500
const DEFAULT_VAULT_DIRS = new Set(["chapters", "notes", "assets"])
const UPLOAD_TEMP_PREFIX = ".havoc-upload-"
const UPLOAD_TEMP_SUFFIX = ".tmp"

export interface VaultQuotaLimits {
  maxVaultDocuments: number
  maxVaultAssets: number
  maxVaultDirectories?: number
  maxVaultTotalBytes: number
}

interface VaultUsageSnapshot {
  documents: Map<string, number>
  assets: Map<string, number>
  directories: Set<string>
  totalBytes: number
}

interface VaultAssetIndex {
  byBasename: Map<string, string>
  byRelPath: Map<string, string>
  pendingDuringWalk: Map<string, string>
  hits: number
  misses: number
  walks: number
  lastWalkAt: number
  inFlightWalk: Promise<void> | null
}

interface CachedSearchDirEntry {
  relPath: string
  absPath: string
  mtimeMs: number
  childDirs: string[]
  mdFiles: Array<{ rel: string; abs: string }>
}

interface SearchSyncState {
  lastSyncedAt: number | null
  lastFullStatAt: number | null
  syncCount: number
  inFlightSync: Promise<void> | null
  inFlightForced: boolean
  lastWriteGen: number
  dirCache: Map<string, CachedSearchDirEntry>
  dirCacheSkippedAssets: boolean
}

interface VaultWriteEvent {
  gen: number
  parentDir: string | null
  affectsTree: boolean
}

interface CachedVaultDirEntry {
  relPath: string
  absPath: string
  mtimeMs: number
  childDirs: Array<{ name: string; relPath: string }>
  fileNodes: VaultTreeNode[]
  docFiles: Map<string, number>
  assetFiles: Map<string, number>
  otherBytes: number
}

const EMPTY_VAULT_TREE_JSON_BUFFER = Buffer.from('{"tree":[]}', "utf8")

interface VaultTreeCache {
  dirs: Map<string, CachedVaultDirEntry>
  lastWriteGen: number
  lastStatAt: number | null
  startedSeq: number
  treeVersion: number
  treeHash: string
  tree: VaultTreeNode[]
  etag: string
  jsonBuffer: Buffer
  inFlight: {
    promise: Promise<VaultTreeWithMeta>
    startedWriteGen: number
    forceStat: boolean
    statTtlMs: number
    runSeq: number
  } | null
}

const MAX_VAULT_WRITE_LOG = 128

interface VaultQuotaLedger {
  reservedDocs: number
  reservedAssets: number
  reservedBytes: number
  reservedDirectories: Map<string, number>
  activeWrites: number
}

const vaultUsageByRoot = new Map<string, VaultUsageSnapshot>()
const vaultQuotaLedgerByRoot = new Map<string, VaultQuotaLedger>()
const vaultWriteGenByRoot = new Map<string, number>()
const vaultWriteLogByRoot = new Map<string, VaultWriteEvent[]>()
const inFlightUsageScans = new Map<string, Promise<VaultUsageSnapshot>>()
const vaultWriteLocks = new Map<string, Promise<void>>()
const vaultPathLocks = new Map<string, Promise<void>>()
const activeAssetUploadTempPaths = new Set<string>()
const assetIndexByVault = new Map<string, VaultAssetIndex>()
const searchSyncStateByDb = new WeakMap<
  HavocDatabase,
  Map<string, SearchSyncState>
>()
const vaultTreeCacheByDb = new WeakMap<
  HavocDatabase,
  Map<string, VaultTreeCache>
>()

function effectiveMaxVaultDirectories(limits: VaultQuotaLimits): number {
  return limits.maxVaultDirectories !== undefined &&
    limits.maxVaultDirectories > 0
    ? limits.maxVaultDirectories
    : DEFAULT_MAX_VAULT_DIRECTORIES
}

function ancestorDirRelPaths(cleanRel: string): string[] {
  const segments = cleanRel.split("/")
  const dirs: string[] = []
  for (let i = 0; i < segments.length - 1; i++) {
    dirs.push(i === 0 ? segments[0]! : `${dirs[i - 1]}/${segments[i]}`)
  }
  return dirs
}

function countUnrecordedReservedDirectories(
  usage: VaultUsageSnapshot,
  ledger: VaultQuotaLedger | undefined
): number {
  if (!ledger || ledger.reservedDirectories.size === 0) return 0
  let count = 0
  for (const dir of ledger.reservedDirectories.keys()) {
    if (!usage.directories.has(dir)) {
      count++
    }
  }
  return count
}

function getOrCreateQuotaLedger(rootAbs: string): VaultQuotaLedger {
  let ledger = vaultQuotaLedgerByRoot.get(rootAbs)
  if (!ledger) {
    ledger = {
      reservedDocs: 0,
      reservedAssets: 0,
      reservedBytes: 0,
      reservedDirectories: new Map(),
      activeWrites: 0,
    }
    vaultQuotaLedgerByRoot.set(rootAbs, ledger)
  }
  return ledger
}

function hasActiveQuotaReservations(rootAbs: string): boolean {
  const ledger = vaultQuotaLedgerByRoot.get(rootAbs)
  return Boolean(
    ledger &&
      (ledger.activeWrites > 0 ||
        ledger.reservedDocs > 0 ||
        ledger.reservedAssets > 0 ||
        ledger.reservedBytes > 0 ||
        ledger.reservedDirectories.size > 0)
  )
}

function maybeCleanupQuotaLedger(
  rootAbs: string,
  ledger: VaultQuotaLedger
): void {
  if (
    ledger.activeWrites === 0 &&
    ledger.reservedDocs === 0 &&
    ledger.reservedAssets === 0 &&
    ledger.reservedBytes === 0 &&
    ledger.reservedDirectories.size === 0
  ) {
    vaultQuotaLedgerByRoot.delete(rootAbs)
  }
}

export function getVaultQuotaReservationStats(vaultDir: string): {
  reservedDocs: number
  reservedAssets: number
  reservedBytes: number
  activeWrites: number
} {
  const rootAbs = canonicalVaultRoot(vaultDir)
  const ledger = vaultQuotaLedgerByRoot.get(rootAbs)
  return ledger
    ? {
        reservedDocs: ledger.reservedDocs,
        reservedAssets: ledger.reservedAssets,
        reservedBytes: ledger.reservedBytes,
        activeWrites: ledger.activeWrites,
      }
    : { reservedDocs: 0, reservedAssets: 0, reservedBytes: 0, activeWrites: 0 }
}

function normalizePathLockKey(rootAbs: string, cleanRel: string): string {
  const relKey =
    process.platform === "win32" ? cleanRel.toLowerCase() : cleanRel
  return `${rootAbs}\0${relKey}`
}

/**
 * Last content Havoc itself wrote to each document file. Only the write
 * function below updates it (inside the path lock), so autosave can tell
 * outside edits apart from Havoc's own writes. Bounded; an evicted entry falls
 * back to the persisted hash in `document_disk_hash`.
 */
const MAX_WRITE_RECORD_BYTES = 32 * 1024 * 1024
const vaultWriteRecords = new Map<string, Buffer>()
const vaultWriteSeqs = new Map<string, number>()
let vaultWriteRecordBytes = 0
let vaultWriteSeqCounter = 0

function setVaultWriteBytes(key: string, bytes: Buffer): void {
  const prev = vaultWriteRecords.get(key)
  if (prev !== undefined) {
    vaultWriteRecordBytes -= prev.length
    vaultWriteRecords.delete(key)
  }
  vaultWriteRecords.set(key, bytes)
  vaultWriteRecordBytes += bytes.length
  for (const [oldKey, oldBytes] of vaultWriteRecords) {
    if (vaultWriteRecordBytes <= MAX_WRITE_RECORD_BYTES || oldKey === key) break
    vaultWriteRecords.delete(oldKey)
    vaultWriteRecordBytes -= oldBytes.length
  }
}

function bumpVaultWriteSeq(key: string): void {
  vaultWriteSeqs.set(key, ++vaultWriteSeqCounter)
}

function clearVaultWriteRecord(rootAbs: string, cleanRel: string): void {
  const key = normalizePathLockKey(rootAbs, cleanRel)
  const prev = vaultWriteRecords.get(key)
  if (prev !== undefined) {
    vaultWriteRecordBytes -= prev.length
    vaultWriteRecords.delete(key)
  }
  vaultWriteSeqs.set(key, ++vaultWriteSeqCounter)
}

/** Simulates a server restart: forgets what this process wrote. */
export function resetVaultWriteRecordsForRestart(): void {
  vaultWriteRecords.clear()
  vaultWriteSeqs.clear()
  vaultWriteRecordBytes = 0
}

/** Changes whenever Havoc writes (or deletes) the document file. */
export function getVaultWriteSeq(vaultDir: string, relPath: string): number {
  const key = normalizePathLockKey(canonicalVaultRoot(vaultDir), relPath)
  return vaultWriteSeqs.get(key) ?? 0
}

/** Thrown when autosave must leave the file alone and try again later. */
export class ExternalEditGuardError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message)
    this.name = "ExternalEditGuardError"
  }
}

async function withVaultPathLock<T>(
  rootAbs: string,
  cleanRel: string,
  fn: () => Promise<T>
): Promise<T> {
  const key = normalizePathLockKey(rootAbs, cleanRel)
  const prev = vaultPathLocks.get(key) ?? Promise.resolve()
  let release!: () => void
  const next = new Promise<void>((resolve) => {
    release = resolve
  })
  const chained = prev.then(() => next)
  vaultPathLocks.set(key, chained)
  await prev
  try {
    return await fn()
  } finally {
    release()
    if (vaultPathLocks.get(key) === chained) {
      vaultPathLocks.delete(key)
    }
  }
}

async function withVaultWriteLockByRoot<T>(
  key: string,
  fn: () => Promise<T>
): Promise<T> {
  const prev = vaultWriteLocks.get(key) ?? Promise.resolve()
  let release!: () => void
  const next = new Promise<void>((resolve) => {
    release = resolve
  })
  const chained = prev.then(() => next)
  vaultWriteLocks.set(key, chained)
  await prev
  try {
    return await fn()
  } finally {
    release()
    if (vaultWriteLocks.get(key) === chained) {
      vaultWriteLocks.delete(key)
    }
  }
}

/**
 * Serializes mutating vault operations (quota checks, writes, deletes, and
 * usage-cache updates) per canonical vault root so concurrent requests cannot
 * race past `maxVaultDocuments`, `maxVaultAssets`, or `maxVaultTotalBytes`.
 */
export async function withVaultWriteLock<T>(
  vaultDir: string,
  fn: () => Promise<T>
): Promise<T> {
  const key = await canonicalVaultRootAsync(vaultDir)
  return withVaultWriteLockByRoot(key, fn)
}

function getOrCreateAssetIndex(rootAbs: string): VaultAssetIndex {
  let idx = assetIndexByVault.get(rootAbs)
  if (!idx) {
    idx = {
      byBasename: new Map(),
      byRelPath: new Map(),
      pendingDuringWalk: new Map(),
      hits: 0,
      misses: 0,
      walks: 0,
      lastWalkAt: 0,
      inFlightWalk: null,
    }
    assetIndexByVault.set(rootAbs, idx)
  }
  return idx
}

function registerAssetInIndex(
  rootAbs: string,
  relPath: string,
  absPath: string,
  overwrite = true
): void {
  const cleanRel = relPath.replace(/\\/g, "/")
  const base = path.posix.basename(cleanRel)
  if (!base || base.startsWith(".")) return
  if (!ASSET_EXTENSIONS.has(path.extname(base).toLowerCase())) return
  const idx = getOrCreateAssetIndex(rootAbs)
  idx.byRelPath.set(cleanRel, absPath)
  if (overwrite || !idx.byBasename.has(base)) {
    idx.byBasename.set(base, absPath)
  }
  if (idx.inFlightWalk) {
    idx.pendingDuringWalk.set(cleanRel, absPath)
  }
}

function removeStaleAssetFromIndex(
  idx: VaultAssetIndex,
  base: string,
  normRel: string | null,
  staleAbs: string
): void {
  if (normRel && idx.byRelPath.get(normRel) === staleAbs) {
    idx.byRelPath.delete(normRel)
  }
  if (idx.byBasename.get(base) === staleAbs) {
    idx.byBasename.delete(base)
  }
}

export function registerVaultAssetPath(
  vaultDir: string,
  relPath: string,
  absPath: string
): void {
  const rootAbs = canonicalVaultRoot(vaultDir)
  registerAssetInIndex(rootAbs, relPath, absPath, true)
}

export function invalidateVaultAssetIndex(vaultDir: string): void {
  const rootAbs = canonicalVaultRoot(vaultDir)
  assetIndexByVault.delete(rootAbs)
}

export function getAssetIndexStats(vaultDir: string): {
  hits: number
  misses: number
  walks: number
  size: number
} {
  const rootAbs = canonicalVaultRoot(vaultDir)
  const idx = assetIndexByVault.get(rootAbs)
  return idx
    ? {
        hits: idx.hits,
        misses: idx.misses,
        walks: idx.walks,
        size: idx.byRelPath.size,
      }
    : { hits: 0, misses: 0, walks: 0, size: 0 }
}

function getSearchSyncState(
  db: HavocDatabase,
  rootAbs: string
): SearchSyncState | undefined {
  return searchSyncStateByDb.get(db)?.get(rootAbs)
}

function getOrCreateSearchSyncState(
  db: HavocDatabase,
  rootAbs: string
): SearchSyncState {
  let byVault = searchSyncStateByDb.get(db)
  if (!byVault) {
    byVault = new Map()
    searchSyncStateByDb.set(db, byVault)
  }
  let state = byVault.get(rootAbs)
  if (!state) {
    state = {
      lastSyncedAt: null,
      lastFullStatAt: null,
      syncCount: 0,
      inFlightSync: null,
      inFlightForced: false,
      lastWriteGen: -1,
      dirCache: new Map(),
      dirCacheSkippedAssets: true,
    }
    byVault.set(rootAbs, state)
  }
  return state
}

export function getSearchSyncStats(
  vaultDir: string,
  db: HavocDatabase
): { lastSyncedAt: number | null; syncCount: number } {
  const rootAbs = canonicalVaultRoot(vaultDir)
  const state = getSearchSyncState(db, rootAbs)
  return state
    ? { lastSyncedAt: state.lastSyncedAt, syncCount: state.syncCount }
    : { lastSyncedAt: null, syncCount: 0 }
}

function parentDirRelPath(relPath: string): string {
  const clean = relPath.replace(/\\/g, "/")
  const idx = clean.lastIndexOf("/")
  return idx === -1 ? "" : clean.slice(0, idx)
}

function getVaultWriteGen(rootAbs: string): number {
  return vaultWriteGenByRoot.get(rootAbs) ?? 0
}

function bumpVaultWriteGen(
  rootAbs: string,
  relPath?: string,
  affectsTree = true
): void {
  const nextGen = getVaultWriteGen(rootAbs) + 1
  vaultWriteGenByRoot.set(rootAbs, nextGen)
  let log = vaultWriteLogByRoot.get(rootAbs)
  if (!log) {
    log = []
    vaultWriteLogByRoot.set(rootAbs, log)
  }
  log.push({
    gen: nextGen,
    parentDir: relPath !== undefined ? parentDirRelPath(relPath) : null,
    affectsTree,
  })
  if (log.length > MAX_VAULT_WRITE_LOG) {
    log.splice(0, log.length - MAX_VAULT_WRITE_LOG)
  }
}

function recordDirectoriesUsage(
  rootAbs: string,
  dirRelPaths: readonly string[]
): void {
  const usage = vaultUsageByRoot.get(rootAbs)
  if (!usage) return
  for (const dir of dirRelPaths) {
    if (dir) usage.directories.add(dir)
  }
}

function recordDocumentUsage(
  rootAbs: string,
  relPath: string,
  nextBytes: number,
  affectsTree = true
): void {
  bumpVaultWriteGen(rootAbs, relPath, affectsTree)
  const usage = vaultUsageByRoot.get(rootAbs)
  if (!usage) return
  for (const dir of ancestorDirRelPaths(relPath)) {
    usage.directories.add(dir)
  }
  const prev = usage.documents.get(relPath) ?? 0
  usage.documents.set(relPath, nextBytes)
  usage.totalBytes = Math.max(0, usage.totalBytes - prev + nextBytes)
}

function deleteDocumentUsage(
  rootAbs: string,
  relPath: string,
  prunedDirs: readonly string[] = []
): void {
  const topmostPruned =
    prunedDirs.length > 0 ? prunedDirs[prunedDirs.length - 1] : undefined
  bumpVaultWriteGen(rootAbs, topmostPruned ?? relPath)
  const usage = vaultUsageByRoot.get(rootAbs)
  if (!usage) return
  const prev = usage.documents.get(relPath)
  if (prev !== undefined) {
    usage.documents.delete(relPath)
    usage.totalBytes = Math.max(0, usage.totalBytes - prev)
  }
  for (const dir of prunedDirs) {
    usage.directories.delete(dir)
  }
}

function recordAssetUsage(
  rootAbs: string,
  relPath: string,
  nextBytes: number
): void {
  bumpVaultWriteGen(rootAbs, relPath)
  const usage = vaultUsageByRoot.get(rootAbs)
  if (!usage) return
  for (const dir of ancestorDirRelPaths(relPath)) {
    usage.directories.add(dir)
  }
  const prev = usage.assets.get(relPath) ?? 0
  usage.assets.set(relPath, nextBytes)
  usage.totalBytes = Math.max(0, usage.totalBytes - prev + nextBytes)
}

export function recordVaultAssetWrite(
  vaultDir: string,
  relPath: string,
  absPath: string,
  bytes: number
): void {
  const rootAbs = canonicalVaultRoot(vaultDir)
  recordAssetUsage(rootAbs, relPath, bytes)
  registerAssetInIndex(rootAbs, relPath, absPath, true)
}

export class VaultError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = "VaultError"
    this.status = status
    this.code = code
  }
}

function invalidPath(reason?: string): VaultError {
  return new VaultError(
    400,
    "INVALID_PATH",
    reason ? `Invalid vault path (${reason})` : "Invalid vault path"
  )
}

/**
 * Normalises a user supplied vault-relative path and rejects anything that must
 * never reach the filesystem: absolute paths, drive prefixes, null bytes, `..`
 * traversal and every dot-prefixed segment (`.env`, `.git`, `.havoc`, ...).
 */
export function normalizeRelPath(inputPath: string): string {
  if (typeof inputPath !== "string" || inputPath.length === 0) {
    throw invalidPath("empty")
  }
  if (inputPath.includes("\0")) {
    throw invalidPath("null byte")
  }
  const forward = inputPath.replace(/\\/g, "/").replace(/^\/+/, "")
  if (/^[a-zA-Z]:/.test(forward)) {
    throw invalidPath("absolute drive path")
  }

  // Check the raw segments before `posix.normalize` collapses `.`/`..`, so
  // hidden files cannot hide behind a redundant traversal segment.
  const rawSegments = forward.split("/")
  if (rawSegments.some((segment) => segment.startsWith("."))) {
    throw invalidPath("hidden or relative segment")
  }

  const normalized = path.posix.normalize(forward)
  if (
    !normalized ||
    normalized === "." ||
    normalized.startsWith("..") ||
    normalized.split("/").includes("..")
  ) {
    throw invalidPath("escapes vault root")
  }
  const segmentCount = normalized.split("/").filter(Boolean).length
  if (segmentCount > MAX_VAULT_PATH_DEPTH) {
    throw invalidPath(`exceeds maximum path depth (${MAX_VAULT_PATH_DEPTH})`)
  }
  return normalized
}

export function requireMarkdownPath(rawPath: string): string {
  const clean = normalizeRelPath(rawPath)
  if (!clean.toLowerCase().endsWith(".md")) {
    throw new VaultError(
      400,
      "INVALID_MARKDOWN_PATH",
      "Invalid document path (expected .md)"
    )
  }
  return clean
}

function isPathInside(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

function hasDotSegmentRelativeTo(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  if (!rel) return false
  return rel
    .split(/[\\/]+/)
    .filter(Boolean)
    .some((segment) => segment.startsWith("."))
}

function canonicalizeIfExists(target: string): string | null {
  try {
    return realpathSync.native(target)
  } catch {
    return null
  }
}

async function canonicalizeIfExistsAsync(
  target: string
): Promise<string | null> {
  try {
    return await realpath(target)
  } catch {
    return null
  }
}

/**
 * Resolves the canonical (symlink free) vault root. A not-yet-created vault
 * keeps its lexical path so first boot can still create it.
 */
function canonicalVaultRoot(vaultDir: string): string {
  const resolved = path.resolve(vaultDir)
  return canonicalizeIfExists(resolved) ?? resolved
}

async function canonicalVaultRootAsync(vaultDir: string): Promise<string> {
  const resolved = path.resolve(vaultDir)
  return (await canonicalizeIfExistsAsync(resolved)) ?? resolved
}

interface SafeLstatResult {
  stat: Stats | null
  missing: boolean
  inaccessible: boolean
}

function lstatSafe(target: string): SafeLstatResult {
  try {
    return { stat: lstatSync(target), missing: false, inaccessible: false }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { stat: null, missing: true, inaccessible: false }
    }
    return { stat: null, missing: false, inaccessible: true }
  }
}

async function lstatSafeAsync(target: string): Promise<SafeLstatResult> {
  try {
    return { stat: await lstat(target), missing: false, inaccessible: false }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { stat: null, missing: true, inaccessible: false }
    }
    return { stat: null, missing: false, inaccessible: true }
  }
}

/**
 * Walks every path segment inside `root` with `lstatSync`, rejecting every
 * symbolic link (even in-vault symlinks to `.env` or `.havoc/havoc.db`).
 * Then canonicalises the deepest existing ancestor, verifies containment inside
 * `root`, and rejects any canonical dot-prefixed relative segment.
 */
function canonicalizeContainedPath(root: string, cleanRel: string): string {
  const segments = cleanRel.split("/")
  const rootLstat = lstatSafe(root)
  if (rootLstat.inaccessible) {
    throw new VaultError(
      403,
      "PATH_NOT_ACCESSIBLE",
      "Vault path is not accessible"
    )
  }
  if (rootLstat.missing) {
    // Vault root does not exist yet: keep the lexical path, it is created on
    // the first write.
    const target = path.resolve(root, ...segments)
    if (!isPathInside(root, target) || hasDotSegmentRelativeTo(root, target)) {
      throw new VaultError(
        403,
        "PATH_ESCAPES_VAULT",
        "Path escapes vault directory"
      )
    }
    return target
  }
  if (rootLstat.stat?.isSymbolicLink()) {
    throw new VaultError(
      403,
      "SYMLINK_FORBIDDEN",
      "Path escapes vault directory: symbolic links are not allowed"
    )
  }

  let current = root
  let deepestExisting = root
  let pending: string[] = []

  for (let i = 0; i < segments.length; i++) {
    current = path.join(current, segments[i])
    const { stat, missing, inaccessible } = lstatSafe(current)
    if (inaccessible) {
      throw new VaultError(
        403,
        "PATH_NOT_ACCESSIBLE",
        "Vault path is not accessible"
      )
    }
    if (missing) {
      pending = segments.slice(i)
      break
    }
    if (stat!.isSymbolicLink()) {
      throw new VaultError(
        403,
        "SYMLINK_FORBIDDEN",
        "Path escapes vault directory: symbolic links are not allowed"
      )
    }
    if (i < segments.length - 1 && !stat!.isDirectory()) {
      throw invalidPath("parent is not a directory")
    }
    deepestExisting = current
  }

  const canonical = canonicalizeIfExists(deepestExisting)
  if (!canonical) {
    throw new VaultError(
      403,
      "SYMLINK_FORBIDDEN",
      "Path escapes vault directory: broken symlink"
    )
  }
  if (!isPathInside(root, canonical)) {
    throw new VaultError(
      403,
      "PATH_ESCAPES_VAULT",
      "Path escapes vault directory"
    )
  }
  if (hasDotSegmentRelativeTo(root, canonical)) {
    throw new VaultError(403, "HIDDEN_PATH", "Hidden vault paths are not allowed")
  }

  const resolvedTarget =
    pending.length > 0 ? path.resolve(canonical, ...pending) : canonical
  if (!isPathInside(root, resolvedTarget) || resolvedTarget === root) {
    throw new VaultError(
      403,
      "PATH_ESCAPES_VAULT",
      "Path escapes vault directory"
    )
  }
  if (hasDotSegmentRelativeTo(root, resolvedTarget)) {
    throw new VaultError(403, "HIDDEN_PATH", "Hidden vault paths are not allowed")
  }
  return resolvedTarget
}

async function canonicalizeContainedPathAsync(
  root: string,
  cleanRel: string
): Promise<string> {
  const segments = cleanRel.split("/")
  const rootLstat = await lstatSafeAsync(root)
  if (rootLstat.inaccessible) {
    throw new VaultError(
      403,
      "PATH_NOT_ACCESSIBLE",
      "Vault path is not accessible"
    )
  }
  if (rootLstat.missing) {
    const target = path.resolve(root, ...segments)
    if (!isPathInside(root, target) || hasDotSegmentRelativeTo(root, target)) {
      throw new VaultError(
        403,
        "PATH_ESCAPES_VAULT",
        "Path escapes vault directory"
      )
    }
    return target
  }
  if (rootLstat.stat?.isSymbolicLink()) {
    throw new VaultError(
      403,
      "SYMLINK_FORBIDDEN",
      "Path escapes vault directory: symbolic links are not allowed"
    )
  }

  let current = root
  let deepestExisting = root
  let pending: string[] = []

  for (let i = 0; i < segments.length; i++) {
    current = path.join(current, segments[i])
    const { stat, missing, inaccessible } = await lstatSafeAsync(current)
    if (inaccessible) {
      throw new VaultError(
        403,
        "PATH_NOT_ACCESSIBLE",
        "Vault path is not accessible"
      )
    }
    if (missing) {
      pending = segments.slice(i)
      break
    }
    if (stat!.isSymbolicLink()) {
      throw new VaultError(
        403,
        "SYMLINK_FORBIDDEN",
        "Path escapes vault directory: symbolic links are not allowed"
      )
    }
    if (i < segments.length - 1 && !stat!.isDirectory()) {
      throw invalidPath("parent is not a directory")
    }
    deepestExisting = current
  }

  const canonical = await canonicalizeIfExistsAsync(deepestExisting)
  if (!canonical) {
    throw new VaultError(
      403,
      "SYMLINK_FORBIDDEN",
      "Path escapes vault directory: broken symlink"
    )
  }
  if (!isPathInside(root, canonical)) {
    throw new VaultError(
      403,
      "PATH_ESCAPES_VAULT",
      "Path escapes vault directory"
    )
  }
  if (hasDotSegmentRelativeTo(root, canonical)) {
    throw new VaultError(403, "HIDDEN_PATH", "Hidden vault paths are not allowed")
  }

  const resolvedTarget =
    pending.length > 0 ? path.resolve(canonical, ...pending) : canonical
  if (!isPathInside(root, resolvedTarget) || resolvedTarget === root) {
    throw new VaultError(
      403,
      "PATH_ESCAPES_VAULT",
      "Path escapes vault directory"
    )
  }
  if (hasDotSegmentRelativeTo(root, resolvedTarget)) {
    throw new VaultError(403, "HIDDEN_PATH", "Hidden vault paths are not allowed")
  }
  return resolvedTarget
}

export function resolveVaultPath(vaultDir: string, relPath: string): {
  relPath: string
  absPath: string
} {
  const cleanRel = normalizeRelPath(relPath)
  const rootAbs = canonicalVaultRoot(vaultDir)
  const targetAbs = path.resolve(rootAbs, cleanRel)
  if (targetAbs === rootAbs || !isPathInside(rootAbs, targetAbs)) {
    throw new VaultError(
      403,
      "PATH_ESCAPES_VAULT",
      "Path escapes vault directory"
    )
  }
  const absPath = canonicalizeContainedPath(rootAbs, cleanRel)
  return { relPath: cleanRel, absPath }
}

async function resolveVaultPathWithRootAsync(
  vaultDir: string,
  relPath: string
): Promise<{
  rootAbs: string
  relPath: string
  absPath: string
}> {
  const cleanRel = normalizeRelPath(relPath)
  const rootAbs = await canonicalVaultRootAsync(vaultDir)
  const targetAbs = path.resolve(rootAbs, cleanRel)
  if (targetAbs === rootAbs || !isPathInside(rootAbs, targetAbs)) {
    throw new VaultError(
      403,
      "PATH_ESCAPES_VAULT",
      "Path escapes vault directory"
    )
  }
  const absPath = await canonicalizeContainedPathAsync(rootAbs, cleanRel)
  return { rootAbs, relPath: cleanRel, absPath }
}

export async function resolveVaultPathAsync(
  vaultDir: string,
  relPath: string
): Promise<{
  relPath: string
  absPath: string
}> {
  const { relPath: cleanRel, absPath } = await resolveVaultPathWithRootAsync(
    vaultDir,
    relPath
  )
  return { relPath: cleanRel, absPath }
}

function isRegularNonSymlinkFile(absPath: string): boolean {
  try {
    const st = lstatSync(absPath)
    return !st.isSymbolicLink() && st.isFile()
  } catch {
    return false
  }
}

async function isRegularNonSymlinkFileAsync(absPath: string): Promise<boolean> {
  try {
    const st = await lstat(absPath)
    return !st.isSymbolicLink() && st.isFile()
  } catch {
    return false
  }
}

function isSymlinkOrMissing(absPath: string, isEntrySymlink: boolean): boolean {
  if (isEntrySymlink) return true
  const { stat, missing, inaccessible } = lstatSafe(absPath)
  if (missing || inaccessible || !stat) return true
  return stat.isSymbolicLink()
}

async function inspectEntryStatAsync(
  absPath: string,
  isEntrySymlink: boolean
): Promise<Stats | null> {
  if (isEntrySymlink) return null
  const { stat: entryStat, missing, inaccessible } = await lstatSafeAsync(absPath)
  if (missing || inaccessible || !entryStat || entryStat.isSymbolicLink()) return null
  return entryStat
}

type EntryKind = "dir" | "file" | "skip"

async function classifyDirentAsync(
  entry: Dirent,
  absPath: string
): Promise<EntryKind> {
  if (entry.isSymbolicLink()) return "skip"
  if (entry.isDirectory()) return "dir"
  if (entry.isFile()) return "file"
  const st = await inspectEntryStatAsync(absPath, false)
  if (!st) return "skip"
  if (st.isDirectory()) return "dir"
  if (st.isFile()) return "file"
  return "skip"
}

function createConcurrencyLimiter(limit: number) {
  const maxActive = Math.max(1, limit)
  let active = 0
  const queue: Array<() => void> = []
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= maxActive) {
      await new Promise<void>((resolve) => queue.push(resolve))
    }
    active++
    try {
      return await fn()
    } finally {
      active--
      const next = queue.shift()
      if (next) next()
    }
  }
}

function isOrphanUploadTempName(name: string): boolean {
  return name.startsWith(UPLOAD_TEMP_PREFIX) && name.endsWith(UPLOAD_TEMP_SUFFIX)
}

function cleanupOrphanAssetTempsSync(assetsDir: string): void {
  const rootCheck = lstatSafe(assetsDir)
  if (
    rootCheck.missing ||
    rootCheck.inaccessible ||
    !rootCheck.stat ||
    rootCheck.stat.isSymbolicLink() ||
    !rootCheck.stat.isDirectory()
  ) {
    return
  }
  const stack = [assetsDir]
  while (stack.length > 0) {
    const current = stack.pop()!
    let entries: Dirent[]
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (isSymlinkOrMissing(full, entry.isSymbolicLink())) continue
      const st = lstatSafe(full).stat
      if (!st) continue
      if (st.isDirectory()) {
        if (!entry.name.startsWith(".")) {
          stack.push(full)
        }
        continue
      }
      if (
        st.isFile() &&
        isOrphanUploadTempName(entry.name) &&
        !activeAssetUploadTempPaths.has(full)
      ) {
        try {
          rmSync(full, { force: true })
        } catch {
          // Ignore races with concurrent cleanup or missing files.
        }
      }
    }
  }
}

async function cleanupOrphanAssetTempsAsync(assetsDir: string): Promise<void> {
  const rootCheck = await lstatSafeAsync(assetsDir)
  if (
    rootCheck.missing ||
    rootCheck.inaccessible ||
    !rootCheck.stat ||
    rootCheck.stat.isSymbolicLink() ||
    !rootCheck.stat.isDirectory()
  ) {
    return
  }
  const runLimited = createConcurrencyLimiter(DEFAULT_FS_CONCURRENCY)
  const walk = async (absDir: string): Promise<void> => {
    let entries: Dirent[]
    try {
      entries = await runLimited(() => readdir(absDir, { withFileTypes: true }))
    } catch {
      return
    }
    const subdirs: string[] = []
    const temps: string[] = []
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const full = path.join(absDir, entry.name)
      const kind = await classifyDirentAsync(entry, full)
      if (kind === "dir") {
        if (!entry.name.startsWith(".")) {
          subdirs.push(full)
        }
      } else if (
        kind === "file" &&
        isOrphanUploadTempName(entry.name) &&
        !activeAssetUploadTempPaths.has(full)
      ) {
        temps.push(full)
      }
    }
    if (temps.length > 0) {
      await runWithConcurrency(temps, DEFAULT_FS_CONCURRENCY, async (tmp) => {
        await unlink(tmp).catch(() => undefined)
      })
    }
    if (subdirs.length > 0) {
      await Promise.all(subdirs.map((sub) => walk(sub)))
    }
  }
  await walk(assetsDir)
}

export function ensureVaultDir(vaultDir: string): void {
  mkdirSync(vaultDir, { recursive: true })
  mkdirSync(path.join(vaultDir, "chapters"), { recursive: true })
  mkdirSync(path.join(vaultDir, "notes"), { recursive: true })
  mkdirSync(path.join(vaultDir, "assets"), { recursive: true })
  cleanupOrphanAssetTempsSync(path.join(canonicalVaultRoot(vaultDir), "assets"))
}

export async function ensureVaultDirAsync(vaultDir: string): Promise<void> {
  await mkdir(vaultDir, { recursive: true })
  await Promise.all([
    mkdir(path.join(vaultDir, "chapters"), { recursive: true }),
    mkdir(path.join(vaultDir, "notes"), { recursive: true }),
    mkdir(path.join(vaultDir, "assets"), { recursive: true }),
  ])
  const rootAbs = await canonicalVaultRootAsync(vaultDir)
  await cleanupOrphanAssetTempsAsync(path.join(rootAbs, "assets"))
}

function detectDocMeta(content: string, relPath: string): {
  title: string
  kind: "script" | "note"
  frontmatterJson: string | null
} {
  const fm = parseFrontmatter(content)
  const kind: "script" | "note" = isComicScript(fm) ? "script" : "note"
  const title =
    typeof fm.frontmatter.chapter === "string" && fm.frontmatter.chapter.trim()
      ? fm.frontmatter.chapter.trim()
      : path.posix.basename(relPath, path.posix.extname(relPath))
  return {
    title,
    kind,
    frontmatterJson: fm.hasFrontmatter ? JSON.stringify(fm.frontmatter) : null,
  }
}

export function readVaultDocument(
  vaultDir: string,
  relPath: string
): { path: string; content: string; kind: "script" | "note" } {
  const resolved = resolveVaultPath(vaultDir, relPath)
  const { stat, missing, inaccessible } = lstatSafe(resolved.absPath)
  if (inaccessible) {
    throw new VaultError(
      403,
      "PATH_NOT_ACCESSIBLE",
      "Vault path is not accessible"
    )
  }
  if (missing) {
    throw new VaultError(404, "DOCUMENT_NOT_FOUND", "Document not found")
  }
  if (stat!.isSymbolicLink()) {
    throw new VaultError(
      403,
      "SYMLINK_FORBIDDEN",
      "Path escapes vault directory: symbolic links are not allowed"
    )
  }
  if (!stat!.isFile()) {
    throw new VaultError(400, "NOT_A_FILE", "Not a file")
  }
  const decoded = decodeDiskTextWithMeta(
    readFileSync(resolved.absPath),
    resolved.relPath
  )
  return { path: resolved.relPath, ...decoded }
}

export interface VaultDocumentStat {
  relPath: string
  absPath: string
  stat: Stats
}

export interface VaultDocumentContent {
  path: string
  content: string
  kind: "script" | "note"
}

export async function statVaultDocumentAsync(
  vaultDir: string,
  relPath: string
): Promise<VaultDocumentStat> {
  const resolved = await resolveVaultPathAsync(vaultDir, relPath)
  const { stat, missing, inaccessible } = await lstatSafeAsync(resolved.absPath)
  if (inaccessible) {
    throw new VaultError(
      403,
      "PATH_NOT_ACCESSIBLE",
      "Vault path is not accessible"
    )
  }
  if (missing) {
    throw new VaultError(404, "DOCUMENT_NOT_FOUND", "Document not found")
  }
  if (stat!.isSymbolicLink()) {
    throw new VaultError(
      403,
      "SYMLINK_FORBIDDEN",
      "Path escapes vault directory: symbolic links are not allowed"
    )
  }
  if (!stat!.isFile()) {
    throw new VaultError(400, "NOT_A_FILE", "Not a file")
  }
  return {
    relPath: resolved.relPath,
    absPath: resolved.absPath,
    stat: stat!,
  }
}

export async function readResolvedVaultDocumentAsync(
  resolved: Pick<VaultDocumentStat, "relPath" | "absPath">
): Promise<VaultDocumentContent> {
  const decoded = decodeDiskTextWithMeta(
    await readFile(resolved.absPath),
    resolved.relPath
  )
  return { path: resolved.relPath, ...decoded }
}

export async function assertVaultDocumentExistsAsync(
  vaultDir: string,
  relPath: string
): Promise<{ relPath: string; absPath: string }> {
  const { relPath: cleanRel, absPath } = await statVaultDocumentAsync(
    vaultDir,
    relPath
  )
  return { relPath: cleanRel, absPath }
}

export async function readVaultDocumentAsync(
  vaultDir: string,
  relPath: string
): Promise<VaultDocumentContent> {
  const resolved = await statVaultDocumentAsync(vaultDir, relPath)
  return readResolvedVaultDocumentAsync(resolved)
}

/**
 * Reads a regular file's raw bytes up to `maxBytes` (when provided).
 * Returns null when the file exceeds the bound, so format probing never
 * becomes an unbounded disk read.
 */
function readBoundedDiskBytesSync(
  absPath: string,
  maxBytes?: number
): Buffer | null {
  if (maxBytes !== undefined) {
    const st = lstatSafe(absPath).stat
    if (st && st.size > maxBytes) return null
  }
  return readFileSync(absPath)
}

async function readBoundedDiskBytesAsync(
  absPath: string,
  maxBytes?: number
): Promise<Buffer | null> {
  if (maxBytes !== undefined) {
    const st = (await lstatSafeAsync(absPath)).stat
    if (st && st.size > maxBytes) return null
  }
  return await readFile(absPath)
}

export function writeVaultDocument(
  vaultDir: string,
  db: HavocDatabase,
  relPath: string,
  content: string,
  options?: { author?: string; snapshotMessage?: string }
): { path: string; content: string; kind: "script" | "note" } {
  assertValidAuthor(options?.author)
  assertValidRevisionMessage(options?.snapshotMessage)
  const resolved = resolveVaultPath(vaultDir, relPath)
  const existing = lstatSafe(resolved.absPath)
  if (existing.inaccessible) {
    throw new VaultError(
      403,
      "PATH_NOT_ACCESSIBLE",
      "Vault path is not accessible"
    )
  }
  const existsOnDisk = !existing.missing
  if (existsOnDisk) {
    if (existing.stat!.isSymbolicLink()) {
      throw new VaultError(
        403,
        "SYMLINK_FORBIDDEN",
        "Path escapes vault directory: symbolic links are not allowed"
      )
    }
    if (!existing.stat!.isFile()) {
      throw new VaultError(400, "NOT_A_FILE", "Not a file")
    }
  }
  mkdirSync(path.dirname(resolved.absPath), { recursive: true })
  const normalized = normalizeNewlines(content)
  const existingRaw = existsOnDisk
    ? readBoundedDiskBytesSync(resolved.absPath)
    : null
  const diskFormat =
    existingRaw !== null
      ? detectDiskTextFormat(existingRaw)
      : defaultDiskTextFormat()
  const diskBytes = serializeDiskText(normalized, diskFormat)
  writeFileSync(resolved.absPath, diskBytes)
  let mtimeMs = Date.now()
  try {
    mtimeMs = statSync(resolved.absPath).mtimeMs
  } catch {
    // Fall back to wall clock if stat fails immediately after write.
  }

  const meta = detectDocMeta(normalized, resolved.relPath)
  const rootAbs = canonicalVaultRoot(vaultDir)
  const nextBytes = diskBytes.length
  let affectsTree = true
  try {
    const prevKind = db.getDocument(resolved.relPath)?.kind
    affectsTree = !existsOnDisk || prevKind !== meta.kind
    db.persistDocumentSave({
      document: {
        path: resolved.relPath,
        title: meta.title,
        kind: meta.kind,
        frontmatterJson: meta.frontmatterJson,
        author: options?.author ?? null,
      },
      mtimeMs,
      content: normalized,
      recordDiskHash: true,
      diskHash: diskBytesSha256(diskBytes),
      revision: options?.snapshotMessage
        ? {
            message: options.snapshotMessage,
            author: options.author ?? "anonymous",
            content: normalized,
          }
        : undefined,
    })
  } finally {
    recordDocumentUsage(rootAbs, resolved.relPath, nextBytes, affectsTree)
  }
  setVaultWriteBytes(
    normalizePathLockKey(rootAbs, resolved.relPath),
    diskBytes
  )

  return {
    path: resolved.relPath,
    content: normalized,
    kind: meta.kind,
  }
}

export interface WriteVaultDocumentOptions {
  createOnly?: boolean
  author?: string
  snapshotMessage?: string
  ftsQuietDebounceMs?: number
  contentHash?: string
  returnContentHash?: boolean
  /**
   * Before overwriting content Havoc did not write, call saveCopy with it;
   * if that throws, the file is left alone.
   * expectedWriteSeq: skip the write if another write happened since.
   * maxFileBytes: refuse to read an outside file larger than this bound.
   * skipSnapshotOnExternalEdit: omit snapshotMessage if an outside edit was just saved.
   */
  externalGuard?: {
    saveCopy: (diskContent: string) => Promise<void>
    expectedWriteSeq?: number
    maxFileBytes?: number
    skipSnapshotOnExternalEdit?: boolean
  }
}

async function inspectExistingTargetAsync(
  absPath: string
): Promise<{ existsOnDisk: boolean; existingBytes: number }> {
  const existing = await lstatSafeAsync(absPath)
  if (existing.inaccessible) {
    throw new VaultError(
      403,
      "PATH_NOT_ACCESSIBLE",
      "Vault path is not accessible"
    )
  }
  if (existing.missing) {
    return { existsOnDisk: false, existingBytes: 0 }
  }
  if (existing.stat!.isSymbolicLink()) {
    throw new VaultError(
      403,
      "SYMLINK_FORBIDDEN",
      "Path escapes vault directory: symbolic links are not allowed"
    )
  }
  if (!existing.stat!.isFile()) {
    throw new VaultError(400, "NOT_A_FILE", "Not a file")
  }
  return { existsOnDisk: true, existingBytes: existing.stat!.size }
}

export async function writeVaultDocumentAsync(
  vaultDir: string,
  db: HavocDatabase,
  relPath: string,
  content: string,
  options?: WriteVaultDocumentOptions
): Promise<{
  path: string
  content: string
  kind: "script" | "note"
  contentHash?: string
}> {
  assertValidAuthor(options?.author)
  assertValidRevisionMessage(options?.snapshotMessage)
  const { rootAbs, relPath: cleanRel, absPath } =
    await resolveVaultPathWithRootAsync(vaultDir, relPath)
  const normalized = normalizeNewlines(content)
  const meta = detectDocMeta(normalized, cleanRel)
  const precomputedHash =
    options?.contentHash !== undefined && normalized === content
      ? options.contentHash
      : undefined

  return withVaultPathLock(rootAbs, cleanRel, async () => {
    const { existsOnDisk } = await inspectExistingTargetAsync(absPath)
    await mkdir(path.dirname(absPath), { recursive: true })
    const existingRaw = existsOnDisk
      ? await readBoundedDiskBytesAsync(absPath)
      : null
    const diskFormat =
      existingRaw !== null
        ? detectDiskTextFormat(existingRaw)
        : defaultDiskTextFormat()
    const diskBytes = serializeDiskText(normalized, diskFormat)
    await writeFile(absPath, diskBytes)
    let mtimeMs = Date.now()
    try {
      mtimeMs = (await stat(absPath)).mtimeMs
    } catch {
      // Fall back to wall clock if stat fails immediately after write.
    }
    let affectsTree = true
    let persistedContentHash: string | undefined
    try {
      const prevKind = db.getDocument(cleanRel)?.kind
      affectsTree = !existsOnDisk || prevKind !== meta.kind
      const persisted = await db.persistDocumentSaveAsync({
        document: {
          path: cleanRel,
          title: meta.title,
          kind: meta.kind,
          frontmatterJson: meta.frontmatterJson,
          author: options?.author ?? null,
        },
        mtimeMs,
        content: normalized,
        recordDiskHash: true,
        diskHash: diskBytesSha256(diskBytes),
        ftsQuietDebounceMs: options?.ftsQuietDebounceMs,
        returnContentHash: options?.returnContentHash,
        revision: options?.snapshotMessage
          ? {
              message: options.snapshotMessage,
              author: options.author ?? "anonymous",
              content: normalized,
              ...(precomputedHash !== undefined
                ? { contentHash: precomputedHash }
                : {}),
            }
          : undefined,
      })
      persistedContentHash = persisted.contentHash
    } finally {
      recordDocumentUsage(rootAbs, cleanRel, diskBytes.length, affectsTree)
    }
    setVaultWriteBytes(normalizePathLockKey(rootAbs, cleanRel), diskBytes)

    return {
      path: cleanRel,
      content: normalized,
      kind: meta.kind,
      ...(persistedContentHash !== undefined
        ? { contentHash: persistedContentHash }
        : {}),
    }
  })
}

function pruneEmptyAncestorDirsSync(
  rootAbs: string,
  fileAbsPath: string,
  fileRelPath: string
): string[] {
  const pruned: string[] = []
  const ledger = vaultQuotaLedgerByRoot.get(rootAbs)
  let currentAbs = path.dirname(fileAbsPath)
  let currentRel = parentDirRelPath(fileRelPath)

  while (currentRel !== "") {
    if (DEFAULT_VAULT_DIRS.has(currentRel)) break
    if (ledger?.reservedDirectories.has(currentRel)) break
    if (
      currentAbs === rootAbs ||
      !isPathInside(rootAbs, currentAbs) ||
      hasDotSegmentRelativeTo(rootAbs, currentAbs)
    ) {
      break
    }
    try {
      rmdirSync(currentAbs)
      pruned.push(currentRel)
    } catch {
      break
    }
    currentAbs = path.dirname(currentAbs)
    currentRel = parentDirRelPath(currentRel)
  }

  return pruned
}

async function pruneEmptyAncestorDirsAsync(
  rootAbs: string,
  fileAbsPath: string,
  fileRelPath: string
): Promise<string[]> {
  const pruned: string[] = []
  const ledger = vaultQuotaLedgerByRoot.get(rootAbs)
  let currentAbs = path.dirname(fileAbsPath)
  let currentRel = parentDirRelPath(fileRelPath)

  while (currentRel !== "") {
    if (DEFAULT_VAULT_DIRS.has(currentRel)) break
    if (ledger?.reservedDirectories.has(currentRel)) break
    if (
      currentAbs === rootAbs ||
      !isPathInside(rootAbs, currentAbs) ||
      hasDotSegmentRelativeTo(rootAbs, currentAbs)
    ) {
      break
    }
    try {
      await rmdir(currentAbs)
      pruned.push(currentRel)
    } catch {
      break
    }
    currentAbs = path.dirname(currentAbs)
    currentRel = parentDirRelPath(currentRel)
  }

  return pruned
}

export function deleteVaultDocument(
  vaultDir: string,
  db: HavocDatabase,
  relPath: string
): void {
  const resolved = resolveVaultPath(vaultDir, relPath)
  const { stat, missing, inaccessible } = lstatSafe(resolved.absPath)
  if (inaccessible) {
    throw new VaultError(
      403,
      "PATH_NOT_ACCESSIBLE",
      "Vault path is not accessible"
    )
  }
  const rootAbs = canonicalVaultRoot(vaultDir)
  let prunedDirs: string[] = []
  if (!missing) {
    if (stat!.isSymbolicLink()) {
      throw new VaultError(
        403,
        "SYMLINK_FORBIDDEN",
        "Path escapes vault directory: symbolic links are not allowed"
      )
    }
    if (!stat!.isFile()) {
      throw new VaultError(400, "NOT_A_FILE", "Not a file")
    }
    rmSync(resolved.absPath)
    clearVaultWriteRecord(rootAbs, resolved.relPath)
    prunedDirs = pruneEmptyAncestorDirsSync(
      rootAbs,
      resolved.absPath,
      resolved.relPath
    )
  }
  db.deleteDocument(resolved.relPath)
  deleteDocumentUsage(rootAbs, resolved.relPath, prunedDirs)
}

export async function deleteVaultDocumentAsync(
  vaultDir: string,
  db: HavocDatabase,
  relPath: string
): Promise<void> {
  const { rootAbs, relPath: cleanRel, absPath } =
    await resolveVaultPathWithRootAsync(vaultDir, relPath)
  return withVaultPathLock(rootAbs, cleanRel, async () => {
    const { stat, missing, inaccessible } = await lstatSafeAsync(absPath)
    if (inaccessible) {
      throw new VaultError(
        403,
        "PATH_NOT_ACCESSIBLE",
        "Vault path is not accessible"
      )
    }
    if (!missing) {
      if (stat!.isSymbolicLink()) {
        throw new VaultError(
          403,
          "SYMLINK_FORBIDDEN",
          "Path escapes vault directory: symbolic links are not allowed"
        )
      }
      if (!stat!.isFile()) {
        throw new VaultError(400, "NOT_A_FILE", "Not a file")
      }
    }
    await db.flushPersistWorkerAsync(cleanRel)
    let prunedDirs: string[] = []
    if (!missing) {
      await rm(absPath)
      clearVaultWriteRecord(rootAbs, cleanRel)
      prunedDirs = await pruneEmptyAncestorDirsAsync(rootAbs, absPath, cleanRel)
    }
    deleteDocumentUsage(rootAbs, cleanRel, prunedDirs)
    await db.deleteDocumentAsync(cleanRel)
  })
}

function emptyVaultUsage(): VaultUsageSnapshot {
  return {
    documents: new Map(),
    assets: new Map(),
    directories: new Set(),
    totalBytes: 0,
  }
}

function accumulateVaultUsage(
  usage: VaultUsageSnapshot,
  relPath: string,
  ext: string,
  bytes: number
): void {
  if (ext === ".md") usage.documents.set(relPath, bytes)
  else if (ASSET_EXTENSIONS.has(ext)) usage.assets.set(relPath, bytes)
  usage.totalBytes += bytes
}

async function scanVaultUsageAsync(
  rootAbs: string
): Promise<VaultUsageSnapshot> {
  const usage = emptyVaultUsage()
  const runLimited = createConcurrencyLimiter(DEFAULT_FS_CONCURRENCY)

  const walk = async (absDir: string, relPrefix: string): Promise<void> => {
    let entries: Dirent[]
    try {
      entries = await runLimited(() => readdir(absDir, { withFileTypes: true }))
    } catch {
      return
    }
    const subdirs: Array<{ abs: string; rel: string }> = []
    const regularFiles: Array<{ abs: string; rel: string; name: string }> = []
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      const abs = path.join(absDir, entry.name)
      const kind = await classifyDirentAsync(entry, abs)
      if (kind === "dir") {
        usage.directories.add(rel)
        subdirs.push({ abs, rel })
      } else if (kind === "file") {
        regularFiles.push({ abs, rel, name: entry.name })
      }
    }
    if (regularFiles.length > 0) {
      await runWithConcurrency(
        regularFiles,
        DEFAULT_FS_CONCURRENCY,
        async (file) => {
          const st = await inspectEntryStatAsync(file.abs, false)
          if (!st || !st.isFile()) return
          const ext = path.extname(file.name).toLowerCase()
          accumulateVaultUsage(usage, file.rel, ext, st.size)
        }
      )
    }
    if (subdirs.length > 0) {
      await Promise.all(subdirs.map((sub) => walk(sub.abs, sub.rel)))
    }
  }

  await walk(rootAbs, "")
  return usage
}

async function getOrScanVaultUsageAsync(
  rootAbs: string
): Promise<VaultUsageSnapshot> {
  for (;;) {
    const cached = vaultUsageByRoot.get(rootAbs)
    if (cached) return cached
    const generation = getVaultWriteGen(rootAbs)
    let scan = inFlightUsageScans.get(rootAbs)
    if (!scan) {
      scan = scanVaultUsageAsync(rootAbs)
        .then((usage) => {
          if (getVaultWriteGen(rootAbs) === generation && !vaultUsageByRoot.has(rootAbs)) {
            vaultUsageByRoot.set(rootAbs, usage)
          }
          return usage
        })
        .finally(() => inFlightUsageScans.delete(rootAbs))
      inFlightUsageScans.set(rootAbs, scan)
    }
    await scan
    // A concurrent mutation may have made the scan stale; retry if uncached.
  }
}

function checkNewDirectoryQuota(
  usage: VaultUsageSnapshot,
  ledger: VaultQuotaLedger | undefined,
  cleanRel: string,
  limits: VaultQuotaLimits
): string[] {
  const maxDirs = effectiveMaxVaultDirectories(limits)
  const missingDirs = ancestorDirRelPaths(cleanRel).filter(
    (dir) => !usage.directories.has(dir)
  )
  const newlyCountedDirs = ledger
    ? missingDirs.filter((dir) => !ledger.reservedDirectories.has(dir))
    : missingDirs
  if (newlyCountedDirs.length > 0) {
    const unrecordedReserved = countUnrecordedReservedDirectories(usage, ledger)
    if (
      usage.directories.size + unrecordedReserved + newlyCountedDirs.length >
      maxDirs
    ) {
      throw new VaultError(
        507,
        "VAULT_QUOTA_EXCEEDED",
        "Vault directory limit exceeded"
      )
    }
  }
  return missingDirs
}

function acquireReservedDirectories(
  ledger: VaultQuotaLedger,
  dirs: readonly string[]
): void {
  for (const dir of dirs) {
    ledger.reservedDirectories.set(
      dir,
      (ledger.reservedDirectories.get(dir) ?? 0) + 1
    )
  }
}

function releaseReservedDirectories(
  ledger: VaultQuotaLedger,
  dirs: readonly string[]
): void {
  for (const dir of dirs) {
    const next = (ledger.reservedDirectories.get(dir) ?? 1) - 1
    if (next <= 0) {
      ledger.reservedDirectories.delete(dir)
    } else {
      ledger.reservedDirectories.set(dir, next)
    }
  }
}

export async function assertVaultDocumentQuotaAsync(
  vaultDir: string,
  relPath: string,
  content: string,
  limits: VaultQuotaLimits
): Promise<void> {
  const resolved = await resolveVaultPathAsync(vaultDir, relPath)
  const existing = await lstatSafeAsync(resolved.absPath)
  if (existing.inaccessible) {
    throw new VaultError(
      403,
      "PATH_NOT_ACCESSIBLE",
      "Vault path is not accessible"
    )
  }
  let existsOnDisk = false
  let existingBytes = 0
  if (!existing.missing) {
    if (existing.stat!.isSymbolicLink()) {
      throw new VaultError(
        403,
        "SYMLINK_FORBIDDEN",
        "Path escapes vault directory: symbolic links are not allowed"
      )
    }
    if (!existing.stat!.isFile()) {
      throw new VaultError(400, "NOT_A_FILE", "Not a file")
    }
    existsOnDisk = true
    existingBytes = existing.stat!.size
  }

  const rootAbs = await canonicalVaultRootAsync(vaultDir)
  const usage = await getOrScanVaultUsageAsync(rootAbs)
  const ledger = vaultQuotaLedgerByRoot.get(rootAbs)
  const reservedDocs = ledger?.reservedDocs ?? 0
  const reservedBytes = ledger?.reservedBytes ?? 0
  const existingRaw = existsOnDisk
    ? readBoundedDiskBytesSync(resolved.absPath)
    : null
  const nextBytes =
    existingRaw !== null
      ? serializeDiskText(
          normalizeNewlines(content),
          detectDiskTextFormat(existingRaw)
        ).length
      : Buffer.byteLength(normalizeNewlines(content), "utf8")

  if (
    !existsOnDisk &&
    usage.documents.size + reservedDocs + 1 > limits.maxVaultDocuments
  ) {
    throw new VaultError(
      507,
      "VAULT_QUOTA_EXCEEDED",
      "Vault document limit exceeded"
    )
  }
  checkNewDirectoryQuota(usage, ledger, resolved.relPath, limits)
  const prevBytes = existsOnDisk
    ? (usage.documents.get(resolved.relPath) ?? existingBytes)
    : 0
  const byteDelta = nextBytes - prevBytes
  if (
    byteDelta > 0 &&
    usage.totalBytes + reservedBytes + byteDelta > limits.maxVaultTotalBytes
  ) {
    throw new VaultError(
      507,
      "VAULT_QUOTA_EXCEEDED",
      "Vault storage quota exceeded"
    )
  }
}

export async function assertVaultAssetQuotaAsync(
  vaultDir: string,
  relPath: string,
  nextBytes: number,
  limits: VaultQuotaLimits
): Promise<void> {
  const resolved = await resolveVaultPathAsync(vaultDir, relPath)
  const existing = await lstatSafeAsync(resolved.absPath)
  if (existing.inaccessible) {
    throw new VaultError(
      403,
      "PATH_NOT_ACCESSIBLE",
      "Vault path is not accessible"
    )
  }
  let existsOnDisk = false
  if (!existing.missing) {
    if (existing.stat!.isSymbolicLink()) {
      throw new VaultError(
        403,
        "SYMLINK_FORBIDDEN",
        "Path escapes vault directory: symbolic links are not allowed"
      )
    }
    if (!existing.stat!.isFile()) {
      throw new VaultError(400, "NOT_A_FILE", "Not a file")
    }
    existsOnDisk = true
  }

  const rootAbs = await canonicalVaultRootAsync(vaultDir)
  const usage = await getOrScanVaultUsageAsync(rootAbs)
  const ledger = vaultQuotaLedgerByRoot.get(rootAbs)
  const reservedAssets = ledger?.reservedAssets ?? 0
  const reservedBytes = ledger?.reservedBytes ?? 0

  if (
    !existsOnDisk &&
    usage.assets.size + reservedAssets + 1 > limits.maxVaultAssets
  ) {
    throw new VaultError(
      507,
      "VAULT_QUOTA_EXCEEDED",
      "Vault asset limit exceeded"
    )
  }
  checkNewDirectoryQuota(usage, ledger, resolved.relPath, limits)
  // Asset writes stage the full payload in a temp file before atomic rename,
  // so peak disk usage requires room for `nextBytes` alongside any existing target.
  if (
    nextBytes > 0 &&
    usage.totalBytes + reservedBytes + nextBytes > limits.maxVaultTotalBytes
  ) {
    throw new VaultError(
      507,
      "VAULT_QUOTA_EXCEEDED",
      "Vault storage quota exceeded"
    )
  }
}

export async function writeVaultDocumentWithQuotaAsync(
  vaultDir: string,
  db: HavocDatabase,
  relPath: string,
  content: string,
  limits: VaultQuotaLimits,
  options?: WriteVaultDocumentOptions
): Promise<{
  path: string
  content: string
  kind: "script" | "note"
  revision?: RevisionSummaryRow | null
  contentHash?: string
  superseded?: boolean
  externalEditPreserved?: boolean
}> {
  assertValidAuthor(options?.author)
  assertValidRevisionMessage(options?.snapshotMessage)
  const { rootAbs, relPath: cleanRel, absPath } =
    await resolveVaultPathWithRootAsync(vaultDir, relPath)
  const normalized = normalizeNewlines(content)
  const meta = detectDocMeta(normalized, cleanRel)
  const precomputedHash =
    options?.contentHash !== undefined && normalized === content
      ? options.contentHash
      : undefined

  return withVaultPathLock(rootAbs, cleanRel, async () => {
    const writeKey = normalizePathLockKey(rootAbs, cleanRel)
    if (
      options?.externalGuard?.expectedWriteSeq !== undefined &&
      (vaultWriteSeqs.get(writeKey) ?? 0) !==
        options.externalGuard.expectedWriteSeq
    ) {
      // An API save or restore landed after this autosave captured its text.
      return {
        path: cleanRel,
        content: normalized,
        kind: meta.kind,
        superseded: true,
      }
    }
    const { existsOnDisk, existingBytes } =
      await inspectExistingTargetAsync(absPath)
    const maxFileBytes = options?.externalGuard?.maxFileBytes
    let initialFormat = defaultDiskTextFormat()
    // Guarded writes derive diskBytes/diskFormat/diskHash from the bounded,
    // verified raw bytes read by preserveExternalVersion. Without a guard,
    // there is no size bound to respect, so probe the existing file's format.
    const initialRaw =
      existsOnDisk && !options?.externalGuard
        ? await readBoundedDiskBytesAsync(absPath)
        : null
    if (initialRaw !== null) {
      initialFormat = detectDiskTextFormat(initialRaw)
    }
    let diskBytes = serializeDiskText(normalized, initialFormat)
    let nextBytes = diskBytes.length
    const conflict = () =>
      new VaultError(
        409,
        "DOCUMENT_ALREADY_EXISTS",
        "A document already exists at this path. Choose a different path."
      )
    if (options?.createOnly && existsOnDisk) throw conflict()
    const usage = await getOrScanVaultUsageAsync(rootAbs)

    if (!existsOnDisk && usage.documents.has(cleanRel)) {
      const staleBytes = usage.documents.get(cleanRel) ?? 0
      usage.documents.delete(cleanRel)
      usage.totalBytes = Math.max(0, usage.totalBytes - staleBytes)
    }

    const ledger = getOrCreateQuotaLedger(rootAbs)
    const docDelta = existsOnDisk ? 0 : 1
    if (
      docDelta > 0 &&
      usage.documents.size + ledger.reservedDocs + docDelta >
        limits.maxVaultDocuments
    ) {
      maybeCleanupQuotaLedger(rootAbs, ledger)
      throw new VaultError(
        507,
        "VAULT_QUOTA_EXCEEDED",
        "Vault document limit exceeded"
      )
    }
    let missingDirs: string[]
    try {
      missingDirs = checkNewDirectoryQuota(usage, ledger, cleanRel, limits)
    } catch (err) {
      maybeCleanupQuotaLedger(rootAbs, ledger)
      throw err
    }
    const prevBytes = existsOnDisk
      ? (usage.documents.get(cleanRel) ?? existingBytes)
      : 0
    let byteDelta = Math.max(0, nextBytes - prevBytes)
    if (
      byteDelta > 0 &&
      usage.totalBytes + ledger.reservedBytes + byteDelta >
        limits.maxVaultTotalBytes
    ) {
      maybeCleanupQuotaLedger(rootAbs, ledger)
      throw new VaultError(
        507,
        "VAULT_QUOTA_EXCEEDED",
        "Vault storage quota exceeded"
      )
    }

    ledger.reservedDocs += docDelta
    ledger.reservedBytes += byteDelta
    acquireReservedDirectories(ledger, missingDirs)
    ledger.activeWrites++
    let reservationReleased = false
    const releaseReservation = () => {
      if (reservationReleased) return
      reservationReleased = true
      ledger.reservedDocs = Math.max(0, ledger.reservedDocs - docDelta)
      ledger.reservedBytes = Math.max(0, ledger.reservedBytes - byteDelta)
      releaseReservedDirectories(ledger, missingDirs)
      ledger.activeWrites = Math.max(0, ledger.activeWrites - 1)
      maybeCleanupQuotaLedger(rootAbs, ledger)
    }

    // BOM/CRLF serialization can grow the file beyond the initial LF estimate.
    // Re-check and adjust the byte reservation against total usage and concurrent
    // reservations before truncating/writing, re-deriving on every guarded retry.
    const syncReservationToDiskBytes = (): void => {
      const required = Math.max(0, diskBytes.length - prevBytes)
      if (required <= byteDelta) {
        if (required < byteDelta) {
          const freed = byteDelta - required
          ledger.reservedBytes = Math.max(0, ledger.reservedBytes - freed)
          byteDelta = required
        }
        return
      }
      const increase = required - byteDelta
      if (
        usage.totalBytes + ledger.reservedBytes + increase >
        limits.maxVaultTotalBytes
      ) {
        throw new VaultError(
          507,
          "VAULT_QUOTA_EXCEEDED",
          "Vault storage quota exceeded"
        )
      }
      ledger.reservedBytes += increase
      byteDelta = required
    }

    let revision: RevisionSummaryRow | null = null
    let persistedContentHash: string | undefined
    let externalEditPreserved = false
    let diskHash: string | undefined = diskBytesSha256(diskBytes)
    try {
      await mkdir(path.dirname(absPath), { recursive: true })
      recordDirectoriesUsage(rootAbs, missingDirs)
      let wroteFile = false
      for (let guardAttempt = 0; guardAttempt < 3; guardAttempt++) {
        let missingTarget = false
        let verifiedStat: Stats | undefined
        if (options?.externalGuard) {
          const guardResult = await preserveExternalVersion(
            absPath,
            normalized,
            writeKey,
            initialFormat,
            options.externalGuard.saveCopy,
            () => db.getDiskWriteHash(cleanRel),
            maxFileBytes
          )
          externalEditPreserved =
            externalEditPreserved || guardResult.preserved
          missingTarget = guardResult.missing
          verifiedStat = guardResult.verifiedStat
          diskBytes = serializeDiskText(normalized, guardResult.diskFormat)
          diskHash = diskBytesSha256(diskBytes)
          nextBytes = diskBytes.length
          syncReservationToDiskBytes()
        }
        if (!options?.externalGuard) {
          nextBytes = diskBytes.length
          syncReservationToDiskBytes()
        }
        if (options?.externalGuard && !options?.createOnly) {
          let writeHandle
          let retryGuard = false
          let retryReason = "File kept changing before saving"
          try {
            writeHandle = await open(absPath, missingTarget ? "wx" : "r+")
            const openSt = await writeHandle.stat()
            if (
              !missingTarget &&
              (!verifiedStat ||
                openSt.ino !== verifiedStat.ino ||
                openSt.dev !== verifiedStat.dev ||
                openSt.size !== verifiedStat.size ||
                openSt.mtimeMs !== verifiedStat.mtimeMs ||
                openSt.ctimeMs !== verifiedStat.ctimeMs)
            ) {
              retryGuard = true
              retryReason = "Could not verify file identity before saving"
            } else {
              const buf = diskBytes
              if (!missingTarget) {
                await writeHandle.truncate(0)
              }
              let written = 0
              while (written < buf.length) {
                const { bytesWritten } = await writeHandle.write(
                  buf,
                  written,
                  buf.length - written,
                  written
                )
                written += bytesWritten
              }
              const pathSt = await stat(absPath).catch(() => null)
              if (
                !pathSt ||
                pathSt.ino !== openSt.ino ||
                pathSt.dev !== openSt.dev
              ) {
                // Write targeted a detached/unlinked inode after atomic rename.
                retryGuard = true
              } else {
                wroteFile = true
                break
              }
            }
          } catch (err) {
            const code = (err as NodeJS.ErrnoException).code
            if (code === "ENOENT") {
              retryGuard = true
            } else if (code === "EEXIST" && missingTarget) {
              retryGuard = true
              retryReason = "File kept being recreated before saving"
            } else {
              throw err
            }
          } finally {
            await writeHandle?.close()
          }
          if (retryGuard) {
            if (guardAttempt < 2) continue
            throw new ExternalEditGuardError(retryReason)
          }
        }
        const writeFlag =
          options?.createOnly || (options?.externalGuard && missingTarget)
            ? "wx"
            : "w"
        try {
          await writeFile(absPath, diskBytes, { flag: writeFlag })
          wroteFile = true
          break
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code
          if (code === "EEXIST") {
            if (options?.createOnly) {
              throw conflict()
            }
            if (options?.externalGuard && missingTarget) {
              if (guardAttempt < 2) {
                // File was recreated after ENOENT; re-run preserveExternalVersion.
                continue
              }
              throw new ExternalEditGuardError(
                "File kept being recreated before saving"
              )
            }
          }
          throw err
        }
      }
      if (!wroteFile) {
        throw new ExternalEditGuardError(
          "File kept being recreated before saving"
        )
      }
      setVaultWriteBytes(writeKey, diskBytes)
      let mtimeMs = Date.now()
      try {
        mtimeMs = (await stat(absPath)).mtimeMs
      } catch {
        // Fall back to wall clock if stat fails immediately after write.
      }
      const skipSnapshot =
        externalEditPreserved &&
        Boolean(options?.externalGuard?.skipSnapshotOnExternalEdit)
      let affectsTree = true
      let retained = true
      try {
        const prevKind = db.getDocument(cleanRel)?.kind
        affectsTree = !existsOnDisk || prevKind !== meta.kind
        const persisted = await db.persistDocumentSaveAsync({
          document: {
            path: cleanRel,
            title: meta.title,
            kind: meta.kind,
            frontmatterJson: meta.frontmatterJson,
            author: options?.author ?? null,
          },
          mtimeMs,
          content: normalized,
          recordDiskHash: true,
          diskHash,
          ftsQuietDebounceMs: options?.ftsQuietDebounceMs,
          returnContentHash: options?.returnContentHash,
          revision:
            options?.snapshotMessage && !skipSnapshot
              ? {
                  message: options.snapshotMessage,
                  author: options.author ?? "anonymous",
                  content: normalized,
                  ...(precomputedHash !== undefined
                    ? { contentHash: precomputedHash }
                    : {}),
                }
              : undefined,
        })
        revision = persisted.revision
        persistedContentHash = persisted.contentHash
        bumpVaultWriteSeq(writeKey)
      } catch (err) {
        if (options?.createOnly) {
          await rm(absPath, { force: true })
          retained = false
          deleteDocumentUsage(rootAbs, cleanRel)
        }
        throw err
      } finally {
        if (retained) recordDocumentUsage(rootAbs, cleanRel, nextBytes, affectsTree)
      }
      releaseReservation()
    } finally {
      releaseReservation()
    }

    return {
      path: cleanRel,
      content: normalized,
      kind: meta.kind,
      ...(revision ? { revision } : {}),
      ...(persistedContentHash !== undefined
        ? { contentHash: persistedContentHash }
        : {}),
      ...(externalEditPreserved ? { externalEditPreserved: true } : {}),
    }
  })
}

/**
 * Runs inside the path lock right before the write. If the file holds neither
 * what Havoc last wrote nor the text about to be written, save it to history
 * and re-read, up to three times. Nothing is awaited between the last read and
 * the caller's writeFile; an outside save in that instant can still be lost.
 * Returns the BOM/EOL format of the last verified disk bytes so the caller
 * serializes with the current file's format.
 */
async function preserveExternalVersion(
  absPath: string,
  normalized: string,
  writeKey: string,
  initialFormat: DiskTextFormat,
  saveCopy: (diskContent: string) => Promise<void>,
  storedHash: () => string | undefined,
  maxFileBytes?: number
): Promise<{
  preserved: boolean
  missing: boolean
  verifiedStat?: Stats
  diskFormat: DiskTextFormat
}> {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  let saved: Buffer | null = null
  let preserved = false
  let diskFormat = initialFormat
  for (let attempt = 0; attempt < 3; attempt++) {
    let raw: Buffer
    let verifiedStat: Stats | undefined
    let handle
    let replaced = false
    try {
      handle = await open(absPath, "r")
      const st = await handle.stat()
      verifiedStat = st
      if (maxFileBytes !== undefined && st.size > maxFileBytes) {
        throw new ExternalEditGuardError(
          `File changed outside Havoc and exceeds ${maxFileBytes} bytes`
        )
      }
      const chunkCap =
        maxFileBytes !== undefined
          ? Math.min(st.size + 1, maxFileBytes + 1)
          : Math.max(st.size + 1, 64 * 1024)
      const buf = Buffer.allocUnsafe(chunkCap)
      const chunks: Buffer[] = []
      let totalRead = 0
      while (true) {
        const { bytesRead } = await handle.read(
          buf,
          0,
          buf.length,
          totalRead
        )
        if (bytesRead === 0) break
        totalRead += bytesRead
        if (maxFileBytes !== undefined && totalRead > maxFileBytes) {
          throw new ExternalEditGuardError(
            `File changed outside Havoc and exceeds ${maxFileBytes} bytes`
          )
        }
        chunks.push(Buffer.from(buf.subarray(0, bytesRead)))
      }
      raw = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, totalRead)
      const currentSt = await stat(absPath).catch(() => null)
      if (
        !currentSt ||
        currentSt.ino !== st.ino ||
        currentSt.dev !== st.dev ||
        currentSt.size !== st.size ||
        currentSt.mtimeMs !== st.mtimeMs ||
        currentSt.ctimeMs !== st.ctimeMs
      ) {
        replaced = true
      }
    } catch (err) {
      if (err instanceof ExternalEditGuardError) throw err
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return { preserved, missing: true, diskFormat }
      }
      throw new ExternalEditGuardError("Could not read file before saving", err)
    } finally {
      await handle?.close()
    }
    if (replaced) continue
    let decoded: string
    try {
      // Strip BOM before strict UTF-8 validation (ignoreBOM would not reject it,
      // but avoids accidentally treating EF BB BF as part of the content).
      decoded = decoder.decode(
        raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf
          ? raw.subarray(3)
          : raw
      )
    } catch (err) {
      throw new ExternalEditGuardError(
        "File changed outside Havoc and is not valid UTF-8",
        err
      )
    }
    diskFormat = detectDiskTextFormat(raw)
    const diskBytesHash = diskBytesSha256(raw)
    const diskText = normalizeNewlines(decoded)
    const lastBytes = vaultWriteRecords.get(writeKey)
    const isOwnWrite =
      (lastBytes !== undefined && raw.equals(lastBytes)) ||
      // If the file already matches the exact bytes about to be written, there
      // is nothing outside to preserve (e.g. format changed between detection
      // and the bounded read).
      diskBytesHash === diskBytesSha256(serializeDiskText(normalized, diskFormat)) ||
      (saved !== null && raw.equals(saved)) ||
      // No record in memory (restart): fall back to the hash saved with
      // Havoc's last document save (hash of the exact on-disk bytes).
      (lastBytes === undefined &&
        attempt === 0 &&
        diskBytesHash === storedHash())
    if (isOwnWrite) {
      return { preserved, missing: false, verifiedStat, diskFormat }
    }
    try {
      await saveCopy(diskText)
    } catch (err) {
      throw new ExternalEditGuardError(
        "Could not save the outside version to history",
        err
      )
    }
    preserved = true
    saved = raw
  }
  throw new ExternalEditGuardError("File keeps changing outside Havoc")
}

export async function writeVaultAssetWithQuotaAsync(
  vaultDir: string,
  relPath: string,
  bytes: Uint8Array,
  limits: VaultQuotaLimits
): Promise<{ relPath: string; absPath: string }> {
  const { rootAbs, relPath: cleanRel, absPath } =
    await resolveVaultPathWithRootAsync(vaultDir, relPath)
  const parentDir = path.dirname(absPath)
  if (
    !isPathInside(rootAbs, parentDir) ||
    hasDotSegmentRelativeTo(rootAbs, parentDir)
  ) {
    throw new VaultError(
      403,
      "PATH_ESCAPES_VAULT",
      "Path escapes vault directory"
    )
  }

  return withVaultPathLock(rootAbs, cleanRel, async () => {
    const { existsOnDisk } = await inspectExistingTargetAsync(absPath)
    const usage = await getOrScanVaultUsageAsync(rootAbs)
    const nextBytes = bytes.byteLength

    if (!existsOnDisk && usage.assets.has(cleanRel)) {
      const staleBytes = usage.assets.get(cleanRel) ?? 0
      usage.assets.delete(cleanRel)
      usage.totalBytes = Math.max(0, usage.totalBytes - staleBytes)
    }

    const ledger = getOrCreateQuotaLedger(rootAbs)
    const assetDelta = existsOnDisk ? 0 : 1
    if (
      assetDelta > 0 &&
      usage.assets.size + ledger.reservedAssets + assetDelta >
        limits.maxVaultAssets
    ) {
      maybeCleanupQuotaLedger(rootAbs, ledger)
      throw new VaultError(
        507,
        "VAULT_QUOTA_EXCEEDED",
        "Vault asset limit exceeded"
      )
    }
    let missingDirs: string[]
    try {
      missingDirs = checkNewDirectoryQuota(usage, ledger, cleanRel, limits)
    } catch (err) {
      maybeCleanupQuotaLedger(rootAbs, ledger)
      throw err
    }
    // Reserve the full staged payload size (`nextBytes`) because temp-file
    // staging holds both any existing target and `.havoc-upload-*.tmp` on disk
    // simultaneously until `rename` completes.
    const stagedBytes = nextBytes
    if (
      stagedBytes > 0 &&
      usage.totalBytes + ledger.reservedBytes + stagedBytes >
        limits.maxVaultTotalBytes
    ) {
      maybeCleanupQuotaLedger(rootAbs, ledger)
      throw new VaultError(
        507,
        "VAULT_QUOTA_EXCEEDED",
        "Vault storage quota exceeded"
      )
    }

    ledger.reservedAssets += assetDelta
    ledger.reservedBytes += stagedBytes
    acquireReservedDirectories(ledger, missingDirs)
    ledger.activeWrites++
    let reservationReleased = false
    const releaseReservation = () => {
      if (reservationReleased) return
      reservationReleased = true
      ledger.reservedAssets = Math.max(0, ledger.reservedAssets - assetDelta)
      ledger.reservedBytes = Math.max(0, ledger.reservedBytes - stagedBytes)
      releaseReservedDirectories(ledger, missingDirs)
      ledger.activeWrites = Math.max(0, ledger.activeWrites - 1)
      maybeCleanupQuotaLedger(rootAbs, ledger)
    }

    const tempPath = path.join(
      parentDir,
      `${UPLOAD_TEMP_PREFIX}${process.pid}-${randomUUID()}${UPLOAD_TEMP_SUFFIX}`
    )
    let renamed = false
    activeAssetUploadTempPaths.add(tempPath)
    try {
      await mkdir(parentDir, { recursive: true })
      recordDirectoriesUsage(rootAbs, missingDirs)
      await writeFile(tempPath, bytes)
      await rename(tempPath, absPath)
      renamed = true
      recordAssetUsage(rootAbs, cleanRel, nextBytes)
      registerAssetInIndex(rootAbs, cleanRel, absPath, true)
      releaseReservation()
      return { relPath: cleanRel, absPath }
    } finally {
      releaseReservation()
      if (!renamed) {
        await unlink(tempPath).catch(() => undefined)
      }
      activeAssetUploadTempPaths.delete(tempPath)
    }
  })
}

export async function deleteVaultDocumentLockedAsync(
  vaultDir: string,
  db: HavocDatabase,
  relPath: string
): Promise<void> {
  return deleteVaultDocumentAsync(vaultDir, db, relPath)
}

export function buildVaultTree(
  vaultDir: string,
  db: HavocDatabase
): VaultTreeNode[] {
  ensureVaultDir(vaultDir)
  const rootAbs = canonicalVaultRoot(vaultDir)

  const existingDocKinds = db.listDocumentKinds()
  const pendingUpserts: UpsertDocumentInput[] = []

  const walk = (absDir: string, relPrefix: string): VaultTreeNode[] => {
    const entries = readdirSync(absDir, { withFileTypes: true })
    const folders: VaultTreeNode[] = []
    const files: VaultTreeNode[] = []

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      const absEntry = path.join(absDir, entry.name)
      if (isSymlinkOrMissing(absEntry, entry.isSymbolicLink())) continue

      const st = lstatSafe(absEntry).stat
      if (!st) continue

      if (st.isDirectory()) {
        folders.push({
          name: entry.name,
          path: relPath,
          kind: "folder",
          children: walk(absEntry, relPath),
        })
        continue
      }

      if (!st.isFile()) continue

      const ext = path.extname(entry.name).toLowerCase()
      if (ext === ".md") {
        let docKind = existingDocKinds.get(relPath)
        if (!docKind) {
          const text = readFileSync(absEntry, "utf8")
          const meta = detectDocMeta(text, relPath)
          docKind = meta.kind
          pendingUpserts.push({
            path: relPath,
            title: meta.title,
            kind: meta.kind,
            frontmatterJson: meta.frontmatterJson,
          })
        }
        files.push({
          name: entry.name,
          path: relPath,
          kind: "doc",
          docKind,
        })
      } else if (ASSET_EXTENSIONS.has(ext)) {
        files.push({
          name: entry.name,
          path: relPath,
          kind: "asset",
        })
      }
    }

    folders.sort((a, b) => a.name.localeCompare(b.name))
    files.sort((a, b) => a.name.localeCompare(b.name))
    return [...folders, ...files]
  }

  const tree = walk(rootAbs, "")
  if (pendingUpserts.length > 0) {
    db.upsertDocumentsBatch(pendingUpserts)
  }
  return tree
}

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  workerFn: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return
  let nextIndex = 0
  const count = Math.min(Math.max(1, concurrency), items.length)
  const workers = Array.from({ length: count }, async () => {
    while (true) {
      const idx = nextIndex++
      if (idx >= items.length) break
      await workerFn(items[idx])
    }
  })
  await Promise.all(workers)
}

function getOrCreateVaultTreeCache(
  db: HavocDatabase,
  rootAbs: string
): VaultTreeCache {
  let byVault = vaultTreeCacheByDb.get(db)
  if (!byVault) {
    byVault = new Map()
    vaultTreeCacheByDb.set(db, byVault)
  }
  let cache = byVault.get(rootAbs)
  if (!cache) {
    cache = {
      dirs: new Map(),
      lastWriteGen: -1,
      lastStatAt: null,
      startedSeq: 0,
      treeVersion: 0,
      treeHash: "",
      tree: [],
      etag: "",
      jsonBuffer: EMPTY_VAULT_TREE_JSON_BUFFER,
      inFlight: null,
    }
    byVault.set(rootAbs, cache)
  }
  return cache
}

function pruneCachedSubtree(cache: VaultTreeCache, dirRel: string): void {
  if (dirRel === "") {
    cache.dirs.clear()
    return
  }
  const prefix = `${dirRel}/`
  for (const key of Array.from(cache.dirs.keys())) {
    if (key === dirRel || key.startsWith(prefix)) {
      cache.dirs.delete(key)
    }
  }
}

function markDirtyFromWriteLog(
  rootAbs: string,
  cache: VaultTreeCache,
  startedWriteGen: number,
  dirtyDirs: Set<string>
): void {
  if (cache.lastWriteGen === startedWriteGen) return
  const log = vaultWriteLogByRoot.get(rootAbs)
  if (!log || log.length === 0 || log[0]!.gen > cache.lastWriteGen + 1) {
    for (const key of cache.dirs.keys()) {
      dirtyDirs.add(key)
    }
    if (dirtyDirs.size === 0) dirtyDirs.add("")
    return
  }
  for (const ev of log) {
    if (ev.gen <= cache.lastWriteGen || ev.gen > startedWriteGen) continue
    if (!ev.affectsTree) continue
    if (ev.parentDir === null) {
      for (const key of cache.dirs.keys()) {
        dirtyDirs.add(key)
      }
      if (dirtyDirs.size === 0) dirtyDirs.add("")
      return
    }
    let cur = ev.parentDir
    for (;;) {
      if (cache.dirs.has(cur)) {
        dirtyDirs.add(cur)
        break
      }
      if (cur === "") {
        dirtyDirs.add("")
        break
      }
      cur = parentDirRelPath(cur)
    }
  }
}

function buildSortedTreeFromCache(cache: VaultTreeCache): VaultTreeNode[] {
  const buildChildren = (dirRel: string): VaultTreeNode[] => {
    const entry = cache.dirs.get(dirRel)
    if (!entry) return []
    const folders: VaultTreeNode[] = entry.childDirs.map((sub) => ({
      name: sub.name,
      path: sub.relPath,
      kind: "folder" as const,
      children: buildChildren(sub.relPath),
    }))
    return [...folders, ...entry.fileNodes]
  }
  return buildChildren("")
}

async function refreshVaultTreeCacheAsync(
  vaultDir: string,
  rootAbs: string,
  db: HavocDatabase,
  cache: VaultTreeCache,
  startedWriteGen: number,
  statTtlMs: number,
  forceStat: boolean
): Promise<VaultTreeWithMeta> {
  const dirtyDirs = new Set<string>()
  const removedDirs = new Set<string>()
  const isColdBuild = cache.dirs.size === 0
  let ranFullStatSweep = isColdBuild

  if (isColdBuild) {
    await ensureVaultDirAsync(vaultDir)
    dirtyDirs.add("")
  } else {
    markDirtyFromWriteLog(rootAbs, cache, startedWriteGen, dirtyDirs)
    const shouldStatDirs =
      forceStat ||
      statTtlMs <= 0 ||
      cache.lastStatAt === null ||
      Date.now() - cache.lastStatAt >= statTtlMs

    if (shouldStatDirs) {
      ranFullStatSweep = true
      const trackedDirs = Array.from(cache.dirs.values())
      await runWithConcurrency(
        trackedDirs,
        DEFAULT_FS_CONCURRENCY,
        async (dirEntry) => {
          let dirStat: Stats | null = null
          try {
            dirStat = await stat(dirEntry.absPath)
          } catch {
            dirStat = null
          }
          if (!dirStat || !dirStat.isDirectory()) {
            removedDirs.add(dirEntry.relPath)
            if (dirEntry.relPath !== "") {
              dirtyDirs.add(parentDirRelPath(dirEntry.relPath))
            }
            return
          }
          if (dirStat.mtimeMs !== dirEntry.mtimeMs) {
            dirtyDirs.add(dirEntry.relPath)
          }
        }
      )
    }

    if (
      removedDirs.has("") ||
      !cache.dirs.has("chapters") ||
      removedDirs.has("chapters") ||
      !cache.dirs.has("notes") ||
      removedDirs.has("notes") ||
      !cache.dirs.has("assets") ||
      removedDirs.has("assets")
    ) {
      await ensureVaultDirAsync(vaultDir)
      dirtyDirs.add("")
    }

    if (dirtyDirs.size === 0 && removedDirs.size === 0) {
      if (ranFullStatSweep) {
        cache.lastStatAt = Date.now()
      }
      if (getVaultWriteGen(rootAbs) === startedWriteGen) {
        cache.lastWriteGen = startedWriteGen
      }
      return {
        tree: cache.tree,
        etag: cache.etag,
        version: cache.treeVersion,
        jsonBuffer: cache.jsonBuffer,
      }
    }
  }

  for (const rem of removedDirs) {
    pruneCachedSubtree(cache, rem)
    dirtyDirs.delete(rem)
  }

  const existingDocKinds = db.listDocumentKinds()
  const searchIndexMeta = db.listSearchIndexMeta()
  const pendingUpserts: UpsertDocumentInput[] = []
  const pendingSearchEntries: SearchContentEntry[] = []
  const docsToHydrate: Array<{
    absEntry: string
    relPath: string
    node: VaultTreeNode
    needsDocRow: boolean
    needsSearchIndex: boolean
    mtimeMs: number
  }> = []
  let usageWalkComplete = true

  const runLimited = createConcurrencyLimiter(DEFAULT_FS_CONCURRENCY)
  const scannedDirs = new Set<string>()
  let frontier = Array.from(dirtyDirs)

  while (frontier.length > 0) {
    const currentBatch = frontier.filter((dirRel) => {
      if (scannedDirs.has(dirRel)) return false
      scannedDirs.add(dirRel)
      return true
    })
    if (currentBatch.length === 0) break
    const nextFrontier: string[] = []

    await runWithConcurrency(
      currentBatch,
      DEFAULT_FS_CONCURRENCY,
      async (dirRel) => {
        const absDir = dirRel
          ? path.join(rootAbs, ...dirRel.split("/"))
          : rootAbs
        let dirStat: Stats
        try {
          dirStat = await runLimited(() => stat(absDir))
        } catch {
          pruneCachedSubtree(cache, dirRel)
          return
        }
        if (!dirStat.isDirectory()) {
          pruneCachedSubtree(cache, dirRel)
          return
        }

        let entries: Dirent[]
        try {
          entries = await runLimited(() =>
            readdir(absDir, { withFileTypes: true })
          )
        } catch {
          usageWalkComplete = false
          return
        }

        const subdirs: Array<{ name: string; relPath: string }> = []
        const regularFiles: Array<{
          name: string
          relPath: string
          absEntry: string
        }> = []

        for (const entry of entries) {
          if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue
          const relPath = dirRel ? `${dirRel}/${entry.name}` : entry.name
          const absEntry = path.join(absDir, entry.name)
          const kind = await classifyDirentAsync(entry, absEntry)
          if (kind === "skip") continue
          if (kind === "dir") {
            subdirs.push({ name: entry.name, relPath })
          } else {
            regularFiles.push({ name: entry.name, relPath, absEntry })
          }
        }

        const fileNodes: VaultTreeNode[] = []
        const docFiles = new Map<string, number>()
        const assetFiles = new Map<string, number>()
        let otherBytes = 0

        await runWithConcurrency(
          regularFiles,
          DEFAULT_FS_CONCURRENCY,
          async ({ name, relPath, absEntry }) => {
            const fileStat = await runLimited(() =>
              inspectEntryStatAsync(absEntry, false)
            )
            if (!fileStat?.isFile()) {
              usageWalkComplete = false
              return
            }
            const ext = path.extname(name).toLowerCase()
            if (ext === ".md") {
              docFiles.set(relPath, fileStat.size)
              const docKind = existingDocKinds.get(relPath)
              const hasSearchRow = searchIndexMeta.has(relPath)
              const node: VaultTreeNode = {
                name,
                path: relPath,
                kind: "doc",
                docKind,
              }
              if (!docKind || !hasSearchRow) {
                docsToHydrate.push({
                  absEntry,
                  relPath,
                  node,
                  needsDocRow: !docKind,
                  needsSearchIndex: !hasSearchRow,
                  mtimeMs: fileStat.mtimeMs,
                })
              }
              fileNodes.push(node)
            } else if (ASSET_EXTENSIONS.has(ext)) {
              assetFiles.set(relPath, fileStat.size)
              registerAssetInIndex(rootAbs, relPath, absEntry, false)
              fileNodes.push({ name, path: relPath, kind: "asset" })
            } else {
              otherBytes += fileStat.size
            }
          }
        )

        subdirs.sort((a, b) => a.name.localeCompare(b.name))
        fileNodes.sort((a, b) => a.name.localeCompare(b.name))

        const prevEntry = cache.dirs.get(dirRel)
        const nextChildSet = new Set(subdirs.map((sub) => sub.relPath))
        if (prevEntry) {
          for (const prevSub of prevEntry.childDirs) {
            if (!nextChildSet.has(prevSub.relPath)) {
              pruneCachedSubtree(cache, prevSub.relPath)
            }
          }
        }
        for (const sub of subdirs) {
          if (!cache.dirs.has(sub.relPath) && !scannedDirs.has(sub.relPath)) {
            nextFrontier.push(sub.relPath)
          }
        }

        cache.dirs.set(dirRel, {
          relPath: dirRel,
          absPath: absDir,
          mtimeMs: dirStat.mtimeMs,
          childDirs: subdirs,
          fileNodes,
          docFiles,
          assetFiles,
          otherBytes,
        })
      }
    )

    frontier = nextFrontier
  }

  if (docsToHydrate.length > 0) {
    await runWithConcurrency(
      docsToHydrate,
      DEFAULT_FS_CONCURRENCY,
      async ({
        absEntry,
        relPath,
        node,
        needsDocRow,
        needsSearchIndex,
        mtimeMs,
      }) => {
        try {
          const normalized = normalizeNewlines(await readFile(absEntry, "utf8"))
          if (needsDocRow) {
            const meta = detectDocMeta(normalized, relPath)
            node.docKind = meta.kind
            pendingUpserts.push({
              path: relPath,
              title: meta.title,
              kind: meta.kind,
              frontmatterJson: meta.frontmatterJson,
            })
          }
          if (needsSearchIndex) {
            pendingSearchEntries.push({
              path: relPath,
              mtimeMs,
              content: normalized,
            })
          }
        } catch {
          // Skip files that disappeared or became unreadable mid-walk.
        }
      }
    )
    if (pendingUpserts.length > 0) {
      db.upsertDocumentsBatch(pendingUpserts)
    }
    if (pendingSearchEntries.length > 0) {
      await db.upsertSearchContentsChunkedAsync(pendingSearchEntries)
    }
  }

  const usage = emptyVaultUsage()
  const seenMdPaths = new Set<string>()
  for (const dirEntry of cache.dirs.values()) {
    if (dirEntry.relPath !== "") {
      usage.directories.add(dirEntry.relPath)
    }
    for (const [docRel, bytes] of dirEntry.docFiles) {
      seenMdPaths.add(docRel)
      usage.documents.set(docRel, bytes)
      usage.totalBytes += bytes
    }
    for (const [assetRel, bytes] of dirEntry.assetFiles) {
      usage.assets.set(assetRel, bytes)
      usage.totalBytes += bytes
    }
    usage.totalBytes += dirEntry.otherBytes
  }

  const deletedSearchPaths: string[] = []
  for (const indexedPath of searchIndexMeta.keys()) {
    if (!seenMdPaths.has(indexedPath)) {
      deletedSearchPaths.push(indexedPath)
    }
  }
  if (deletedSearchPaths.length > 0) {
    db.deleteSearchContentsBatch(deletedSearchPaths)
  }
  getOrCreateSearchSyncState(db, rootAbs).lastSyncedAt = Date.now()

  const tree = buildSortedTreeFromCache(cache)
  const serializedPayload = JSON.stringify({ tree })
  const payloadBuffer = Buffer.from(serializedPayload, "utf8")
  const treeHash = createHash("sha1")
    .update(payloadBuffer)
    .digest("hex")
    .slice(0, 16)
  if (cache.treeVersion === 0 || treeHash !== cache.treeHash) {
    cache.treeVersion++
    cache.treeHash = treeHash
    cache.jsonBuffer = payloadBuffer
  }
  cache.tree = tree
  cache.etag = `W/"${cache.treeVersion.toString(16)}-${treeHash}"`

  if (ranFullStatSweep) {
    cache.lastStatAt = Date.now()
  }

  if (usageWalkComplete && getVaultWriteGen(rootAbs) === startedWriteGen) {
    cache.lastWriteGen = startedWriteGen
    if (!hasActiveQuotaReservations(rootAbs)) {
      vaultUsageByRoot.set(rootAbs, usage)
    }
  }

  return {
    tree: cache.tree,
    etag: cache.etag,
    version: cache.treeVersion,
    jsonBuffer: cache.jsonBuffer,
  }
}

export async function buildVaultTreeWithMetaAsync(
  vaultDir: string,
  db: HavocDatabase,
  options?: BuildVaultTreeOptions
): Promise<VaultTreeWithMeta> {
  const rawStatTtlMs = options?.statTtlMs
  const statTtlMs =
    rawStatTtlMs !== undefined &&
    Number.isFinite(rawStatTtlMs) &&
    rawStatTtlMs >= 0
      ? Math.floor(rawStatTtlMs)
      : DEFAULT_VAULT_TREE_STAT_TTL_MS
  const forceStat = options?.forceStat === true

  let rootAbs = await canonicalVaultRootAsync(vaultDir)
  let cache = vaultTreeCacheByDb.get(db)?.get(rootAbs)
  if (!cache) {
    await ensureVaultDirAsync(vaultDir)
    rootAbs = await canonicalVaultRootAsync(vaultDir)
    cache = getOrCreateVaultTreeCache(db, rootAbs)
  }

  const arrivalSeq = cache.startedSeq

  for (;;) {
    if (cache.inFlight) {
      const inFlight = cache.inFlight
      const result = await inFlight.promise
      if (getVaultWriteGen(rootAbs) !== inFlight.startedWriteGen) {
        continue
      }
      if (forceStat) {
        if (inFlight.forceStat && inFlight.runSeq > arrivalSeq) {
          return result
        }
        continue
      }
      if (inFlight.forceStat || inFlight.statTtlMs <= statTtlMs) {
        return result
      }
      continue
    }

    const runSeq = ++cache.startedSeq
    const startedWriteGen = getVaultWriteGen(rootAbs)
    const runPromise = refreshVaultTreeCacheAsync(
      vaultDir,
      rootAbs,
      db,
      cache,
      startedWriteGen,
      statTtlMs,
      forceStat
    ).finally(() => {
      if (cache.inFlight?.promise === runPromise) {
        cache.inFlight = null
      }
    })
    cache.inFlight = {
      promise: runPromise,
      startedWriteGen,
      forceStat,
      statTtlMs,
      runSeq,
    }
    const result = await runPromise
    if (getVaultWriteGen(rootAbs) === startedWriteGen) {
      return result
    }
  }
}

export async function buildVaultTreeAsync(
  vaultDir: string,
  db: HavocDatabase,
  options?: BuildVaultTreeOptions
): Promise<VaultTreeNode[]> {
  const { tree } = await buildVaultTreeWithMetaAsync(vaultDir, db, options)
  return tree
}

export function findAssetPath(
  vaultDir: string,
  requested: string
): string | null {
  const base = path.posix.basename(requested.replace(/\\/g, "/"))
  // Hidden basenames and non-asset extensions are never served, even when the
  // request falls back to a basename lookup.
  if (!base || base.startsWith(".")) return null
  const requestedExt = path.extname(base).toLowerCase()
  if (!ASSET_EXTENSIONS.has(requestedExt)) return null

  const candidates: string[] = []
  try {
    candidates.push(resolveVaultPath(vaultDir, requested).absPath)
  } catch {
    // Not a valid vault-relative path (e.g. a bare file name): fall back to
    // the asset lookups below.
  }
  try {
    candidates.push(resolveVaultPath(vaultDir, `assets/${base}`).absPath)
  } catch {
    // Confinement rejected the fallback; the recursive scan decides.
  }
  for (const candidate of candidates) {
    const ext = path.extname(candidate).toLowerCase()
    if (ASSET_EXTENSIONS.has(ext) && isRegularNonSymlinkFile(candidate)) {
      return candidate
    }
  }

  const visited = new Set<string>()
  const stack = [canonicalVaultRoot(vaultDir)]
  while (stack.length > 0) {
    const dir = stack.pop()!
    if (visited.has(dir)) continue
    visited.add(dir)
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue
      const full = path.join(dir, entry.name)
      if (isSymlinkOrMissing(full, entry.isSymbolicLink())) continue
      const st = lstatSafe(full).stat
      if (!st) continue
      if (st.isDirectory()) {
        stack.push(full)
        continue
      }
      if (
        st.isFile() &&
        entry.name === base &&
        ASSET_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
      ) {
        return full
      }
    }
  }
  return null
}

export async function findAssetPathAsync(
  vaultDir: string,
  requested: string
): Promise<string | null> {
  const base = path.posix.basename(requested.replace(/\\/g, "/"))
  if (!base || base.startsWith(".")) return null
  const requestedExt = path.extname(base).toLowerCase()
  if (!ASSET_EXTENSIONS.has(requestedExt)) return null

  const rootAbs = await canonicalVaultRootAsync(vaultDir)
  const candidates: Array<{ relPath: string; absPath: string }> = []
  let normalizedRequested: string | null = null
  try {
    const direct = await resolveVaultPathAsync(vaultDir, requested)
    normalizedRequested = direct.relPath
    candidates.push(direct)
  } catch {
    // Fall back to assets/<base> and indexed/recursive lookup.
  }
  try {
    candidates.push(await resolveVaultPathAsync(vaultDir, `assets/${base}`))
  } catch {
    // Fall back to indexed/recursive lookup.
  }
  for (const candidate of candidates) {
    const ext = path.extname(candidate.absPath).toLowerCase()
    if (
      ASSET_EXTENSIONS.has(ext) &&
      (await isRegularNonSymlinkFileAsync(candidate.absPath))
    ) {
      registerAssetInIndex(rootAbs, candidate.relPath, candidate.absPath, true)
      return candidate.absPath
    }
  }

  const lookupIndexedValid = async (): Promise<string | null> => {
    const cachedAbs =
      (normalizedRequested
        ? index.byRelPath.get(normalizedRequested)
        : undefined) ?? index.byBasename.get(base)
    if (!cachedAbs) return null
    const stillValid =
      isPathInside(rootAbs, cachedAbs) &&
      !hasDotSegmentRelativeTo(rootAbs, cachedAbs) &&
      ASSET_EXTENSIONS.has(path.extname(cachedAbs).toLowerCase()) &&
      (await isRegularNonSymlinkFileAsync(cachedAbs))
    if (stillValid) return cachedAbs
    removeStaleAssetFromIndex(index, base, normalizedRequested, cachedAbs)
    return null
  }

  const index = getOrCreateAssetIndex(rootAbs)
  const initialHit = await lookupIndexedValid()
  if (initialHit) {
    index.hits++
    return initialHit
  }

  index.misses++

  if (index.inFlightWalk) {
    await index.inFlightWalk
    return lookupIndexedValid()
  }

  if (
    index.lastWalkAt > 0 &&
    Date.now() - index.lastWalkAt < ASSET_INDEX_WALK_COOLDOWN_MS
  ) {
    return null
  }

  const walkPromise = (async () => {
    index.walks++
    index.pendingDuringWalk.clear()
    const freshByRelPath = new Map<string, string>()
    const freshByBasename = new Map<string, string>()
    const visited = new Set<string>()
    let frontier: Array<{ abs: string; rel: string }> = [
      { abs: rootAbs, rel: "" },
    ]

    while (frontier.length > 0) {
      const currentDirs = frontier.filter((dir) => {
        if (visited.has(dir.abs)) return false
        visited.add(dir.abs)
        return true
      })
      const nextDirs: Array<{ abs: string; rel: string }> = []

      await runWithConcurrency(
        currentDirs,
        DEFAULT_FS_CONCURRENCY,
        async ({ abs, rel }) => {
          let entries: Dirent[]
          try {
            entries = await readdir(abs, { withFileTypes: true })
          } catch {
            return
          }
          for (const entry of entries) {
            if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue
            const full = path.join(abs, entry.name)
            const nextRel = rel ? `${rel}/${entry.name}` : entry.name
            const kind = await classifyDirentAsync(entry, full)
            if (kind === "dir") {
              nextDirs.push({ abs: full, rel: nextRel })
              continue
            }
            if (
              kind === "file" &&
              ASSET_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
            ) {
              freshByRelPath.set(nextRel, full)
              if (!freshByBasename.has(entry.name)) {
                freshByBasename.set(entry.name, full)
              }
            }
          }
        }
      )

      frontier = nextDirs
    }

    for (const [pendingRel, pendingAbs] of index.pendingDuringWalk.entries()) {
      const pendingBase = path.posix.basename(pendingRel)
      freshByRelPath.set(pendingRel, pendingAbs)
      if (pendingBase) {
        freshByBasename.set(pendingBase, pendingAbs)
      }
    }

    index.byRelPath = freshByRelPath
    index.byBasename = freshByBasename
  })().finally(() => {
    index.lastWalkAt = Date.now()
    index.pendingDuringWalk.clear()
    if (index.inFlightWalk === walkPromise) {
      index.inFlightWalk = null
    }
  })

  index.inFlightWalk = walkPromise
  await walkPromise

  return (
    (normalizedRequested
      ? index.byRelPath.get(normalizedRequested)
      : undefined) ??
    index.byBasename.get(base) ??
    null
  )
}

export function searchVaultDocuments(
  vaultDir: string,
  query: string,
  options?: { caseSensitive?: boolean; maxResults?: number }
): VaultSearchResult[] {
  const needle = query.trim()
  if (!needle) return []
  const caseSensitive = options?.caseSensitive ?? false
  const needleCmp = caseSensitive ? needle : needle.toLowerCase()
  const maxResults = options?.maxResults ?? 100
  const results: VaultSearchResult[] = []
  let totalMatches = 0

  const stack: Array<{ abs: string; rel: string }> = [
    { abs: canonicalVaultRoot(vaultDir), rel: "" },
  ]

  while (stack.length > 0 && totalMatches < maxResults) {
    const { abs, rel } = stack.pop()!
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name
      const nextAbs = path.join(abs, entry.name)
      if (isSymlinkOrMissing(nextAbs, entry.isSymbolicLink())) continue
      const st = lstatSafe(nextAbs).stat
      if (!st) continue
      if (st.isDirectory()) {
        stack.push({ abs: nextAbs, rel: nextRel })
        continue
      }
      if (!st.isFile()) continue
      if (!entry.name.toLowerCase().endsWith(".md")) continue
      const content = normalizeNewlines(readFileSync(nextAbs, "utf8"))
      const lines = content.split("\n")
      const matches: VaultSearchMatch[] = []
      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i]
        const hay = caseSensitive ? lineText : lineText.toLowerCase()
        if (hay.includes(needleCmp)) {
          matches.push({ line: i + 1, text: lineText.trim() })
          totalMatches++
          if (totalMatches >= maxResults) break
        }
      }
      if (matches.length > 0) {
        results.push({ path: nextRel, matches })
      }
    }
  }

  results.sort((a, b) => a.path.localeCompare(b.path))
  return results
}

export interface SearchVaultOptions {
  caseSensitive?: boolean
  maxResults?: number
  maxDocs?: number
  maxScanBytes?: number
  concurrency?: number
  forceSync?: boolean
  syncTtlMs?: number
  signal?: AbortSignal
  scanChunkSize?: number
}

async function collectMarkdownFilesAsync(
  rootAbs: string,
  concurrency: number
): Promise<Array<{ abs: string; rel: string }>> {
  const mdFiles: Array<{ abs: string; rel: string }> = []
  const runLimited = createConcurrencyLimiter(concurrency)

  const walk = async (absDir: string, relPrefix: string): Promise<void> => {
    let entries: Dirent[]
    try {
      entries = await runLimited(() => readdir(absDir, { withFileTypes: true }))
    } catch {
      return
    }
    const subdirs: Array<{ abs: string; rel: string }> = []
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue
      const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      const nextAbs = path.join(absDir, entry.name)
      const kind = await classifyDirentAsync(entry, nextAbs)
      if (kind === "dir") {
        subdirs.push({ abs: nextAbs, rel: nextRel })
      } else if (kind === "file" && entry.name.toLowerCase().endsWith(".md")) {
        mdFiles.push({ abs: nextAbs, rel: nextRel })
      }
    }
    if (subdirs.length > 0) {
      await Promise.all(subdirs.map((sub) => walk(sub.abs, sub.rel)))
    }
  }

  await walk(rootAbs, "")
  return mdFiles
}

function hasIndexedAssetsMarkdown(indexedMeta: Map<string, number>): boolean {
  for (const indexedPath of indexedMeta.keys()) {
    if (indexedPath.startsWith("assets/")) {
      return true
    }
  }
  return false
}

function pruneSearchDirSubtree(
  dirCache: Map<string, CachedSearchDirEntry>,
  dirRel: string
): void {
  if (dirRel === "") {
    dirCache.clear()
    return
  }
  const prefix = `${dirRel}/`
  for (const key of Array.from(dirCache.keys())) {
    if (key === dirRel || key.startsWith(prefix)) {
      dirCache.delete(key)
    }
  }
}

function markDirtySearchDirsFromWriteLog(
  rootAbs: string,
  syncState: SearchSyncState,
  startedWriteGen: number,
  dirtyDirs: Set<string>
): void {
  if (syncState.lastWriteGen === startedWriteGen) return
  const log = vaultWriteLogByRoot.get(rootAbs)
  if (!log || log.length === 0 || log[0]!.gen > syncState.lastWriteGen + 1) {
    for (const key of syncState.dirCache.keys()) {
      dirtyDirs.add(key)
    }
    if (dirtyDirs.size === 0) dirtyDirs.add("")
    return
  }
  for (const ev of log) {
    if (ev.gen <= syncState.lastWriteGen || ev.gen > startedWriteGen) continue
    if (ev.parentDir === null) {
      for (const key of syncState.dirCache.keys()) {
        dirtyDirs.add(key)
      }
      if (dirtyDirs.size === 0) dirtyDirs.add("")
      return
    }
    let cur = ev.parentDir
    for (;;) {
      if (syncState.dirCache.has(cur)) {
        dirtyDirs.add(cur)
        break
      }
      if (cur === "") {
        dirtyDirs.add("")
        break
      }
      cur = parentDirRelPath(cur)
    }
  }
}

async function syncSearchIndexWithVaultAsync(
  rootAbs: string,
  db: HavocDatabase,
  concurrency: number,
  syncState: SearchSyncState,
  options?: { forceSync?: boolean }
): Promise<boolean> {
  if (db.isClosed()) return false

  let indexedMeta: Map<string, number>
  try {
    indexedMeta = db.listSearchIndexMeta()
  } catch {
    if (db.isClosed()) return false
    throw new Error("Failed to read search index metadata")
  }
  if (db.isClosed()) return false

  const forceSync = options?.forceSync === true
  const skipAssetsDir = !hasIndexedAssetsMarkdown(indexedMeta)
  const startedWriteGen = getVaultWriteGen(rootAbs)
  const isColdDirCache = syncState.dirCache.size === 0
  const now = Date.now()
  const fullStatDue =
    forceSync ||
    isColdDirCache ||
    syncState.lastFullStatAt === null ||
    now - syncState.lastFullStatAt >= DEFAULT_SEARCH_FULL_STAT_INTERVAL_MS

  const dirtyDirs = new Set<string>()
  const removedDirs = new Set<string>()
  const dirtyDirFiles = new Set<string>()

  if (isColdDirCache || forceSync) {
    syncState.dirCache.clear()
    dirtyDirs.add("")
  } else {
    if (syncState.dirCacheSkippedAssets && !skipAssetsDir) {
      dirtyDirs.add("")
    } else if (!syncState.dirCacheSkippedAssets && skipAssetsDir) {
      pruneSearchDirSubtree(syncState.dirCache, "assets")
    }

    markDirtySearchDirsFromWriteLog(
      rootAbs,
      syncState,
      startedWriteGen,
      dirtyDirs
    )

    const trackedDirs = Array.from(syncState.dirCache.values())
    await runWithConcurrency(trackedDirs, concurrency, async (dirEntry) => {
      if (db.isClosed()) return
      let dirStat: Stats | null = null
      try {
        dirStat = await stat(dirEntry.absPath)
      } catch {
        dirStat = null
      }
      if (!dirStat || !dirStat.isDirectory()) {
        removedDirs.add(dirEntry.relPath)
        if (dirEntry.relPath !== "") {
          dirtyDirs.add(parentDirRelPath(dirEntry.relPath))
        }
        return
      }
      if (dirStat.mtimeMs !== dirEntry.mtimeMs) {
        dirtyDirs.add(dirEntry.relPath)
      }
    })
    if (db.isClosed()) return false

    for (const rem of removedDirs) {
      pruneSearchDirSubtree(syncState.dirCache, rem)
      dirtyDirs.delete(rem)
    }
  }

  const runLimited = createConcurrencyLimiter(concurrency)
  const scannedDirs = new Set<string>()
  let frontier = Array.from(dirtyDirs)

  while (frontier.length > 0) {
    if (db.isClosed()) return false
    const currentBatch = frontier.filter((dirRel) => {
      if (scannedDirs.has(dirRel)) return false
      if (skipAssetsDir && (dirRel === "assets" || dirRel.startsWith("assets/"))) {
        return false
      }
      scannedDirs.add(dirRel)
      return true
    })
    if (currentBatch.length === 0) break
    const nextFrontier: string[] = []

    await runWithConcurrency(currentBatch, concurrency, async (dirRel) => {
      if (db.isClosed()) return
      const absDir = dirRel
        ? path.join(rootAbs, ...dirRel.split("/"))
        : rootAbs
      let dirStat: Stats
      try {
        dirStat = await runLimited(() => stat(absDir))
      } catch {
        pruneSearchDirSubtree(syncState.dirCache, dirRel)
        return
      }
      if (!dirStat.isDirectory()) {
        pruneSearchDirSubtree(syncState.dirCache, dirRel)
        return
      }
      let entries: Dirent[]
      try {
        entries = await runLimited(() => readdir(absDir, { withFileTypes: true }))
      } catch {
        return
      }

      const childDirs: string[] = []
      const mdFiles: Array<{ rel: string; abs: string }> = []
      for (const entry of entries) {
        if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue
        const nextRel = dirRel ? `${dirRel}/${entry.name}` : entry.name
        if (skipAssetsDir && nextRel === "assets") continue
        const nextAbs = path.join(absDir, entry.name)
        const kind = await classifyDirentAsync(entry, nextAbs)
        if (kind === "dir") {
          childDirs.push(nextRel)
        } else if (kind === "file" && entry.name.toLowerCase().endsWith(".md")) {
          mdFiles.push({ rel: nextRel, abs: nextAbs })
          dirtyDirFiles.add(nextRel)
        }
      }

      const prevEntry = syncState.dirCache.get(dirRel)
      if (prevEntry) {
        const nextChildSet = new Set(childDirs)
        for (const prevChild of prevEntry.childDirs) {
          if (!nextChildSet.has(prevChild)) {
            pruneSearchDirSubtree(syncState.dirCache, prevChild)
          }
        }
      }
      for (const childRel of childDirs) {
        if (!syncState.dirCache.has(childRel) && !scannedDirs.has(childRel)) {
          nextFrontier.push(childRel)
        }
      }

      syncState.dirCache.set(dirRel, {
        relPath: dirRel,
        absPath: absDir,
        mtimeMs: dirStat.mtimeMs,
        childDirs,
        mdFiles,
      })
    })

    frontier = nextFrontier
  }

  if (db.isClosed()) return false

  syncState.dirCacheSkippedAssets = skipAssetsDir
  if (getVaultWriteGen(rootAbs) === startedWriteGen) {
    syncState.lastWriteGen = startedWriteGen
  }

  const allMdFiles: Array<{ rel: string; abs: string }> = []
  const currentPaths = new Set<string>()
  for (const dirEntry of syncState.dirCache.values()) {
    for (const file of dirEntry.mdFiles) {
      allMdFiles.push(file)
      currentPaths.add(file.rel)
    }
  }

  const deletedPaths: string[] = []
  for (const indexedPath of indexedMeta.keys()) {
    if (!currentPaths.has(indexedPath)) {
      deletedPaths.push(indexedPath)
    }
  }
  if (deletedPaths.length > 0) {
    if (db.isClosed()) return false
    try {
      db.deleteSearchContentsBatch(deletedPaths)
    } catch (err) {
      if (db.isClosed()) return false
      throw err
    }
  }

  const filesToStat = fullStatDue
    ? allMdFiles
    : allMdFiles.filter(
        (file) => dirtyDirFiles.has(file.rel) || !indexedMeta.has(file.rel)
      )

  const staleEntries: SearchContentEntry[] = []
  await runWithConcurrency(filesToStat, concurrency, async (file) => {
    if (db.isClosed()) return
    let fileStat: Stats
    try {
      fileStat = await stat(file.abs)
    } catch {
      return
    }
    const mtimeMs = Math.trunc(fileStat.mtimeMs)
    const indexedMtime = indexedMeta.get(file.rel)
    if (indexedMtime !== undefined && indexedMtime === mtimeMs) {
      return
    }
    try {
      const raw = await readFile(file.abs, "utf8")
      staleEntries.push({
        path: file.rel,
        mtimeMs,
        content: normalizeNewlines(raw),
      })
    } catch {
      // Skip files that disappeared or became unreadable mid-refresh.
    }
  })

  if (db.isClosed()) return false

  if (staleEntries.length > 0) {
    try {
      await db.upsertSearchContentsChunkedAsync(staleEntries)
    } catch (err) {
      if (db.isClosed()) return false
      throw err
    }
  }

  if (db.isClosed()) return false

  if (fullStatDue) {
    syncState.lastFullStatAt = Date.now()
  }
  return true
}

export async function searchVaultDocumentsAsync(
  vaultDir: string,
  db: HavocDatabase,
  query: string,
  options?: SearchVaultOptions
): Promise<VaultSearchResult[]>
export async function searchVaultDocumentsAsync(
  vaultDir: string,
  query: string,
  options?: SearchVaultOptions
): Promise<VaultSearchResult[]>
export async function searchVaultDocumentsAsync(
  vaultDir: string,
  dbOrQuery: HavocDatabase | string,
  queryOrOptions?: string | SearchVaultOptions,
  maybeOptions?: SearchVaultOptions
): Promise<VaultSearchResult[]> {
  let db: HavocDatabase | null
  let query: string
  let options: SearchVaultOptions | undefined

  if (typeof dbOrQuery === "string") {
    db = null
    query = dbOrQuery
    options = queryOrOptions as SearchVaultOptions | undefined
  } else {
    db = dbOrQuery
    query = typeof queryOrOptions === "string" ? queryOrOptions : ""
    options = maybeOptions
  }

  const needle = query.trim()
  if (!needle) return []
  if (options?.signal?.aborted) return []
  const caseSensitive = options?.caseSensitive ?? false
  const needleCmp = caseSensitive ? needle : needle.toLowerCase()
  const maxResults = options?.maxResults ?? DEFAULT_SEARCH_MAX_MATCHES
  if (maxResults <= 0) return []
  const maxDocs =
    options?.maxDocs !== undefined && options.maxDocs > 0
      ? Math.floor(options.maxDocs)
      : DEFAULT_SEARCH_MAX_DOCS
  const maxScanBytes =
    options?.maxScanBytes !== undefined && options.maxScanBytes > 0
      ? Math.floor(options.maxScanBytes)
      : DEFAULT_SEARCH_MAX_SCAN_BYTES
  const concurrency = Math.max(1, options?.concurrency ?? DEFAULT_FS_CONCURRENCY)

  if (db) {
    if (db.isClosed()) return []
    const rootAbs = await canonicalVaultRootAsync(vaultDir)
    if (options?.signal?.aborted || db.isClosed()) return []
    const syncTtlMs = options?.syncTtlMs ?? DEFAULT_SEARCH_SYNC_TTL_MS
    const syncState = getOrCreateSearchSyncState(db, rootAbs)
    const forceSync = options?.forceSync === true
    const needsBlockingSync =
      forceSync ||
      syncState.lastSyncedAt === null ||
      db.countSearchIndexRows() === 0

    const startSync = (forced: boolean): Promise<void> => {
      syncState.inFlightForced = forced
      const run = syncSearchIndexWithVaultAsync(
        rootAbs,
        db,
        concurrency,
        syncState,
        { forceSync: forced }
      )
        .then((completed) => {
          if (completed && !db.isClosed()) {
            syncState.lastSyncedAt = Date.now()
            syncState.syncCount++
          }
        })
        .catch(() => undefined)
        .finally(() => {
          if (syncState.inFlightSync === run) {
            syncState.inFlightSync = null
            syncState.inFlightForced = false
          }
        })
      syncState.inFlightSync = run
      return run
    }

    if (needsBlockingSync) {
      if (syncState.inFlightSync) {
        const wasForced = syncState.inFlightForced
        await syncState.inFlightSync
        if (forceSync && !wasForced && !db.isClosed() && !options?.signal?.aborted) {
          await (syncState.inFlightSync ?? startSync(true))
        }
      } else {
        await startSync(forceSync)
      }
    } else if (
      !syncState.inFlightSync &&
      syncState.lastSyncedAt !== null &&
      Date.now() - syncState.lastSyncedAt >= syncTtlMs
    ) {
      void startSync(false)
    }

    if (options?.signal?.aborted || db.isClosed()) return []

    const results: VaultSearchResult[] = []
    let totalMatches = 0
    await db.forEachSearchMatchResultAsync(
      needle,
      {
        caseSensitive,
        limit: maxDocs,
        maxResults,
        maxScanBytes,
        signal: options?.signal,
        scanChunkSize: options?.scanChunkSize,
      },
      (result) => {
        if (options?.signal?.aborted) return false
        const remaining = maxResults - totalMatches
        if (remaining <= 0 || results.length >= maxDocs) return false
        const cappedMatches =
          result.matches.length > remaining
            ? result.matches.slice(0, remaining)
            : result.matches
        if (cappedMatches.length > 0) {
          totalMatches += cappedMatches.length
          results.push({ path: result.path, matches: cappedMatches })
        }
        return totalMatches < maxResults && results.length < maxDocs
      }
    )
    if (options?.signal?.aborted) return []
    results.sort((a, b) => a.path.localeCompare(b.path))
    return results
  }

  const mdFiles = await collectMarkdownFilesAsync(
    await canonicalVaultRootAsync(vaultDir),
    concurrency
  )
  if (options?.signal?.aborted) return []
  mdFiles.sort((a, b) => a.rel.localeCompare(b.rel))

  const results: VaultSearchResult[] = []
  let totalMatches = 0
  let scannedBytes = 0
  let nextIndex = 0

  const workerCount = Math.min(concurrency, mdFiles.length)
  const workers = Array.from({ length: workerCount }, async () => {
    while (
      !options?.signal?.aborted &&
      totalMatches < maxResults &&
      results.length < maxDocs &&
      scannedBytes < maxScanBytes
    ) {
      const idx = nextIndex++
      if (idx >= mdFiles.length) break
      const file = mdFiles[idx]
      let fileStat: Stats
      try {
        fileStat = await stat(file.abs)
      } catch {
        continue
      }
      if (options?.signal?.aborted) break
      if (scannedBytes + fileStat.size > maxScanBytes) {
        scannedBytes = maxScanBytes
        break
      }
      scannedBytes += fileStat.size
      let raw: string
      try {
        raw = await readFile(file.abs, "utf8")
      } catch {
        continue
      }
      if (options?.signal?.aborted) break
      const remainingBeforeScan = maxResults - totalMatches
      if (remainingBeforeScan <= 0 || results.length >= maxDocs) break

      const content = normalizeNewlines(raw)
      const matches = extractMatchesFromContent(
        content,
        needleCmp,
        caseSensitive,
        remainingBeforeScan
      )
      if (matches.length > 0) {
        const allowed = maxResults - totalMatches
        if (allowed <= 0 || results.length >= maxDocs) break
        const capped =
          matches.length > allowed ? matches.slice(0, allowed) : matches
        totalMatches += capped.length
        results.push({ path: file.rel, matches: capped })
      }
    }
  })

  await Promise.all(workers)
  if (options?.signal?.aborted) return []
  results.sort((a, b) => a.path.localeCompare(b.path))
  return results
}

function hasAnyMarkdown(dir: string): boolean {
  if (!existsSync(dir)) return false
  const stack = [canonicalVaultRoot(dir)]
  while (stack.length > 0) {
    const current = stack.pop()!
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue
      const full = path.join(current, entry.name)
      if (isSymlinkOrMissing(full, entry.isSymbolicLink())) continue
      const st = lstatSafe(full).stat
      if (!st) continue
      if (st.isDirectory()) {
        stack.push(full)
      } else if (st.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        return true
      }
    }
  }
  return false
}

export function seedDemoVaultIfEmpty(
  vaultDir: string,
  specDemoDir: string,
  db: HavocDatabase
): void {
  ensureVaultDir(vaultDir)
  if (hasAnyMarkdown(vaultDir)) return

  const img1 = path.join(specDemoDir, "images/99767156_p5.jpg")
  const img2 = path.join(specDemoDir, "images/atest.png")
  if (existsSync(img1)) {
    copyFileSync(img1, path.join(vaultDir, "assets/p01.jpg"))
  }
  if (existsSync(img2)) {
    copyFileSync(img2, path.join(vaultDir, "assets/p02.png"))
  }

  const demoScript = `---
chapter: ch01
src: ja
tgt: vi
status: draft
tags:
  - comic-tl
---

## Page 01
![[p01.jpg]]

### p01_001 \`bubble\`
> ケイ「こちょこちょアクメ攻撃なんて効きませんから!!」

[n]"Kei sẽ không bị hạ gục bởi những đòn cù léc đâu!!"

### p01_002 \`free\`
> ミレニアム
> こちょこちょ
> 攻撃~!

[i]Mille-nium
[n]Tấn công!! Cù léc cù léc!!
%% TN: keep punchy title style %%

### p01_003 \`free\` #skip
> ドゴォォン

## Page 02
![[p02.png]]

### p02_001 \`bubble\`
> わっ ケイちゃん 大丈夫?
> んあぁ...

[n]Waa, Kei-chan có sao không đó?
[new3]Aa...
`

  const demoNote = `# Havoc Workspace Guide

Welcome to **Havoc**, a collaborative Obsidian Markdown editor and side-by-side comic script workspace.

- Open [[chapters/ch01.md|Chapter 01]] to try the split-pane **Image + SRC/TL Script** view.
- Use \`%% translator notes %%\` for inline editorial remarks that stay excluded from dataset exports.
- Embed reference assets directly with \`![[p01.jpg]]\`.

%% Internal note: TypeR styles are loaded in the TypeR Studio inspector. %%

![[p01.jpg]]
`

  writeVaultDocument(vaultDir, db, "chapters/ch01.md", demoScript, {
    author: "system",
    snapshotMessage: "Initial demo chapter",
  })
  writeVaultDocument(vaultDir, db, "notes/welcome.md", demoNote, {
    author: "system",
    snapshotMessage: "Initial workspace guide",
  })

  if (db.listTyperProfileSummaries().length === 0) {
    const customPath = path.join(specDemoDir, "TypeR_Export_v3_custom.json")
    const defaultPath = path.join(specDemoDir, "TypeR_Export_v3_default.json")
    if (existsSync(customPath)) {
      const json = readFileSync(customPath, "utf8")
      const parsed = parseTyperExport(json, "Custom Scanlation")
      const resolvedName =
        !parsed.name ||
        parsed.name.toLowerCase() === "default" ||
        parsed.name === "Imported TypeR Profile"
          ? "Custom Scanlation"
          : parsed.name
      try {
        db.upsertTyperProfile({
          id: "custom-scanlation",
          name: resolvedName,
          jsonData: json,
          summaryJson: JSON.stringify({
            ...parsed,
            id: "custom-scanlation",
            name: resolvedName,
          }),
          active: true,
        })
      } catch (err) {
        if (!(err instanceof TyperProfileQuotaError)) throw err
      }
    }
    if (existsSync(defaultPath)) {
      const json = readFileSync(defaultPath, "utf8")
      const parsed = parseTyperExport(json, "default")
      try {
        db.upsertTyperProfile({
          id: parsed.id,
          name: parsed.name,
          jsonData: json,
          summaryJson: JSON.stringify(parsed),
          active: false,
        })
      } catch (err) {
        if (!(err instanceof TyperProfileQuotaError)) throw err
      }
    }
  }
}
