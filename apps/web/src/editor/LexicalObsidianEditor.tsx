import { CodeNode, CodeHighlightNode } from "@lexical/code"
import { AutoLinkNode, LinkNode } from "@lexical/link"
import {
  INSERT_ORDERED_LIST_COMMAND,
  INSERT_UNORDERED_LIST_COMMAND,
  ListItemNode,
  ListNode,
  REMOVE_LIST_COMMAND,
} from "@lexical/list"
import {
  $convertFromMarkdownString,
  $convertToMarkdownString,
} from "@lexical/markdown"
import { LexicalComposer } from "@lexical/react/LexicalComposer"
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext"
import { ContentEditable } from "@lexical/react/LexicalContentEditable"
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary"
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin"
import { LinkPlugin } from "@lexical/react/LexicalLinkPlugin"
import { ListPlugin } from "@lexical/react/LexicalListPlugin"
import { MarkdownShortcutPlugin } from "@lexical/react/LexicalMarkdownShortcutPlugin"
import { OnChangePlugin } from "@lexical/react/LexicalOnChangePlugin"
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin"
import {
  $createHeadingNode,
  $createQuoteNode,
  $isHeadingNode,
  HeadingNode,
  QuoteNode,
} from "@lexical/rich-text"
import { $setBlocksType } from "@lexical/selection"
import { normalizeNewlines, parseFrontmatter } from "@havoc/shared"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select"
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
  type EditorState,
  type LexicalEditor,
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

type BlockType =
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "quote"
  | "code"
  | "bullet"
  | "number"

const BLOCK_TYPE_ITEMS: Array<{ value: BlockType; label: string }> = [
  { value: "paragraph", label: "Paragraph" },
  { value: "h1", label: "Heading 1" },
  { value: "h2", label: "Heading 2" },
  { value: "h3", label: "Heading 3" },
  { value: "quote", label: "Quote" },
  { value: "code", label: "Code Block" },
  { value: "bullet", label: "Bulleted List" },
  { value: "number", label: "Numbered List" },
]

export interface EditorToolbarAction {
  id: string
  label: string
  onRun: (editor: LexicalEditor) => void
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
        const anchorNode = selection.anchor.getNode()
        const element =
          anchorNode.getKey() === "root"
            ? anchorNode
            : anchorNode.getTopLevelElementOrThrow()
        if ($isHeadingNode(element)) {
          const tag = element.getTag()
          if (tag === "h1" || tag === "h2" || tag === "h3") {
            setBlockType(tag)
            return
          }
        }
        const type = element.getType()
        if (type === "quote") setBlockType("quote")
        else if (type === "code") setBlockType("code")
        else if (type === "list") {
          const listNode = element as ListNode
          setBlockType(
            listNode.getListType() === "number" ? "number" : "bullet"
          )
        } else {
          setBlockType("paragraph")
        }
      })
    })
  }, [editor])

  const applyBlockType = (next: string | null) => {
    if (!next) return
    const value = next as BlockType
    if (value === "bullet") {
      if (blockType === "bullet") {
        editor.dispatchCommand(REMOVE_LIST_COMMAND, undefined)
      } else {
        editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined)
      }
      return
    }
    if (value === "number") {
      if (blockType === "number") {
        editor.dispatchCommand(REMOVE_LIST_COMMAND, undefined)
      } else {
        editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined)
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
      }
    })
  }

  const insertObsidianNode = (kind: "wikilink" | "embed" | "comment") => {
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
        selection.insertNodes([
          $createObsidianCommentNode(text || "TN: note"),
        ])
      }
    })
  }

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-[var(--ui-border)] bg-[var(--vsc-tab-strip-bg)] px-3 py-1">
      <Select
        items={BLOCK_TYPE_ITEMS}
        value={blockType}
        onValueChange={(v) => applyBlockType(v as string | null)}
      >
        <SelectTrigger aria-label="Block format" className="w-36">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {BLOCK_TYPE_ITEMS.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Toolbar aria-label="Rich text formatting" className="flex flex-wrap items-center gap-1">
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
              aria-label="Insert Wikilink"
              onClick={() => insertObsidianNode("wikilink")}
            >
              <Link2Icon className="size-4" aria-hidden="true" />
              <span className="ml-1 text-xs">[[Link]]</span>
            </ToolbarButton>
            <ToolbarButton
              aria-label="Insert Image Embed"
              onClick={() => insertObsidianNode("embed")}
            >
              <ImagePlusIcon className="size-4" aria-hidden="true" />
              <span className="ml-1 text-xs">![[Embed]]</span>
            </ToolbarButton>
            <ToolbarButton
              aria-label="Insert Obsidian Comment"
              onClick={() => insertObsidianNode("comment")}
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

function MarkdownSyncPlugin({
  bodyMarkdown,
  transformers,
  lastEmittedBodyRef,
}: {
  bodyMarkdown: string
  transformers: ReturnType<typeof getObsidianTransformers>
  lastEmittedBodyRef: React.MutableRefObject<string>
}) {
  const [editor] = useLexicalComposerContext()
  const initializedRef = React.useRef(false)

  React.useEffect(() => {
    if (initializedRef.current && bodyMarkdown === lastEmittedBodyRef.current) {
      return
    }
    initializedRef.current = true
    lastEmittedBodyRef.current = bodyMarkdown
    editor.update(
      () => {
        $convertFromMarkdownString(bodyMarkdown, transformers)
      },
      { tag: "external-markdown-sync" }
    )
  }, [bodyMarkdown, transformers, editor, lastEmittedBodyRef])

  return null
}

export function LexicalObsidianEditor({
  docKey,
  markdown,
  onChange,
  onOpenWikilink,
  resolveAssetUrl,
  enableObsidian = true,
  extraActions,
}: {
  docKey: string
  markdown: string
  onChange: (nextMarkdown: string) => void
  onOpenWikilink: (target: string) => void
  resolveAssetUrl: (ref: string) => string
  enableObsidian?: boolean
  extraActions?: EditorToolbarAction[]
}) {
  const fm = React.useMemo(() => parseFrontmatter(markdown), [markdown])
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
  const lastEmittedBodyRef = React.useRef<string>(bodyMarkdown)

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

  const handleChange = React.useCallback(
    (editorState: EditorState, _editor: LexicalEditor, tags: Set<string>) => {
      if (tags.has("external-markdown-sync")) return
      editorState.read(() => {
        const nextBody = $convertToMarkdownString(transformers)
        if (nextBody === lastEmittedBodyRef.current) return
        lastEmittedBodyRef.current = nextBody
        onChange(
          `${frontmatterPrefix}${nextBody}${nextBody.endsWith("\n") ? "" : "\n"}`
        )
      })
    },
    [transformers, onChange, frontmatterPrefix]
  )

  return (
    <ObsidianEditorProvider value={{ onOpenWikilink, resolveAssetUrl }}>
      <div className="flex h-full min-h-0 flex-col bg-[var(--vsc-editor-bg)]">
        {fm.hasFrontmatter && !fm.error ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--ui-border)] bg-[var(--vsc-sidebar-bg)] px-4 py-1 text-xs">
            <span className="font-mono font-semibold text-[var(--ui-foreground)]">
              YAML Frontmatter
            </span>
            {Object.entries(fm.frontmatter).map(([k, v]) => (
              <span
                key={k}
                className="rounded border border-[var(--ui-border)] bg-[var(--ui-background)] px-1.5 py-0.5 font-mono"
              >
                {k}: {Array.isArray(v) ? v.join(", ") : String(v)}
              </span>
            ))}
          </div>
        ) : null}

        <LexicalComposer key={docKey} initialConfig={initialConfig}>
          <EditorToolbar
            enableObsidian={enableObsidian}
            extraActions={extraActions}
          />
          <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
            <div className="relative mx-auto max-w-3xl">
              <RichTextPlugin
                contentEditable={
                  <ContentEditable
                    aria-label="Rich text editor"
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
              <OnChangePlugin onChange={handleChange} />
              <HistoryPlugin />
              <MarkdownSyncPlugin
                bodyMarkdown={bodyMarkdown}
                transformers={transformers}
                lastEmittedBodyRef={lastEmittedBodyRef}
              />
            </div>
          </div>
        </LexicalComposer>
      </div>
    </ObsidianEditorProvider>
  )
}
