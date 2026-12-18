import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from "@ui-sdk/react/menu"
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select"
import {
  createToolbarController,
  Toolbar,
  ToolbarButton,
  ToolbarGroup,
  ToolbarSeparator,
} from "@ui-sdk/react/toolbar"
import { Toggle, ToggleGroup } from "@ui-sdk/react/toggle"
import {
  BoldIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClipboardPasteIcon,
  CodeIcon,
  CopyIcon,
  FilesIcon,
  FolderOpenIcon,
  ItalicIcon,
  MoreHorizontalIcon,
  Redo2Icon,
  SaveIcon,
  ShieldCheckIcon,
  StrikethroughIcon,
  Undo2Icon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react"
import type {
  BlockType,
  InlineFormat,
  RichFormatState,
} from "../editor/richTypes"
import { formatLabelInName, formatSelectTriggerName } from "../lib/a11y"
import type { ActiveBlockStore } from "../lib/activeBlockStore"
import type { BlockFormatByIdLookup } from "../lib/blockIndex"
import { useMediaQuery } from "../lib/mediaQuery"
import * as React from "react"
import type { EditorMode } from "./types"
import { WorkbenchMenuRadioItem } from "./WorkbenchMenuRadioItem"
import { WorkbenchSelectItem } from "./WorkbenchSelectItem"

type ActiveBlockFormatKey =
  | "none"
  | "bubble:0"
  | "bubble:1"
  | "free:0"
  | "free:1"

const NOOP_UNSUBSCRIBE = () => {}
const NOOP_SUBSCRIBE = () => NOOP_UNSUBSCRIBE

export const SplitBlockFormatControls = React.memo(
  function SplitBlockFormatControls({
    activeBlockStore,
    blockById,
    hasActiveBlock,
    activeBlockType,
    activeBlockSkip,
    prefixItems,
    onSetBlockType,
    onToggleBlockSkip,
    onApplyPrefix,
  }: {
    activeBlockStore?: ActiveBlockStore
    blockById?: BlockFormatByIdLookup
    hasActiveBlock?: boolean
    activeBlockType?: "bubble" | "free"
    activeBlockSkip?: boolean
    prefixItems: Array<{ value: string; label: string }>
    onSetBlockType: (type: "bubble" | "free") => void
    onToggleBlockSkip: (skip: boolean) => void
    onApplyPrefix: (prefix: string) => void
  }) {
    const subscribe = activeBlockStore
      ? activeBlockStore.subscribe
      : NOOP_SUBSCRIBE
    const getSnapshot = (): ActiveBlockFormatKey => {
      if (!activeBlockStore) {
        if (!hasActiveBlock) return "none"
        return `${activeBlockType ?? "bubble"}:${activeBlockSkip ? 1 : 0}`
      }
      const id = activeBlockStore.getSnapshot()
      if (!id) return "none"
      const entry = blockById?.get(id)
      if (!entry) return "none"
      const type = entry.block.type ?? "bubble"
      return `${type}:${entry.block.skip ? 1 : 0}`
    }
    const formatKey = React.useSyncExternalStore(
      subscribe,
      getSnapshot,
      getSnapshot
    )

    const resolvedHasActiveBlock = formatKey !== "none"
    const resolvedBlockType: "bubble" | "free" = formatKey.startsWith("free:")
      ? "free"
      : "bubble"
    const resolvedBlockSkip = formatKey.endsWith(":1")

    return (
      <>
        <ToggleGroup
          aria-label="Active Block Region Type"
          value={resolvedHasActiveBlock ? [resolvedBlockType] : []}
          deselectable={false}
          onValueChange={(value) => {
            const next = value[0]
            if (next === "bubble" || next === "free") onSetBlockType(next)
          }}
        >
          <Toggle value="bubble" disabled={!resolvedHasActiveBlock}>
            bubble
          </Toggle>
          <Toggle value="free" disabled={!resolvedHasActiveBlock}>
            free
          </Toggle>
        </ToggleGroup>

        <Toggle
          aria-label="Toggle #skip"
          pressed={resolvedBlockSkip}
          disabled={!resolvedHasActiveBlock}
          onPressedChange={onToggleBlockSkip}
        >
          #skip
        </Toggle>

        {prefixItems.length > 0 ? (
          <Select
            items={prefixItems}
            value={null}
            onValueChange={(value) => {
              if (typeof value === "string") onApplyPrefix(value)
            }}
          >
            <ToolbarButton
              render={<SelectTrigger />}
              aria-label="TypeR Prefix"
              disabled={!resolvedHasActiveBlock}
            >
              <SelectValue placeholder="TypeR prefix" />
              <ChevronDownIcon
                className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]"
                aria-hidden="true"
              />
            </ToolbarButton>
            <SelectContent>
              {prefixItems.map((item) => (
                <WorkbenchSelectItem key={item.value} value={item.value}>
                  {item.label}
                </WorkbenchSelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </>
    )
  }
)

const RICH_BLOCK_ITEMS: Array<{ value: BlockType; label: string }> = [
  { value: "paragraph", label: "Paragraph" },
  { value: "h1", label: "H1" },
  { value: "h2", label: "H2" },
  { value: "h3", label: "H3" },
  { value: "quote", label: "Quote" },
  { value: "code", label: "Code" },
]

const MODE_VALUE: Record<EditorMode, "split" | "rich" | "code"> = {
  split: "split",
  rich: "rich",
  markdown: "code",
}

const MODE_FROM_VALUE: Record<"split" | "rich" | "code", EditorMode> = {
  split: "split",
  rich: "rich",
  code: "markdown",
}

export interface EditorToolbarProps {
  mode: EditorMode
  onModeChange: (mode: EditorMode) => void
  hasDoc: boolean
  vaultOpen?: boolean
  proofOpen?: boolean
  wordWrap: boolean
  onToggleWordWrap: (wrap: boolean) => void
  onAction: (action: string) => void
  splitPages: Array<{ value: string; label: string }>
  splitPageIndex: number
  onSplitPageIndexChange: (index: number) => void
  splitZoom: number
  onSplitZoomChange: (zoom: number) => void
  activeBlockStore?: ActiveBlockStore
  blockById?: BlockFormatByIdLookup
  hasActiveBlock?: boolean
  activeBlockType?: "bubble" | "free"
  activeBlockSkip?: boolean
  prefixItems: Array<{ value: string; label: string }>
  onSetBlockType: (type: "bubble" | "free") => void
  onToggleBlockSkip: (skip: boolean) => void
  onApplyPrefix: (prefix: string) => void
  richFormat: RichFormatState
  onRichFormat: (format: InlineFormat) => void
  onRichBlockType: (type: string) => void
  onRichInsert: (kind: "wikilink" | "embed" | "comment") => void
}

export const EditorToolbar = React.memo(function EditorToolbar({
  mode,
  onModeChange,
  hasDoc,
  vaultOpen,
  proofOpen,
  wordWrap,
  onToggleWordWrap,
  onAction,
  splitPages,
  splitPageIndex,
  onSplitPageIndexChange,
  splitZoom,
  onSplitZoomChange,
  activeBlockStore,
  blockById,
  hasActiveBlock,
  activeBlockType,
  activeBlockSkip,
  prefixItems,
  onSetBlockType,
  onToggleBlockSkip,
  onApplyPrefix,
  richFormat,
  onRichFormat,
  onRichBlockType,
  onRichInsert,
}: EditorToolbarProps) {
  const narrow = useMediaQuery("(max-width: 899.98px)")
  const [toolbarController] = React.useState(createToolbarController)
  const hadFocusWithinRef = React.useRef(false)
  const prevNarrowRef = React.useRef(narrow)

  // Remounting Toolbar across the 900px breakpoint clears stale roving-focus
  // keys from unmounted groups; restore keyboard focus if it was inside.
  React.useLayoutEffect(() => {
    if (prevNarrowRef.current === narrow) return
    prevNarrowRef.current = narrow
    if (hadFocusWithinRef.current) {
      toolbarController.focus()
    }
  }, [narrow, toolbarController])

  const handleToolbarFocus = React.useCallback(() => {
    hadFocusWithinRef.current = true
  }, [])

  const handleToolbarBlur = React.useCallback(
    (event: React.FocusEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
        hadFocusWithinRef.current = false
      }
    },
    []
  )

  const pageTotal = splitPages.length
  const activeRichBlockLabel =
    RICH_BLOCK_ITEMS.find((item) => item.value === richFormat.blockType)
      ?.label ?? richFormat.blockType
  const activeSplitPageLabel =
    pageTotal > 0
      ? (splitPages.find((item) => item.value === String(splitPageIndex))
          ?.label ??
        splitPages[splitPageIndex]?.label ??
        "")
      : ""

  // The overflow menu carries rich-formatting actions so narrow (< 900px)
  // viewports never lose access to them. Route those prefixed values to the
  // rich-editor handles and pass everything else through to the shell.
  const handleOverflowAction = React.useCallback(
    (value: string) => {
      if (value.startsWith("rich-insert:")) {
        onRichInsert(
          value.slice("rich-insert:".length) as "wikilink" | "embed" | "comment"
        )
        return
      }
      onAction(value)
    },
    [onAction, onRichInsert]
  )

  return (
    <Toolbar
      key={narrow ? "narrow" : "wide"}
      controller={toolbarController}
      aria-label="Editor Toolbar"
      className="havoc-toolbar flex shrink-0 flex-wrap items-center gap-1 gap-y-1"
      onFocus={handleToolbarFocus}
      onBlur={handleToolbarBlur}
    >
      {!narrow ? (
        <ToolbarGroup
          aria-label="File and Edit"
          className="havoc-tb-wide flex min-w-0 flex-wrap items-center gap-1 gap-y-1"
        >
          <ToolbarButton aria-label="Open File" onClick={() => onAction("quick-open")}>
            <FolderOpenIcon className="size-3.5" aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton
            aria-label="Save Snapshot"
            disabled={!hasDoc}
            onClick={() => onAction("save-snapshot")}
          >
            <SaveIcon className="size-3.5" aria-hidden="true" />
          </ToolbarButton>

          <Menu onAction={onAction}>
            <ToolbarButton
              render={<MenuTrigger />}
              aria-label="Export Script"
              disabled={!hasDoc}
            >
              Export
            </ToolbarButton>
            <MenuContent>
              <MenuItem value="export-typer">TypeR Script (.txt)</MenuItem>
              <MenuItem value="export-jsonl">Dataset (.jsonl)</MenuItem>
              <MenuItem value="export-md">Obsidian Markdown (.md)</MenuItem>
            </MenuContent>
          </Menu>

          <ToolbarSeparator />

          <ToolbarButton
            aria-label="Undo"
            disabled={!hasDoc}
            onClick={() => onAction("undo")}
          >
            <Undo2Icon className="size-3.5" aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton
            aria-label="Redo"
            disabled={!hasDoc}
            onClick={() => onAction("redo")}
          >
            <Redo2Icon className="size-3.5" aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton
            aria-label="Copy"
            disabled={!hasDoc}
            onClick={() => onAction("copy")}
          >
            <CopyIcon className="size-3.5" aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton
            aria-label="Paste"
            disabled={!hasDoc}
            onClick={() => onAction("paste")}
          >
            <ClipboardPasteIcon className="size-3.5" aria-hidden="true" />
          </ToolbarButton>
        </ToolbarGroup>
      ) : null}

      <ToggleGroup
        aria-label="Editor Mode"
        value={[MODE_VALUE[mode]]}
        deselectable={false}
        onValueChange={(value) => {
          const next = value[0]
          if (next === "split" || next === "rich" || next === "code") {
            onModeChange(MODE_FROM_VALUE[next])
          }
        }}
        className="shrink-0"
      >
        <Toggle value="split">Split</Toggle>
        <Toggle value="rich">Rich</Toggle>
        <Toggle value="code">Code</Toggle>
      </ToggleGroup>

      {!narrow && hasDoc && mode === "split" ? (
        <ToolbarGroup
          aria-label="Split Script Formatting"
          className="havoc-tb-wide flex min-w-0 flex-wrap items-center gap-1 gap-y-1"
        >
          <ToolbarButton
            aria-label="Add Block"
            disabled={!hasDoc}
            onClick={() => onAction("add-block")}
          >
            Add Block
          </ToolbarButton>

          <SplitBlockFormatControls
            activeBlockStore={activeBlockStore}
            blockById={blockById}
            hasActiveBlock={hasActiveBlock}
            activeBlockType={activeBlockType}
            activeBlockSkip={activeBlockSkip}
            prefixItems={prefixItems}
            onSetBlockType={onSetBlockType}
            onToggleBlockSkip={onToggleBlockSkip}
            onApplyPrefix={onApplyPrefix}
          />

          <ToolbarButton
            aria-label={formatLabelInName("%% TN %%", "insert TN note")}
            disabled={!hasDoc}
            onClick={() => onAction("insert-tn")}
          >
            %% TN %%
          </ToolbarButton>
        </ToolbarGroup>
      ) : null}

      {!narrow && hasDoc && mode === "rich" ? (
        <ToolbarGroup
          aria-label="Rich Text Formatting"
          className="havoc-tb-wide flex min-w-0 flex-wrap items-center gap-1 gap-y-1"
        >
          <Select
            items={RICH_BLOCK_ITEMS}
            value={richFormat.blockType}
            onValueChange={(value) => {
              if (typeof value === "string") onRichBlockType(value)
            }}
          >
            <ToolbarButton
              render={<SelectTrigger />}
              aria-label={formatSelectTriggerName(
                activeRichBlockLabel,
                "Block Format"
              )}
            >
              <SelectValue />
              <ChevronDownIcon
                className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]"
                aria-hidden="true"
              />
            </ToolbarButton>
            <SelectContent>
              {RICH_BLOCK_ITEMS.map((item) => (
                <WorkbenchSelectItem key={item.value} value={item.value}>
                  {item.label}
                </WorkbenchSelectItem>
              ))}
            </SelectContent>
          </Select>

          <Toggle
            aria-label="Bold"
            pressed={richFormat.bold}
            onPressedChange={() => onRichFormat("bold")}
          >
            <BoldIcon className="size-3.5" aria-hidden="true" />
          </Toggle>
          <Toggle
            aria-label="Italic"
            pressed={richFormat.italic}
            onPressedChange={() => onRichFormat("italic")}
          >
            <ItalicIcon className="size-3.5" aria-hidden="true" />
          </Toggle>
          <Toggle
            aria-label="Strikethrough"
            pressed={richFormat.strikethrough}
            onPressedChange={() => onRichFormat("strikethrough")}
          >
            <StrikethroughIcon className="size-3.5" aria-hidden="true" />
          </Toggle>
          <Toggle
            aria-label="Inline Code"
            pressed={richFormat.code}
            onPressedChange={() => onRichFormat("code")}
          >
            <CodeIcon className="size-3.5" aria-hidden="true" />
          </Toggle>

          <ToolbarSeparator />

          <ToolbarButton
            aria-label={formatLabelInName("[[Link]]", "insert wikilink")}
            onClick={() => onRichInsert("wikilink")}
          >
            [[Link]]
          </ToolbarButton>
          <ToolbarButton
            aria-label={formatLabelInName("![[Embed]]", "insert image embed")}
            onClick={() => onRichInsert("embed")}
          >
            ![[Embed]]
          </ToolbarButton>
          <ToolbarButton
            aria-label={formatLabelInName("%% Note %%", "insert Obsidian comment")}
            onClick={() => onRichInsert("comment")}
          >
            %% Note %%
          </ToolbarButton>
        </ToolbarGroup>
      ) : null}

      {!narrow && hasDoc && mode === "markdown" ? (
        <ToolbarGroup
          aria-label="Markdown Formatting"
          className="havoc-tb-wide flex min-w-0 flex-wrap items-center gap-1 gap-y-1"
        >
          <Toggle
            aria-label="Word Wrap"
            pressed={wordWrap}
            onPressedChange={onToggleWordWrap}
          >
            Word Wrap
          </Toggle>
          <ToolbarButton
            aria-label="Insert Page"
            disabled={!hasDoc}
            onClick={() => onAction("add-page")}
          >
            Page
          </ToolbarButton>
          <ToolbarButton
            aria-label="Insert Block"
            disabled={!hasDoc}
            onClick={() => onAction("add-block")}
          >
            Block
          </ToolbarButton>
          <ToolbarButton
            aria-label={formatLabelInName("%% TN %%", "insert TN note")}
            disabled={!hasDoc}
            onClick={() => onAction("insert-tn")}
          >
            %% TN %%
          </ToolbarButton>
        </ToolbarGroup>
      ) : null}

      {!narrow && mode === "split" && hasDoc ? (
        <ToolbarGroup
          aria-label="Page Navigation"
          className="havoc-tb-wide ms-auto flex min-w-0 flex-wrap items-center gap-1 gap-y-1"
        >
          <ToolbarButton
            aria-label="Previous Page"
            disabled={splitPageIndex <= 0}
            onClick={() => onSplitPageIndexChange(splitPageIndex - 1)}
          >
            <ChevronLeftIcon className="size-3.5" aria-hidden="true" />
          </ToolbarButton>

          <Select
            items={splitPages}
            value={pageTotal > 0 ? String(splitPageIndex) : null}
            onValueChange={(value) => {
              if (typeof value === "string") {
                onSplitPageIndexChange(Number.parseInt(value, 10))
              }
            }}
          >
            <ToolbarButton
              render={<SelectTrigger />}
              aria-label={formatSelectTriggerName(
                activeSplitPageLabel,
                "Active Script Page",
                "No pages"
              )}
              disabled={pageTotal === 0}
            >
              <SelectValue placeholder="No pages" />
              <ChevronDownIcon
                className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]"
                aria-hidden="true"
              />
            </ToolbarButton>
            <SelectContent>
              {splitPages.map((item) => (
                <WorkbenchSelectItem key={item.value} value={item.value}>
                  {item.label}
                </WorkbenchSelectItem>
              ))}
            </SelectContent>
          </Select>

          <ToolbarButton
            aria-label="Next Page"
            disabled={splitPageIndex >= pageTotal - 1}
            onClick={() => onSplitPageIndexChange(splitPageIndex + 1)}
          >
            <ChevronRightIcon className="size-3.5" aria-hidden="true" />
          </ToolbarButton>

          <ToolbarSeparator />

          <ToolbarButton
            aria-label="Zoom Out"
            onClick={() => onSplitZoomChange(Math.max(40, splitZoom - 15))}
          >
            <ZoomOutIcon className="size-3.5" aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton
            aria-label={formatLabelInName(`${splitZoom}%`, "reset zoom")}
            className="tabular-nums"
            onClick={() => onSplitZoomChange(100)}
          >
            {splitZoom}%
          </ToolbarButton>
          <ToolbarButton
            aria-label="Zoom In"
            onClick={() => onSplitZoomChange(Math.min(220, splitZoom + 15))}
          >
            <ZoomInIcon className="size-3.5" aria-hidden="true" />
          </ToolbarButton>
        </ToolbarGroup>
      ) : null}

      {narrow ? (
        <ToolbarGroup
          aria-label="Overflow"
          className="havoc-tb-overflow ms-auto flex shrink-0 items-center gap-1"
        >
          <ToolbarButton
            aria-label="Toggle Vault Drawer"
            aria-expanded={vaultOpen}
            data-panel-toggle="explorer"
            onClick={() => onAction("panel:explorer")}
          >
            <FilesIcon className="size-3.5" aria-hidden="true" />
          </ToolbarButton>
          <ToolbarButton
            aria-label="Toggle Proof Drawer"
            aria-expanded={proofOpen}
            data-panel-toggle="validator"
            onClick={() => onAction("panel:validator")}
          >
            <ShieldCheckIcon className="size-3.5" aria-hidden="true" />
          </ToolbarButton>
          <Menu onAction={handleOverflowAction}>
            <ToolbarButton render={<MenuTrigger />} aria-label="Overflow Actions">
              <MoreHorizontalIcon className="size-4" aria-hidden="true" />
            </ToolbarButton>
            <MenuContent align="end">
              <MenuItem value="quick-open">Open File…</MenuItem>
              <MenuItem value="save-snapshot">Save Snapshot…</MenuItem>
              <MenuSeparator />
              <MenuItem value="undo">Undo</MenuItem>
              <MenuItem value="redo">Redo</MenuItem>
              <MenuItem value="copy">Copy</MenuItem>
              <MenuItem value="paste">Paste</MenuItem>
              <MenuSeparator />
              {mode === "rich" ? (
                <MenuSub>
                  <MenuSubTrigger>
                    Rich Formatting
                    <ChevronRightIcon className="ms-auto size-3.5" aria-hidden="true" />
                  </MenuSubTrigger>
                  <MenuSubContent>
                    <MenuRadioGroup
                      name="rich-block"
                      value={richFormat.blockType}
                      onValueChange={(value) => {
                        if (typeof value === "string") onRichBlockType(value)
                      }}
                    >
                      {RICH_BLOCK_ITEMS.map((item) => (
                        <WorkbenchMenuRadioItem key={item.value} value={item.value}>
                          {item.label}
                        </WorkbenchMenuRadioItem>
                      ))}
                    </MenuRadioGroup>
                    <MenuSeparator />
                    <MenuCheckboxItem
                      value="rich-format:bold"
                      checked={richFormat.bold}
                      onCheckedChange={() => onRichFormat("bold")}
                    >
                      Bold
                      <MenuItemIndicator>
                        <CheckIcon className="size-3.5" aria-hidden="true" />
                      </MenuItemIndicator>
                    </MenuCheckboxItem>
                    <MenuCheckboxItem
                      value="rich-format:italic"
                      checked={richFormat.italic}
                      onCheckedChange={() => onRichFormat("italic")}
                    >
                      Italic
                      <MenuItemIndicator>
                        <CheckIcon className="size-3.5" aria-hidden="true" />
                      </MenuItemIndicator>
                    </MenuCheckboxItem>
                    <MenuCheckboxItem
                      value="rich-format:strikethrough"
                      checked={richFormat.strikethrough}
                      onCheckedChange={() => onRichFormat("strikethrough")}
                    >
                      Strikethrough
                      <MenuItemIndicator>
                        <CheckIcon className="size-3.5" aria-hidden="true" />
                      </MenuItemIndicator>
                    </MenuCheckboxItem>
                    <MenuCheckboxItem
                      value="rich-format:code"
                      checked={richFormat.code}
                      onCheckedChange={() => onRichFormat("code")}
                    >
                      Inline Code
                      <MenuItemIndicator>
                        <CheckIcon className="size-3.5" aria-hidden="true" />
                      </MenuItemIndicator>
                    </MenuCheckboxItem>
                    <MenuSeparator />
                    <MenuItem value="rich-insert:wikilink">Insert [[Wikilink]]</MenuItem>
                    <MenuItem value="rich-insert:embed">Insert ![[Embed]]</MenuItem>
                    <MenuItem value="rich-insert:comment">Insert %% Note %%</MenuItem>
                  </MenuSubContent>
                </MenuSub>
              ) : null}
              <MenuItem value="prev-page" disabled={splitPageIndex <= 0}>
                Previous Page
              </MenuItem>
              <MenuItem
                value="next-page"
                disabled={splitPageIndex >= pageTotal - 1}
              >
                Next Page
              </MenuItem>
              <MenuItem value="add-page">Add Page</MenuItem>
              <MenuItem value="add-block">Add Block</MenuItem>
              <MenuItem value="insert-tn">Insert TN %% Note</MenuItem>
              <MenuSeparator />
              <MenuItem value="zoom-out">Zoom Out</MenuItem>
              <MenuItem value="zoom-reset">Reset Zoom</MenuItem>
              <MenuItem value="zoom-in">Zoom In</MenuItem>
              <MenuSeparator />
              <MenuItem value="export-typer">Export TypeR Script…</MenuItem>
              <MenuSeparator />
              <MenuItem value="panel:explorer">Vault Explorer</MenuItem>
              <MenuItem value="panel:validator">Proof Validator</MenuItem>
              <MenuItem value="open-settings">Settings…</MenuItem>
            </MenuContent>
          </Menu>
        </ToolbarGroup>
      ) : null}
    </Toolbar>
  )
})
