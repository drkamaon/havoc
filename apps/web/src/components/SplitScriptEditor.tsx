import {
  applyStylePrefix,
  createPrefixMatcher,
  parseComicScript,
  patchComicScriptBlock,
  serializeComicScript,
  type ComicScriptDocument,
  type PrefixMatchResult,
  type ScriptBlock,
  type ScriptPage,
  type TyperProfile,
} from "@havoc/shared"
import type { EditorFocusRequest, MarkdownChangeMeta } from "./types"
import { InlineFormError } from "./InlineFormError"
import { LabeledSelectTrigger } from "./LabeledSelectTrigger"
import { TypeRPrefixBadge } from "./TypeRPrefixBadge"
import { WorkbenchSelectItem } from "./WorkbenchSelectItem"
import { Button } from "@ui-sdk/react/button"
import {
  formatLabelInName,
  formatSelectTriggerName,
  normalizeBcp47Lang,
} from "../lib/a11y"
import {
  createActiveBlockStore,
  useIsBlockActive,
  type ActiveBlockStore,
} from "../lib/activeBlockStore"
import {
  getBlockByIdMap,
  type BlockByIdLookup,
  type BlockByIdMap,
} from "../lib/blockIndex"
import { useScaledRowHeight } from "../lib/scaledRowHeight"
import {
  createFrameScheduler,
  createScrollContainerController,
  useVirtualizedScrollWindow,
  type FrameScheduler,
  type ScrollContainerController,
} from "../lib/useVirtualizedScrollWindow"
import { Field, FieldLabel } from "@ui-sdk/react/field"
import { FileInput, FileInputTrigger } from "@ui-sdk/react/file-input"
import { Input } from "@ui-sdk/react/input"
import {
  createResizableController,
  Resizable,
  ResizableHandle,
  ResizablePanel,
} from "@ui-sdk/react/resizable"
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select"
import { Switch, SwitchThumb } from "@ui-sdk/react/switch"
import { Textarea } from "@ui-sdk/react/textarea"
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ImageIcon,
  MessageSquarePlusIcon,
  MinusIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react"
import * as React from "react"

const STATUS_ITEMS = [
  { value: "draft", label: "draft" },
  { value: "done", label: "done" },
]

const REGION_TYPE_ITEMS = [
  { value: "bubble", label: "bubble" },
  { value: "free", label: "free" },
]

const REGION_TYPE_LABEL_BY_VALUE = new Map<string, string>(
  REGION_TYPE_ITEMS.map((item) => [item.value, item.label])
)

const REGION_TYPE_SELECT_ITEMS = REGION_TYPE_ITEMS.map((item) => (
  <WorkbenchSelectItem key={item.value} value={item.value}>
    {item.label}
  </WorkbenchSelectItem>
))

const BLOCK_CARD_ESTIMATED_HEIGHT_REM = 10
const BLOCK_CARD_FALLBACK_HEIGHT_PX = 160
const BLOCK_CARD_GAP_REM = 0.75
const BLOCK_CARD_FALLBACK_GAP_PX = 12
const BLOCK_LIST_OVERSCAN = 5
const BLOCK_LIST_FALLBACK_VIEWPORT_HEIGHT = 800
const COMPACT_FRONTMATTER_ENTER_HEIGHT = 460
const COMPACT_FRONTMATTER_EXIT_HEIGHT = 480

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
}

const FOCUSABLE_ELEMENT_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "iframe",
  '[contenteditable]:not([contenteditable="false"])',
  "[tabindex]",
].join(", ")

function isElementHiddenOrDisabled(el: HTMLElement): boolean {
  if (el.hidden) return true
  if (
    (el as HTMLButtonElement).disabled === true ||
    el.hasAttribute("disabled")
  ) {
    return true
  }
  if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return true
  let node: HTMLElement | null = el
  while (node) {
    const display = node.style?.display
    const visibility = node.style?.visibility
    if (display === "none" || visibility === "hidden") return true
    node = node.parentElement
  }
  return false
}

function isTabbableElement(el: HTMLElement): boolean {
  if (isElementHiddenOrDisabled(el)) return false
  if (el.hasAttribute("tabindex")) {
    const parsed = Number.parseInt(el.getAttribute("tabindex") ?? "", 10)
    return !Number.isNaN(parsed) && parsed >= 0
  }
  return true
}

function getTabbableElements(root: ParentNode): HTMLElement[] {
  const candidates = root.querySelectorAll<HTMLElement>(
    FOCUSABLE_ELEMENT_SELECTOR
  )
  const result: HTMLElement[] = []
  for (const el of candidates) {
    if (isTabbableElement(el)) {
      result.push(el)
    }
  }
  return result
}

function focusAdjacentOutsideFeed(
  feedEl: HTMLElement,
  direction: "before" | "after"
): boolean {
  const doc = feedEl.ownerDocument
  const scope = doc.body ?? doc
  const candidates = getTabbableElements(scope)
  if (direction === "before") {
    let prev: HTMLElement | null = null
    for (const el of candidates) {
      if (el === feedEl || feedEl.contains(el) || el.contains(feedEl)) continue
      const rel = feedEl.compareDocumentPosition(el)
      if (rel & Node.DOCUMENT_POSITION_PRECEDING) {
        prev = el
      } else if (rel & Node.DOCUMENT_POSITION_FOLLOWING) {
        break
      }
    }
    if (prev) {
      prev.focus()
      return true
    }
    return false
  }
  for (const el of candidates) {
    if (el === feedEl || feedEl.contains(el) || el.contains(feedEl)) continue
    const rel = feedEl.compareDocumentPosition(el)
    if (rel & Node.DOCUMENT_POSITION_FOLLOWING) {
      el.focus()
      return true
    }
  }
  return false
}

function measureListOffset(
  scrollEl: HTMLElement | null,
  listEl: HTMLElement | null
): number {
  if (!scrollEl || !listEl) return 0
  const scrollRect = scrollEl.getBoundingClientRect()
  const listRect = listEl.getBoundingClientRect()
  // Guard against jsdom returning all-zero rects even after scrollTop advances.
  if (
    scrollRect.height > 0 ||
    listRect.height > 0 ||
    listRect.top !== 0 ||
    scrollRect.top !== 0
  ) {
    return Math.max(0, listRect.top - scrollRect.top + scrollEl.scrollTop)
  }
  let offset = 0
  let node: HTMLElement | null = listEl
  while (node && node !== scrollEl) {
    offset += node.offsetTop
    const parent = node.offsetParent as HTMLElement | null
    if (!parent || !scrollEl.contains(parent)) break
    node = parent
  }
  return Math.max(0, offset)
}

interface BlockListLayout {
  offsets: Float64Array
  heights: Float64Array
  totalHeight: number
}

function computeBlockLayout(
  blocks: ScriptBlock[],
  measuredHeights: ReadonlyMap<string, number>,
  estimatedHeight: number,
  gap: number
): BlockListLayout {
  const count = blocks.length
  const offsets = new Float64Array(count)
  const heights = new Float64Array(count)
  let cursor = 0
  for (let i = 0; i < count; i++) {
    offsets[i] = cursor
    const measured = measuredHeights.get(blocks[i].id)
    const height =
      measured !== undefined && measured > 0 ? measured : estimatedHeight
    heights[i] = height
    cursor += height + (i < count - 1 ? gap : 0)
  }
  return { offsets, heights, totalHeight: cursor }
}

function computeVisibleRange(
  layout: BlockListLayout,
  relativeScrollTop: number,
  viewportHeight: number,
  overscan: number,
  estimatedStride: number
): { startIndex: number; endIndex: number } {
  const count = layout.heights.length
  if (count === 0) return { startIndex: 0, endIndex: 0 }

  const relativeScrollBottom = relativeScrollTop + viewportHeight
  const overscanPx = overscan * estimatedStride

  if (relativeScrollBottom + overscanPx <= 0) {
    return { startIndex: 0, endIndex: 0 }
  }
  if (relativeScrollTop - overscanPx >= layout.totalHeight) {
    return { startIndex: count, endIndex: count }
  }
  if (relativeScrollBottom <= 0) {
    return { startIndex: 0, endIndex: Math.min(count, overscan) }
  }
  if (relativeScrollTop >= layout.totalHeight) {
    return { startIndex: Math.max(0, count - overscan), endIndex: count }
  }

  let lo = 0
  let hi = count - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (layout.offsets[mid] + layout.heights[mid] <= relativeScrollTop) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  const firstVisible = lo

  lo = firstVisible
  hi = count - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    if (layout.offsets[mid] < relativeScrollBottom) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  const lastVisible = lo

  return {
    startIndex: Math.max(0, firstVisible - overscan),
    endIndex: Math.min(count, lastVisible + 1 + overscan),
  }
}

type RegionType = "bubble" | "free"

type ScriptBlockField = "src" | "tl"

const DRAFT_FLUSH_MS = 135

const draftKey = (blockId: string, field: ScriptBlockField) =>
  `${blockId}\u0000${field}`

function applyPendingDrafts(
  doc: ComicScriptDocument,
  drafts: Map<string, string>
): ComicScriptDocument {
  if (drafts.size === 0) return doc
  let changed = false
  const patchBlock = (block: ScriptBlock): ScriptBlock => {
    const nextSrc = drafts.get(draftKey(block.id, "src"))
    const nextTl = drafts.get(draftKey(block.id, "tl"))
    if (nextSrc === undefined && nextTl === undefined) return block
    changed = true
    return {
      ...block,
      src: nextSrc === undefined ? block.src : nextSrc,
      tl: nextTl === undefined ? block.tl : nextTl,
    }
  }
  const pages = doc.pages.map((page) => {
    const blocks = page.blocks.map(patchBlock)
    return blocks.some((block, idx) => block !== page.blocks[idx])
      ? { ...page, blocks }
      : page
  })
  const orphanBlocks = doc.orphanBlocks.map(patchBlock)
  if (!changed) return doc
  return { ...doc, pages, orphanBlocks, structuralRevision: undefined }
}

function findBlockLocation(
  doc: ComicScriptDocument,
  blockId: string
): { pageIndex: number; blockIndex: number } | null {
  for (let p = 0; p < doc.pages.length; p++) {
    const blocks = doc.pages[p].blocks
    for (let b = 0; b < blocks.length; b++) {
      if (blocks[b].id === blockId) {
        return { pageIndex: p, blockIndex: b }
      }
    }
  }
  return null
}

function transformBlock(
  doc: ComicScriptDocument,
  blockId: string,
  updater: (block: ScriptBlock) => ScriptBlock | null
): ComicScriptDocument {
  let changed = false
  const mapBlocks = (blocks: ScriptBlock[]): ScriptBlock[] => {
    const next: ScriptBlock[] = []
    for (const block of blocks) {
      if (block.id !== blockId) {
        next.push(block)
        continue
      }
      const updated = updater(block)
      changed = true
      if (updated) next.push(updated)
    }
    return next
  }
  const pages = doc.pages.map((page) => {
    const blocks = mapBlocks(page.blocks)
    return blocks === page.blocks ? page : { ...page, blocks }
  })
  const orphanBlocks = mapBlocks(doc.orphanBlocks)
  if (!changed) return doc
  return { ...doc, pages, orphanBlocks, structuralRevision: undefined }
}

function addBlockToPage(
  doc: ComicScriptDocument,
  pageIdx: number
): { doc: ComicScriptDocument; blockId: string | null } {
  const page = doc.pages[pageIdx]
  if (!page) return { doc, blockId: null }
  const pNum = String(page.pageNumber ?? pageIdx + 1).padStart(2, "0")
  let seq = page.blocks.length + 1
  const used = new Set(page.blocks.map((b) => b.id))
  while (used.has(`p${pNum}_${String(seq).padStart(3, "0")}`)) seq++
  const newId = `p${pNum}_${String(seq).padStart(3, "0")}`
  const pages = doc.pages.map((p, idx) =>
    idx === pageIdx
      ? {
          ...p,
          blocks: [
            ...p.blocks,
            {
              id: newId,
              type: "bubble" as const,
              skip: false,
              src: "",
              tl: "",
              line: 1,
            },
          ],
        }
      : p
  )
  return {
    doc: { ...doc, pages, structuralRevision: undefined },
    blockId: newId,
  }
}

function addPageToDoc(doc: ComicScriptDocument): ComicScriptDocument {
  const nextNum =
    doc.pages.reduce((max, p) => Math.max(max, p.pageNumber ?? 0), 0) + 1
  const pLabel = String(nextNum).padStart(2, "0")
  return {
    ...doc,
    structuralRevision: undefined,
    hasFrontmatter: true,
    frontmatter: {
      chapter: doc.frontmatter.chapter || "ch01",
      src: doc.frontmatter.src || "ja",
      tgt: doc.frontmatter.tgt || "vi",
      status: doc.frontmatter.status || "draft",
      ...doc.frontmatter,
    },
    pages: [
      ...doc.pages,
      {
        heading: `Page ${pLabel}`,
        pageNumber: nextNum,
        blocks: [
          {
            id: `p${pLabel}_001`,
            type: "bubble",
            skip: false,
            src: "",
            tl: "",
            line: 1,
          },
        ],
        line: 1,
      },
    ],
  }
}

/**
 * Keeps a textarea's text local while typing so keystrokes only re-render the
 * owning card. Incoming prop updates sync back unless they are older than a
 * local edit that has not been echoed yet. `revision` forces a resync after a
 * structural change (skip toggle, prefix apply, external document swap).
 */
function useLocalDraft(
  value: string,
  revision: number,
  onDraft: (text: string) => void
): [string, (next: string) => void] {
  const [draft, setDraft] = React.useState(value)
  const draftRef = React.useRef(value)
  const prevValueRef = React.useRef(value)
  const pendingLocalRef = React.useRef(false)
  const revisionRef = React.useRef(revision)

  React.useEffect(() => {
    const valueChanged = prevValueRef.current !== value
    const force = revisionRef.current !== revision && valueChanged
    revisionRef.current = revision
    if (value === draftRef.current) {
      pendingLocalRef.current = false
      prevValueRef.current = value
      return
    }
    if (pendingLocalRef.current && !force) return
    pendingLocalRef.current = false
    prevValueRef.current = value
    draftRef.current = value
    setDraft(value)
  }, [revision, value])

  const change = React.useCallback(
    (next: string) => {
      if (next === draftRef.current) return
      draftRef.current = next
      pendingLocalRef.current = true
      setDraft(next)
      onDraft(next)
    },
    [onDraft]
  )

  return [draft, change]
}

function isSamePrefixMatch(
  a: PrefixMatchResult | null,
  b: PrefixMatchResult | null
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.prefix === b.prefix && a.style === b.style
}

function getFirstLineMatch(
  text: string,
  matchPrefix?: (line: string, folderId?: string | null) => PrefixMatchResult | null
): PrefixMatchResult | null {
  if (!matchPrefix) return null
  const nl = text.indexOf("\n")
  return matchPrefix(nl === -1 ? text : text.slice(0, nl))
}

export const DraftTextareaField = React.memo(function DraftTextareaField({
  label,
  fieldKind,
  value,
  revision,
  lang,
  placeholder,
  className,
  onDraft,
  matchPrefix,
  onPrefixMatchChange,
}: {
  label: string
  fieldKind?: "src" | "tl"
  value: string
  revision: number
  lang?: string
  placeholder: string
  className: string
  onDraft: (text: string) => void
  matchPrefix?: (line: string, folderId?: string | null) => PrefixMatchResult | null
  onPrefixMatchChange?: (match: PrefixMatchResult | null) => void
}) {
  const lastMatchRef = React.useRef<PrefixMatchResult | null>(
    getFirstLineMatch(value, matchPrefix)
  )
  const [localMatch, setLocalMatch] = React.useState<PrefixMatchResult | null>(
    () => lastMatchRef.current
  )

  const handleDraft = React.useCallback(
    (next: string) => {
      onDraft(next)
      if (matchPrefix) {
        const nextMatch = getFirstLineMatch(next, matchPrefix)
        if (!isSamePrefixMatch(lastMatchRef.current, nextMatch)) {
          lastMatchRef.current = nextMatch
          setLocalMatch(nextMatch)
          onPrefixMatchChange?.(nextMatch)
        }
      }
    },
    [matchPrefix, onDraft, onPrefixMatchChange]
  )

  const [draft, change] = useLocalDraft(value, revision, handleDraft)

  React.useEffect(() => {
    const nextMatch = getFirstLineMatch(draft, matchPrefix)
    if (!isSamePrefixMatch(lastMatchRef.current, nextMatch)) {
      lastMatchRef.current = nextMatch
      setLocalMatch(nextMatch)
      onPrefixMatchChange?.(nextMatch)
    }
  }, [draft, matchPrefix, onPrefixMatchChange])

  const textareaStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    if (!localMatch) return undefined
    return {
      fontWeight: localMatch.style.syntheticBold ? 700 : undefined,
      fontStyle: localMatch.style.syntheticItalic ? "italic" : undefined,
      textAlign: localMatch.style.alignment,
    }
  }, [localMatch])

  return (
    <Field>
      <FieldLabel className="font-mono text-xs text-[var(--ui-muted-foreground)]">
        {label}
      </FieldLabel>
      <Textarea
        autoResize
        data-script-field={fieldKind}
        lang={lang}
        value={draft}
        onValueChange={change}
        placeholder={placeholder}
        className={className}
        style={textareaStyle}
      />
    </Field>
  )
})

const ScriptBlockCard = React.memo(function ScriptBlockCard({
  blockId,
  headingId,
  blockType,
  skip,
  src,
  tl,
  srcLang,
  tgtLang,
  isActive,
  activeBlockStore,
  revision,
  prefixItems,
  prefixLabelByValue,
  prefixSelectItems,
  matchPrefix,
  onFocusBlock,
  onDraftChange,
  onFlushDrafts,
  onFlushBlockDraft,
  onTypeChange,
  onToggleSkip,
  onDeleteBlock,
  onAddNote,
  onApplyPrefix,
}: {
  blockId: string
  headingId?: string
  blockType: RegionType
  skip: boolean
  src: string
  tl: string
  srcLang?: string
  tgtLang?: string
  isActive?: boolean
  activeBlockStore?: ActiveBlockStore
  revision: number
  prefixItems: Array<{ value: string; label: string }>
  prefixLabelByValue: ReadonlyMap<string, string>
  prefixSelectItems: React.ReactNode
  matchPrefix: (line: string, folderId?: string | null) => PrefixMatchResult | null
  onFocusBlock: (blockId: string) => void
  onDraftChange: (blockId: string, field: ScriptBlockField, text: string) => void
  onFlushDrafts: () => void
  onFlushBlockDraft?: (blockId: string) => void
  onTypeChange: (blockId: string, type: RegionType) => void
  onToggleSkip: (blockId: string, checked: boolean) => void
  onDeleteBlock: (blockId: string) => void
  onAddNote: (blockId: string) => void
  onApplyPrefix: (blockId: string, prefix: string) => void
}) {
  const resolvedIsActive = useIsBlockActive(activeBlockStore, blockId, isActive)
  const handleSrcDraft = React.useCallback(
    (text: string) => onDraftChange(blockId, "src", text),
    [blockId, onDraftChange]
  )
  const handleTlDraft = React.useCallback(
    (text: string) => onDraftChange(blockId, "tl", text),
    [blockId, onDraftChange]
  )
  const [matched, setMatched] = React.useState<PrefixMatchResult | null>(() =>
    getFirstLineMatch(tl, matchPrefix)
  )
  const handlePrefixMatchChange = React.useCallback(
    (next: PrefixMatchResult | null) => {
      setMatched((prev) => (isSamePrefixMatch(prev, next) ? prev : next))
    },
    []
  )

  React.useEffect(() => {
    return () => {
      onFlushBlockDraft?.(blockId)
    }
  }, [blockId, onFlushBlockDraft])

  const activeRegionTypeLabel =
    REGION_TYPE_LABEL_BY_VALUE.get(blockType) ?? blockType
  const activePrefixLabel = matched?.prefix
    ? (prefixLabelByValue.get(matched.prefix) ?? matched.prefix)
    : ""

  return (
    <div
      onFocus={() => onFocusBlock(blockId)}
      onBlur={onFlushDrafts}
      data-block-id={blockId}
      data-skipped={skip ? "" : undefined}
      className={`rounded-md border p-3 transition-colors motion-reduce:transition-none ${
        resolvedIsActive
          ? "border-[var(--ui-ring-border)] bg-[var(--ui-card)]"
          : "border-[var(--havoc-hairline)] bg-[var(--ui-card)]"
      }`}
    >
      <div className="mb-2.5 flex flex-wrap items-center gap-2">
        <h3
          id={headingId}
          className="m-0 rounded bg-[var(--ui-secondary)] px-2 py-0.5 font-mono text-xs font-semibold"
        >
          {blockId}
        </h3>

        <span
          className={`rounded px-1.5 py-0.5 font-mono text-[0.625rem] font-semibold uppercase tracking-wide ${
            blockType === "bubble" ? "havoc-pill-bubble" : "havoc-pill-free"
          }`}
        >
          {blockType}
        </span>

        {skip ? (
          <span className="havoc-pill-skip rounded px-1.5 py-0.5 font-mono text-[0.625rem] font-semibold tracking-wide">
            #SKIP
          </span>
        ) : null}

        <Select
          items={REGION_TYPE_ITEMS}
          value={blockType}
          onValueChange={(val) => {
            if (val === "bubble" || val === "free") {
              onTypeChange(blockId, val)
            }
          }}
        >
          <SelectTrigger
            aria-label={formatSelectTriggerName(
              activeRegionTypeLabel,
              `Region type ${blockId}`
            )}
            className="w-24"
          >
            <SelectValue />
            <ChevronDownIcon
              className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]"
              aria-hidden="true"
            />
          </SelectTrigger>
          <SelectContent>{REGION_TYPE_SELECT_ITEMS}</SelectContent>
        </Select>

        <label className="inline-flex items-center gap-1.5 text-xs">
          <Switch
            aria-label={`Skip ${blockId}`}
            checked={skip}
            onCheckedChange={(checked) => onToggleSkip(blockId, checked)}
          >
            <SwitchThumb />
          </Switch>
          <span>#skip</span>
        </label>

        {matched ? (
          <TypeRPrefixBadge
            prefix={matched.prefix}
            prefixColor={matched.style.prefixColor}
            detail={`${matched.style.fontName} (${matched.style.fontSize}px)`}
            title={`${matched.prefix} ${matched.style.fontName} (${matched.style.fontSize}px)`}
            className="max-w-44 px-2"
          />
        ) : null}

        <div className="ms-auto flex shrink-0 items-center gap-1.5">
          {prefixItems.length > 0 ? (
            <Select
              items={prefixItems}
              value={matched?.prefix ?? null}
              onValueChange={(val) => {
                if (typeof val !== "string") return
                onApplyPrefix(blockId, val)
              }}
            >
              <SelectTrigger
                aria-label={formatSelectTriggerName(
                  activePrefixLabel,
                  `TypeR prefix ${blockId}`,
                  "TypeR style…"
                )}
                className="w-36"
              >
                <SelectValue placeholder="TypeR style…" />
                <ChevronDownIcon
                  className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]"
                  aria-hidden="true"
                />
              </SelectTrigger>
              <SelectContent>{prefixSelectItems}</SelectContent>
            </Select>
          ) : null}

          <Button
            aria-label={`Add note to ${blockId}`}
            onClick={() => onAddNote(blockId)}
          >
            <MessageSquarePlusIcon className="size-3.5" aria-hidden="true" />
          </Button>

          <Button
            aria-label={`Delete block ${blockId}`}
            onClick={() => onDeleteBlock(blockId)}
          >
            <Trash2Icon className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <DraftTextareaField
          label={`SRC for ${blockId}`}
          fieldKind="src"
          value={src}
          revision={revision}
          lang={srcLang}
          placeholder="> Source OCR text"
          className="font-mono text-sm"
          onDraft={handleSrcDraft}
        />

        <DraftTextareaField
          label={`TL for ${blockId}`}
          fieldKind="tl"
          value={tl}
          revision={revision}
          lang={tgtLang}
          placeholder="[n]Translated dialogue"
          className="text-sm"
          onDraft={handleTlDraft}
          matchPrefix={matchPrefix}
          onPrefixMatchChange={handlePrefixMatchChange}
        />
      </div>
    </div>
  )
})

interface VirtualizedBlockListHandle {
  scrollToBlock: (
    blockId: string,
    onMounted?: () => void
  ) => "mounted" | "pending" | false
  syncScroll: () => void
}

interface VirtualizedBlockCardSharedProps {
  srcLang?: string
  tgtLang?: string
  activeBlockId?: string | null
  activeBlockStore?: ActiveBlockStore
  revision: number
  prefixItems: Array<{ value: string; label: string }>
  prefixLabelByValue: ReadonlyMap<string, string>
  prefixSelectItems: React.ReactNode
  matchPrefix: (line: string, folderId?: string | null) => PrefixMatchResult | null
  onFocusBlock: (blockId: string) => void
  onDraftChange: (blockId: string, field: ScriptBlockField, text: string) => void
  onFlushDrafts: () => void
  onFlushBlockDraft: (blockId: string) => void
  onTypeChange: (blockId: string, type: RegionType) => void
  onToggleSkip: (blockId: string, checked: boolean) => void
  onDeleteBlock: (blockId: string) => void
  onAddNote: (blockId: string) => void
  onApplyPrefix: (blockId: string, prefix: string) => void
}

const VirtualizedBlockItem = React.memo(function VirtualizedBlockItem({
  block,
  index,
  setSize,
  isFirstMounted,
  rovingBlockStore,
  mountedBlockIdsRef,
  marginBottom,
  srcLang,
  tgtLang,
  isActive,
  activeBlockStore,
  revision,
  prefixItems,
  prefixLabelByValue,
  prefixSelectItems,
  matchPrefix,
  onFocusBlock,
  onDraftChange,
  onFlushDrafts,
  onFlushBlockDraft,
  onTypeChange,
  onToggleSkip,
  onDeleteBlock,
  onAddNote,
  onApplyPrefix,
  onRegisterNode,
  onItemKeyDown,
}: Omit<VirtualizedBlockCardSharedProps, "activeBlockId"> & {
  block: ScriptBlock
  index: number
  setSize: number
  isFirstMounted: boolean
  rovingBlockStore: ActiveBlockStore
  mountedBlockIdsRef: React.RefObject<ReadonlySet<string>>
  marginBottom: number
  isActive?: boolean
  onRegisterNode: (blockId: string, node: HTMLDivElement | null) => void
  onItemKeyDown: (
    index: number,
    event: React.KeyboardEvent<HTMLDivElement>
  ) => void
}) {
  const headingId = React.useId()
  const isRovingTabStop = React.useSyncExternalStore(
    rovingBlockStore.subscribe,
    () => {
      const current = rovingBlockStore.getSnapshot()
      if (current !== null && mountedBlockIdsRef.current.has(current)) {
        return current === block.id
      }
      return isFirstMounted
    },
    () => isFirstMounted
  )

  const itemRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      onRegisterNode(block.id, node)
    },
    [block.id, onRegisterNode]
  )

  const handleArticleFocus = React.useCallback(
    (event: React.FocusEvent<HTMLDivElement>) => {
      if (event.target === event.currentTarget) {
        onFocusBlock(block.id)
      }
    },
    [block.id, onFocusBlock]
  )

  const handleArticleKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      onItemKeyDown(index, event)
    },
    [index, onItemKeyDown]
  )

  return (
    <div
      ref={itemRef}
      role="article"
      aria-setsize={setSize}
      aria-posinset={index + 1}
      aria-labelledby={headingId}
      tabIndex={isRovingTabStop ? 0 : -1}
      data-virtual-block-item={block.id}
      className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ui-ring)]"
      style={marginBottom > 0 ? { marginBottom } : undefined}
      onFocus={handleArticleFocus}
      onKeyDown={handleArticleKeyDown}
    >
      <ScriptBlockCard
        blockId={block.id}
        headingId={headingId}
        blockType={block.type ?? "bubble"}
        skip={block.skip}
        src={block.src}
        tl={block.tl}
        srcLang={srcLang}
        tgtLang={tgtLang}
        isActive={isActive}
        activeBlockStore={activeBlockStore}
        revision={revision}
        prefixItems={prefixItems}
        prefixLabelByValue={prefixLabelByValue}
        prefixSelectItems={prefixSelectItems}
        matchPrefix={matchPrefix}
        onFocusBlock={onFocusBlock}
        onDraftChange={onDraftChange}
        onFlushDrafts={onFlushDrafts}
        onFlushBlockDraft={onFlushBlockDraft}
        onTypeChange={onTypeChange}
        onToggleSkip={onToggleSkip}
        onDeleteBlock={onDeleteBlock}
        onAddNote={onAddNote}
        onApplyPrefix={onApplyPrefix}
      />
    </div>
  )
})

interface VisibleBlockRange {
  startIndex: number
  endIndex: number
}

function isSameVisibleRange(
  a: VisibleBlockRange,
  b: VisibleBlockRange
): boolean {
  return a.startIndex === b.startIndex && a.endIndex === b.endIndex
}

const VirtualizedBlockList = React.memo(function VirtualizedBlockList({
  blocks,
  labelledById,
  scrollContainerRef,
  scrollController,
  resetKey,
  handleRef,
  srcLang,
  tgtLang,
  activeBlockId,
  activeBlockStore,
  revision,
  prefixItems,
  prefixLabelByValue,
  prefixSelectItems,
  matchPrefix,
  onFocusBlock,
  onDraftChange,
  onFlushDrafts,
  onFlushBlockDraft,
  onTypeChange,
  onToggleSkip,
  onDeleteBlock,
  onAddNote,
  onApplyPrefix,
}: VirtualizedBlockCardSharedProps & {
  blocks: ScriptBlock[]
  labelledById: string
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
  scrollController: ScrollContainerController
  resetKey: string
  handleRef?: React.Ref<VirtualizedBlockListHandle>
}) {
  const listRef = React.useRef<HTMLDivElement | null>(null)
  const [rovingBlockStore] = React.useState(() => createActiveBlockStore(null))
  const [pendingMountBlockId, setPendingMountBlockId] = React.useState<
    string | null
  >(null)
  const mountedBlockIdsRef = React.useRef<ReadonlySet<string>>(new Set())
  const estimatedCardHeight = useScaledRowHeight(
    BLOCK_CARD_ESTIMATED_HEIGHT_REM,
    BLOCK_CARD_FALLBACK_HEIGHT_PX
  )
  const cardGap = useScaledRowHeight(
    BLOCK_CARD_GAP_REM,
    BLOCK_CARD_FALLBACK_GAP_PX
  )

  const measuredHeightsRef = React.useRef(new Map<string, number>())
  const prevResetKeyRef = React.useRef(resetKey)
  const prevEstimatedHeightRef = React.useRef(estimatedCardHeight)
  const [measureVersion, setMeasureVersion] = React.useState(0)
  const [, setPinVersion] = React.useState(0)
  const [forcedBlockId, setForcedBlockId] = React.useState<string | null>(null)
  const forcedBlockIdRef = React.useRef<string | null>(null)
  const scrollClearForcedRef = React.useRef(false)
  const listOffsetRef = React.useRef(0)
  const viewportHeightRef = React.useRef(BLOCK_LIST_FALLBACK_VIEWPORT_HEIGHT)

  const focusedBlockIdRef = React.useRef<string | null>(null)
  const wasPinnedOutOfWindowRef = React.useRef(false)
  const nodeToBlockIdRef = React.useRef(new Map<Element, string>())
  const blockIdToNodeRef = React.useRef(new Map<string, HTMLDivElement>())
  const itemResizeObserverRef = React.useRef<ResizeObserver | null>(null)
  const measureSchedulerRef = React.useRef<FrameScheduler | null>(null)
  const pendingFallbackNodesRef = React.useRef(
    new Map<string, HTMLDivElement>()
  )
  const fallbackRafIdRef = React.useRef<number | null>(null)
  const pendingScrollFocusRef = React.useRef<{
    blockId: string
    onMounted: () => void
  } | null>(null)

  if (
    prevResetKeyRef.current !== resetKey ||
    prevEstimatedHeightRef.current !== estimatedCardHeight
  ) {
    prevResetKeyRef.current = resetKey
    prevEstimatedHeightRef.current = estimatedCardHeight
    measuredHeightsRef.current.clear()
  }

  const layout = React.useMemo(() => {
    void resetKey
    void measureVersion
    return computeBlockLayout(
      blocks,
      measuredHeightsRef.current,
      estimatedCardHeight,
      cardGap
    )
  }, [blocks, measureVersion, estimatedCardHeight, cardGap, resetKey])

  const estimatedStride = estimatedCardHeight + cardGap
  const layoutRef = React.useRef<{
    blocks: ScriptBlock[]
    offsets: Float64Array
    heights: Float64Array
    totalHeight: number
    estimatedStride: number
  }>({
    blocks,
    offsets: layout.offsets,
    heights: layout.heights,
    totalHeight: layout.totalHeight,
    estimatedStride,
  })
  layoutRef.current = {
    blocks,
    offsets: layout.offsets,
    heights: layout.heights,
    totalHeight: layout.totalHeight,
    estimatedStride,
  }

  const refreshGeometry = React.useCallback(() => {
    const scrollEl = scrollContainerRef.current
    if (!scrollEl) return
    listOffsetRef.current = measureListOffset(scrollEl, listRef.current)
    if (scrollEl.clientHeight > 0) {
      viewportHeightRef.current = scrollEl.clientHeight
    }
  }, [scrollContainerRef])

  const computeNextRange = React.useCallback((): VisibleBlockRange => {
    const scrollEl = scrollContainerRef.current
    const currentScrollTop = scrollEl ? scrollEl.scrollTop : 0
    const relativeScrollTop = currentScrollTop - listOffsetRef.current
    const currentLayout = layoutRef.current
    return computeVisibleRange(
      currentLayout,
      relativeScrollTop,
      viewportHeightRef.current,
      BLOCK_LIST_OVERSCAN,
      currentLayout.estimatedStride
    )
  }, [scrollContainerRef])

  const handleBeforeScrollCommit = React.useCallback(() => {
    if (!scrollClearForcedRef.current) return
    scrollClearForcedRef.current = false
    if (
      pendingScrollFocusRef.current === null &&
      forcedBlockIdRef.current !== null
    ) {
      forcedBlockIdRef.current = null
      setForcedBlockId(null)
    }
  }, [])

  const {
    window: visibleRange,
    schedule: scheduleScrollWindow,
    flush: flushScrollWindow,
  } = useVirtualizedScrollWindow<VisibleBlockRange>({
    initialWindow: computeNextRange,
    computeWindow: computeNextRange,
    isEqual: isSameVisibleRange,
    resetKey,
    scheduler: scrollController.scheduler,
    onBeforeCommit: handleBeforeScrollCommit,
  })

  React.useLayoutEffect(() => {
    focusedBlockIdRef.current = null
    wasPinnedOutOfWindowRef.current = false
    scrollClearForcedRef.current = false
    pendingScrollFocusRef.current = null
    setPendingMountBlockId(null)
    rovingBlockStore.setActiveBlockId(null)
    if (forcedBlockIdRef.current !== null) {
      forcedBlockIdRef.current = null
      setForcedBlockId(null)
    }
    refreshGeometry()
    flushScrollWindow()
  }, [resetKey, refreshGeometry, flushScrollWindow, rovingBlockStore])

  React.useLayoutEffect(() => {
    flushScrollWindow()
  }, [layout, flushScrollWindow])

  const syncScroll = React.useCallback(() => {
    refreshGeometry()
    flushScrollWindow()
  }, [refreshGeometry, flushScrollWindow])

  React.useEffect(() => {
    return scrollController.subscribe({
      onScroll: () => {
        scrollClearForcedRef.current = true
        scheduleScrollWindow()
      },
      onResize: syncScroll,
    })
  }, [scrollController, scheduleScrollWindow, syncScroll])

  const commitMeasureVersion = React.useCallback(() => {
    setMeasureVersion((v) => v + 1)
  }, [])

  const scheduleMeasureCommit = React.useCallback(() => {
    if (!measureSchedulerRef.current) {
      measureSchedulerRef.current = createFrameScheduler()
    }
    measureSchedulerRef.current.schedule(commitMeasureVersion)
  }, [commitMeasureVersion])

  const recordMeasuredHeightSilent = React.useCallback(
    (blockId: string, measured: number): boolean => {
      if (!Number.isFinite(measured) || measured <= 0) return false
      const prev = measuredHeightsRef.current.get(blockId)
      if (prev !== undefined && Math.abs(prev - measured) < 1) return false
      measuredHeightsRef.current.set(blockId, measured)
      return true
    },
    []
  )

  const cancelFallbackMeasurements = React.useCallback(() => {
    pendingFallbackNodesRef.current.clear()
    if (fallbackRafIdRef.current !== null) {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(fallbackRafIdRef.current)
      }
      fallbackRafIdRef.current = null
    }
  }, [])

  const scheduleFallbackMeasure = React.useCallback(
    (blockId: string, node: HTMLDivElement) => {
      pendingFallbackNodesRef.current.set(blockId, node)
      if (fallbackRafIdRef.current !== null) return
      if (typeof requestAnimationFrame !== "function") return
      fallbackRafIdRef.current = requestAnimationFrame(() => {
        fallbackRafIdRef.current = null
        const pending = Array.from(pendingFallbackNodesRef.current.entries())
        pendingFallbackNodesRef.current.clear()
        let changed = false
        for (const [id, target] of pending) {
          if (blockIdToNodeRef.current.get(id) !== target) continue
          const measured = target.getBoundingClientRect().height
          if (recordMeasuredHeightSilent(id, measured)) {
            changed = true
          }
        }
        if (changed) {
          commitMeasureVersion()
        }
      })
    },
    [recordMeasuredHeightSilent, commitMeasureVersion]
  )

  React.useLayoutEffect(() => {
    return () => {
      cancelFallbackMeasurements()
      measureSchedulerRef.current?.cancel()
    }
  }, [resetKey, estimatedCardHeight, cancelFallbackMeasurements])

  React.useEffect(() => {
    if (typeof ResizeObserver === "undefined") {
      return () => {
        cancelFallbackMeasurements()
        measureSchedulerRef.current?.cancel()
      }
    }
    const observer = new ResizeObserver((entries) => {
      let changed = false
      for (const entry of entries) {
        const blockId = nodeToBlockIdRef.current.get(entry.target)
        if (!blockId) continue
        const borderSize = entry.borderBoxSize?.[0]?.blockSize
        const contentHeight = entry.contentRect?.height
        const measured =
          typeof borderSize === "number" &&
          Number.isFinite(borderSize) &&
          borderSize > 0
            ? borderSize
            : typeof contentHeight === "number" &&
                Number.isFinite(contentHeight) &&
                contentHeight > 0
              ? contentHeight
              : borderSize === undefined && contentHeight === undefined
                ? entry.target.getBoundingClientRect().height
                : 0
        if (recordMeasuredHeightSilent(blockId, measured)) {
          changed = true
        }
      }
      if (changed) {
        scheduleMeasureCommit()
      }
    })
    itemResizeObserverRef.current = observer
    for (const node of blockIdToNodeRef.current.values()) {
      observer.observe(node)
    }
    return () => {
      observer.disconnect()
      if (itemResizeObserverRef.current === observer) {
        itemResizeObserverRef.current = null
      }
      cancelFallbackMeasurements()
      measureSchedulerRef.current?.cancel()
    }
  }, [
    recordMeasuredHeightSilent,
    scheduleMeasureCommit,
    cancelFallbackMeasurements,
  ])

  const registerItemNode = React.useCallback(
    (blockId: string, node: HTMLDivElement | null) => {
      const prevNode = blockIdToNodeRef.current.get(blockId)
      if (prevNode === node) return
      if (!prevNode && !node) return
      if (prevNode) {
        itemResizeObserverRef.current?.unobserve(prevNode)
        nodeToBlockIdRef.current.delete(prevNode)
        blockIdToNodeRef.current.delete(blockId)
      }
      if (pendingFallbackNodesRef.current.delete(blockId)) {
        if (
          pendingFallbackNodesRef.current.size === 0 &&
          fallbackRafIdRef.current !== null
        ) {
          if (typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(fallbackRafIdRef.current)
          }
          fallbackRafIdRef.current = null
        }
      }
      if (!node) return
      blockIdToNodeRef.current.set(blockId, node)
      nodeToBlockIdRef.current.set(node, blockId)
      if (typeof ResizeObserver !== "undefined") {
        itemResizeObserverRef.current?.observe(node)
        return
      }
      scheduleFallbackMeasure(blockId, node)
    },
    [scheduleFallbackMeasure]
  )

  const scrollToBlock = React.useCallback(
    (
      blockId: string,
      onMounted?: () => void
    ): "mounted" | "pending" | false => {
      const { blocks: currentBlocks, offsets, heights } = layoutRef.current
      const index = currentBlocks.findIndex((b) => b.id === blockId)
      if (index === -1) return false

      const scrollEl = scrollContainerRef.current
      const currentListOffset = measureListOffset(scrollEl, listRef.current)
      listOffsetRef.current = currentListOffset
      const vpHeight =
        scrollEl && scrollEl.clientHeight > 0
          ? scrollEl.clientHeight
          : viewportHeightRef.current
      if (scrollEl && scrollEl.clientHeight > 0) {
        viewportHeightRef.current = scrollEl.clientHeight
      }

      const targetTop = currentListOffset + offsets[index]
      const targetBottom = targetTop + heights[index]
      const currentScrollTop = scrollEl ? scrollEl.scrollTop : 0

      let nextScrollTop = currentScrollTop
      if (targetTop < currentScrollTop) {
        nextScrollTop = Math.max(0, targetTop)
      } else if (targetBottom > currentScrollTop + vpHeight) {
        nextScrollTop = Math.max(0, targetBottom - vpHeight)
      }

      if (scrollEl && scrollEl.scrollTop !== nextScrollTop) {
        scrollEl.scrollTop = nextScrollTop
      }

      scrollClearForcedRef.current = false
      const alreadyMounted = blockIdToNodeRef.current.has(blockId)
      if (alreadyMounted) {
        pendingScrollFocusRef.current = null
        setPendingMountBlockId(null)
        flushScrollWindow()
        return "mounted"
      }

      pendingScrollFocusRef.current = onMounted ? { blockId, onMounted } : null
      forcedBlockIdRef.current = blockId
      setForcedBlockId(blockId)
      setPendingMountBlockId(blockId)
      flushScrollWindow()
      return "pending"
    },
    [scrollContainerRef, flushScrollWindow]
  )

  React.useImperativeHandle(
    handleRef,
    () => ({
      scrollToBlock,
      syncScroll,
    }),
    [scrollToBlock, syncScroll]
  )

  React.useLayoutEffect(() => {
    const pending = pendingScrollFocusRef.current
    if (pending && blockIdToNodeRef.current.has(pending.blockId)) {
      pendingScrollFocusRef.current = null
      pending.onMounted()
    }
    if (
      pendingMountBlockId !== null &&
      (blockIdToNodeRef.current.has(pendingMountBlockId) ||
        !layoutRef.current.blocks.some((b) => b.id === pendingMountBlockId))
    ) {
      setPendingMountBlockId(null)
    }
    const currentRoving = rovingBlockStore.getSnapshot()
    if (
      currentRoving !== null &&
      !mountedBlockIdsRef.current.has(currentRoving)
    ) {
      rovingBlockStore.setActiveBlockId(null)
    }
  })

  // Keep focus tracking in refs and a leaf roving store so moving focus
  // between already-mounted cards causes zero re-renders of
  // VirtualizedBlockList or SplitScriptEditor.
  const handleFocusCapture = React.useCallback(
    (event: React.FocusEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null
      const itemEl = target?.closest<HTMLElement>("[data-virtual-block-item]")
      const cardEl = target?.closest<HTMLElement>("[data-block-id]")
      const nextId =
        itemEl?.getAttribute("data-virtual-block-item") ??
        cardEl?.getAttribute("data-block-id") ??
        null
      const prevId = focusedBlockIdRef.current
      focusedBlockIdRef.current = nextId
      if (nextId !== null) {
        rovingBlockStore.setActiveBlockId(nextId)
      }
      if (wasPinnedOutOfWindowRef.current && prevId !== nextId) {
        wasPinnedOutOfWindowRef.current = false
        setPinVersion((v) => v + 1)
      }
    },
    [rovingBlockStore]
  )

  const handleBlurCapture = React.useCallback(
    (event: React.FocusEvent<HTMLDivElement>) => {
      const related = event.relatedTarget as HTMLElement | null
      const inList = Boolean(related && listRef.current?.contains(related))
      const nextItemEl = inList
        ? related!.closest<HTMLElement>("[data-virtual-block-item]")
        : null
      const nextCardEl = inList
        ? related!.closest<HTMLElement>("[data-block-id]")
        : null
      const nextId =
        nextItemEl?.getAttribute("data-virtual-block-item") ??
        nextCardEl?.getAttribute("data-block-id") ??
        null
      if (nextId === focusedBlockIdRef.current) return
      focusedBlockIdRef.current = nextId
      if (wasPinnedOutOfWindowRef.current) {
        wasPinnedOutOfWindowRef.current = false
        setPinVersion((v) => v + 1)
      }
    },
    []
  )

  const focusArticleTarget = React.useCallback(
    (targetBlockId: string, mode: "article" | "first" | "last") => {
      const node = blockIdToNodeRef.current.get(targetBlockId)
      if (!node) return
      rovingBlockStore.setActiveBlockId(targetBlockId)
      if (mode === "article") {
        node.focus()
        return
      }
      const tabbables = getTabbableElements(node)
      if (tabbables.length === 0) {
        node.focus()
        return
      }
      const target =
        mode === "first" ? tabbables[0] : tabbables[tabbables.length - 1]
      target.focus()
    },
    [rovingBlockStore]
  )

  const focusBlockInFeed = React.useCallback(
    (targetBlockId: string, mode: "article" | "first" | "last") => {
      const status = scrollToBlock(targetBlockId, () => {
        focusArticleTarget(targetBlockId, mode)
      })
      if (status === "mounted") {
        focusArticleTarget(targetBlockId, mode)
      }
    },
    [scrollToBlock, focusArticleTarget]
  )

  const handleItemKeyDown = React.useCallback(
    (index: number, event: React.KeyboardEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null
      const articleEl = event.currentTarget
      if (!target || !articleEl.contains(target)) {
        return
      }

      if (
        (event.key === "PageDown" || event.key === "PageUp") &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        if (target !== articleEl) return
        const targetIndex = event.key === "PageDown" ? index + 1 : index - 1
        const currentBlocks = layoutRef.current.blocks
        if (targetIndex >= 0 && targetIndex < currentBlocks.length) {
          event.preventDefault()
          focusBlockInFeed(currentBlocks[targetIndex].id, "article")
        }
        return
      }

      if (
        (event.key === "Home" || event.key === "End") &&
        event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        if (
          target.tagName === "TEXTAREA" ||
          target.tagName === "INPUT" ||
          target.isContentEditable
        ) {
          return
        }
        const feedEl = listRef.current
        if (!feedEl) return
        const moved = focusAdjacentOutsideFeed(
          feedEl,
          event.key === "Home" ? "before" : "after"
        )
        if (moved) {
          event.preventDefault()
        }
        return
      }

      if (
        event.key === "Tab" &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        const currentBlocks = layoutRef.current.blocks
        const tabbables = getTabbableElements(articleEl)
        if (!event.shiftKey) {
          const isLeavingForward =
            (tabbables.length === 0 && target === articleEl) ||
            (tabbables.length > 0 &&
              target === tabbables[tabbables.length - 1])
          if (!isLeavingForward) return
          const nextIndex = index + 1
          if (nextIndex >= currentBlocks.length) return
          const nextBlock = currentBlocks[nextIndex]
          const nextNode = blockIdToNodeRef.current.get(nextBlock.id)
          const isNextMountedAdjacent = Boolean(
            nextNode && articleEl.nextElementSibling === nextNode
          )
          if (!isNextMountedAdjacent) {
            event.preventDefault()
            focusBlockInFeed(nextBlock.id, "first")
          }
        } else {
          const isLeavingBackward =
            target === articleEl ||
            (tabbables.length > 0 && target === tabbables[0])
          if (!isLeavingBackward) return
          const prevIndex = index - 1
          if (prevIndex < 0) return
          const prevBlock = currentBlocks[prevIndex]
          const prevNode = blockIdToNodeRef.current.get(prevBlock.id)
          const isPrevMountedAdjacent = Boolean(
            prevNode && articleEl.previousElementSibling === prevNode
          )
          if (!isPrevMountedAdjacent) {
            event.preventDefault()
            focusBlockInFeed(prevBlock.id, "last")
          }
        }
      }
    },
    [focusBlockInFeed]
  )

  const startIndex = Math.min(visibleRange.startIndex, blocks.length)
  const endIndex = Math.min(
    Math.max(startIndex, visibleRange.endIndex),
    blocks.length
  )

  const pinnedBefore: number[] = []
  const pinnedAfter: number[] = []
  let focusedPinnedOutOfWindow = false
  const focusedId = focusedBlockIdRef.current
  if (focusedId) {
    const idx = blocks.findIndex((b) => b.id === focusedId)
    if (idx !== -1 && (idx < startIndex || idx >= endIndex)) {
      focusedPinnedOutOfWindow = true
      if (idx < startIndex) pinnedBefore.push(idx)
      else pinnedAfter.push(idx)
    }
  }
  wasPinnedOutOfWindowRef.current = focusedPinnedOutOfWindow

  if (forcedBlockId && forcedBlockId !== focusedId) {
    const idx = blocks.findIndex((b) => b.id === forcedBlockId)
    if (idx !== -1 && (idx < startIndex || idx >= endIndex)) {
      if (idx < startIndex) pinnedBefore.push(idx)
      else pinnedAfter.push(idx)
    }
  }

  if (pinnedBefore.length > 1) pinnedBefore.sort((a, b) => a - b)
  if (pinnedAfter.length > 1) pinnedAfter.sort((a, b) => a - b)

  const mountedIndices: number[] = []
  for (const idx of pinnedBefore) mountedIndices.push(idx)
  for (let i = startIndex; i < endIndex; i++) mountedIndices.push(i)
  for (const idx of pinnedAfter) mountedIndices.push(idx)

  const mountedIds = new Set<string>()
  for (const idx of mountedIndices) {
    mountedIds.add(blocks[idx].id)
  }
  mountedBlockIdsRef.current = mountedIds

  const children: React.ReactNode[] = []
  if (mountedIndices.length === 0) {
    children.push(
      <div
        key="__virtual-top-spacer__"
        aria-hidden="true"
        data-virtual-spacer="top"
        style={{ height: layout.totalHeight, flexShrink: 0 }}
      />,
      <div
        key="__virtual-bottom-spacer__"
        aria-hidden="true"
        data-virtual-spacer="bottom"
        style={{ height: 0, flexShrink: 0 }}
      />
    )
  } else {
    const firstIdx = mountedIndices[0]
    const lastIdx = mountedIndices[mountedIndices.length - 1]
    children.push(
      <div
        key="__virtual-top-spacer__"
        aria-hidden="true"
        data-virtual-spacer="top"
        style={{ height: layout.offsets[firstIdx], flexShrink: 0 }}
      />
    )
    for (let pos = 0; pos < mountedIndices.length; pos++) {
      const idx = mountedIndices[pos]
      const block = blocks[idx]
      const nextIdx =
        pos + 1 < mountedIndices.length ? mountedIndices[pos + 1] : null
      const adjacentToNext = nextIdx === idx + 1
      children.push(
        <VirtualizedBlockItem
          key={block.id}
          block={block}
          index={idx}
          setSize={blocks.length}
          isFirstMounted={pos === 0}
          rovingBlockStore={rovingBlockStore}
          mountedBlockIdsRef={mountedBlockIdsRef}
          marginBottom={adjacentToNext ? cardGap : 0}
          srcLang={srcLang}
          tgtLang={tgtLang}
          isActive={activeBlockStore ? undefined : activeBlockId === block.id}
          activeBlockStore={activeBlockStore}
          revision={revision}
          prefixItems={prefixItems}
          prefixLabelByValue={prefixLabelByValue}
          prefixSelectItems={prefixSelectItems}
          matchPrefix={matchPrefix}
          onFocusBlock={onFocusBlock}
          onDraftChange={onDraftChange}
          onFlushDrafts={onFlushDrafts}
          onFlushBlockDraft={onFlushBlockDraft}
          onTypeChange={onTypeChange}
          onToggleSkip={onToggleSkip}
          onDeleteBlock={onDeleteBlock}
          onAddNote={onAddNote}
          onApplyPrefix={onApplyPrefix}
          onRegisterNode={registerItemNode}
          onItemKeyDown={handleItemKeyDown}
        />
      )
      if (nextIdx !== null && !adjacentToNext) {
        const gapHeight = Math.max(
          0,
          layout.offsets[nextIdx] - (layout.offsets[idx] + layout.heights[idx])
        )
        children.push(
          <div
            key={`__virtual-gap-${idx}__`}
            aria-hidden="true"
            data-virtual-spacer="gap"
            style={{ height: gapHeight, flexShrink: 0 }}
          />
        )
      }
    }
    const bottomHeight = Math.max(
      0,
      layout.totalHeight - (layout.offsets[lastIdx] + layout.heights[lastIdx])
    )
    children.push(
      <div
        key="__virtual-bottom-spacer__"
        aria-hidden="true"
        data-virtual-spacer="bottom"
        style={{ height: bottomHeight, flexShrink: 0 }}
      />
    )
  }

  return (
    <div
      ref={listRef}
      role="feed"
      aria-labelledby={labelledById}
      aria-busy={pendingMountBlockId !== null}
      data-virtual-block-list=""
      className="flex flex-col"
      onFocusCapture={handleFocusCapture}
      onBlurCapture={handleBlurCapture}
    >
      {children}
    </div>
  )
})

export const SplitScriptEditor = React.memo(function SplitScriptEditor({
  docKey,
  markdown,
  parsedDoc,
  onChange,
  activeProfile,
  resolveAssetUrl,
  onUploadAsset,
  isDocumentActive,
  activeBlockId,
  activeBlockStore,
  blockById,
  focusRequest,
  onFocusBlock,
  embeddedInShell = false,
  pageIndex,
  onPageIndexChange,
  zoom: zoomProp,
  onZoomChange,
}: {
  docKey?: string
  markdown: string
  parsedDoc?: ComicScriptDocument
  onChange: (nextMarkdown: string, meta?: MarkdownChangeMeta) => void
  activeProfile: TyperProfile | null
  resolveAssetUrl: (ref: string) => string
  onUploadAsset: (file: File) => Promise<{ path: string; name: string }>
  isDocumentActive?: (path: string) => boolean
  activeBlockId?: string | null
  activeBlockStore?: ActiveBlockStore
  blockById?: BlockByIdLookup
  focusRequest?: EditorFocusRequest | null
  onFocusBlock: (blockId: string | null) => void
  embeddedInShell?: boolean
  pageIndex?: number
  onPageIndexChange?: (index: number) => void
  zoom?: number
  onZoomChange?: (zoom: number) => void
}) {
  // Standalone fallback cache: only used when `parsedDoc` is not lifted by
  // `HavocWorkbench` (e.g. direct component tests). When `parsedDoc` is
  // supplied, SplitScriptEditor performs zero `parseComicScript` calls.
  const lastEmittedDocRef = React.useRef<
    { markdown: string; doc: ComicScriptDocument } | null
  >(null)
  const hasExternalParsedDocRef = React.useRef(parsedDoc !== undefined)
  hasExternalParsedDocRef.current = parsedDoc !== undefined

  const fallbackDoc = React.useMemo(() => {
    if (parsedDoc !== undefined) return null
    if (lastEmittedDocRef.current?.markdown === markdown) {
      return lastEmittedDocRef.current.doc
    }
    return parseComicScript(markdown)
  }, [markdown, parsedDoc])
  const doc = parsedDoc ?? fallbackDoc!
  const fallbackBlockByIdEntryRef = React.useRef<{
    doc: ComicScriptDocument
    map: BlockByIdMap
  } | null>(null)
  const fallbackBlockById = React.useMemo<BlockByIdMap | null>(() => {
    if (blockById) return null
    const map = getBlockByIdMap(doc, fallbackBlockByIdEntryRef.current)
    fallbackBlockByIdEntryRef.current = { doc, map }
    return map
  }, [blockById, doc])
  const resolvedBlockById = blockById ?? fallbackBlockById!
  const blockByIdEntryRef = React.useRef<{
    doc: ComicScriptDocument
    map: BlockByIdLookup
  }>({ doc, map: resolvedBlockById })
  blockByIdEntryRef.current = { doc, map: resolvedBlockById }
  const srcLang = normalizeBcp47Lang(doc.frontmatter.src)
  const tgtLang = normalizeBcp47Lang(doc.frontmatter.tgt)
  const [splitResize] = React.useState(createResizableController)
  const [internalPageIdx, setInternalPageIdx] = React.useState(0)
  const [internalZoom, setInternalZoom] = React.useState(100)
  const [imgFailed, setImgFailed] = React.useState(false)
  const [isCompact, setIsCompact] = React.useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 899px)").matches
      : false
  )
  const [isHeightCompact, setIsHeightCompact] = React.useState(false)
  const [compactPane, setCompactPane] = React.useState<"script" | "scan">("script")
  const [compactMetaOpen, setCompactMetaOpen] = React.useState(false)
  const isFrontmatterCompact = isCompact || isHeightCompact

  React.useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return
    }
    const mq = window.matchMedia("(max-width: 899px)")
    const onChange = (event: MediaQueryListEvent) => setIsCompact(event.matches)
    setIsCompact(mq.matches)
    mq.addEventListener("change", onChange)
    return () => mq.removeEventListener("change", onChange)
  }, [])
  const [revision, setRevision] = React.useState(0)

  const selectedPageIdx = pageIndex ?? internalPageIdx
  const zoom = zoomProp ?? internalZoom
  const setSelectedPageIdx = React.useCallback(
    (next: number) => {
      if (pageIndex === undefined) setInternalPageIdx(next)
      onPageIndexChange?.(next)
    },
    [onPageIndexChange, pageIndex]
  )
  const setZoom = React.useCallback(
    (next: number) => {
      if (zoomProp === undefined) setInternalZoom(next)
      onZoomChange?.(next)
    },
    [onZoomChange, zoomProp]
  )

  const clampedPageIdx = Math.min(
    selectedPageIdx,
    Math.max(0, doc.pages.length - 1)
  )
  const activePage: ScriptPage | undefined = doc.pages[clampedPageIdx]

  const docRef = React.useRef(doc)
  const clampedPageIdxRef = React.useRef(clampedPageIdx)
  const markdownRef = React.useRef(markdown)
  const scriptPaneRef = React.useRef<HTMLDivElement | null>(null)
  const scriptScrollRef = React.useRef<HTMLDivElement | null>(null)
  const scriptScrollContentRef = React.useRef<HTMLDivElement | null>(null)
  const [scrollController] = React.useState(createScrollContainerController)
  const handleScriptScrollRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      scriptScrollRef.current = node
      scrollController.setScrollElement(node)
    },
    [scrollController]
  )
  const handleScriptScrollContentRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      scriptScrollContentRef.current = node
      scrollController.setContentElement(node)
    },
    [scrollController]
  )
  const orphanListRef = React.useRef<VirtualizedBlockListHandle | null>(null)
  const pageListRef = React.useRef<VirtualizedBlockListHandle | null>(null)
  const lastFocusSeqRef = React.useRef<number>(0)
  const pendingJumpRef = React.useRef<EditorFocusRequest | null>(null)
  // Remember the target block before a delete/add commit so focus lands on it
  // once the virtualized DOM commits instead of falling back to <body>.
  const pendingBlockFocusRef = React.useRef<{
    blockId: string | null
    preferTl?: boolean
  } | null>(null)
  const onChangeRef = React.useRef(onChange)
  const activeProfileRef = React.useRef(activeProfile)
  const onFocusBlockRef = React.useRef(onFocusBlock)
  const pendingDraftsRef = React.useRef(new Map<string, string>())
  const flushTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastEmittedRef = React.useRef<string | null>(null)

  docRef.current = doc
  clampedPageIdxRef.current = clampedPageIdx
  markdownRef.current = markdown
  onChangeRef.current = onChange
  activeProfileRef.current = activeProfile
  onFocusBlockRef.current = onFocusBlock

  React.useEffect(() => {
    setImgFailed(false)
  }, [activePage?.imageEmbed])

  React.useEffect(() => {
    if (typeof ResizeObserver === "undefined") {
      return
    }
    const node = scriptPaneRef.current
    if (!node) return

    const updateHeightCompact = (height: number) => {
      // Ignore 0px measurements from unlaid-out or hidden elements (e.g. jsdom).
      if (!Number.isFinite(height) || height <= 0) return
      setIsHeightCompact((prev) =>
        prev
          ? height < COMPACT_FRONTMATTER_EXIT_HEIGHT
          : height < COMPACT_FRONTMATTER_ENTER_HEIGHT
      )
    }

    updateHeightCompact(node.clientHeight)

    const observer = new ResizeObserver((entries) => {
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i]
        if (entry.target && entry.target !== node) continue
        const height = entry.contentRect?.height
        if (typeof height === "number") {
          updateHeightCompact(height)
          break
        }
      }
    })
    observer.observe(node)
    return () => {
      observer.disconnect()
    }
  }, [isCompact, compactPane])

  const prevFrontmatterLayoutRef = React.useRef({
    compact: isFrontmatterCompact,
    open: compactMetaOpen,
  })
  React.useLayoutEffect(() => {
    const prev = prevFrontmatterLayoutRef.current
    if (
      prev.compact === isFrontmatterCompact &&
      prev.open === compactMetaOpen
    ) {
      return
    }
    prevFrontmatterLayoutRef.current = {
      compact: isFrontmatterCompact,
      open: compactMetaOpen,
    }
    orphanListRef.current?.syncScroll()
    pageListRef.current?.syncScroll()
  }, [isFrontmatterCompact, compactMetaOpen])

  const commitDoc = React.useCallback(
    (transform?: (base: ComicScriptDocument) => ComicScriptDocument) => {
      if (flushTimerRef.current !== null) {
        clearTimeout(flushTimerRef.current)
        flushTimerRef.current = null
      }
      const pending = pendingDraftsRef.current
      pendingDraftsRef.current = new Map()
      const base = applyPendingDrafts(docRef.current, pending)
      const next = transform ? transform(base) : base
      docRef.current = next
      const serialized = serializeComicScript(next)
      markdownRef.current = serialized
      lastEmittedRef.current = serialized
      if (!hasExternalParsedDocRef.current) {
        lastEmittedDocRef.current = { markdown: serialized, doc: next }
      }
      if (transform) setRevision((value) => value + 1)
      onChangeRef.current(serialized)
      return next
    },
    []
  )

  const commitBlockEdit = React.useCallback(
    (
      targetBlockId: string | null,
      updater?: (block: ScriptBlock) => ScriptBlock,
      options?: { bumpRevision?: boolean }
    ) => {
      if (flushTimerRef.current !== null) {
        clearTimeout(flushTimerRef.current)
        flushTimerRef.current = null
      }
      const pending = pendingDraftsRef.current
      pendingDraftsRef.current = new Map()

      const touchedBlockIds = new Set<string>()
      if (targetBlockId !== null) touchedBlockIds.add(targetBlockId)
      for (const key of pending.keys()) {
        const sep = key.indexOf("\u0000")
        if (sep !== -1) touchedBlockIds.add(key.slice(0, sep))
      }

      if (touchedBlockIds.size === 0) {
        return docRef.current
      }

      if (touchedBlockIds.size === 1) {
        const singleBlockId = touchedBlockIds.values().next().value!
        const entry =
          blockByIdEntryRef.current.doc === docRef.current
            ? blockByIdEntryRef.current.map.get(singleBlockId)
            : undefined
        const location =
          entry && entry.pageIndex >= 0 && entry.blockIndex !== undefined
            ? { pageIndex: entry.pageIndex, blockIndex: entry.blockIndex }
            : findBlockLocation(docRef.current, singleBlockId)
        if (location !== null) {
          const nextSrc = pending.get(draftKey(singleBlockId, "src"))
          const nextTl = pending.get(draftKey(singleBlockId, "tl"))
          const patched = patchComicScriptBlock(
            markdownRef.current,
            docRef.current,
            location.pageIndex,
            location.blockIndex,
            (block) => {
              const withDraft =
                nextSrc !== undefined || nextTl !== undefined
                  ? {
                      ...block,
                      src: nextSrc === undefined ? block.src : nextSrc,
                      tl: nextTl === undefined ? block.tl : nextTl,
                    }
                  : block
              return updater ? updater(withDraft) : withDraft
            }
          )
          if (patched) {
            docRef.current = patched.doc
            markdownRef.current = patched.markdown
            lastEmittedRef.current = patched.markdown
            if (!hasExternalParsedDocRef.current) {
              lastEmittedDocRef.current = {
                markdown: patched.markdown,
                doc: patched.doc,
              }
            }
            if (options?.bumpRevision) setRevision((value) => value + 1)
            onChangeRef.current(patched.markdown, {
              parsedDoc: patched.doc,
              patch: patched.patch,
            })
            return patched.doc
          }
        }
      }

      const base = applyPendingDrafts(docRef.current, pending)
      const next =
        targetBlockId !== null && updater
          ? transformBlock(base, targetBlockId, updater)
          : base
      docRef.current = next
      const serialized = serializeComicScript(next)
      markdownRef.current = serialized
      lastEmittedRef.current = serialized
      if (!hasExternalParsedDocRef.current) {
        lastEmittedDocRef.current = { markdown: serialized, doc: next }
      }
      if (options?.bumpRevision) setRevision((value) => value + 1)
      onChangeRef.current(serialized)
      return next
    },
    []
  )

  const flushPendingDrafts = React.useCallback(() => {
    if (flushTimerRef.current !== null) {
      clearTimeout(flushTimerRef.current)
      flushTimerRef.current = null
    }
    if (pendingDraftsRef.current.size === 0) return
    commitBlockEdit(null)
  }, [commitBlockEdit])

  const queueDraft = React.useCallback(
    (blockId: string, field: ScriptBlockField, text: string) => {
      pendingDraftsRef.current.set(draftKey(blockId, field), text)
      if (flushTimerRef.current !== null) {
        clearTimeout(flushTimerRef.current)
      }
      flushTimerRef.current = setTimeout(() => {
        flushTimerRef.current = null
        flushPendingDrafts()
      }, DRAFT_FLUSH_MS)
    },
    [flushPendingDrafts]
  )

  React.useEffect(
    () => () => {
      flushPendingDrafts()
      scrollController.cancel()
    },
    [flushPendingDrafts, scrollController]
  )

  // Reconcile genuinely external document updates (collab, restore) without
  // clobbering text the user is still typing: rebase pending drafts onto the
  // freshly parsed document and emit once, so unrelated remote edits survive.
  // A different chapter means a different file: drop drafts that belong to the
  // previous document instead of writing them into the new one.
  const docChapterRef = React.useRef(doc.frontmatter.chapter ?? "")
  React.useEffect(() => {
    if (markdown === lastEmittedRef.current) return
    lastEmittedRef.current = markdown
    // External markdown invalidates the self-echo cache: a later remote revert
    // back to an earlier string must still trigger a full parse.
    lastEmittedDocRef.current = null
    const nextChapter = doc.frontmatter.chapter ?? ""
    const sameDocument = nextChapter === docChapterRef.current
    docChapterRef.current = nextChapter
    if (!sameDocument) {
      if (flushTimerRef.current !== null) {
        clearTimeout(flushTimerRef.current)
        flushTimerRef.current = null
      }
      pendingDraftsRef.current = new Map()
      scrollController.cancel()
      if (scriptScrollRef.current) {
        scriptScrollRef.current.scrollTop = 0
      }
      orphanListRef.current?.syncScroll()
      pageListRef.current?.syncScroll()
      setRevision((value) => value + 1)
      return
    }
    if (pendingDraftsRef.current.size === 0) {
      setRevision((value) => value + 1)
      return
    }
    commitBlockEdit(null)
  }, [commitBlockEdit, doc.frontmatter.chapter, markdown, scrollController])

  const prevPageIdxRef = React.useRef(clampedPageIdx)
  React.useLayoutEffect(() => {
    if (prevPageIdxRef.current === clampedPageIdx) return
    prevPageIdxRef.current = clampedPageIdx
    scrollController.cancel()
    if (scriptScrollRef.current) {
      scriptScrollRef.current.scrollTop = 0
    }
    orphanListRef.current?.syncScroll()
    pageListRef.current?.syncScroll()
  }, [clampedPageIdx, scrollController])

  const flushBlockDraft = React.useCallback(
    (blockId: string) => {
      if ((docRef.current.frontmatter.chapter ?? "") !== docChapterRef.current) {
        return
      }
      if (
        !pendingDraftsRef.current.has(draftKey(blockId, "src")) &&
        !pendingDraftsRef.current.has(draftKey(blockId, "tl"))
      ) {
        return
      }
      flushPendingDrafts()
    },
    [flushPendingDrafts]
  )

  const scrollBlockIntoView = React.useCallback(
    (
      blockId: string,
      onMounted?: () => void
    ): "mounted" | "pending" | false => {
      const orphanResult = orphanListRef.current?.scrollToBlock(
        blockId,
        onMounted
      )
      if (orphanResult) {
        pageListRef.current?.syncScroll()
        return orphanResult
      }
      const pageResult = pageListRef.current?.scrollToBlock(blockId, onMounted)
      if (pageResult) {
        orphanListRef.current?.syncScroll()
        return pageResult
      }
      return false
    },
    []
  )

  const handleFocusBlock = React.useCallback((blockId: string) => {
    onFocusBlockRef.current(blockId)
  }, [])

  const handleDraftChange = React.useCallback(
    (blockId: string, field: ScriptBlockField, text: string) => {
      queueDraft(blockId, field, text)
    },
    [queueDraft]
  )

  const handleTypeChange = React.useCallback(
    (blockId: string, type: RegionType) => {
      commitBlockEdit(blockId, (b) => ({ ...b, type }), { bumpRevision: true })
    },
    [commitBlockEdit]
  )

  const handleToggleSkip = React.useCallback(
    (blockId: string, checked: boolean) => {
      commitBlockEdit(blockId, (b) => ({ ...b, skip: checked }), {
        bumpRevision: true,
      })
    },
    [commitBlockEdit]
  )

  const handleDeleteBlock = React.useCallback(
    (blockId: string) => {
      const current = docRef.current
      const activePageBlocks =
        current.pages[clampedPageIdxRef.current]?.blocks ?? []
      const ordered = [...current.orphanBlocks, ...activePageBlocks]
      const idx = ordered.findIndex((block) => block.id === blockId)
      const neighbor =
        idx >= 0 ? (ordered[idx + 1] ?? ordered[idx - 1] ?? null) : null
      pendingBlockFocusRef.current = {
        blockId: neighbor ? neighbor.id : null,
      }
      commitDoc((base) => transformBlock(base, blockId, () => null))
    },
    [commitDoc]
  )

  React.useLayoutEffect(() => {
    const pending = pendingBlockFocusRef.current
    if (!pending) return
    pendingBlockFocusRef.current = null
    const focusFallback = () => {
      onFocusBlockRef.current(null)
      const fallback =
        scriptPaneRef.current?.querySelector<HTMLElement>("[data-add-block]") ??
        document.getElementById("main-editor")
      fallback?.focus()
    }
    const targetBlockId = pending.blockId
    if (!targetBlockId) {
      focusFallback()
      return
    }
    let cancelled = false
    const focusBlock = () => {
      if (cancelled) return
      const root = scriptPaneRef.current ?? document
      const card = root.querySelector<HTMLElement>(
        `[data-block-id="${escapeAttrValue(targetBlockId)}"]`
      )
      const field = pending.preferTl
        ? (card?.querySelector<HTMLElement>('textarea[data-script-field="tl"]') ??
          card?.querySelector<HTMLElement>("textarea, input, button"))
        : card?.querySelector<HTMLElement>("textarea, input, button")
      const target = field ?? card
      if (target) {
        target.focus()
        return
      }
      focusFallback()
    }
    const status = scrollBlockIntoView(targetBlockId, focusBlock)
    if (status === false) {
      focusFallback()
      return
    }
    if (status !== "pending") {
      focusBlock()
    }
    return () => {
      cancelled = true
    }
  }, [doc, scrollBlockIntoView])

  React.useEffect(() => {
    if (
      !focusRequest ||
      focusRequest.consumed ||
      focusRequest.seq === lastFocusSeqRef.current
    ) {
      return
    }
    lastFocusSeqRef.current = focusRequest.seq
    pendingJumpRef.current = focusRequest

    if (isCompact && compactPane !== "script") {
      setCompactPane("script")
    }
    if (focusRequest.frontmatterField && isFrontmatterCompact && !compactMetaOpen) {
      setCompactMetaOpen(true)
    }

    let targetPageIdx: number | null =
      focusRequest.pageIndex !== undefined && focusRequest.pageIndex !== null
        ? focusRequest.pageIndex
        : null
    if (focusRequest.blockId) {
      const entry =
        blockByIdEntryRef.current.doc === docRef.current
          ? blockByIdEntryRef.current.map.get(focusRequest.blockId)
          : undefined
      const resolvedPageIdx =
        entry !== undefined
          ? entry.pageIndex
          : (findBlockLocation(docRef.current, focusRequest.blockId)
              ?.pageIndex ?? -1)
      if (resolvedPageIdx >= 0) {
        targetPageIdx = resolvedPageIdx
      }
    }
    if (
      targetPageIdx !== null &&
      targetPageIdx >= 0 &&
      targetPageIdx < docRef.current.pages.length &&
      targetPageIdx !== clampedPageIdx
    ) {
      setSelectedPageIdx(targetPageIdx)
    }
  }, [
    focusRequest,
    isCompact,
    isFrontmatterCompact,
    compactPane,
    compactMetaOpen,
    clampedPageIdx,
    setSelectedPageIdx,
  ])

  React.useEffect(() => {
    const req = pendingJumpRef.current
    if (!req) return
    if (isCompact && compactPane !== "script") return
    if (req.frontmatterField && isFrontmatterCompact && !compactMetaOpen) return

    let expectedPageIdx: number | null =
      req.pageIndex !== undefined && req.pageIndex !== null
        ? req.pageIndex
        : null
    if (req.blockId) {
      const entry =
        blockByIdEntryRef.current.doc === docRef.current
          ? blockByIdEntryRef.current.map.get(req.blockId)
          : undefined
      const resolvedPageIdx =
        entry !== undefined
          ? entry.pageIndex
          : (findBlockLocation(docRef.current, req.blockId)?.pageIndex ?? -1)
      if (resolvedPageIdx >= 0) {
        expectedPageIdx = resolvedPageIdx
      }
    }
    if (
      expectedPageIdx !== null &&
      expectedPageIdx >= 0 &&
      expectedPageIdx < docRef.current.pages.length &&
      expectedPageIdx !== clampedPageIdx
    ) {
      return
    }

    pendingJumpRef.current = null
    let cancelled = false
    let rafId: number | null = null

    const focusTarget = () => {
      if (cancelled) return
      const root = scriptPaneRef.current ?? document.getElementById("main-editor")
      if (!root) return
      let targetEl: HTMLElement | null = null

      if (req.blockId) {
        const card = root.querySelector<HTMLElement>(
          `[data-block-id="${escapeAttrValue(req.blockId)}"]`
        )
        if (card) {
          targetEl =
            card.querySelector<HTMLElement>(
              'textarea[data-script-field="tl"]'
            ) ??
            card.querySelector<HTMLElement>(
              'textarea[data-script-field], textarea:not([aria-hidden="true"])'
            ) ??
            card
        }
      }

      if (!targetEl && req.frontmatterField) {
        targetEl =
          root.querySelector<HTMLElement>(
            `[data-frontmatter-field="${req.frontmatterField}"]`
          ) ??
          root.querySelector<HTMLElement>(
            '[data-frontmatter-field="chapter"]'
          )
      }

      if (!targetEl) {
        targetEl =
          root.querySelector<HTMLElement>('textarea[data-script-field="tl"]') ??
          root.querySelector<HTMLElement>(
            'textarea[data-script-field], [data-block-id] textarea:not([aria-hidden="true"])'
          ) ??
          root.querySelector<HTMLElement>("[data-add-block]") ??
          document.getElementById("main-editor")
      }

      if (targetEl) {
        req.consumed = true
        targetEl.focus()
        if (typeof targetEl.scrollIntoView === "function") {
          targetEl.scrollIntoView({ block: "nearest" })
        }
      }
    }

    const scrollStatus = req.blockId
      ? scrollBlockIntoView(req.blockId, focusTarget)
      : false
    if (scrollStatus !== "pending") {
      rafId =
        typeof requestAnimationFrame === "function"
          ? requestAnimationFrame(focusTarget)
          : null
      if (rafId === null) focusTarget()
    }
    return () => {
      cancelled = true
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId)
      }
    }
  }, [
    focusRequest,
    clampedPageIdx,
    compactPane,
    compactMetaOpen,
    isCompact,
    isFrontmatterCompact,
    doc,
    scrollBlockIntoView,
  ])

  const handleAddNote = React.useCallback(
    (blockId: string) => {
      commitBlockEdit(
        blockId,
        (b) => ({
          ...b,
          tl: b.tl ? `${b.tl}\n%% TN:  %%` : "%% TN:  %%",
        }),
        { bumpRevision: true }
      )
    },
    [commitBlockEdit]
  )

  const handleApplyPrefix = React.useCallback(
    (blockId: string, prefix: string) => {
      commitBlockEdit(
        blockId,
        (b) => {
          const lines = b.tl.split("\n")
          lines[0] = applyStylePrefix(
            lines[0] ?? "",
            prefix,
            activeProfileRef.current
          )
          return { ...b, tl: lines.join("\n") }
        },
        { bumpRevision: true }
      )
    },
    [commitBlockEdit]
  )

  const handleAddBlock = React.useCallback(
    (pageIdx: number) => {
      let createdId: string | null = null
      commitDoc((base) => {
        const result = addBlockToPage(base, pageIdx)
        createdId = result.blockId
        return result.doc
      })
      if (createdId) {
        pendingBlockFocusRef.current = { blockId: createdId, preferTl: true }
        onFocusBlockRef.current(createdId)
      }
    },
    [commitDoc]
  )

  const handleAddPage = React.useCallback(() => {
    let nextPageCount = 0
    const next = commitDoc((base) => {
      const nextDoc = addPageToDoc(base)
      nextPageCount = nextDoc.pages.length
      return nextDoc
    })
    setSelectedPageIdx(Math.max(0, (nextPageCount || next.pages.length) - 1))
  }, [commitDoc, setSelectedPageIdx])

  const handleSelectPage = React.useCallback(
    (pageIdx: number) => {
      flushPendingDrafts()
      setSelectedPageIdx(Math.max(0, pageIdx))
    },
    [flushPendingDrafts, setSelectedPageIdx]
  )

  const [frontmatterTouched, setFrontmatterTouched] = React.useState(false)
  const chapterErrorId = React.useId()
  const srcLangErrorId = React.useId()
  const tgtLangErrorId = React.useId()
  const statusErrorId = React.useId()
  const orphanHeadingId = React.useId()
  const activePageHeadingId = React.useId()

  const toFrontmatterText = (value: unknown): string =>
    typeof value === "string" ? value : value == null ? "" : String(value)

  const showFrontmatterErrors = doc.hasFrontmatter || frontmatterTouched
  const chapterRaw = toFrontmatterText(doc.frontmatter.chapter)
  const srcRaw = toFrontmatterText(doc.frontmatter.src)
  const tgtRaw = toFrontmatterText(doc.frontmatter.tgt)
  const statusRaw = toFrontmatterText(doc.frontmatter.status)
  const chapterValue = chapterRaw.trim()
  const srcValue = srcRaw.trim()
  const tgtValue = tgtRaw.trim()
  const statusValue = statusRaw.trim()

  const chapterError =
    showFrontmatterErrors && !chapterValue
      ? "Enter a chapter ID such as ch01."
      : ""
  const srcLangError = !showFrontmatterErrors
    ? ""
    : !srcValue
      ? "Enter a source language tag (e.g. ja)."
      : !normalizeBcp47Lang(doc.frontmatter.src)
        ? "Enter a valid BCP-47 language tag (e.g. ja)."
        : ""
  const tgtLangError = !showFrontmatterErrors
    ? ""
    : !tgtValue
      ? "Enter a target language tag (e.g. vi)."
      : !normalizeBcp47Lang(doc.frontmatter.tgt)
        ? "Enter a valid BCP-47 language tag (e.g. vi)."
        : ""
  const statusError =
    showFrontmatterErrors && statusValue !== "draft" && statusValue !== "done"
      ? "Select a valid script status (draft or done)."
      : ""

  const hasFrontmatterError = Boolean(
    chapterError || statusError || srcLangError || tgtLangError
  )
  const prevFrontmatterErrorStateRef = React.useRef({
    compact: isFrontmatterCompact,
    hasError: hasFrontmatterError,
  })
  React.useEffect(() => {
    const prev = prevFrontmatterErrorStateRef.current
    prevFrontmatterErrorStateRef.current = {
      compact: isFrontmatterCompact,
      hasError: hasFrontmatterError,
    }
    if (
      isFrontmatterCompact &&
      hasFrontmatterError &&
      (!prev.hasError || !prev.compact)
    ) {
      setCompactMetaOpen(true)
    }
  }, [isFrontmatterCompact, hasFrontmatterError])

  const updateFrontmatter = React.useCallback(
    (key: string, value: string) => {
      if (docRef.current.frontmatterError) return
      setFrontmatterTouched(true)
      commitDoc((base) => {
        if (base.frontmatterError) return base
        return {
          ...base,
          hasFrontmatter: true,
          frontmatter: {
            ...base.frontmatter,
            [key]: value,
          },
        }
      })
    },
    [commitDoc]
  )

  const uploadTargetRef = React.useRef<AbortSignal | null>(null)
  React.useLayoutEffect(() => {
    const target = new AbortController()
    uploadTargetRef.current = target.signal
    return () => target.abort()
  }, [docKey])

  const handleAttachPageImage = React.useCallback(
    async (files: File[], pageIdx: number) => {
      const file = files[0]
      if (!file) return
      const target = uploadTargetRef.current
      const uploaded = await onUploadAsset(file)
      if (target?.aborted || (docKey && isDocumentActive && !isDocumentActive(docKey))) return
      commitDoc((base) => ({
        ...base,
        pages: base.pages.map((page, idx) =>
          idx === pageIdx ? { ...page, imageEmbed: uploaded.name } : page
        ),
      }))
    },
    [commitDoc, docKey, isDocumentActive, onUploadAsset]
  )

  const prefixItems = React.useMemo(() => {
    if (!activeProfile) return []
    const items: Array<{ value: string; label: string }> = []
    const seen = new Set<string>()
    for (const style of activeProfile.styles) {
      for (const prefix of style.prefixes) {
        if (!prefix || seen.has(prefix)) continue
        seen.add(prefix)
        items.push({ value: prefix, label: `${prefix} — ${style.name}` })
      }
    }
    return items
  }, [activeProfile])

  const prefixLabelByValue = React.useMemo(
    () => new Map(prefixItems.map((item) => [item.value, item.label])),
    [prefixItems]
  )

  const prefixSelectItems = React.useMemo(
    () =>
      prefixItems.map((item) => (
        <WorkbenchSelectItem key={item.value} value={item.value}>
          {item.label}
        </WorkbenchSelectItem>
      )),
    [prefixItems]
  )

  const matchPrefix = React.useMemo(
    () => createPrefixMatcher(activeProfile),
    [activeProfile]
  )

  const pageItems = React.useMemo(
    () =>
      doc.pages.map((p, idx) => ({
        value: String(idx),
        label: p.heading,
      })),
    [doc.pages]
  )
  const activePageLabel =
    doc.pages.length > 0
      ? (pageItems[clampedPageIdx]?.label ?? activePage?.heading ?? "")
      : ""

  // Follow externally-driven block focus (Outline / Problems clicks) to the page
  // that owns the block, but never fight manual page navigation.
  const syncedBlockIdRef = React.useRef<string | null>(null)
  const setSelectedPageIdxRef = React.useRef(setSelectedPageIdx)
  setSelectedPageIdxRef.current = setSelectedPageIdx

  const syncPageToBlock = React.useCallback(
    (blockId: string | null | undefined) => {
      if (!blockId) {
        syncedBlockIdRef.current = null
        return
      }
      if (syncedBlockIdRef.current === blockId) return
      const entry = blockByIdEntryRef.current.map.get(blockId)
      if (!entry || entry.pageIndex < 0) return
      syncedBlockIdRef.current = blockId
      if (entry.pageIndex !== clampedPageIdxRef.current) {
        flushPendingDrafts()
        setSelectedPageIdxRef.current(entry.pageIndex)
      }
    },
    [flushPendingDrafts]
  )

  React.useEffect(() => {
    if (!activeBlockStore) return
    syncPageToBlock(activeBlockStore.getSnapshot())
    return activeBlockStore.subscribe(() => {
      syncPageToBlock(activeBlockStore.getSnapshot())
    })
  }, [activeBlockStore, syncPageToBlock])

  React.useEffect(() => {
    syncPageToBlock(
      activeBlockStore ? activeBlockStore.getSnapshot() : activeBlockId
    )
  }, [activeBlockId, activeBlockStore, resolvedBlockById, syncPageToBlock])

  const docResetKey = String(doc.frontmatter.chapter ?? "")

  const resizeScan = (delta: number) => {
    const [current] = splitResize.getLayout()
    if (current === undefined) return
    const size = Math.min(75, Math.max(25, current + delta))
    splitResize.setLayout([size, 100 - size])
  }

  const scanResizeControls = !isCompact ? (
    <div className="flex items-center gap-0.5">
      <Button className="havoc-icon-btn" aria-label="Narrow Scan Pane" title="Narrow Scan Pane" onClick={() => resizeScan(-10)}>
        <MinusIcon className="size-3.5" aria-hidden="true" />
      </Button>
      <Button className="havoc-icon-btn" aria-label="Reset Split Layout" title="Reset Split Layout" onClick={() => splitResize.setLayout([44, 56])}>
        <RotateCcwIcon className="size-3.5" aria-hidden="true" />
      </Button>
      <Button className="havoc-icon-btn" aria-label="Widen Scan Pane" title="Widen Scan Pane" onClick={() => resizeScan(10)}>
        <PlusIcon className="size-3.5" aria-hidden="true" />
      </Button>
    </div>
  ) : null

  const imagePaneContent = (
    <>
        {embeddedInShell ? (
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-[var(--havoc-hairline)] bg-[var(--ui-secondary)] px-3 py-1">
            <span className="min-w-0 truncate text-xs text-[var(--ui-muted-foreground)]">
              {activePage?.heading ?? "No pages"}
            </span>
            {activePage ? (
              <FileInput
                accept={["image/*"]}
                onValueChange={(files) =>
                  void handleAttachPageImage(files, clampedPageIdx)
                }
              >
                <FileInputTrigger>
                  <ImageIcon className="mr-1.5 size-3.5" aria-hidden="true" />
                  Page Image
                </FileInputTrigger>
              </FileInput>
            ) : null}
            {scanResizeControls}
          </div>
        ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--havoc-hairline)] bg-[var(--ui-secondary)] px-3 py-1.5">
          <div className="flex items-center gap-1.5">
            <Button
              aria-label="Previous Page"
              disabled={clampedPageIdx <= 0}
              focusableWhenDisabled
              onClick={() => handleSelectPage(clampedPageIdx - 1)}
            >
              <ChevronLeftIcon className="size-4" aria-hidden="true" />
            </Button>

            <Select
              items={pageItems}
              value={doc.pages.length > 0 ? String(clampedPageIdx) : null}
              onValueChange={(val) => {
                if (typeof val === "string") {
                  handleSelectPage(Number.parseInt(val, 10))
                }
              }}
            >
              <SelectTrigger
                aria-label={formatSelectTriggerName(
                  activePageLabel,
                  "Active Script Page",
                  "No pages"
                )}
                className="w-32"
              >
                <SelectValue placeholder="No pages" />
                <ChevronDownIcon
                  className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]"
                  aria-hidden="true"
                />
              </SelectTrigger>
              <SelectContent>
                {pageItems.map((item) => (
                  <WorkbenchSelectItem key={item.value} value={item.value}>
                    {item.label}
                  </WorkbenchSelectItem>
                ))}
              </SelectContent>
            </Select>

            <Button
              aria-label="Next Page"
              disabled={clampedPageIdx >= doc.pages.length - 1}
              focusableWhenDisabled
              onClick={() => handleSelectPage(clampedPageIdx + 1)}
            >
              <ChevronRightIcon className="size-4" aria-hidden="true" />
            </Button>
          </div>

          <div className="flex items-center gap-1">
            <Button
              aria-label="Zoom Out"
              className="min-h-6 min-w-6"
              onClick={() => setZoom(Math.max(40, zoom - 15))}
            >
              <ZoomOutIcon className="size-4" aria-hidden="true" />
            </Button>
            <Button
              aria-label={formatLabelInName(`${zoom}%`, "reset zoom")}
              className="min-h-6 min-w-6"
              onClick={() => setZoom(100)}
            >
              {zoom}%
            </Button>
            <Button
              aria-label="Zoom In"
              className="min-h-6 min-w-6"
              onClick={() => setZoom(Math.min(220, zoom + 15))}
            >
              <ZoomInIcon className="size-4" aria-hidden="true" />
            </Button>

            {activePage ? (
              <FileInput
                accept={["image/*"]}
                onValueChange={(files) =>
                  void handleAttachPageImage(files, clampedPageIdx)
                }
              >
                <FileInputTrigger>
                  <ImageIcon className="mr-1.5 size-3.5" aria-hidden="true" />
                  Page Image
                </FileInputTrigger>
              </FileInput>
            ) : null}
          </div>
          {scanResizeControls}
        </div>
        )}

        <div
          className="min-h-0 flex-1 overflow-auto p-4"
          tabIndex={0}
          role="region"
          aria-label="Page scan viewport"
        >
          <div role="alert" aria-atomic="true" className="sr-only">
            {imgFailed && activePage?.imageEmbed
              ? `Could not load ![[${activePage.imageEmbed}]]`
              : ""}
          </div>
          {activePage?.imageEmbed && !imgFailed ? (
            <div className="flex min-h-full items-start">
              <img
                src={resolveAssetUrl(activePage.imageEmbed)}
                alt={`${activePage.heading} (${activePage.imageEmbed})`}
                onError={() => setImgFailed(true)}
                style={{ width: `${zoom}%` }}
                className="mx-auto shrink-0 max-w-none rounded border border-[var(--ui-border)] bg-white shadow-sm"
              />
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-[var(--ui-border)] bg-[var(--ui-background)] p-6 text-center">
              <ImageIcon className="size-8 text-[var(--ui-muted-foreground)]" aria-hidden="true" />
              <p className="text-sm font-medium">
                {activePage
                  ? activePage.imageEmbed
                    ? `Could not load ![[${activePage.imageEmbed}]]`
                    : `No image attached to ${activePage.heading}`
                  : "Add a page to begin"}
              </p>
              <p className="text-xs text-[var(--ui-muted-foreground)]">
                Use Page Image above to upload a scan into assets/ and embed it automatically.
              </p>
            </div>
          )}
        </div>
    </>
  )

  const scriptPaneContent = (
    <div
      ref={scriptPaneRef}
      data-script-pane=""
      className="flex min-h-0 flex-1 flex-col"
    >
        {isFrontmatterCompact ? (
          <div className="flex max-h-[55%] shrink-0 flex-col border-b border-[var(--havoc-hairline)] bg-[var(--ui-secondary)] px-3 py-1.5">
            <div className="flex shrink-0 items-center justify-between gap-2">
              <span className="min-w-0 truncate font-mono text-[0.6875rem] text-[var(--ui-secondary-foreground)]">
                {doc.frontmatter.chapter ?? "chapter"} · {doc.frontmatter.src ?? "ja"}→{doc.frontmatter.tgt ?? "vi"} · {doc.frontmatter.status ?? "draft"}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  aria-expanded={compactMetaOpen}
                  aria-controls={compactMetaOpen ? "compact-script-meta" : undefined}
                  className="havoc-icon-btn h-6 px-2 text-[0.6875rem]"
                  onClick={() => setCompactMetaOpen((prev) => !prev)}
                >
                  {compactMetaOpen ? "Hide Meta" : "Meta"}
                </Button>
                <Button className="h-6 px-2 text-[0.6875rem]" onClick={handleAddPage}>
                  <PlusIcon className="mr-1 size-3" aria-hidden="true" />
                  Page
                </Button>
              </div>
            </div>
            {compactMetaOpen ? (
              <div
                id="compact-script-meta"
                className="mt-2 grid min-h-0 flex-1 grid-cols-2 gap-2 overflow-y-auto p-1"
              >
                <Field invalid={Boolean(chapterError)}>
                  <FieldLabel className="text-[0.6875rem]">Chapter ID</FieldLabel>
                  <Input
                    data-frontmatter-field="chapter"
                    value={doc.frontmatter.chapter ?? ""}
                    required
                    aria-invalid={Boolean(chapterError)}
                    aria-describedby={chapterError ? chapterErrorId : undefined}
                    onValueChange={(val) => updateFrontmatter("chapter", val)}
                    onBlur={() => setFrontmatterTouched(true)}
                    placeholder="ch01"
                  />
                  <InlineFormError id={chapterErrorId} message={chapterError} />
                </Field>
                <Field invalid={Boolean(statusError)}>
                  <FieldLabel className="text-[0.6875rem]">Script Status</FieldLabel>
                  <Select
                    items={STATUS_ITEMS}
                    required
                    value={doc.frontmatter.status ?? "draft"}
                    onValueChange={(val) => {
                      if (typeof val === "string") updateFrontmatter("status", val)
                    }}
                  >
                    <LabeledSelectTrigger
                      data-frontmatter-field="status"
                      label="Script Status"
                      items={STATUS_ITEMS}
                      value={doc.frontmatter.status ?? "draft"}
                      aria-invalid={Boolean(statusError)}
                      aria-describedby={statusError ? statusErrorId : undefined}
                    />
                    <SelectContent>
                      {STATUS_ITEMS.map((item) => (
                        <WorkbenchSelectItem key={item.value} value={item.value}>
                          {item.label}
                        </WorkbenchSelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <InlineFormError id={statusErrorId} message={statusError} />
                </Field>
                <Field invalid={Boolean(srcLangError)}>
                  <FieldLabel className="text-[0.6875rem]">Source Lang</FieldLabel>
                  <Input
                    data-frontmatter-field="src"
                    value={doc.frontmatter.src ?? ""}
                    required
                    aria-invalid={Boolean(srcLangError)}
                    aria-describedby={srcLangError ? srcLangErrorId : undefined}
                    onValueChange={(val) => updateFrontmatter("src", val)}
                    onBlur={() => setFrontmatterTouched(true)}
                    placeholder="ja"
                  />
                  <InlineFormError id={srcLangErrorId} message={srcLangError} />
                </Field>
                <Field invalid={Boolean(tgtLangError)}>
                  <FieldLabel className="text-[0.6875rem]">Target Lang</FieldLabel>
                  <Input
                    data-frontmatter-field="tgt"
                    value={doc.frontmatter.tgt ?? ""}
                    required
                    aria-invalid={Boolean(tgtLangError)}
                    aria-describedby={tgtLangError ? tgtLangErrorId : undefined}
                    onValueChange={(val) => updateFrontmatter("tgt", val)}
                    onBlur={() => setFrontmatterTouched(true)}
                    placeholder="vi"
                  />
                  <InlineFormError id={tgtLangErrorId} message={tgtLangError} />
                </Field>
              </div>
            ) : null}
          </div>
        ) : (
        <div className="flex flex-wrap items-start gap-3 border-b border-[var(--havoc-hairline)] bg-[var(--ui-secondary)] px-4 py-2">
          <Field className="w-28" invalid={Boolean(chapterError)}>
            <FieldLabel className="whitespace-nowrap text-xs">Chapter ID</FieldLabel>
            <Input
              data-frontmatter-field="chapter"
              value={doc.frontmatter.chapter ?? ""}
              required
              aria-invalid={Boolean(chapterError)}
              aria-describedby={chapterError ? chapterErrorId : undefined}
              onValueChange={(val) => updateFrontmatter("chapter", val)}
              onBlur={() => setFrontmatterTouched(true)}
              placeholder="ch01"
            />
            <InlineFormError id={chapterErrorId} message={chapterError} />
          </Field>
          <Field className="w-24" invalid={Boolean(srcLangError)}>
            <FieldLabel className="whitespace-nowrap text-xs">Source Lang</FieldLabel>
            <Input
              data-frontmatter-field="src"
              value={doc.frontmatter.src ?? ""}
              required
              aria-invalid={Boolean(srcLangError)}
              aria-describedby={srcLangError ? srcLangErrorId : undefined}
              onValueChange={(val) => updateFrontmatter("src", val)}
              onBlur={() => setFrontmatterTouched(true)}
              placeholder="ja"
            />
            <InlineFormError id={srcLangErrorId} message={srcLangError} />
          </Field>
          <Field className="w-24" invalid={Boolean(tgtLangError)}>
            <FieldLabel className="whitespace-nowrap text-xs">Target Lang</FieldLabel>
            <Input
              data-frontmatter-field="tgt"
              value={doc.frontmatter.tgt ?? ""}
              required
              aria-invalid={Boolean(tgtLangError)}
              aria-describedby={tgtLangError ? tgtLangErrorId : undefined}
              onValueChange={(val) => updateFrontmatter("tgt", val)}
              onBlur={() => setFrontmatterTouched(true)}
              placeholder="vi"
            />
            <InlineFormError id={tgtLangErrorId} message={tgtLangError} />
          </Field>
          <Field className="w-28" invalid={Boolean(statusError)}>
            <FieldLabel className="whitespace-nowrap text-xs">Script Status</FieldLabel>
            <Select
              items={STATUS_ITEMS}
              required
              value={doc.frontmatter.status ?? "draft"}
              onValueChange={(val) => {
                if (typeof val === "string") updateFrontmatter("status", val)
              }}
            >
              <LabeledSelectTrigger
                data-frontmatter-field="status"
                label="Script Status"
                items={STATUS_ITEMS}
                value={doc.frontmatter.status ?? "draft"}
                aria-invalid={Boolean(statusError)}
                aria-describedby={statusError ? statusErrorId : undefined}
              />
              <SelectContent>
                {STATUS_ITEMS.map((item) => (
                  <WorkbenchSelectItem key={item.value} value={item.value}>
                    {item.label}
                  </WorkbenchSelectItem>
                ))}
              </SelectContent>
            </Select>
            <InlineFormError id={statusErrorId} message={statusError} />
          </Field>

          <div className="ms-auto pt-5">
            <Button onClick={handleAddPage}>
              <PlusIcon className="mr-1 size-3.5" aria-hidden="true" />
              Add Page
            </Button>
          </div>
        </div>
        )}

        <div
          ref={handleScriptScrollRef}
          data-script-scroll-container=""
          className="relative min-h-0 flex-1 overflow-y-auto p-4"
        >
          <div ref={handleScriptScrollContentRef} className="space-y-5">
            {doc.pages.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[var(--ui-border)] p-6 text-center text-sm text-[var(--ui-muted-foreground)]">
                This document has no comic script pages yet. Click <strong>Add Page</strong> to scaffold a chapter script.
              </div>
            ) : null}

            {doc.orphanBlocks.length > 0 ? (
              <section className="rounded border border-[var(--ui-border)] bg-[var(--ui-card)]">
                <div className="border-b border-[var(--ui-border)] bg-[var(--ui-secondary)] px-3 py-1.5">
                  <h2 id={orphanHeadingId} className="text-sm font-semibold">
                    Orphan blocks
                    <span className="ml-2 font-mono text-xs font-normal text-[var(--ui-muted-foreground)]">
                      {doc.orphanBlocks.length} outside any page
                    </span>
                  </h2>
                </div>
                <div className="p-3">
                  <VirtualizedBlockList
                    blocks={doc.orphanBlocks}
                    labelledById={orphanHeadingId}
                    scrollContainerRef={scriptScrollRef}
                    scrollController={scrollController}
                    resetKey={docResetKey}
                    handleRef={orphanListRef}
                    srcLang={srcLang}
                    tgtLang={tgtLang}
                    activeBlockId={activeBlockId}
                    activeBlockStore={activeBlockStore}
                    revision={revision}
                    prefixItems={prefixItems}
                    prefixLabelByValue={prefixLabelByValue}
                    prefixSelectItems={prefixSelectItems}
                    matchPrefix={matchPrefix}
                    onFocusBlock={handleFocusBlock}
                    onDraftChange={handleDraftChange}
                    onFlushDrafts={flushPendingDrafts}
                    onFlushBlockDraft={flushBlockDraft}
                    onTypeChange={handleTypeChange}
                    onToggleSkip={handleToggleSkip}
                    onDeleteBlock={handleDeleteBlock}
                    onAddNote={handleAddNote}
                    onApplyPrefix={handleApplyPrefix}
                  />
                </div>
              </section>
            ) : null}

            {activePage ? (
              <section
                key={activePage.heading}
                className="rounded border border-[var(--havoc-hairline)] bg-[var(--ui-card)]"
              >
                <div className="flex items-center justify-between gap-2 border-b border-[var(--havoc-hairline)] bg-[var(--ui-secondary)] px-3 py-1.5">
                  <h2
                    id={activePageHeadingId}
                    className="text-sm font-semibold"
                  >
                    {activePage.heading}
                    {activePage.imageEmbed ? (
                      <span className="ml-2 font-mono text-xs font-normal text-[var(--ui-muted-foreground)]">
                        ![[{activePage.imageEmbed}]]
                      </span>
                    ) : null}
                  </h2>
                  <div className="flex items-center gap-1.5">
                    <Button
                      data-add-block=""
                      onClick={() => handleAddBlock(clampedPageIdx)}
                    >
                      <PlusIcon className="mr-1 size-3.5" aria-hidden="true" />
                      Add Block
                    </Button>
                  </div>
                </div>

                <div className="p-3">
                  {activePage.blocks.length === 0 ? (
                    <p className="rounded border border-dashed border-[var(--ui-border)] p-3 text-center text-xs text-[var(--ui-muted-foreground)]">
                      No blocks on {activePage.heading} yet. Use Add Block above.
                    </p>
                  ) : (
                    <VirtualizedBlockList
                      blocks={activePage.blocks}
                      labelledById={activePageHeadingId}
                      scrollContainerRef={scriptScrollRef}
                      scrollController={scrollController}
                      resetKey={`${docResetKey}\u0000${clampedPageIdx}`}
                      handleRef={pageListRef}
                      srcLang={srcLang}
                      tgtLang={tgtLang}
                      activeBlockId={activeBlockId}
                      activeBlockStore={activeBlockStore}
                      revision={revision}
                      prefixItems={prefixItems}
                      prefixLabelByValue={prefixLabelByValue}
                      prefixSelectItems={prefixSelectItems}
                      matchPrefix={matchPrefix}
                      onFocusBlock={handleFocusBlock}
                      onDraftChange={handleDraftChange}
                      onFlushDrafts={flushPendingDrafts}
                      onFlushBlockDraft={flushBlockDraft}
                      onTypeChange={handleTypeChange}
                      onToggleSkip={handleToggleSkip}
                      onDeleteBlock={handleDeleteBlock}
                      onAddNote={handleAddNote}
                      onApplyPrefix={handleApplyPrefix}
                    />
                  )}
                </div>
              </section>
            ) : null}
          </div>
        </div>
    </div>
  )

  if (isCompact) {
    return (
      <div
        role="region"
        aria-label="Script Split View"
        className="flex h-full min-h-0 w-full flex-col bg-[var(--havoc-sheet-bg)]"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--havoc-hairline)] bg-[var(--ui-card)] px-2 py-1">
          <div className="flex items-center gap-1">
            <Button
              aria-pressed={compactPane === "script"}
              data-variant={compactPane === "script" ? "solid" : undefined}
              className="h-6 px-2.5 text-xs"
              onClick={() => setCompactPane("script")}
            >
              Script
            </Button>
            <Button
              aria-pressed={compactPane === "scan"}
              data-variant={compactPane === "scan" ? "solid" : undefined}
              className="h-6 px-2.5 text-xs"
              onClick={() => setCompactPane("scan")}
            >
              Scan ({activePage?.heading ?? "Page"})
            </Button>
          </div>
          <span className="font-mono text-[0.6875rem] text-[var(--ui-muted-foreground)] tabular-nums">
            {clampedPageIdx + 1}/{Math.max(1, doc.pages.length)}
          </span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col">
          {compactPane === "scan" ? imagePaneContent : scriptPaneContent}
        </div>
      </div>
    )
  }

  return (
    <Resizable
      role="region"
      aria-label="Script Split View"
      controller={splitResize}
      className="h-full min-h-0 w-full"
    >
      <ResizablePanel
        defaultSize={44}
        minSize={25}
        maxSize={75}
        className="flex min-h-0 flex-col bg-[var(--ui-card)]"
      >
        {imagePaneContent}
      </ResizablePanel>

      <ResizableHandle aria-label="Resize image and script panes" />

      <ResizablePanel
        defaultSize={56}
        minSize={25}
        className="flex min-h-0 flex-col bg-[var(--havoc-sheet-bg)]"
      >
        {scriptPaneContent}
      </ResizablePanel>
    </Resizable>
  )
})
