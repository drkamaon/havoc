import type { ComicScriptDocument, TextRangePatch } from "@havoc/shared"

export type WorkbenchTheme = "cutting-mat" | "dark" | "light"

export interface MarkdownChangeMeta {
  parsedDoc?: ComicScriptDocument
  patch?: TextRangePatch
  /** Set when replaying document history so the change is not re-recorded. */
  skipHistory?: boolean
}

export type PanelId =
  | "explorer"
  | "search"
  | "scm"
  | "extensions"
  | "validator"
  | "typer"
  | "outline"
  | "collab"
  | "dataset"

export type PanelSide = "left" | "right"

export interface RailSideState {
  activeId: PanelId | null
  pinned: boolean
}

export interface PanelLayoutState {
  version: 1
  left: RailSideState
  right: RailSideState
  order: { left: PanelId[]; right: PanelId[] }
}

export type EditorMode = "rich" | "split" | "markdown"

export interface NotificationEntry {
  id: string
  title: string
  description?: string
  timestamp: number
}

export interface OutlineSymbol {
  id: string
  label: string
  level: 1 | 2 | 3
  line: number
  blockId?: string
}

export type FrontmatterFocusField = "chapter" | "src" | "tgt" | "status"

export interface EditorFocusRequest {
  seq: number
  blockId?: string | null
  line?: number | null
  pageIndex?: number | null
  frontmatterField?: FrontmatterFocusField | null
  consumed?: boolean
}
