import type {
  ComicScriptDocument,
  ScriptBlock,
} from "@havoc/shared/script-format"

export interface BlockIndexEntry {
  block: ScriptBlock
  pageIndex: number
  blockIndex: number
}

export type BlockByIdMap = ReadonlyMap<string, BlockIndexEntry>

export type BlockByIdLookup = ReadonlyMap<
  string,
  { block: ScriptBlock; pageIndex: number; blockIndex?: number }
>

export interface BlockFormatMeta {
  readonly type?: "bubble" | "free"
  readonly skip?: boolean
}

export type BlockFormatByIdLookup = ReadonlyMap<
  string,
  { readonly block: BlockFormatMeta }
>

const EMPTY_BLOCK_BY_ID_MAP: BlockByIdMap = new Map()
const EMPTY_BLOCK_FORMAT_MAP: BlockFormatByIdLookup = new Map()
const blockByIdCache = new WeakMap<ComicScriptDocument, BlockByIdMap>()
const formatMapSourceCache = new WeakMap<BlockFormatByIdLookup, BlockByIdMap>()
const MAX_REVISION_CACHE_ENTRIES = 16
const blockByIdByRevision = new Map<
  number,
  {
    pagesLength: number
    orphanBlocksLength: number
    mapRef: WeakRef<BlockByIdMap>
  }
>()

export interface PreviousBlockByIdEntry {
  readonly doc: ComicScriptDocument
  readonly map: BlockByIdMap
}

export function reconcileBlockFormatMap(
  blockById: BlockByIdMap,
  prev: BlockFormatByIdLookup
): BlockFormatByIdLookup {
  if (blockById.size === 0) return EMPTY_BLOCK_FORMAT_MAP
  if (formatMapSourceCache.get(prev) === blockById) return prev
  if (blockById.size === prev.size) {
    let unchanged = true
    for (const [id, entry] of blockById) {
      const prevEntry = prev.get(id)
      const nextType = entry.block.type ?? "bubble"
      const nextSkip = Boolean(entry.block.skip)
      if (
        !prevEntry ||
        (prevEntry.block.type ?? "bubble") !== nextType ||
        Boolean(prevEntry.block.skip) !== nextSkip
      ) {
        unchanged = false
        break
      }
    }
    if (unchanged) {
      formatMapSourceCache.set(prev, blockById)
      return prev
    }
  }
  const next = new Map<string, { readonly block: BlockFormatMeta }>()
  for (const [id, entry] of blockById) {
    next.set(id, {
      block: {
        type: entry.block.type ?? "bubble",
        skip: Boolean(entry.block.skip),
      },
    })
  }
  formatMapSourceCache.set(next, blockById)
  return next
}

function recordRevisionBlockByIdMap(
  doc: ComicScriptDocument,
  map: BlockByIdMap
): void {
  const revision = doc.structuralRevision
  if (revision === undefined || revision <= 0) return
  if (blockByIdByRevision.size >= MAX_REVISION_CACHE_ENTRIES) {
    for (const [key, entry] of blockByIdByRevision) {
      if (entry.mapRef.deref() === undefined) {
        blockByIdByRevision.delete(key)
      }
    }
    while (blockByIdByRevision.size >= MAX_REVISION_CACHE_ENTRIES) {
      const oldestKey = blockByIdByRevision.keys().next().value
      if (oldestKey === undefined) break
      blockByIdByRevision.delete(oldestKey)
    }
  }
  blockByIdByRevision.set(revision, {
    pagesLength: doc.pages.length,
    orphanBlocksLength: doc.orphanBlocks.length,
    mapRef: new WeakRef(map),
  })
}

function buildBlockByIdMapUncached(doc: ComicScriptDocument): BlockByIdMap {
  const map = new Map<string, BlockIndexEntry>()
  for (let pageIndex = 0; pageIndex < doc.pages.length; pageIndex++) {
    const blocks = doc.pages[pageIndex].blocks
    for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
      const block = blocks[blockIndex]
      if (!map.has(block.id)) {
        map.set(block.id, { block, pageIndex, blockIndex })
      }
    }
  }
  for (let blockIndex = 0; blockIndex < doc.orphanBlocks.length; blockIndex++) {
    const block = doc.orphanBlocks[blockIndex]
    if (!map.has(block.id)) {
      map.set(block.id, { block, pageIndex: -1, blockIndex })
    }
  }
  return map
}

export function getBlockByIdMap(
  doc: ComicScriptDocument,
  prev?: PreviousBlockByIdEntry | null
): BlockByIdMap {
  if (doc.pages.length === 0 && doc.orphanBlocks.length === 0) {
    return EMPTY_BLOCK_BY_ID_MAP
  }
  const cached = blockByIdCache.get(doc)
  if (cached !== undefined) return cached

  const revision = doc.structuralRevision
  if (revision !== undefined && revision > 0) {
    if (
      prev &&
      prev.doc.structuralRevision === revision &&
      prev.doc.pages.length === doc.pages.length &&
      prev.doc.orphanBlocks.length === doc.orphanBlocks.length
    ) {
      blockByIdCache.set(doc, prev.map)
      recordRevisionBlockByIdMap(doc, prev.map)
      return prev.map
    }
    const revEntry = blockByIdByRevision.get(revision)
    if (revEntry !== undefined) {
      const derefed = revEntry.mapRef.deref()
      if (
        derefed !== undefined &&
        revEntry.pagesLength === doc.pages.length &&
        revEntry.orphanBlocksLength === doc.orphanBlocks.length
      ) {
        blockByIdCache.set(doc, derefed)
        return derefed
      }
      blockByIdByRevision.delete(revision)
    }
  }

  const map = buildBlockByIdMapUncached(doc)
  blockByIdCache.set(doc, map)
  recordRevisionBlockByIdMap(doc, map)
  return map
}

export function buildBlockByIdMap(doc: ComicScriptDocument): BlockByIdMap {
  return getBlockByIdMap(doc)
}
