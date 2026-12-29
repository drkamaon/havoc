import { $createCodeNode, CodeNode, CodeHighlightNode } from "@lexical/code"
import { AutoLinkNode, LinkNode } from "@lexical/link"
import {
  INSERT_ORDERED_LIST_COMMAND,
  INSERT_UNORDERED_LIST_COMMAND,
  ListItemNode,
  ListNode,
  REMOVE_LIST_COMMAND,
} from "@lexical/list"
import { LexicalComposer } from "@lexical/react/LexicalComposer"
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext"
import { ContentEditable } from "@lexical/react/LexicalContentEditable"
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary"
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin"
import { LinkPlugin } from "@lexical/react/LexicalLinkPlugin"
import { ListPlugin } from "@lexical/react/LexicalListPlugin"
import { MarkdownShortcutPlugin } from "@lexical/react/LexicalMarkdownShortcutPlugin"
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin"
import {
  $createHeadingNode,
  $createQuoteNode,
  $isHeadingNode,
  HeadingNode,
  QuoteNode,
} from "@lexical/rich-text"
import { $setBlocksType } from "@lexical/selection"
import {
  computeSurrogateSafeDiff,
  normalizeNewlines,
  parseFrontmatter,
  type ComicScriptDocument,
  type ParsedFrontmatter,
  type TextRangePatch,
} from "@havoc/shared"
import { Toggle } from "@ui-sdk/react/toggle"
import {
  Toolbar,
  ToolbarButton,
  ToolbarSeparator,
} from "@ui-sdk/react/toolbar"
import {
  $createParagraphNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  CLEAR_HISTORY_COMMAND,
  COMMAND_PRIORITY_HIGH,
  FORMAT_TEXT_COMMAND,
  HISTORIC_TAG,
  HISTORY_MERGE_TAG,
  REDO_COMMAND,
  SKIP_SCROLL_INTO_VIEW_TAG,
  UNDO_COMMAND,
  type EditorState,
  type LexicalEditor,
  type NodeKey,
  type RangeSelection,
} from "lexical"
import {
  BoldIcon,
  CodeIcon,
  ImagePlusIcon,
  ItalicIcon,
  Link2Icon,
  MessageSquareTextIcon,
  StrikethroughIcon,
} from "lucide-react"
import * as React from "react"
import type {
  EditorFocusRequest,
  MarkdownChangeMeta,
} from "../components/types"
import { formatLabelInName, normalizeBcp47Lang } from "../lib/a11y"
import {
  createFrameScheduler,
  createScrollContainerController,
  useVirtualizedScrollWindow,
  type FrameScheduler,
} from "../lib/useVirtualizedScrollWindow"
import {
  exportSingleTopLevelChild,
  findDirtyTopLevelKeys,
  normalizeSyncBody,
  reconcileExternalMarkdown,
  serializeBlocksIncremental,
  splitTopLevelMarkdownBlocks,
  type CachedBlockEntry,
} from "./lexicalBlockSync"
import {
  applyTextRangePatchSafe,
  bodyPatchToDiffRange,
  clampSectionWindowRange,
  computeBodyDiffRange,
  computeSectionLayout,
  computeVisibleSectionRange,
  DEFAULT_OVERSCAN_SECTIONS,
  DEFAULT_VIEWPORT_HEIGHT,
  findFirstVisibleSectionIndex,
  findSectionIndexAtOffset,
  invertTextRangePatch,
  isSameSectionWindowRange,
  MAX_VIRTUAL_HISTORY_ENTRIES,
  measureMountedSectionHeights,
  partitionDocumentSections,
  patchDocumentSectionsIncremental,
  reassembleBodyWithWindow,
  resolveFastFullMarkdownPatch,
  resolveFocusTargetSection,
  resolveMountedSectionForChildIndex,
  shouldVirtualizeSections,
  transformHistoryStackForExternalDiff,
  type BodyDiffRange,
  type DocumentSection,
  type SectionLayout,
  type SectionWindowRange,
  type VirtualHistoryEntry,
} from "./lexicalSectionWindow"
import { ObsidianEditorProvider } from "./ObsidianContext"
import {
  $createObsidianCommentNode,
  ObsidianCommentNode,
} from "./nodes/ObsidianCommentNode"
import {
  $createObsidianEmbedNode,
  ObsidianEmbedNode,
} from "./nodes/ObsidianEmbedNode"
import {
  $createObsidianWikilinkNode,
  ObsidianWikilinkNode,
} from "./nodes/ObsidianWikilinkNode"
import { getObsidianTransformers } from "./transformers/obsidianTransformers"

import {
  BLOCK_TYPE_ITEMS,
  EMPTY_RICH_FORMAT,
  type BlockType,
  type EditorToolbarAction,
  type InlineFormat,
  type RichEditorHandle,
  type RichFormatState,
} from "./richTypes"

export {
  BLOCK_TYPE_ITEMS,
  EMPTY_RICH_FORMAT,
  type BlockType,
  type EditorToolbarAction,
  type InlineFormat,
  type RichEditorHandle,
  type RichFormatState,
}

interface MountedSliceDescriptor {
  startSection: number
  endSection: number
  prefix: string
  trailingSeparator: string
  suffix: string
  windowBody: string
  startOffset: number
  contentEndOffset: number
  endOffset: number
}

function buildMountedSlice(
  canonicalBody: string,
  sections: readonly DocumentSection[],
  range: SectionWindowRange
): MountedSliceDescriptor {
  if (sections.length === 0) {
    return {
      startSection: 0,
      endSection: 0,
      prefix: "",
      trailingSeparator: "",
      suffix: "",
      windowBody: canonicalBody,
      startOffset: 0,
      contentEndOffset: canonicalBody.length,
      endOffset: canonicalBody.length,
    }
  }
  const clamped = clampSectionWindowRange(range, sections.length)
  const first = sections[clamped.start]
  const last = sections[clamped.end]
  const startOffset = first.startOffset
  const contentEndOffset = last.contentEndOffset
  const endOffset = last.endOffset
  return {
    startSection: clamped.start,
    endSection: clamped.end,
    prefix: canonicalBody.slice(0, startOffset),
    trailingSeparator: canonicalBody.slice(contentEndOffset, endOffset),
    suffix: canonicalBody.slice(endOffset),
    windowBody: canonicalBody.slice(startOffset, contentEndOffset),
    startOffset,
    contentEndOffset,
    endOffset,
  }
}

function computeFastBodyPatch(
  prevBody: string,
  nextBody: string,
  sliceStartOffset: number,
  prevWindowBody: string,
  nextWindowBody: string,
  prefix: string,
  trailingSeparator: string,
  suffix: string
): TextRangePatch | null {
  if (
    prevBody.length ===
      prefix.length + prevWindowBody.length + trailingSeparator.length + suffix.length &&
    nextBody.length ===
      prefix.length + nextWindowBody.length + trailingSeparator.length + suffix.length &&
    nextWindowBody.length > 0 &&
    prevBody.startsWith(prefix) &&
    nextBody.startsWith(prefix) &&
    prevBody.endsWith(suffix) &&
    nextBody.endsWith(suffix)
  ) {
    const winPatch = computeSurrogateSafeDiff(prevWindowBody, nextWindowBody)
    if (!winPatch) return null
    return {
      index: sliceStartOffset + winPatch.index,
      remove: winPatch.remove,
      insert: winPatch.insert,
    }
  }
  return computeSurrogateSafeDiff(prevBody, nextBody)
}

function detectBlockType(selection: RangeSelection): BlockType {
  const anchorNode = selection.anchor.getNode()
  const element =
    anchorNode.getKey() === "root"
      ? anchorNode
      : anchorNode.getTopLevelElementOrThrow()
  if ($isHeadingNode(element)) {
    const tag = element.getTag()
    if (tag === "h1" || tag === "h2" || tag === "h3") return tag
  }
  const type = element.getType()
  if (type === "quote") return "quote"
  if (type === "code") return "code"
  if (type === "list") {
    return (element as ListNode).getListType() === "number" ? "number" : "bullet"
  }
  return "paragraph"
}

function applyBlockTypeToEditor(editor: LexicalEditor, next: string) {
  const value = next as BlockType
  if (value === "bullet" || value === "number") {
    const current = editor.getEditorState().read(() => {
      const selection = $getSelection()
      return $isRangeSelection(selection) ? detectBlockType(selection) : null
    })
    if (value === "bullet") {
      editor.dispatchCommand(
        current === "bullet" ? REMOVE_LIST_COMMAND : INSERT_UNORDERED_LIST_COMMAND,
        undefined
      )
    } else {
      editor.dispatchCommand(
        current === "number" ? REMOVE_LIST_COMMAND : INSERT_ORDERED_LIST_COMMAND,
        undefined
      )
    }
    return
  }
  editor.update(() => {
    const selection = $getSelection()
    if (!$isRangeSelection(selection)) return
    if (value === "paragraph") {
      $setBlocksType(selection, () => $createParagraphNode())
    } else if (value === "h1" || value === "h2" || value === "h3") {
      $setBlocksType(selection, () => $createHeadingNode(value))
    } else if (value === "quote") {
      $setBlocksType(selection, () => $createQuoteNode())
    } else if (value === "code") {
      $setBlocksType(selection, () => $createCodeNode())
    }
  })
}

function insertObsidianNodeInto(
  editor: LexicalEditor,
  kind: "wikilink" | "embed" | "comment"
) {
  editor.update(() => {
    const selection = $getSelection()
    if (!$isRangeSelection(selection)) return
    const text = selection.getTextContent().trim()
    if (kind === "wikilink") {
      selection.insertNodes([
        $createObsidianWikilinkNode(text || "notes/welcome.md"),
      ])
    } else if (kind === "embed") {
      selection.insertNodes([$createObsidianEmbedNode(text || "p01.jpg")])
    } else {
      selection.insertNodes([$createObsidianCommentNode(text || "TN: note")])
    }
  })
}

function EditorToolbar({
  enableObsidian,
  extraActions,
}: {
  enableObsidian: boolean
  extraActions?: EditorToolbarAction[]
}) {
  const [editor] = useLexicalComposerContext()
  const [blockType, setBlockType] = React.useState<BlockType>("paragraph")
  const [formats, setFormats] = React.useState({
    bold: false,
    italic: false,
    strikethrough: false,
    code: false,
  })

  React.useEffect(() => {
    return editor.registerUpdateListener(({ editorState }) => {
      editorState.read(() => {
        const selection = $getSelection()
        if (!$isRangeSelection(selection)) return
        setFormats({
          bold: selection.hasFormat("bold"),
          italic: selection.hasFormat("italic"),
          strikethrough: selection.hasFormat("strikethrough"),
          code: selection.hasFormat("code"),
        })
        setBlockType(detectBlockType(selection))
      })
    })
  }, [editor])

  const blockLabel =
    BLOCK_TYPE_ITEMS.find((item) => item.value === blockType)?.label ?? blockType

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-secondary)] px-3 py-1">
      <Toolbar
        aria-label="Rich text formatting"
        className="flex flex-wrap items-center gap-1"
      >
        <ToolbarButton
          aria-label={formatLabelInName(blockLabel, "Block format")}
          onClick={() => applyBlockTypeToEditor(editor, "paragraph")}
        >
          {blockLabel}
        </ToolbarButton>

        <ToolbarSeparator />

        <Toggle
          aria-label="Bold"
          pressed={formats.bold}
          onPressedChange={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "bold")}
        >
          <BoldIcon className="size-4" aria-hidden="true" />
        </Toggle>
        <Toggle
          aria-label="Italic"
          pressed={formats.italic}
          onPressedChange={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "italic")}
        >
          <ItalicIcon className="size-4" aria-hidden="true" />
        </Toggle>
        <Toggle
          aria-label="Strikethrough"
          pressed={formats.strikethrough}
          onPressedChange={() =>
            editor.dispatchCommand(FORMAT_TEXT_COMMAND, "strikethrough")
          }
        >
          <StrikethroughIcon className="size-4" aria-hidden="true" />
        </Toggle>
        <Toggle
          aria-label="Inline code"
          pressed={formats.code}
          onPressedChange={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "code")}
        >
          <CodeIcon className="size-4" aria-hidden="true" />
        </Toggle>

        {enableObsidian ? (
          <>
            <ToolbarSeparator />
            <ToolbarButton
              aria-label={formatLabelInName("[[Link]]", "Insert Wikilink")}
              onClick={() => insertObsidianNodeInto(editor, "wikilink")}
            >
              <Link2Icon className="size-4" aria-hidden="true" />
              <span className="ml-1 text-xs">[[Link]]</span>
            </ToolbarButton>
            <ToolbarButton
              aria-label={formatLabelInName("![[Embed]]", "Insert Image Embed")}
              onClick={() => insertObsidianNodeInto(editor, "embed")}
            >
              <ImagePlusIcon className="size-4" aria-hidden="true" />
              <span className="ml-1 text-xs">![[Embed]]</span>
            </ToolbarButton>
            <ToolbarButton
              aria-label={formatLabelInName("%% Note %%", "Insert Obsidian Comment")}
              onClick={() => insertObsidianNodeInto(editor, "comment")}
            >
              <MessageSquareTextIcon className="size-4" aria-hidden="true" />
              <span className="ml-1 text-xs">%% Note %%</span>
            </ToolbarButton>
          </>
        ) : null}

        {extraActions && extraActions.length > 0 ? (
          <>
            <ToolbarSeparator />
            {extraActions.map((action) => (
              <ToolbarButton
                key={action.id}
                onClick={() => action.onRun(editor)}
              >
                {action.label}
              </ToolbarButton>
            ))}
          </>
        ) : null}
      </Toolbar>
    </div>
  )
}

function ShellBridge({
  handleRef,
  onFormatStateChange,
}: {
  handleRef: React.MutableRefObject<RichEditorHandle | null>
  onFormatStateChange?: (state: RichFormatState) => void
}) {
  const [editor] = useLexicalComposerContext()
  const onChangeRef = React.useRef(onFormatStateChange)
  onChangeRef.current = onFormatStateChange

  React.useEffect(() => {
    handleRef.current = {
      applyFormat: (format) => editor.dispatchCommand(FORMAT_TEXT_COMMAND, format),
      setBlockType: (type) => applyBlockTypeToEditor(editor, type),
      insert: (kind) => insertObsidianNodeInto(editor, kind),
      undo: () => editor.dispatchCommand(UNDO_COMMAND, undefined),
      redo: () => editor.dispatchCommand(REDO_COMMAND, undefined),
      insertText: (text) =>
        editor.update(() => {
          const selection = $getSelection()
          if ($isRangeSelection(selection)) selection.insertText(text)
        }),
      focus: () => {
        editor.getRootElement()?.focus()
      },
    }
    return () => {
      handleRef.current = null
    }
  }, [editor, handleRef])

  React.useEffect(() => {
    let last = ""
    return editor.registerUpdateListener(({ editorState }) => {
      editorState.read(() => {
        const selection = $getSelection()
        const next: RichFormatState = $isRangeSelection(selection)
          ? {
              bold: selection.hasFormat("bold"),
              italic: selection.hasFormat("italic"),
              strikethrough: selection.hasFormat("strikethrough"),
              code: selection.hasFormat("code"),
              blockType: detectBlockType(selection),
            }
          : EMPTY_RICH_FORMAT
        const signature = `${next.bold}|${next.italic}|${next.strikethrough}|${next.code}|${next.blockType}`
        if (signature === last) return
        last = signature
        onChangeRef.current?.(next)
      })
    })
  }, [editor])

  return null
}

interface VirtualSyncController {
  canonicalBodyRef: React.MutableRefObject<string>
  lastPropBodyRef: React.MutableRefObject<string>
  lastEmittedBodyRef: React.MutableRefObject<string>
  sectionsRef: React.MutableRefObject<DocumentSection[]>
  layoutRef: React.MutableRefObject<SectionLayout>
  isVirtualizedRef: React.MutableRefObject<boolean>
  mountedWindowRef: React.MutableRefObject<SectionWindowRange>
  mountedSliceRef: React.MutableRefObject<MountedSliceDescriptor | null>
  blockCacheRef: React.MutableRefObject<Map<NodeKey, CachedBlockEntry>>
  dirtyKeysRef: React.MutableRefObject<Set<NodeKey>>
  hasPendingLocalEditsRef: React.MutableRefObject<boolean>
  hasFocusRef: React.MutableRefObject<boolean>
  isComposingRef: React.MutableRefObject<boolean>
  pinnedSectionRef: React.MutableRefObject<number | null>
  undoStackRef: React.MutableRefObject<VirtualHistoryEntry[]>
  redoStackRef: React.MutableRefObject<VirtualHistoryEntry[]>
  viewportRef: React.MutableRefObject<HTMLDivElement | null>
  measuredHeightsRef: React.MutableRefObject<Map<string, number>>
  activeEditorRef: React.MutableRefObject<LexicalEditor | null>
  partitionBody: (
    nextBody: string,
    preferParsedDoc?: ComicScriptDocument | null
  ) => DocumentSection[]
  patchSections: (
    nextBody: string,
    diff: BodyDiffRange,
    preferParsedDoc?: ComicScriptDocument | null
  ) => DocumentSection[]
  commitSections: (nextSections: DocumentSection[]) => void
  flushPendingSync: () => void
  cancelPendingSync: () => void
  scheduleScrollWindow: () => void
  forceWindowRange: (range: SectionWindowRange) => void
  scheduleMeasure: () => void
  applyCanonicalHistoryChange: (
    nextBody: string,
    bodyPatch: TextRangePatch
  ) => DocumentSection[]
}

function hydrateWindowInEditor(
  editor: LexicalEditor,
  controller: VirtualSyncController,
  targetRange: SectionWindowRange,
  transformers: ReturnType<typeof getObsidianTransformers>,
  options: {
    forceFull?: boolean
    isWindowShift?: boolean
    sameCanonicalBody?: boolean
  }
) {
  const canonicalBody = controller.canonicalBodyRef.current
  const sections = controller.sectionsRef.current
  const nextSlice = buildMountedSlice(canonicalBody, sections, targetRange)
  const prevSlice = controller.mountedSliceRef.current

  if (
    !options.forceFull &&
    prevSlice &&
    prevSlice.windowBody === nextSlice.windowBody &&
    prevSlice.startSection === nextSlice.startSection &&
    prevSlice.endSection === nextSlice.endSection
  ) {
    controller.mountedSliceRef.current = nextSlice
    return
  }

  controller.dirtyKeysRef.current.clear()

  const canOverlapSplice =
    Boolean(options.isWindowShift) &&
    Boolean(options.sameCanonicalBody) &&
    !options.forceFull &&
    prevSlice !== null &&
    sections.length > 0 &&
    prevSlice.startSection >= 0 &&
    prevSlice.endSection < sections.length &&
    prevSlice.windowBody ===
      canonicalBody.slice(
        sections[prevSlice.startSection].startOffset,
        sections[prevSlice.endSection].contentEndOffset
      ) &&
    Math.max(prevSlice.startSection, nextSlice.startSection) <=
      Math.min(prevSlice.endSection, nextSlice.endSection)

  if (canOverlapSplice && prevSlice) {
    const overlapStart = Math.max(prevSlice.startSection, nextSlice.startSection)
    const overlapEnd = Math.min(prevSlice.endSection, nextSlice.endSection)
    const clampedOverlap = clampSectionWindowRange(
      { start: overlapStart, end: overlapEnd },
      sections.length
    )
    const overlapBody = canonicalBody.slice(
      sections[clampedOverlap.start].startOffset,
      sections[clampedOverlap.end].contentEndOffset
    )
    editor.update(
      () => {
        if (prevSlice.windowBody !== overlapBody) {
          reconcileExternalMarkdown(
            prevSlice.windowBody,
            overlapBody,
            transformers,
            controller.blockCacheRef.current
          )
        }
        if (overlapBody !== nextSlice.windowBody) {
          reconcileExternalMarkdown(
            overlapBody,
            nextSlice.windowBody,
            transformers,
            controller.blockCacheRef.current
          )
        }
      },
      { tag: "external-markdown-sync" }
    )
  } else {
    editor.update(
      () => {
        reconcileExternalMarkdown(
          prevSlice?.windowBody ?? "",
          nextSlice.windowBody,
          transformers,
          controller.blockCacheRef.current,
          { forceFull: options.forceFull }
        )
      },
      { tag: "external-markdown-sync" }
    )
  }

  controller.mountedSliceRef.current = nextSlice
  if (controller.isVirtualizedRef.current && options.isWindowShift) {
    editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined)
  }
  controller.scheduleMeasure()
}

function MarkdownSyncPlugin({
  normalizedBody,
  parsedDoc,
  transformers,
  mountedWindow,
  controller,
}: {
  normalizedBody: string
  parsedDoc?: ComicScriptDocument
  transformers: ReturnType<typeof getObsidianTransformers>
  mountedWindow: SectionWindowRange
  controller: VirtualSyncController
}) {
  const [editor] = useLexicalComposerContext()
  const initializedRef = React.useRef(false)
  const prevTransformersRef = React.useRef(transformers)

  React.useLayoutEffect(() => {
    controller.activeEditorRef.current = editor
    return () => {
      if (controller.activeEditorRef.current === editor) {
        controller.activeEditorRef.current = null
      }
    }
  }, [editor, controller])

  // External markdown & transformer sync
  React.useEffect(() => {
    const normalizedIncoming = normalizedBody
    const transformersChanged = prevTransformersRef.current !== transformers
    prevTransformersRef.current = transformers

    if (!initializedRef.current) {
      initializedRef.current = true
      controller.cancelPendingSync()
      controller.canonicalBodyRef.current = normalizedIncoming
      controller.lastPropBodyRef.current = normalizedIncoming
      controller.lastEmittedBodyRef.current = normalizedIncoming
      const initialSections = controller.partitionBody(
        normalizedIncoming,
        parsedDoc
      )
      controller.commitSections(initialSections)
      const initialRange = shouldVirtualizeSections(initialSections)
        ? clampSectionWindowRange(
            controller.mountedWindowRef.current,
            initialSections.length
          )
        : { start: 0, end: Math.max(0, initialSections.length - 1) }
      controller.mountedSliceRef.current = null
      hydrateWindowInEditor(editor, controller, initialRange, transformers, {
        forceFull: true,
        isWindowShift: false,
      })
      return
    }

    if (
      !transformersChanged &&
      (normalizedIncoming === controller.lastEmittedBodyRef.current ||
        normalizedIncoming === controller.lastPropBodyRef.current)
    ) {
      controller.lastPropBodyRef.current = normalizedIncoming
      return
    }

    const prevCanonical = controller.canonicalBodyRef.current
    const nextCanonical = normalizedIncoming
    const diff = computeBodyDiffRange(prevCanonical, nextCanonical)
    controller.lastPropBodyRef.current = nextCanonical
    controller.undoStackRef.current = transformHistoryStackForExternalDiff(
      controller.undoStackRef.current,
      diff
    )
    controller.redoStackRef.current = transformHistoryStackForExternalDiff(
      controller.redoStackRef.current,
      diff
    )

    const nextSections = controller.patchSections(nextCanonical, diff, parsedDoc)
    const wasVirtualized = controller.isVirtualizedRef.current
    const willBeVirtualized = shouldVirtualizeSections(nextSections)
    const slice = controller.mountedSliceRef.current

    // Selective off-screen routing: when an external/collaborative edit falls
    // strictly outside the currently mounted window, update the canonical buffer
    // and section metadata WITHOUT touching Lexical DOM or disrupting selection!
    if (!transformersChanged && wasVirtualized && willBeVirtualized && slice) {
      // Case 1: strictly AFTER mounted window
      if (diff.changeStart >= slice.endOffset) {
        controller.canonicalBodyRef.current = nextCanonical
        controller.lastEmittedBodyRef.current = nextCanonical
        slice.suffix = nextCanonical.slice(slice.endOffset)
        controller.commitSections(nextSections)
        return
      }
      // Case 2: strictly BEFORE mounted window
      if (diff.oldChangeEnd <= slice.startOffset) {
        const nextStartOffset = slice.startOffset + diff.delta
        const nextContentEndOffset = slice.contentEndOffset + diff.delta
        const nextEndOffset = slice.endOffset + diff.delta
        const newStartSec = findSectionIndexAtOffset(
          nextSections,
          nextStartOffset
        )
        const newEndSec = findSectionIndexAtOffset(
          nextSections,
          Math.max(nextStartOffset, nextContentEndOffset - 1)
        )
        if (
          nextSections[newStartSec]?.startOffset === nextStartOffset &&
          nextSections[newEndSec]?.contentEndOffset === nextContentEndOffset
        ) {
          const prevTopSpacer =
            controller.layoutRef.current.offsets[slice.startSection] ?? 0
          controller.canonicalBodyRef.current = nextCanonical
          controller.lastEmittedBodyRef.current = nextCanonical
          slice.prefix = nextCanonical.slice(0, nextStartOffset)
          slice.startOffset = nextStartOffset
          slice.contentEndOffset = nextContentEndOffset
          slice.endOffset = nextEndOffset
          slice.startSection = newStartSec
          slice.endSection = newEndSec
          controller.commitSections(nextSections)
          const nextTopSpacer =
            controller.layoutRef.current.offsets[newStartSec] ?? 0
          const scrollEl = controller.viewportRef.current
          if (
            scrollEl &&
            scrollEl.scrollTop > 0 &&
            Math.abs(nextTopSpacer - prevTopSpacer) >= 1
          ) {
            scrollEl.scrollTop = Math.max(
              0,
              scrollEl.scrollTop + (nextTopSpacer - prevTopSpacer)
            )
          }
          if (
            newStartSec !== controller.mountedWindowRef.current.start ||
            newEndSec !== controller.mountedWindowRef.current.end
          ) {
            if (controller.pinnedSectionRef.current !== null) {
              controller.pinnedSectionRef.current +=
                newStartSec - controller.mountedWindowRef.current.start
            }
            controller.forceWindowRange({ start: newStartSec, end: newEndSec })
          }
          return
        }
      }
    }

    // Case 3: external change overlaps the mounted window (or non-virtualized / transformersChanged)
    const hadPendingLocal = controller.hasPendingLocalEditsRef.current
    controller.cancelPendingSync()
    controller.dirtyKeysRef.current.clear()
    controller.canonicalBodyRef.current = nextCanonical
    controller.lastEmittedBodyRef.current = nextCanonical
    controller.commitSections(nextSections)

    const nextRange = willBeVirtualized
      ? clampSectionWindowRange(
          controller.mountedWindowRef.current,
          nextSections.length
        )
      : { start: 0, end: Math.max(0, nextSections.length - 1) }

    if (
      nextRange.start !== controller.mountedWindowRef.current.start ||
      nextRange.end !== controller.mountedWindowRef.current.end
    ) {
      controller.forceWindowRange(nextRange)
    }

    hydrateWindowInEditor(editor, controller, nextRange, transformers, {
      forceFull: transformersChanged || hadPendingLocal,
      isWindowShift: false,
    })
  }, [normalizedBody, parsedDoc, transformers, editor, controller])

  // Viewport scroll window shift sync
  React.useEffect(() => {
    if (!initializedRef.current) return
    const currentSlice = controller.mountedSliceRef.current
    const sections = controller.sectionsRef.current
    const targetRange = shouldVirtualizeSections(sections)
      ? clampSectionWindowRange(mountedWindow, sections.length)
      : { start: 0, end: Math.max(0, sections.length - 1) }

    if (
      currentSlice &&
      currentSlice.startSection === targetRange.start &&
      currentSlice.endSection === targetRange.end
    ) {
      return
    }

    // Flush any pending local edits BEFORE unmounting outgoing sections.
    controller.flushPendingSync()

    const refreshedSections = controller.sectionsRef.current
    const clampedRange = shouldVirtualizeSections(refreshedSections)
      ? clampSectionWindowRange(targetRange, refreshedSections.length)
      : { start: 0, end: Math.max(0, refreshedSections.length - 1) }

    hydrateWindowInEditor(editor, controller, clampedRange, transformers, {
      forceFull: false,
      isWindowShift: true,
      sameCanonicalBody: true,
    })
  }, [mountedWindow.start, mountedWindow.end, editor, transformers, controller])

  return null
}

function IncrementalChangePlugin({
  dirtyKeysRef,
  onLocalChange,
  onExternalSyncChange,
  transformers,
}: {
  dirtyKeysRef: React.MutableRefObject<Set<NodeKey>>
  onLocalChange: (editorState: EditorState) => void
  onExternalSyncChange: () => void
  transformers: ReturnType<typeof getObsidianTransformers>
}) {
  const [editor] = useLexicalComposerContext()

  React.useEffect(() => {
    return editor.registerUpdateListener(
      ({ editorState, prevEditorState, dirtyElements, dirtyLeaves, tags }) => {
        if (tags.has("external-markdown-sync")) {
          onExternalSyncChange()
          return
        }
        // Match `OnChangePlugin ignoreSelectionChange`: ignore selection-only updates.
        if (dirtyElements.size === 0 && dirtyLeaves.size === 0) {
          return
        }
        if (tags.has(HISTORIC_TAG)) {
          // Lexical history can mark unrelated formatted blocks dirty and omit
          // the edited block. Keep exact source for equivalent exports.
          const previous = prevEditorState.read(() =>
            new Map($getRoot().getChildren().map((child) =>
              [child.getKey(), exportSingleTopLevelChild(child, transformers)] as const
            ))
          )
          editorState.read(() => {
            for (const child of $getRoot().getChildren()) {
              const key = child.getKey()
              if (previous.get(key) !== exportSingleTopLevelChild(child, transformers)) {
                dirtyKeysRef.current.add(key)
              }
            }
          })
          onLocalChange(editorState)
          return
        }
        const dirtyTopKeys = editorState.read(() =>
          findDirtyTopLevelKeys(dirtyElements, dirtyLeaves)
        )
        if (tags.has(HISTORY_MERGE_TAG)) {
          const previousKeys = prevEditorState.read(() =>
            $getRoot().getChildrenKeys()
          )
          const currentKeys = editorState.read(() => $getRoot().getChildrenKeys())
          if (
            previousKeys.length === currentKeys.length &&
            previousKeys.every((key, index) => key === currentKeys[index])
          ) {
            // StrictMode re-registers list transforms and marks existing text
            // dirty even when the exported Markdown has not changed.
            const exportDirtyBlocks = () =>
              Array.from(dirtyTopKeys, (key) => {
                const child = $getNodeByKey(key)
                return child && exportSingleTopLevelChild(child, transformers)
              })
            const previousBlocks = prevEditorState.read(exportDirtyBlocks)
            const currentBlocks = editorState.read(exportDirtyBlocks)
            if (
              previousBlocks.every((block, index) => block === currentBlocks[index])
            ) {
              return
            }
          }
        }
        for (const key of dirtyTopKeys) {
          dirtyKeysRef.current.add(key)
        }
        onLocalChange(editorState)
      }
    )
  }, [editor, dirtyKeysRef, onLocalChange, onExternalSyncChange, transformers])

  return null
}

function CaretPinAndMeasurePlugin({
  controller,
}: {
  controller: VirtualSyncController
}) {
  const [editor] = useLexicalComposerContext()

  const resolveCurrentCaretSection = React.useCallback((): number | null => {
    if (!controller.isVirtualizedRef.current) return null
    const slice = controller.mountedSliceRef.current
    const sections = controller.sectionsRef.current
    if (!slice || sections.length === 0) return null
    const mountedSections = sections.slice(
      slice.startSection,
      slice.endSection + 1
    )
    if (mountedSections.length === 0) return null

    let resolved: number | null = null
    editor.getEditorState().read(() => {
      const selection = $getSelection()
      if (!$isRangeSelection(selection)) return
      const root = $getRoot()
      const children = root.getChildren()
      if (children.length === 0) return
      const anchorNode = selection.anchor.getNode()
      const anchorTop =
        anchorNode.getKey() === "root"
          ? children[Math.min(selection.anchor.offset, children.length - 1)]
          : anchorNode.getTopLevelElement()
      if (!anchorTop) return
      const childIdx = children.indexOf(anchorTop)
      if (childIdx === -1) return
      resolved = resolveMountedSectionForChildIndex(
        mountedSections,
        children,
        childIdx
      )
    })
    return resolved ?? mountedSections[0].index
  }, [editor, controller])

  React.useEffect(() => {
    let attachedRoot: HTMLElement | null = null
    let resizeObserver: ResizeObserver | null = null

    const handleFocusIn = () => {
      controller.hasFocusRef.current = true
      if (controller.isVirtualizedRef.current) {
        const sec = resolveCurrentCaretSection()
        if (sec !== null) {
          controller.pinnedSectionRef.current = sec
        }
      }
    }

    const handleFocusOut = (event: FocusEvent) => {
      const nextTarget = event.relatedTarget as Node | null
      if (attachedRoot && nextTarget && attachedRoot.contains(nextTarget)) {
        return
      }
      controller.hasFocusRef.current = false
      controller.isComposingRef.current = false
      controller.pinnedSectionRef.current = null
      controller.flushPendingSync()
      controller.scheduleScrollWindow()
    }

    const handleCompositionStart = () => {
      controller.isComposingRef.current = true
      controller.hasFocusRef.current = true
      if (controller.isVirtualizedRef.current) {
        const sec = resolveCurrentCaretSection()
        if (sec !== null) {
          controller.pinnedSectionRef.current = sec
        } else if (controller.pinnedSectionRef.current === null) {
          controller.pinnedSectionRef.current =
            controller.mountedWindowRef.current.start
        }
      }
    }

    const handleCompositionEnd = () => {
      controller.isComposingRef.current = false
      controller.scheduleScrollWindow()
    }

    const handleMediaLoad = () => {
      controller.scheduleMeasure()
    }

    const detach = () => {
      if (attachedRoot) {
        attachedRoot.removeEventListener("focus", handleFocusIn)
        attachedRoot.removeEventListener("focusin", handleFocusIn)
        attachedRoot.removeEventListener("blur", handleFocusOut)
        attachedRoot.removeEventListener("focusout", handleFocusOut)
        attachedRoot.removeEventListener(
          "compositionstart",
          handleCompositionStart
        )
        attachedRoot.removeEventListener("compositionend", handleCompositionEnd)
        attachedRoot.removeEventListener("load", handleMediaLoad, true)
        attachedRoot = null
      }
      if (resizeObserver) {
        resizeObserver.disconnect()
        resizeObserver = null
      }
    }

    const attach = (rootEl: HTMLElement | null) => {
      if (attachedRoot === rootEl) return
      detach()
      if (!rootEl) return
      attachedRoot = rootEl
      rootEl.addEventListener("focus", handleFocusIn)
      rootEl.addEventListener("focusin", handleFocusIn)
      rootEl.addEventListener("blur", handleFocusOut)
      rootEl.addEventListener("focusout", handleFocusOut)
      rootEl.addEventListener("compositionstart", handleCompositionStart)
      rootEl.addEventListener("compositionend", handleCompositionEnd)
      rootEl.addEventListener("load", handleMediaLoad, true)
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(() => {
          controller.scheduleMeasure()
        })
        resizeObserver.observe(rootEl)
      }
      controller.scheduleMeasure()
    }

    attach(editor.getRootElement())
    const unregisterRoot = editor.registerRootListener((rootEl) => {
      attach(rootEl)
    })

    const unregisterUpdate = editor.registerUpdateListener(({ tags }) => {
      if (tags.has("external-markdown-sync")) return
      if (!controller.hasFocusRef.current || !controller.isVirtualizedRef.current) {
        return
      }
      if (controller.isComposingRef.current) return
      const nextPinned = resolveCurrentCaretSection()
      if (nextPinned !== null && nextPinned !== controller.pinnedSectionRef.current) {
        controller.pinnedSectionRef.current = nextPinned
        controller.scheduleScrollWindow()
      }
    })

    return () => {
      unregisterRoot()
      unregisterUpdate()
      detach()
    }
  }, [editor, controller, resolveCurrentCaretSection])

  return null
}

function VirtualHistoryPlugin({
  transformers,
  controller,
}: {
  transformers: ReturnType<typeof getObsidianTransformers>
  controller: VirtualSyncController
}) {
  const [editor] = useLexicalComposerContext()

  React.useEffect(() => {
    const applyHistoryStep = (direction: "undo" | "redo"): boolean => {
      if (!controller.isVirtualizedRef.current) {
        return false
      }
      if (controller.hasPendingLocalEditsRef.current) {
        controller.flushPendingSync()
      }
      const sourceStack =
        direction === "undo"
          ? controller.undoStackRef.current
          : controller.redoStackRef.current
      const destStack =
        direction === "undo"
          ? controller.redoStackRef.current
          : controller.undoStackRef.current

      while (sourceStack.length > 0) {
        const entry = sourceStack.pop()!
        const patchToApply =
          direction === "undo" ? entry.inversePatch : entry.forwardPatch
        const expectedRemoved =
          direction === "undo"
            ? entry.forwardPatch.insert
            : entry.inversePatch.insert
        const nextCanonical = applyTextRangePatchSafe(
          controller.canonicalBodyRef.current,
          patchToApply,
          expectedRemoved
        )
        if (nextCanonical === null) {
          continue
        }

        destStack.push(entry)
        if (destStack.length > MAX_VIRTUAL_HISTORY_ENTRIES) {
          destStack.shift()
        }

        const nextSections = controller.applyCanonicalHistoryChange(
          nextCanonical,
          patchToApply
        )
        const targetSectionIdx = findSectionIndexAtOffset(
          nextSections,
          entry.bodyOffset
        )
        const currentWindow = controller.mountedWindowRef.current
        const isTargetMounted =
          targetSectionIdx >= currentWindow.start &&
          targetSectionIdx <= currentWindow.end

        if (isTargetMounted) {
          const clamped = clampSectionWindowRange(
            currentWindow,
            nextSections.length
          )
          hydrateWindowInEditor(editor, controller, clamped, transformers, {
            forceFull: false,
            isWindowShift: false,
          })
        } else {
          const nextLayout = computeSectionLayout(
            nextSections,
            controller.measuredHeightsRef.current
          )
          controller.layoutRef.current = nextLayout
          const targetScrollTop = nextLayout.offsets[targetSectionIdx] ?? 0
          const scrollEl = controller.viewportRef.current
          if (scrollEl) {
            scrollEl.scrollTop = targetScrollTop
          }
          const vpHeight =
            scrollEl && scrollEl.clientHeight > 0
              ? scrollEl.clientHeight
              : DEFAULT_VIEWPORT_HEIGHT
          const targetRange = computeVisibleSectionRange(
            nextLayout,
            targetScrollTop,
            vpHeight,
            DEFAULT_OVERSCAN_SECTIONS,
            targetSectionIdx
          )
          if (controller.hasFocusRef.current) {
            controller.pinnedSectionRef.current = targetSectionIdx
          }
          controller.forceWindowRange(targetRange)
          hydrateWindowInEditor(editor, controller, targetRange, transformers, {
            forceFull: false,
            isWindowShift: true,
          })
        }
        return true
      }

      return true
    }

    const unregisterUndo = editor.registerCommand(
      UNDO_COMMAND,
      () => applyHistoryStep("undo"),
      COMMAND_PRIORITY_HIGH
    )
    const unregisterRedo = editor.registerCommand(
      REDO_COMMAND,
      () => applyHistoryStep("redo"),
      COMMAND_PRIORITY_HIGH
    )

    return () => {
      unregisterUndo()
      unregisterRedo()
    }
  }, [editor, transformers, controller])

  return null
}

function QuoteLangPlugin({ srcLang }: { srcLang?: string }) {
  const [editor] = useLexicalComposerContext()

  React.useEffect(() => {
    const applyToElement = (el: HTMLElement | null) => {
      if (!el) return
      if (srcLang) el.setAttribute("lang", srcLang)
      else el.removeAttribute("lang")
    }

    const syncAllQuotes = (root: HTMLElement | null) => {
      if (!root) return
      root.querySelectorAll<HTMLElement>("blockquote").forEach(applyToElement)
    }

    syncAllQuotes(editor.getRootElement())

    const unregisterRoot = editor.registerRootListener((rootElement) => {
      syncAllQuotes(rootElement)
    })
    const unregisterMutation = editor.registerMutationListener(
      QuoteNode,
      (mutatedNodes) => {
        for (const [nodeKey, mutation] of mutatedNodes) {
          if (mutation === "destroyed") continue
          applyToElement(editor.getElementByKey(nodeKey))
        }
      }
    )

    return () => {
      unregisterRoot()
      unregisterMutation()
    }
  }, [editor, srcLang])

  return null
}

function selectTargetNodeInEditor(
  editor: LexicalEditor,
  controller: VirtualSyncController,
  focusRequest: EditorFocusRequest,
  targetSectionIdx: number | null
) {
  const slice = controller.mountedSliceRef.current
  const sections = controller.sectionsRef.current
  let targetElementKey: NodeKey | null = null

  editor.update(
    () => {
      const root = $getRoot()
      const children = root.getChildren()
      if (children.length === 0) return

      let matchedIdx = -1

      // 1. Match by blockId (`### <blockId>`)
      if (focusRequest.blockId) {
        const escaped = focusRequest.blockId.replace(
          /[.*+?^${}()|[\]\\]/g,
          "\\$&"
        )
        const blockRe = new RegExp(`^${escaped}(?:\\s|$)`)
        for (let i = 0; i < children.length; i++) {
          const text = children[i].getTextContent().trim()
          if (blockRe.test(text)) {
            matchedIdx = i
            break
          }
        }
      }

      // 2. Match by 1-based document line inside the mounted window
      if (
        matchedIdx === -1 &&
        typeof focusRequest.line === "number" &&
        Number.isFinite(focusRequest.line) &&
        slice &&
        sections.length > 0
      ) {
        const startSection = sections[slice.startSection]
        if (startSection) {
          const targetLineOffset = Math.max(
            0,
            focusRequest.line - startSection.startLine
          )
          const split = splitTopLevelMarkdownBlocks(slice.windowBody)
          if (!split.hasUnclosedFence && split.blocks.length === children.length) {
            let searchPos = 0
            let currentLine = 0
            for (let i = 0; i < split.blocks.length; i++) {
              const block = split.blocks[i]
              const found = slice.windowBody.indexOf(block, searchPos)
              if (found === -1) break
              for (let c = searchPos; c < found; c++) {
                if (slice.windowBody.charCodeAt(c) === 10) currentLine++
              }
              let blockNewlines = 0
              for (let c = 0; c < block.length; c++) {
                if (block.charCodeAt(c) === 10) blockNewlines++
              }
              const blockEndLine = currentLine + blockNewlines
              if (targetLineOffset <= blockEndLine) {
                matchedIdx = i
                break
              }
              currentLine = blockEndLine
              searchPos = found + block.length
            }
          }
        }
      }

      // 3. Fallback to target section heading / start
      if (
        matchedIdx === -1 &&
        targetSectionIdx !== null &&
        slice &&
        sections[targetSectionIdx]
      ) {
        const targetSec = sections[targetSectionIdx]
        if (targetSec.kind === "page" && targetSec.heading) {
          const headingText = targetSec.heading.trim()
          for (let i = 0; i < children.length; i++) {
            if (
              $isHeadingNode(children[i]) &&
              children[i].getTextContent().trim() === headingText
            ) {
              matchedIdx = i
              break
            }
          }
        } else if (targetSectionIdx === slice.startSection) {
          matchedIdx = 0
        }
      }

      if (matchedIdx !== -1 && matchedIdx < children.length) {
        const node = children[matchedIdx]
        targetElementKey = node.getKey()
        if ($isElementNode(node)) {
          node.selectStart()
        }
      }
    },
    { discrete: true, tag: SKIP_SCROLL_INTO_VIEW_TAG }
  )

  if (targetElementKey) {
    const domEl = editor.getElementByKey(targetElementKey)
    if (domEl && typeof domEl.scrollIntoView === "function") {
      domEl.scrollIntoView({ block: "nearest" })
    }
  }
}

function FocusRequestPlugin({
  focusRequest,
  transformers,
  controller,
}: {
  focusRequest?: EditorFocusRequest | null
  transformers: ReturnType<typeof getObsidianTransformers>
  controller: VirtualSyncController
}) {
  const [editor] = useLexicalComposerContext()
  const lastHandledSeqRef = React.useRef<number>(0)

  React.useEffect(() => {
    if (
      !focusRequest ||
      focusRequest.consumed ||
      focusRequest.seq === lastHandledSeqRef.current
    ) {
      return
    }
    const run = () => {
      const root = editor.getRootElement()
      if (!root) return

      const sections = controller.sectionsRef.current
      const targetSec = resolveFocusTargetSection(
        sections,
        controller.canonicalBodyRef.current,
        focusRequest
      )

      if (controller.isVirtualizedRef.current && targetSec !== null) {
        const currentWindow = controller.mountedWindowRef.current
        const isOutside =
          targetSec < currentWindow.start || targetSec > currentWindow.end
        if (isOutside) {
          controller.flushPendingSync()
          const freshSections = controller.sectionsRef.current
          const clampedTarget = Math.max(
            0,
            Math.min(targetSec, freshSections.length - 1)
          )
          const layout = computeSectionLayout(
            freshSections,
            controller.measuredHeightsRef.current
          )
          controller.layoutRef.current = layout
          const targetScrollTop = layout.offsets[clampedTarget] ?? 0
          const scrollEl = controller.viewportRef.current
          if (scrollEl) {
            scrollEl.scrollTop = targetScrollTop
          }
          const vpHeight =
            scrollEl && scrollEl.clientHeight > 0
              ? scrollEl.clientHeight
              : DEFAULT_VIEWPORT_HEIGHT
          const targetRange = computeVisibleSectionRange(
            layout,
            targetScrollTop,
            vpHeight,
            DEFAULT_OVERSCAN_SECTIONS,
            clampedTarget
          )
          controller.pinnedSectionRef.current = clampedTarget
          controller.forceWindowRange(targetRange)
          hydrateWindowInEditor(editor, controller, targetRange, transformers, {
            forceFull: false,
            isWindowShift: true,
            sameCanonicalBody: true,
          })
        } else {
          controller.pinnedSectionRef.current = targetSec
        }
      }

      lastHandledSeqRef.current = focusRequest.seq
      focusRequest.consumed = true
      root.focus()

      if (
        focusRequest.blockId ||
        focusRequest.line != null ||
        focusRequest.pageIndex != null
      ) {
        selectTargetNodeInEditor(editor, controller, focusRequest, targetSec)
      }
    }

    const rafId =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(run)
        : null
    if (rafId === null) run()
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId)
      }
    }
  }, [editor, focusRequest, transformers, controller])

  return null
}

export function LexicalObsidianEditor({
  docKey,
  markdown,
  parsedDoc,
  srcLang,
  tlLang,
  focusRequest,
  onChange,
  onOpenWikilink,
  resolveAssetUrl,
  enableObsidian = true,
  extraActions,
  embeddedInShell = false,
  shellHandleRef,
  onFormatStateChange,
}: {
  docKey: string
  markdown: string
  parsedDoc?: ComicScriptDocument
  srcLang?: string
  tlLang?: string
  focusRequest?: EditorFocusRequest | null
  onChange: (nextMarkdown: string, meta?: MarkdownChangeMeta) => void
  onOpenWikilink: (target: string) => void
  resolveAssetUrl: (ref: string) => string
  enableObsidian?: boolean
  extraActions?: EditorToolbarAction[]
  embeddedInShell?: boolean
  shellHandleRef?: React.MutableRefObject<RichEditorHandle | null>
  onFormatStateChange?: (state: RichFormatState) => void
}) {
  // Self-echo cache: `handleChange` only rewrites the body, so the frontmatter
  // metadata it emitted is still valid. Cache the emitted string alongside its
  // parse and reuse it when the parent replays that exact markdown. Anything
  // else (collab, restore, doc switch) misses and re-parses YAML.
  const selfEchoRef = React.useRef<{
    docKey: string
    markdown: string
    fm: ParsedFrontmatter
  } | null>(null)
  const fm = React.useMemo(() => {
    const cached = selfEchoRef.current
    if (cached && cached.docKey === docKey && cached.markdown === markdown) {
      return cached.fm
    }
    return parseFrontmatter(markdown)
  }, [markdown, docKey])
  React.useEffect(() => {
    const cached = selfEchoRef.current
    if (cached && (cached.markdown !== markdown || cached.docKey !== docKey)) {
      selfEchoRef.current = null
    }
  }, [markdown, docKey])

  const resolvedSrcLang = React.useMemo(
    () =>
      normalizeBcp47Lang(
        srcLang ??
          (typeof fm.frontmatter.src === "string"
            ? fm.frontmatter.src
            : undefined)
      ),
    [srcLang, fm.frontmatter]
  )
  const resolvedTlLang = React.useMemo(
    () =>
      normalizeBcp47Lang(
        tlLang ??
          (typeof fm.frontmatter.tgt === "string"
            ? fm.frontmatter.tgt
            : undefined)
      ),
    [tlLang, fm.frontmatter]
  )
  const contentLang = resolvedTlLang ?? resolvedSrcLang

  const frontmatterPrefix = React.useMemo(() => {
    if (!fm.hasFrontmatter || fm.error) return ""
    return `---\n${fm.rawFrontmatter}\n---\n\n`
  }, [fm])

  const bodyMarkdown =
    fm.hasFrontmatter && !fm.error
      ? fm.body.replace(/^\n+/, "")
      : normalizeNewlines(markdown)
  const normalizedPropBody = normalizeSyncBody(bodyMarkdown)
  const leadingStrippedNewlines =
    fm.hasFrontmatter && !fm.error
      ? fm.body.length - bodyMarkdown.length
      : 0
  const bodyStartLine =
    fm.hasFrontmatter && !fm.error
      ? fm.bodyStartLine + leadingStrippedNewlines
      : 1
  const bodyCharOffset =
    !markdown.includes("\r")
      ? fm.hasFrontmatter && !fm.error
        ? markdown.length - fm.body.length + leadingStrippedNewlines
        : markdown.charCodeAt(0) === 0xfeff
          ? 1
          : 0
      : 0

  const transformers = React.useMemo(
    () => getObsidianTransformers(enableObsidian),
    [enableObsidian]
  )
  const obsidianContextValue = React.useMemo(
    () => ({ onOpenWikilink, resolveAssetUrl }),
    [onOpenWikilink, resolveAssetUrl]
  )

  const bodyStartLineRef = React.useRef(bodyStartLine)
  bodyStartLineRef.current = bodyStartLine
  const bodyCharOffsetRef = React.useRef(bodyCharOffset)
  bodyCharOffsetRef.current = bodyCharOffset

  const partitionBody = React.useCallback(
    (
      nextBody: string,
      preferParsedDoc?: ComicScriptDocument | null
    ): DocumentSection[] =>
      partitionDocumentSections(nextBody, {
        bodyStartLine: bodyStartLineRef.current,
        bodyCharOffset: bodyCharOffsetRef.current,
        parsedDoc: preferParsedDoc,
      }),
    []
  )

  const patchSections = React.useCallback(
    (
      nextBody: string,
      diff: BodyDiffRange,
      preferParsedDoc?: ComicScriptDocument | null
    ): DocumentSection[] =>
      patchDocumentSectionsIncremental(sectionsRef.current, nextBody, diff, {
        bodyStartLine: bodyStartLineRef.current,
        bodyCharOffset: bodyCharOffsetRef.current,
        parsedDoc: preferParsedDoc,
      }),
    []
  )

  const [sectionsState, setSectionsState] = React.useState<DocumentSection[]>(
    () =>
      partitionDocumentSections(normalizedPropBody, {
        bodyStartLine,
        bodyCharOffset,
        parsedDoc,
      })
  )
  const sectionsRef = React.useRef<DocumentSection[]>(sectionsState)

  const prevDocKeyRef = React.useRef<string>(docKey)
  const canonicalBodyRef = React.useRef<string>(normalizedPropBody)
  const lastPropBodyRef = React.useRef<string>(normalizedPropBody)
  const lastEmittedBodyRef = React.useRef<string>(normalizedPropBody)
  const lastCommittedMarkdownRef = React.useRef<string>(markdown)
  const lastCommittedBodyRef = React.useRef<string>(normalizedPropBody)
  const blockCacheRef = React.useRef<Map<NodeKey, CachedBlockEntry>>(new Map())
  const dirtyKeysRef = React.useRef<Set<NodeKey>>(new Set())
  const hasPendingLocalEditsRef = React.useRef<boolean>(false)
  const mountedSliceRef = React.useRef<MountedSliceDescriptor | null>(null)
  const hasFocusRef = React.useRef<boolean>(false)
  const isComposingRef = React.useRef<boolean>(false)
  const pinnedSectionRef = React.useRef<number | null>(null)
  const undoStackRef = React.useRef<VirtualHistoryEntry[]>([])
  const redoStackRef = React.useRef<VirtualHistoryEntry[]>([])
  const measuredHeightsRef = React.useRef<Map<string, number>>(new Map())
  const [measureVersion, setMeasureVersion] = React.useState(0)
  const viewportRef = React.useRef<HTMLDivElement | null>(null)
  const viewportHeightRef = React.useRef<number>(DEFAULT_VIEWPORT_HEIGHT)
  const activeEditorRef = React.useRef<LexicalEditor | null>(null)
  const localHandleRef = React.useRef<RichEditorHandle | null>(null)
  const bridgeRef = shellHandleRef ?? localHandleRef
  const forcedWindowRef = React.useRef<SectionWindowRange | null>(null)

  const debounceTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  )
  const pendingStateRef = React.useRef<EditorState | null>(null)

  // Reset synchronously on docKey switch before new LexicalComposer mounts.
  let effectiveSections = sectionsState
  if (prevDocKeyRef.current !== docKey) {
    prevDocKeyRef.current = docKey
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    pendingStateRef.current = null
    hasPendingLocalEditsRef.current = false
    blockCacheRef.current.clear()
    dirtyKeysRef.current.clear()
    measuredHeightsRef.current.clear()
    undoStackRef.current = []
    redoStackRef.current = []
    mountedSliceRef.current = null
    hasFocusRef.current = false
    isComposingRef.current = false
    pinnedSectionRef.current = null
    forcedWindowRef.current = null
    canonicalBodyRef.current = normalizedPropBody
    lastPropBodyRef.current = normalizedPropBody
    lastEmittedBodyRef.current = normalizedPropBody
    lastCommittedMarkdownRef.current = markdown
    lastCommittedBodyRef.current = normalizedPropBody
    effectiveSections = partitionDocumentSections(normalizedPropBody, {
      bodyStartLine,
      bodyCharOffset,
      parsedDoc,
    })
    sectionsRef.current = effectiveSections
  }

  const isVirtualized = shouldVirtualizeSections(effectiveSections)
  const isVirtualizedRef = React.useRef<boolean>(isVirtualized)
  isVirtualizedRef.current = isVirtualized

  const layout = React.useMemo(() => {
    void measureVersion
    return computeSectionLayout(effectiveSections, measuredHeightsRef.current)
  }, [effectiveSections, measureVersion])
  const layoutRef = React.useRef<SectionLayout>(layout)
  layoutRef.current = layout

  const scrollControllerRef = React.useRef<ReturnType<
    typeof createScrollContainerController
  > | null>(null)
  if (!scrollControllerRef.current) {
    scrollControllerRef.current = createScrollContainerController()
  }
  const scrollController = scrollControllerRef.current

  const measureSchedulerRef = React.useRef<FrameScheduler | null>(null)
  if (!measureSchedulerRef.current) {
    measureSchedulerRef.current = createFrameScheduler()
  }

  const mountedWindowRef = React.useRef<SectionWindowRange>({
    start: 0,
    end: Math.max(0, effectiveSections.length - 1),
  })

  const computeDesiredWindow = React.useCallback((): SectionWindowRange => {
    const sections = sectionsRef.current
    if (!shouldVirtualizeSections(sections)) {
      return { start: 0, end: Math.max(0, sections.length - 1) }
    }
    if (forcedWindowRef.current !== null) {
      const forced = clampSectionWindowRange(
        forcedWindowRef.current,
        sections.length
      )
      forcedWindowRef.current = null
      return forced
    }
    if (isComposingRef.current) {
      return clampSectionWindowRange(mountedWindowRef.current, sections.length)
    }
    const scrollEl = viewportRef.current
    const scrollTop = scrollEl ? scrollEl.scrollTop : 0
    const vpHeight =
      scrollEl && scrollEl.clientHeight > 0
        ? scrollEl.clientHeight
        : viewportHeightRef.current
    if (scrollEl && scrollEl.clientHeight > 0) {
      viewportHeightRef.current = scrollEl.clientHeight
    }
    const pinned = hasFocusRef.current ? pinnedSectionRef.current : null
    return computeVisibleSectionRange(
      layoutRef.current,
      scrollTop,
      vpHeight,
      DEFAULT_OVERSCAN_SECTIONS,
      pinned
    )
  }, [])

  const {
    window: mountedWindow,
    schedule: scheduleScrollWindow,
    flush: flushScrollWindow,
  } = useVirtualizedScrollWindow<SectionWindowRange>({
    initialWindow: computeDesiredWindow,
    computeWindow: computeDesiredWindow,
    isEqual: isSameSectionWindowRange,
    resetKey: docKey,
    scheduler: scrollController.scheduler,
  })
  mountedWindowRef.current = mountedWindow

  const forceWindowRange = React.useCallback(
    (range: SectionWindowRange) => {
      forcedWindowRef.current = range
      mountedWindowRef.current = range
      flushScrollWindow()
    },
    [flushScrollWindow]
  )

  const commitSections = React.useCallback((nextSections: DocumentSection[]) => {
    const wasVirtualized = isVirtualizedRef.current
    const willBeVirtualized = shouldVirtualizeSections(nextSections)
    sectionsRef.current = nextSections
    isVirtualizedRef.current = willBeVirtualized
    layoutRef.current = computeSectionLayout(
      nextSections,
      measuredHeightsRef.current
    )
    if (wasVirtualized || willBeVirtualized) {
      setSectionsState(nextSections)
    }
  }, [])

  React.useLayoutEffect(() => {
    lastCommittedMarkdownRef.current = markdown
    lastCommittedBodyRef.current = normalizedPropBody
  }, [markdown, normalizedPropBody, docKey])

  React.useLayoutEffect(() => {
    setSectionsState(sectionsRef.current)
    if (viewportRef.current) {
      viewportRef.current.scrollTop = 0
    }
    flushScrollWindow()
  }, [docKey, flushScrollWindow])

  React.useEffect(() => {
    return scrollController.subscribe({
      onScroll: () => {
        if (isVirtualizedRef.current) {
          scheduleScrollWindow()
        }
      },
      onResize: () => {
        const scrollEl = viewportRef.current
        if (scrollEl && scrollEl.clientHeight > 0) {
          viewportHeightRef.current = scrollEl.clientHeight
        }
        if (isVirtualizedRef.current) {
          flushScrollWindow()
        }
      },
    })
  }, [scrollController, scheduleScrollWindow, flushScrollWindow])

  React.useEffect(() => {
    return () => {
      scrollController.setScrollElement(null)
      scrollController.cancel()
      measureSchedulerRef.current?.cancel()
    }
  }, [scrollController])

  const measureAndAnchor = React.useCallback(() => {
    if (!isVirtualizedRef.current) return
    const editor = activeEditorRef.current
    const rootEl = editor?.getRootElement() ?? null
    const slice = mountedSliceRef.current
    const sections = sectionsRef.current
    if (!rootEl || !slice || sections.length === 0) return

    const clamped = clampSectionWindowRange(
      { start: slice.startSection, end: slice.endSection },
      sections.length
    )
    const mountedSections = sections.slice(clamped.start, clamped.end + 1)
    const measured = measureMountedSectionHeights(
      rootEl,
      mountedSections,
      measuredHeightsRef.current
    )
    if (measured.length === 0) return

    const scrollEl = viewportRef.current
    const currentScrollTop = scrollEl ? scrollEl.scrollTop : 0
    const anchorSectionIdx = findFirstVisibleSectionIndex(
      layoutRef.current,
      currentScrollTop
    )

    let changed = false
    let anchorDelta = 0
    for (const item of measured) {
      const prev =
        measuredHeightsRef.current.get(item.id) ??
        sections[item.index]?.estimatedHeight ??
        item.height
      if (Math.abs(item.height - prev) >= 1) {
        measuredHeightsRef.current.set(item.id, item.height)
        changed = true
        if (currentScrollTop > 0 && item.index < anchorSectionIdx) {
          anchorDelta += item.height - prev
        }
      }
    }

    if (changed) {
      layoutRef.current = computeSectionLayout(
        sections,
        measuredHeightsRef.current
      )
      if (scrollEl && Math.abs(anchorDelta) >= 1) {
        scrollEl.scrollTop = Math.max(0, currentScrollTop + anchorDelta)
      }
      setMeasureVersion((v) => v + 1)
    }
  }, [])

  const scheduleMeasure = React.useCallback(() => {
    measureSchedulerRef.current?.schedule(measureAndAnchor)
  }, [measureAndAnchor])

  const initialConfig = React.useMemo(
    () => ({
      namespace: `havoc-${docKey}`,
      nodes: [
        HeadingNode,
        QuoteNode,
        ListNode,
        ListItemNode,
        CodeNode,
        CodeHighlightNode,
        LinkNode,
        AutoLinkNode,
        ObsidianWikilinkNode,
        ObsidianEmbedNode,
        ObsidianCommentNode,
      ],
      theme: {
        text: {
          bold: "font-semibold",
          italic: "italic",
          strikethrough: "line-through",
          code: "font-mono text-sm bg-[var(--ui-muted)] px-1 rounded",
        },
      },
      onError(error: Error) {
        console.error(error)
      },
    }),
    [docKey]
  )

  const syncContextRef = React.useRef({
    transformers,
    onChange,
    frontmatterPrefix,
    fm,
    docKey,
  })
  syncContextRef.current = {
    transformers,
    onChange,
    frontmatterPrefix,
    fm,
    docKey,
  }

  const cancelPendingSync = React.useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    pendingStateRef.current = null
    hasPendingLocalEditsRef.current = false
  }, [])

  const emitCanonicalUpdate = React.useCallback(
    (
      nextCanonicalBody: string,
      bodyPatch: TextRangePatch | null
    ): DocumentSection[] => {
      const ctx = syncContextRef.current
      const prevCanonical = canonicalBodyRef.current
      canonicalBodyRef.current = nextCanonicalBody
      lastEmittedBodyRef.current = nextCanonicalBody

      const diff = bodyPatch
        ? bodyPatchToDiffRange(bodyPatch)
        : computeBodyDiffRange(prevCanonical, nextCanonicalBody)
      const nextSections = patchSections(nextCanonicalBody, diff)
      commitSections(nextSections)

      const tail = nextCanonicalBody.endsWith("\n") ? "" : "\n"
      const nextMarkdown = `${ctx.frontmatterPrefix}${nextCanonicalBody}${tail}`
      // Preserve frontmatter metadata while refreshing `body` to match parseFrontmatter slicing.
      const emittedBody =
        ctx.fm.hasFrontmatter && !ctx.fm.error
          ? `\n${nextCanonicalBody}${tail}`
          : `${nextCanonicalBody}${tail}`
      selfEchoRef.current = {
        docKey: ctx.docKey,
        markdown: nextMarkdown,
        fm: { ...ctx.fm, body: emittedBody },
      }

      const prevCommitted = lastCommittedMarkdownRef.current
      let fullPatch = resolveFastFullMarkdownPatch({
        prevCommittedMarkdown: prevCommitted,
        nextMarkdown,
        prevCanonicalBody: prevCanonical,
        lastCommittedBody: lastCommittedBodyRef.current,
        frontmatterPrefix: ctx.frontmatterPrefix,
        bodyPatch,
      })
      if (!fullPatch) {
        fullPatch = computeSurrogateSafeDiff(prevCommitted, nextMarkdown)
      }

      lastCommittedMarkdownRef.current = nextMarkdown
      lastCommittedBodyRef.current = nextCanonicalBody
      ctx.onChange(nextMarkdown, fullPatch ? { patch: fullPatch } : undefined)
      return nextSections
    },
    [patchSections, commitSections]
  )

  const applyCanonicalHistoryChange = React.useCallback(
    (
      nextCanonicalBody: string,
      bodyPatch: TextRangePatch
    ): DocumentSection[] => {
      return emitCanonicalUpdate(nextCanonicalBody, bodyPatch)
    },
    [emitCanonicalUpdate]
  )

  const flushPendingSync = React.useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    const pendingState = pendingStateRef.current
    if (!pendingState) return
    pendingStateRef.current = null
    hasPendingLocalEditsRef.current = false
    const dirtyKeys = new Set(dirtyKeysRef.current)
    dirtyKeysRef.current.clear()
    const ctx = syncContextRef.current

    pendingState.read(() => {
      const nextWindowRaw = serializeBlocksIncremental(
        ctx.transformers,
        blockCacheRef.current,
        dirtyKeys
      )
      const normalizedNextWindow = normalizeSyncBody(nextWindowRaw)
      const slice = mountedSliceRef.current

      if (isVirtualizedRef.current && slice) {
        if (normalizedNextWindow === slice.windowBody) return
        const prevCanonical = canonicalBodyRef.current
        const prevWindowBody = slice.windowBody
        const nextCanonical = reassembleBodyWithWindow(
          slice.prefix,
          normalizedNextWindow,
          slice.trailingSeparator,
          slice.suffix
        )
        if (nextCanonical === lastEmittedBodyRef.current) return

        const bodyPatch = computeFastBodyPatch(
          prevCanonical,
          nextCanonical,
          slice.startOffset,
          prevWindowBody,
          normalizedNextWindow,
          slice.prefix,
          slice.trailingSeparator,
          slice.suffix
        )

        if (bodyPatch) {
          const inversePatch = invertTextRangePatch(prevCanonical, bodyPatch)
          const sectionIndex = findSectionIndexAtOffset(
            sectionsRef.current,
            bodyPatch.index
          )
          undoStackRef.current.push({
            forwardPatch: bodyPatch,
            inversePatch,
            sectionIndex,
            bodyOffset: bodyPatch.index,
            timestamp: Date.now(),
          })
          if (undoStackRef.current.length > MAX_VIRTUAL_HISTORY_ENTRIES) {
            undoStackRef.current.shift()
          }
          redoStackRef.current = []
        }

        const nextSections = emitCanonicalUpdate(nextCanonical, bodyPatch)
        const nextStartOffset = slice.startOffset
        const nextContentEndOffset =
          nextStartOffset + normalizedNextWindow.length
        const nextEndOffset =
          normalizedNextWindow.length > 0
            ? nextContentEndOffset + slice.trailingSeparator.length
            : nextStartOffset
        const nextStartSec = findSectionIndexAtOffset(
          nextSections,
          nextStartOffset
        )
        const nextEndSec = findSectionIndexAtOffset(
          nextSections,
          Math.max(nextStartOffset, nextContentEndOffset - 1)
        )
        slice.windowBody = normalizedNextWindow
        slice.contentEndOffset = nextContentEndOffset
        slice.endOffset = nextEndOffset
        slice.startSection = nextStartSec
        slice.endSection = nextEndSec
        if (
          nextStartSec !== mountedWindowRef.current.start ||
          nextEndSec !== mountedWindowRef.current.end
        ) {
          forceWindowRange({ start: nextStartSec, end: nextEndSec })
        }
        return
      }

      // Non-virtualized lightweight path (short documents <= 3 sections)
      if (normalizedNextWindow === lastEmittedBodyRef.current) return
      const prevCanonical = canonicalBodyRef.current
      const bodyPatch = computeSurrogateSafeDiff(
        prevCanonical,
        normalizedNextWindow
      )
      emitCanonicalUpdate(normalizedNextWindow, bodyPatch)
      if (slice) {
        slice.windowBody = normalizedNextWindow
        slice.contentEndOffset = normalizedNextWindow.length
        slice.endOffset = normalizedNextWindow.length
      }
    })
  }, [emitCanonicalUpdate, forceWindowRange])

  React.useEffect(() => {
    return () => {
      flushPendingSync()
    }
  }, [flushPendingSync])

  const handleLocalChange = React.useCallback(
    (editorState: EditorState) => {
      pendingStateRef.current = editorState
      hasPendingLocalEditsRef.current = true
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current)
      }
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null
        flushPendingSync()
      }, 120)
    },
    [flushPendingSync]
  )

  const syncController = React.useMemo<VirtualSyncController>(
    () => ({
      canonicalBodyRef,
      lastPropBodyRef,
      lastEmittedBodyRef,
      sectionsRef,
      layoutRef,
      isVirtualizedRef,
      mountedWindowRef,
      mountedSliceRef,
      blockCacheRef,
      dirtyKeysRef,
      hasPendingLocalEditsRef,
      hasFocusRef,
      isComposingRef,
      pinnedSectionRef,
      undoStackRef,
      redoStackRef,
      viewportRef,
      measuredHeightsRef,
      activeEditorRef,
      partitionBody,
      patchSections,
      commitSections,
      flushPendingSync,
      cancelPendingSync,
      scheduleScrollWindow,
      forceWindowRange,
      scheduleMeasure,
      applyCanonicalHistoryChange,
    }),
    [
      partitionBody,
      patchSections,
      commitSections,
      flushPendingSync,
      cancelPendingSync,
      scheduleScrollWindow,
      forceWindowRange,
      scheduleMeasure,
      applyCanonicalHistoryChange,
    ]
  )

  const setViewportNode = React.useCallback(
    (el: HTMLDivElement | null) => {
      viewportRef.current = el
      scrollController.setScrollElement(el)
      if (el && el.clientHeight > 0) {
        viewportHeightRef.current = el.clientHeight
      }
    },
    [scrollController]
  )

  const clampedWindow = isVirtualized
    ? clampSectionWindowRange(mountedWindow, effectiveSections.length)
    : { start: 0, end: Math.max(0, effectiveSections.length - 1) }

  const topSpacerHeight =
    isVirtualized && clampedWindow.start > 0
      ? layout.offsets[clampedWindow.start] ?? 0
      : 0
  const mountedBottomOffset =
    isVirtualized && effectiveSections.length > 0
      ? (layout.offsets[clampedWindow.end] ?? 0) +
        (layout.heights[clampedWindow.end] ?? 0)
      : layout.totalHeight
  const bottomSpacerHeight = isVirtualized
    ? Math.max(0, layout.totalHeight - mountedBottomOffset)
    : 0

  return (
    <ObsidianEditorProvider value={obsidianContextValue}>
      <div className="flex h-full min-h-0 flex-col">
        {fm.hasFrontmatter && !fm.error ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--ui-border)] bg-[var(--ui-secondary)] px-4 py-1 text-xs">
            <span className="font-mono font-semibold text-[var(--ui-foreground)]">
              YAML Frontmatter
            </span>
            {Object.entries(fm.frontmatter).map(([k, v]) => (
              <span
                key={k}
                className="rounded border border-[var(--ui-border)] bg-[var(--ui-card)] px-1.5 py-0.5 font-mono"
              >
                {k}: {Array.isArray(v) ? v.join(", ") : String(v)}
              </span>
            ))}
          </div>
        ) : null}

        <LexicalComposer key={docKey} initialConfig={initialConfig}>
          {embeddedInShell ? null : (
            <EditorToolbar
              enableObsidian={enableObsidian}
              extraActions={extraActions}
            />
          )}
          <ShellBridge
            handleRef={bridgeRef}
            onFormatStateChange={onFormatStateChange}
          />
          <div
            ref={setViewportNode}
            tabIndex={0}
            role="region"
            aria-label="Rich text viewport"
            data-virtualized={isVirtualized ? "true" : "false"}
            data-mounted-sections={`${clampedWindow.start}-${clampedWindow.end}`}
            data-total-sections={effectiveSections.length}
            className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-8"
          >
            <div className="mx-auto max-w-3xl">
              {isVirtualized && topSpacerHeight > 0 ? (
                <div
                  aria-hidden="true"
                  data-lexical-spacer="top"
                  style={{ height: `${Math.round(topSpacerHeight)}px` }}
                />
              ) : null}
              <div className="relative">
                <RichTextPlugin
                  contentEditable={
                    <ContentEditable
                      aria-label="Rich text editor"
                      lang={contentLang}
                      onBlur={flushPendingSync}
                      className="havoc-lexical-root min-h-[24rem]"
                    />
                  }
                  placeholder={
                    <div className="pointer-events-none absolute top-0 left-0 text-sm text-[var(--ui-muted-foreground)]">
                      Start writing Obsidian Markdown…
                    </div>
                  }
                  ErrorBoundary={LexicalErrorBoundary}
                />
                <ListPlugin />
                <LinkPlugin />
                <MarkdownShortcutPlugin transformers={transformers} />
                <IncrementalChangePlugin
                  transformers={transformers}
                  dirtyKeysRef={dirtyKeysRef}
                  onLocalChange={handleLocalChange}
                  onExternalSyncChange={cancelPendingSync}
                />
                <HistoryPlugin />
                <VirtualHistoryPlugin
                  transformers={transformers}
                  controller={syncController}
                />
                <QuoteLangPlugin srcLang={resolvedSrcLang} />
                <MarkdownSyncPlugin
                  normalizedBody={normalizedPropBody}
                  parsedDoc={parsedDoc}
                  transformers={transformers}
                  mountedWindow={clampedWindow}
                  controller={syncController}
                />
                <CaretPinAndMeasurePlugin controller={syncController} />
                <FocusRequestPlugin
                  focusRequest={focusRequest}
                  transformers={transformers}
                  controller={syncController}
                />
              </div>
              {isVirtualized && bottomSpacerHeight > 0 ? (
                <div
                  aria-hidden="true"
                  data-lexical-spacer="bottom"
                  style={{ height: `${Math.round(bottomSpacerHeight)}px` }}
                />
              ) : null}
            </div>
          </div>
        </LexicalComposer>
      </div>
    </ObsidianEditorProvider>
  )
}
