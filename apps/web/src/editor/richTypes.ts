import type { LexicalEditor } from "lexical"

export type BlockType =
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "quote"
  | "code"
  | "bullet"
  | "number"

export type InlineFormat = "bold" | "italic" | "strikethrough" | "code"

export interface RichFormatState {
  bold: boolean
  italic: boolean
  strikethrough: boolean
  code: boolean
  blockType: BlockType
}

export const EMPTY_RICH_FORMAT: RichFormatState = {
  bold: false,
  italic: false,
  strikethrough: false,
  code: false,
  blockType: "paragraph",
}

export interface RichEditorHandle {
  applyFormat: (format: InlineFormat) => void
  setBlockType: (type: string) => void
  insert: (kind: "wikilink" | "embed" | "comment") => void
  undo: () => void
  redo: () => void
  insertText: (text: string) => void
  focus?: () => void
}

export const BLOCK_TYPE_ITEMS: Array<{ value: BlockType; label: string }> = [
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
