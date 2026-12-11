export type WorkbenchTheme = "espresso" | "dark" | "light"

export type ActivityView =
  | "explorer"
  | "search"
  | "scm"
  | "typer"
  | "extensions"
  | "validator"

export type EditorMode = "rich" | "split" | "markdown"

export type BottomPanelTab = "problems" | "dataset" | "typer" | "collab"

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
