import type { TextRangePatch } from "@havoc/shared"

/**
 * Document-level undo/redo for edits made outside Rich mode (Rich keeps its
 * own Lexical history). Entries are whole-document snapshots so block
 * mutations (skip toggle, type change, add, delete) are reversible exactly.
 * Consecutive plain-text edits are coalesced; any edit that touches a block
 * heading line is a structural edit and always gets its own entry.
 */
export interface HistoryEntry {
  before: string
  after: string
  structural: boolean
  at: number
}

const MAX_ENTRIES = 100
const COALESCE_MS = 1000

export function isStructuralEdit(
  prev: string,
  next: string,
  patch?: TextRangePatch
): boolean {
  if (patch) {
    const removed = prev.slice(patch.index, patch.index + patch.remove)
    if (removed.includes("###") || patch.insert.includes("###")) return true
    const lineStart = prev.lastIndexOf("\n", patch.index - 1) + 1
    return prev.startsWith("###", lineStart)
  }
  return headingSignature(prev) !== headingSignature(next)
}

function headingSignature(text: string): string {
  const out: string[] = []
  for (const line of text.split("\n")) {
    if (line.startsWith("###")) out.push(line)
  }
  return out.join("\n")
}

export class DocumentHistory {
  private undoStack: HistoryEntry[] = []
  private redoStack: HistoryEntry[] = []

  clear(): void {
    this.undoStack = []
    this.redoStack = []
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0
  }

  record(
    before: string,
    after: string,
    opts: { patch?: TextRangePatch; now?: number } = {}
  ): void {
    if (before === after) return
    const now = opts.now ?? Date.now()
    const structural = isStructuralEdit(before, after, opts.patch)
    this.redoStack = []
    const top = this.undoStack[this.undoStack.length - 1]
    if (
      top &&
      !structural &&
      !top.structural &&
      top.after === before &&
      now - top.at <= COALESCE_MS
    ) {
      top.after = after
      top.at = now
      return
    }
    this.undoStack.push({ before, after, structural, at: now })
    if (this.undoStack.length > MAX_ENTRIES) this.undoStack.shift()
  }

  /** The entry Undo would revert, without consuming it. */
  peekUndo(): HistoryEntry | null {
    return this.undoStack[this.undoStack.length - 1] ?? null
  }

  /**
   * Returns the markdown to restore, or null when there is nothing to undo or
   * `current` is not the state the entry produced (the document changed
   * outside this history, so replaying the snapshot would drop that change).
   */
  undo(current: string): string | null {
    const entry = this.undoStack[this.undoStack.length - 1]
    if (!entry || entry.after !== current) return null
    this.undoStack.pop()
    this.redoStack.push(entry)
    return entry.before
  }

  redo(current: string): string | null {
    const entry = this.redoStack[this.redoStack.length - 1]
    if (!entry || entry.before !== current) return null
    this.redoStack.pop()
    this.undoStack.push(entry)
    return entry.after
  }
}
