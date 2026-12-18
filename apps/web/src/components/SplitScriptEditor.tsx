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
import { Button } from "@ui-sdk/react/button"
import {
  formatLabelInName,
  formatSelectTriggerName,
  normalizeBcp47Lang,
} from "../lib/a11y"
import {
  useIsBlockActive,
  type ActiveBlockStore,
} from "../lib/activeBlockStore"
import { buildBlockByIdMap, type BlockByIdLookup } from "../lib/blockIndex"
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
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select"
import { Switch, SwitchThumb } from "@ui-sdk/react/switch"
import { Textarea } from "@ui-sdk/react/textarea"
import {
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
  return { ...doc, pages, orphanBlocks }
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
  return { ...doc, pages, orphanBlocks }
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
  return { doc: { ...doc, pages }, blockId: newId }
}

function addPageToDoc(doc: ComicScriptDocument): ComicScriptDocument {
  const nextNum =
    doc.pages.reduce((max, p) => Math.max(max, p.pageNumber ?? 0), 0) + 1
  const pLabel = String(nextNum).padStart(2, "0")
  return {
    ...doc,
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
  const pendingLocalRef = React.useRef(false)
  const revisionRef = React.useRef(revision)

  React.useEffect(() => {
    const force = revisionRef.current !== revision
    revisionRef.current = revision
    if (value === draftRef.current) {
      pendingLocalRef.current = false
      return
    }
    if (pendingLocalRef.current && !force) return
    pendingLocalRef.current = false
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
  matchPrefix,
  onFocusBlock,
  onDraftChange,
  onFlushDrafts,
  onTypeChange,
  onToggleSkip,
  onDeleteBlock,
  onAddNote,
  onApplyPrefix,
}: {
  blockId: string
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
  matchPrefix: (line: string, folderId?: string | null) => PrefixMatchResult | null
  onFocusBlock: (blockId: string) => void
  onDraftChange: (blockId: string, field: ScriptBlockField, text: string) => void
  onFlushDrafts: () => void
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

  const activeRegionTypeLabel =
    REGION_TYPE_ITEMS.find((item) => item.value === blockType)?.label ??
    blockType
  const activePrefixLabel = matched?.prefix
    ? (prefixItems.find((item) => item.value === matched.prefix)?.label ??
      matched.prefix)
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
        <span className="rounded bg-[var(--ui-secondary)] px-2 py-0.5 font-mono text-xs font-semibold">
          {blockId}
        </span>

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
          </SelectTrigger>
          <SelectContent>
            {REGION_TYPE_ITEMS.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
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
              </SelectTrigger>
              <SelectContent>
                {prefixItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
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

export const SplitScriptEditor = React.memo(function SplitScriptEditor({
  markdown,
  parsedDoc,
  onChange,
  activeProfile,
  resolveAssetUrl,
  onUploadAsset,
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
  markdown: string
  parsedDoc?: ComicScriptDocument
  onChange: (nextMarkdown: string, meta?: MarkdownChangeMeta) => void
  activeProfile: TyperProfile | null
  resolveAssetUrl: (ref: string) => string
  onUploadAsset: (file: File) => Promise<{ path: string; name: string }>
  activeBlockId?: string | null
  activeBlockStore?: ActiveBlockStore
  blockById?: BlockByIdLookup
  focusRequest?: EditorFocusRequest | null
  onFocusBlock: (blockId: string) => void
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
  const fallbackBlockById = React.useMemo(
    () => (blockById ? null : buildBlockByIdMap(doc)),
    [blockById, doc]
  )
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
  const [compactPane, setCompactPane] = React.useState<"script" | "scan">("script")
  const [compactMetaOpen, setCompactMetaOpen] = React.useState(false)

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
  const markdownRef = React.useRef(markdown)
  const scriptPaneRef = React.useRef<HTMLDivElement | null>(null)
  const lastFocusSeqRef = React.useRef<number>(0)
  const pendingJumpRef = React.useRef<EditorFocusRequest | null>(null)
  // Block delete: remember the surviving neighbour before the commit, then
  // focus it after the new DOM lands so focus never falls to <body>.
  const pendingBlockFocusRef = React.useRef<string | null>(null)
  const onChangeRef = React.useRef(onChange)
  const activeProfileRef = React.useRef(activeProfile)
  const onFocusBlockRef = React.useRef(onFocusBlock)
  const pendingDraftsRef = React.useRef(new Map<string, string>())
  const flushTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastEmittedRef = React.useRef<string | null>(null)

  docRef.current = doc
  markdownRef.current = markdown
  onChangeRef.current = onChange
  activeProfileRef.current = activeProfile
  onFocusBlockRef.current = onFocusBlock

  React.useEffect(() => {
    setImgFailed(false)
  }, [activePage?.imageEmbed])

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
    },
    [flushPendingDrafts]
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
      return
    }
    if (pendingDraftsRef.current.size === 0) return
    commitBlockEdit(null)
  }, [commitBlockEdit, doc.frontmatter.chapter, markdown])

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
      const ordered = [
        ...current.orphanBlocks,
        ...current.pages.flatMap((page) => page.blocks),
      ]
      const idx = ordered.findIndex((block) => block.id === blockId)
      const neighbor =
        idx >= 0 ? (ordered[idx + 1] ?? ordered[idx - 1] ?? null) : null
      pendingBlockFocusRef.current = neighbor ? neighbor.id : "__main__"
      commitDoc((base) => transformBlock(base, blockId, () => null))
    },
    [commitDoc]
  )

  React.useLayoutEffect(() => {
    const target = pendingBlockFocusRef.current
    if (!target) return
    pendingBlockFocusRef.current = null
    if (target === "__main__") {
      document.getElementById("main-editor")?.focus()
      return
    }
    const card = document.querySelector<HTMLElement>(
      `[data-block-id="${target}"]`
    )
    const field = card?.querySelector<HTMLElement>("textarea, input, button")
    ;(field ?? card ?? document.getElementById("main-editor"))?.focus()
  }, [doc])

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
    if (focusRequest.frontmatterField && isCompact && !compactMetaOpen) {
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
    compactPane,
    compactMetaOpen,
    clampedPageIdx,
    setSelectedPageIdx,
  ])

  React.useEffect(() => {
    const req = pendingJumpRef.current
    if (!req) return
    if (isCompact && compactPane !== "script") return
    if (req.frontmatterField && isCompact && !compactMetaOpen) return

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
    const focusTarget = () => {
      const root = scriptPaneRef.current ?? document.getElementById("main-editor")
      if (!root) return
      let targetEl: HTMLElement | null = null

      if (req.blockId) {
        const escaped = req.blockId.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
        const card = root.querySelector<HTMLElement>(
          `[data-block-id="${escaped}"]`
        )
        if (card) {
          targetEl =
            card.querySelector<HTMLElement>(
              'textarea[data-script-field="tl"]'
            ) ??
            card.querySelector<HTMLElement>("textarea") ??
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
          root.querySelector<HTMLElement>("textarea") ??
          root.querySelector<HTMLElement>("[data-add-block]") ??
          root.querySelector<HTMLElement>(
            '[data-frontmatter-field="chapter"]'
          ) ??
          root.querySelector<HTMLElement>("input, button") ??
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

    const rafId =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(focusTarget)
        : null
    if (rafId === null) focusTarget()
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId)
      }
    }
  }, [focusRequest, clampedPageIdx, compactPane, compactMetaOpen, isCompact, doc])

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
      if (createdId) onFocusBlockRef.current(createdId)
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

  const updateFrontmatter = React.useCallback(
    (key: string, value: string) => {
      setFrontmatterTouched(true)
      commitDoc((base) => ({
        ...base,
        hasFrontmatter: true,
        frontmatter: {
          ...base.frontmatter,
          [key]: value,
        },
      }))
    },
    [commitDoc]
  )

  const handleAttachPageImage = React.useCallback(
    async (files: File[], pageIdx: number) => {
      const file = files[0]
      if (!file) return
      const uploaded = await onUploadAsset(file)
      commitDoc((base) => ({
        ...base,
        pages: base.pages.map((page, idx) =>
          idx === pageIdx ? { ...page, imageEmbed: uploaded.name } : page
        ),
      }))
    },
    [commitDoc, onUploadAsset]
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
  const clampedPageIdxRef = React.useRef(clampedPageIdx)
  clampedPageIdxRef.current = clampedPageIdx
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

  const renderBlockCard = (block: ScriptBlock) => (
    <ScriptBlockCard
      key={block.id}
      blockId={block.id}
      blockType={block.type ?? "bubble"}
      skip={block.skip}
      src={block.src}
      tl={block.tl}
      srcLang={srcLang}
      tgtLang={tgtLang}
      isActive={activeBlockStore ? undefined : activeBlockId === block.id}
      activeBlockStore={activeBlockStore}
      revision={revision}
      prefixItems={prefixItems}
      matchPrefix={matchPrefix}
      onFocusBlock={handleFocusBlock}
      onDraftChange={handleDraftChange}
      onFlushDrafts={flushPendingDrafts}
      onTypeChange={handleTypeChange}
      onToggleSkip={handleToggleSkip}
      onDeleteBlock={handleDeleteBlock}
      onAddNote={handleAddNote}
      onApplyPrefix={handleApplyPrefix}
    />
  )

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
              </SelectTrigger>
              <SelectContent>
                {pageItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Button
              aria-label="Next Page"
              disabled={clampedPageIdx >= doc.pages.length - 1}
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
    <div ref={scriptPaneRef} className="flex min-h-0 flex-1 flex-col">
        {isCompact ? (
          <div className="border-b border-[var(--havoc-hairline)] bg-[var(--ui-secondary)] px-3 py-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-mono text-[0.6875rem] text-[var(--ui-secondary-foreground)]">
                {doc.frontmatter.chapter ?? "chapter"} · {doc.frontmatter.src ?? "ja"}→{doc.frontmatter.tgt ?? "vi"} · {doc.frontmatter.status ?? "draft"}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  aria-expanded={compactMetaOpen}
                  aria-controls="compact-script-meta"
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
              <div id="compact-script-meta" className="mt-2 grid grid-cols-2 gap-2">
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
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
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
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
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

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
          {doc.pages.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--ui-border)] p-6 text-center text-sm text-[var(--ui-muted-foreground)]">
              This document has no comic script pages yet. Click <strong>Add Page</strong> to scaffold a chapter script.
            </div>
          ) : null}

          {doc.orphanBlocks.length > 0 ? (
            <section className="rounded border border-[var(--ui-border)] bg-[var(--ui-card)]">
              <div className="border-b border-[var(--ui-border)] bg-[var(--ui-secondary)] px-3 py-1.5">
                <h2 className="text-sm font-semibold">
                  Orphan blocks
                  <span className="ml-2 font-mono text-xs font-normal text-[var(--ui-muted-foreground)]">
                    {doc.orphanBlocks.length} outside any page
                  </span>
                </h2>
              </div>
              <div className="space-y-3 p-3">
                {doc.orphanBlocks.map((block) => renderBlockCard(block))}
              </div>
            </section>
          ) : null}

          {activePage ? (
            <section
              key={activePage.heading}
              className="rounded border border-[var(--havoc-hairline)] bg-[var(--ui-card)]"
            >
              <div className="flex items-center justify-between gap-2 border-b border-[var(--havoc-hairline)] bg-[var(--ui-secondary)] px-3 py-1.5">
                <h2 className="text-sm font-semibold">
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

              <div className="space-y-3 p-3">
                {activePage.blocks.length === 0 ? (
                  <p className="rounded border border-dashed border-[var(--ui-border)] p-3 text-center text-xs text-[var(--ui-muted-foreground)]">
                    No blocks on {activePage.heading} yet. Use Add Block above.
                  </p>
                ) : null}
                {activePage.blocks.map((block) => renderBlockCard(block))}
              </div>
            </section>
          ) : null}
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
