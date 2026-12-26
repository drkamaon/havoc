import type { TextRangePatch } from "@havoc/shared"

/**
 * Document-level undo/redo for edits made outside Rich mode (Rich keeps its
 * own Lexical history). Every entry reverses to the exact whole document, so
 * block mutations (skip toggle, type change, add, delete) are reversible.
 * Consecutive plain-text edits are coalesced; any edit that touches a block
 * heading line is a structural edit and always gets its own entry.
 *
 * Entries store only the changed range: 100 whole-document copies of a long
 * script held hundreds of megabytes.
 */
export interface HistoryEntry {
  before: string
  after: string
  structural: boolean
  at: number
}

interface TextDelta {
  index: number
  removed: string
  inserted: string
}

interface StoredEntry {
  /** before -> after */
  edit: TextDelta
  /**
   * Previous entry's after -> this before. Set only when the document changed
   * outside this history in between; keeps the older entries reachable if it
   * returns to that text.
   */
  gap: TextDelta | null
  structural: boolean
  at: number
}

const MAX_ENTRIES = 100
const COALESCE_MS = 1000
const COMPARE_CHUNK = 4096

/**
 * Always computed from the two texts, never taken from the caller's patch: a
 * patch that did not match them would make undo restore wrong text. A range
 * may split a surrogate pair; that is lossless because it is only ever joined
 * back onto the same text.
 */
function diffText(from: string, to: string): TextDelta {
  const max = Math.min(from.length, to.length)
  // Comparing chunks first keeps this cheap per keystroke on huge documents.
  let start = 0
  while (
    start + COMPARE_CHUNK <= max &&
    from.slice(start, start + COMPARE_CHUNK) ===
      to.slice(start, start + COMPARE_CHUNK)
  ) {
    start += COMPARE_CHUNK
  }
  while (start < max && from.charCodeAt(start) === to.charCodeAt(start)) start++

  let fromEnd = from.length
  let toEnd = to.length
  while (
    Math.min(fromEnd, toEnd) - COMPARE_CHUNK >= start &&
    from.slice(fromEnd - COMPARE_CHUNK, fromEnd) ===
      to.slice(toEnd - COMPARE_CHUNK, toEnd)
  ) {
    fromEnd -= COMPARE_CHUNK
    toEnd -= COMPARE_CHUNK
  }
  while (
    Math.min(fromEnd, toEnd) > start &&
    from.charCodeAt(fromEnd - 1) === to.charCodeAt(toEnd - 1)
  ) {
    fromEnd--
    toEnd--
  }
  return {
    index: start,
    removed: ownedSlice(from, start, fromEnd),
    inserted: ownedSlice(to, start, toEnd),
  }
}

/**
 * V8 slices keep their whole parent string alive, so small ranges are copied.
 * A range over half the document stays a slice: neighbouring entries then
 * share that document instead of each holding its own copy.
 */
function ownedSlice(text: string, start: number, end: number): string {
  const part = text.slice(start, end)
  return part.length * 2 > text.length ? part : detach(part)
}

function detach(text: string): string {
  return (" " + text).slice(1)
}

function applyDelta(text: string, { index, removed, inserted }: TextDelta): string {
  return text.slice(0, index) + inserted + text.slice(index + removed.length)
}

function revertDelta(text: string, { index, removed, inserted }: TextDelta): string {
  return text.slice(0, index) + removed + text.slice(index + inserted.length)
}

/** Joins `first` (x -> middle) and `second` (middle -> after) into x -> after. */
function mergeDeltas(
  first: TextDelta,
  second: TextDelta,
  middle: string,
  after: string
): TextDelta {
  const firstEnd = first.index + first.inserted.length
  const start = Math.min(first.index, second.index)
  const end = Math.max(firstEnd, second.index + second.removed.length)
  const head = middle.slice(start, first.index)
  const tail = middle.slice(firstEnd, end)
  return {
    index: start,
    removed: head || tail ? detach(head + first.removed + tail) : first.removed,
    inserted: ownedSlice(after, start, end + after.length - middle.length),
  }
}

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
  let pos = 0
  while (pos < text.length) {
    const idx = text.indexOf("###", pos)
    if (idx === -1) break
    if (idx === 0 || text.charCodeAt(idx - 1) === 10) {
      const nl = text.indexOf("\n", idx + 3)
      if (nl === -1) {
        out.push(text.slice(idx))
        break
      }
      out.push(text.slice(idx, nl))
      pos = nl + 1
    } else {
      pos = idx + 3
    }
  }
  return out.join("\n")
}

function isStructuralDelta(
  prev: string,
  next: string,
  edit: TextDelta
): boolean {
  const prevLineStart = prev.lastIndexOf("\n", edit.index - 1) + 1
  const prevEndIdx = edit.index + edit.removed.length
  const prevNextNl = prev.indexOf("\n", prevEndIdx)
  const prevLineEnd = prevNextNl === -1 ? prev.length : prevNextNl

  const nextLineStart = next.lastIndexOf("\n", edit.index - 1) + 1
  const nextEndIdx = edit.index + edit.inserted.length
  const nextNextNl = next.indexOf("\n", nextEndIdx)
  const nextLineEnd = nextNextNl === -1 ? next.length : nextNextNl

  return (
    headingSignature(prev.slice(prevLineStart, prevLineEnd)) !==
    headingSignature(next.slice(nextLineStart, nextLineEnd))
  )
}

export class DocumentHistory {
  private undoStack: StoredEntry[] = []
  private redoStack: StoredEntry[] = []
  /** Text after the top undo entry; the only state undo may start from. */
  private undoText = ""
  /** Text before the top redo entry; the same string unless there is a gap. */
  private redoText = ""

  clear(): void {
    this.undoStack = []
    this.redoStack = []
    this.undoText = ""
    this.redoText = ""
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
    const edit = diffText(before, after)
    const structural = opts.patch
      ? isStructuralEdit(before, after, opts.patch)
      : isStructuralDelta(before, after, edit)
    const top = this.undoStack[this.undoStack.length - 1]
    const linked = !top || this.undoText === before
    const gap = linked ? null : diffText(this.undoText, before)
    this.redoStack = []
    this.undoText = after
    this.redoText = after
    if (
      top &&
      linked &&
      !structural &&
      !top.structural &&
      now - top.at <= COALESCE_MS
    ) {
      top.edit = mergeDeltas(top.edit, edit, before, after)
      top.at = now
      return
    }
    this.undoStack.push({ edit, gap, structural, at: now })
    if (this.undoStack.length > MAX_ENTRIES) {
      this.undoStack.shift()
      this.undoStack[0].gap = null
    }
  }

  /** The entry Undo would revert, without consuming it. */
  peekUndo(): HistoryEntry | null {
    const entry = this.undoStack[this.undoStack.length - 1]
    if (!entry) return null
    return {
      before: revertDelta(this.undoText, entry.edit),
      after: this.undoText,
      structural: entry.structural,
      at: entry.at,
    }
  }

  /**
   * Returns the markdown to restore, or null when there is nothing to undo or
   * `current` is not the state the entry produced (the document changed
   * outside this history, so replaying the entry would drop that change).
   */
  undo(current: string): string | null {
    const entry = this.undoStack[this.undoStack.length - 1]
    if (!entry || this.undoText !== current) return null
    this.undoStack.pop()
    this.redoStack.push(entry)
    const before = revertDelta(current, entry.edit)
    this.redoText = before
    this.undoText = entry.gap ? revertDelta(before, entry.gap) : before
    return before
  }

  redo(current: string): string | null {
    const entry = this.redoStack[this.redoStack.length - 1]
    if (!entry || this.redoText !== current) return null
    this.redoStack.pop()
    this.undoStack.push(entry)
    const after = applyDelta(current, entry.edit)
    const next = this.redoStack[this.redoStack.length - 1]
    this.undoText = after
    this.redoText = next?.gap ? applyDelta(after, next.gap) : after
    return after
  }
}
