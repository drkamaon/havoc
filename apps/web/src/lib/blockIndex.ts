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

export function reconcileBlockFormatMap(
  blockById: BlockByIdMap,
  prev: BlockFormatByIdLookup
): BlockFormatByIdLookup {
  if (blockById.size === 0) return EMPTY_BLOCK_FORMAT_MAP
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
    if (unchanged) return prev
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
  return next
}

export function buildBlockByIdMap(doc: ComicScriptDocument): BlockByIdMap {
  if (doc.pages.length === 0 && doc.orphanBlocks.length === 0) {
    return EMPTY_BLOCK_BY_ID_MAP
  }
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
