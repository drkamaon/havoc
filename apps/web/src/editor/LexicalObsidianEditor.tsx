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
  type ParsedFrontmatter,
} from "@havoc/shared"
import { Toggle } from "@ui-sdk/react/toggle"
import {
  Toolbar,
  ToolbarButton,
  ToolbarSeparator,
} from "@ui-sdk/react/toolbar"
import {
  $createParagraphNode,
  $getSelection,
  $isRangeSelection,
  FORMAT_TEXT_COMMAND,
  REDO_COMMAND,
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
  findDirtyTopLevelKeys,
  normalizeSyncBody,
  reconcileExternalMarkdown,
  serializeBlocksIncremental,
  type CachedBlockEntry,
} from "./lexicalBlockSync"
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

function MarkdownSyncPlugin({
  bodyMarkdown,
  transformers,
  lastEmittedBodyRef,
  blockCacheRef,
  dirtyKeysRef,
  hasPendingLocalEditsRef,
  onExternalSync,
}: {
  bodyMarkdown: string
  transformers: ReturnType<typeof getObsidianTransformers>
  lastEmittedBodyRef: React.MutableRefObject<string>
  blockCacheRef: React.MutableRefObject<Map<NodeKey, CachedBlockEntry>>
  dirtyKeysRef: React.MutableRefObject<Set<NodeKey>>
  hasPendingLocalEditsRef: React.MutableRefObject<boolean>
  onExternalSync: () => void
}) {
  const [editor] = useLexicalComposerContext()
  const initializedRef = React.useRef(false)
  const prevTransformersRef = React.useRef(transformers)

  React.useEffect(() => {
    const normalizedIncoming = normalizeSyncBody(bodyMarkdown)
    const transformersChanged = prevTransformersRef.current !== transformers
    prevTransformersRef.current = transformers
    if (
      initializedRef.current &&
      !transformersChanged &&
      normalizedIncoming === lastEmittedBodyRef.current
    ) {
      return
    }
    const prevBody = lastEmittedBodyRef.current
    const forceFull =
      !initializedRef.current ||
      transformersChanged ||
      hasPendingLocalEditsRef.current
    initializedRef.current = true
    onExternalSync()
    dirtyKeysRef.current.clear()
    lastEmittedBodyRef.current = normalizedIncoming
    editor.update(
      () => {
        reconcileExternalMarkdown(
          prevBody,
          bodyMarkdown,
          transformers,
          blockCacheRef.current,
          { forceFull }
        )
      },
      { tag: "external-markdown-sync" }
    )
  }, [
    bodyMarkdown,
    transformers,
    editor,
    lastEmittedBodyRef,
    blockCacheRef,
    dirtyKeysRef,
    hasPendingLocalEditsRef,
    onExternalSync,
  ])

  return null
}

function IncrementalChangePlugin({
  dirtyKeysRef,
  onLocalChange,
  onExternalSyncChange,
}: {
  dirtyKeysRef: React.MutableRefObject<Set<NodeKey>>
  onLocalChange: (editorState: EditorState) => void
  onExternalSyncChange: () => void
}) {
  const [editor] = useLexicalComposerContext()

  React.useEffect(() => {
    return editor.registerUpdateListener(
      ({ editorState, dirtyElements, dirtyLeaves, tags }) => {
        if (tags.has("external-markdown-sync")) {
          onExternalSyncChange()
          return
        }
        // Match `OnChangePlugin ignoreSelectionChange`: ignore selection-only updates.
        if (dirtyElements.size === 0 && dirtyLeaves.size === 0) {
          return
        }
        editorState.read(() => {
          const dirtyTopKeys = findDirtyTopLevelKeys(dirtyElements, dirtyLeaves)
          for (const key of dirtyTopKeys) {
            dirtyKeysRef.current.add(key)
          }
        })
        onLocalChange(editorState)
      }
    )
  }, [editor, dirtyKeysRef, onLocalChange, onExternalSyncChange])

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

function FocusRequestPlugin({
  focusRequest,
}: {
  focusRequest?: EditorFocusRequest | null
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
      if (root) {
        lastHandledSeqRef.current = focusRequest.seq
        focusRequest.consumed = true
        root.focus()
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
  }, [editor, focusRequest])

  return null
}

export function LexicalObsidianEditor({
  docKey,
  markdown,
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
  const transformers = React.useMemo(
    () => getObsidianTransformers(enableObsidian),
    [enableObsidian]
  )
  const obsidianContextValue = React.useMemo(
    () => ({ onOpenWikilink, resolveAssetUrl }),
    [onOpenWikilink, resolveAssetUrl]
  )
  const lastEmittedBodyRef = React.useRef<string>(
    normalizeSyncBody(bodyMarkdown)
  )
  const lastCommittedMarkdownRef = React.useRef<string>(markdown)
  const blockCacheRef = React.useRef<Map<NodeKey, CachedBlockEntry>>(new Map())
  const dirtyKeysRef = React.useRef<Set<NodeKey>>(new Set())
  const hasPendingLocalEditsRef = React.useRef<boolean>(false)
  const localHandleRef = React.useRef<RichEditorHandle | null>(null)
  const bridgeRef = shellHandleRef ?? localHandleRef

  React.useLayoutEffect(() => {
    lastCommittedMarkdownRef.current = markdown
  }, [markdown, docKey])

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
  const debounceTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  )
  const pendingStateRef = React.useRef<EditorState | null>(null)

  const cancelPendingSync = React.useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    pendingStateRef.current = null
    hasPendingLocalEditsRef.current = false
  }, [])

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
      const nextBody = serializeBlocksIncremental(
        ctx.transformers,
        blockCacheRef.current,
        dirtyKeys
      )
      const normalizedNextBody = normalizeSyncBody(nextBody)
      if (normalizedNextBody === lastEmittedBodyRef.current) return
      lastEmittedBodyRef.current = normalizedNextBody
      const tail = nextBody.endsWith("\n") ? "" : "\n"
      const nextMarkdown = `${ctx.frontmatterPrefix}${nextBody}${tail}`
      // Preserve frontmatter metadata while refreshing `body` to match parseFrontmatter slicing.
      const emittedBody =
        ctx.fm.hasFrontmatter && !ctx.fm.error
          ? `\n${nextBody}${tail}`
          : `${nextBody}${tail}`
      selfEchoRef.current = {
        docKey: ctx.docKey,
        markdown: nextMarkdown,
        fm: { ...ctx.fm, body: emittedBody },
      }
      const patch = computeSurrogateSafeDiff(
        lastCommittedMarkdownRef.current,
        nextMarkdown
      )
      lastCommittedMarkdownRef.current = nextMarkdown
      ctx.onChange(nextMarkdown, patch ? { patch } : undefined)
    })
  }, [])

  React.useEffect(() => {
    cancelPendingSync()
    blockCacheRef.current.clear()
    dirtyKeysRef.current.clear()
  }, [docKey, cancelPendingSync])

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
            tabIndex={0}
            role="region"
            aria-label="Rich text viewport"
            className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-8"
          >
            <div className="relative mx-auto max-w-3xl">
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
                dirtyKeysRef={dirtyKeysRef}
                onLocalChange={handleLocalChange}
                onExternalSyncChange={cancelPendingSync}
              />
              <HistoryPlugin />
              <QuoteLangPlugin srcLang={resolvedSrcLang} />
              <FocusRequestPlugin focusRequest={focusRequest} />
              <MarkdownSyncPlugin
                bodyMarkdown={bodyMarkdown}
                transformers={transformers}
                lastEmittedBodyRef={lastEmittedBodyRef}
                blockCacheRef={blockCacheRef}
                dirtyKeysRef={dirtyKeysRef}
                hasPendingLocalEditsRef={hasPendingLocalEditsRef}
                onExternalSync={cancelPendingSync}
              />
            </div>
          </div>
        </LexicalComposer>
      </div>
    </ObsidianEditorProvider>
  )
}
