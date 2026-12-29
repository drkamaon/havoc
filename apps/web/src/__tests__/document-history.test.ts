import { expect, test } from "vitest"
import type { TextRangePatch } from "@havoc/shared"
import {
  DocumentHistory,
  isStructuralEdit,
  type HistoryEntry,
} from "../lib/documentHistory"
import { unescapeScriptMarkdown } from "../editor/lexicalBlockSync"

const BASE = "### p01_001 `bubble`\n> a\n\n[n]hi\n\n### p01_002 `bubble`\n> b\n"

test("skip toggle, type change and delete each get their own reversible entry", () => {
  const h = new DocumentHistory()
  const skip = BASE.replace("### p01_002 `bubble`", "### p01_002 `bubble` #skip")
  const free = skip.replace("### p01_001 `bubble`", "### p01_001 `free`")
  const deleted = free.replace("### p01_002 `bubble` #skip\n> b\n", "")
  h.record(BASE, skip, { now: 0 })
  h.record(skip, free, { now: 10 })
  h.record(free, deleted, { now: 20 })

  expect(h.undo(deleted)).toBe(free)
  expect(h.undo(free)).toBe(skip)
  expect(h.undo(skip)).toBe(BASE)
  expect(h.undo(BASE)).toBeNull()
  expect(h.redo(BASE)).toBe(skip)
  expect(h.redo(skip)).toBe(free)
  expect(h.redo(free)).toBe(deleted)
  expect(h.redo(deleted)).toBeNull()
})

test("typing coalesces but never merges into a structural entry; new edit clears redo", () => {
  const h = new DocumentHistory()
  const t1 = BASE.replace("[n]hi", "[n]hi!")
  const t2 = t1.replace("[n]hi!", "[n]hi!!")
  h.record(BASE, t1, { now: 0 })
  h.record(t1, t2, { now: 100 })
  expect(h.undo(t2)).toBe(BASE)
  h.redo(BASE)
  const skip = t2.replace("### p01_002 `bubble`", "### p01_002 `bubble` #skip")
  h.record(t2, skip, { now: 150 })
  expect(h.undo(skip)).toBe(t2)
  h.record(t2, t2 + "x", { now: 200 })
  expect(h.canRedo).toBe(false)
})

test("heading-line patches are structural, body patches are not", () => {
  const idx = BASE.indexOf("`bubble`")
  const next = BASE.replace("`bubble`", "`free`")
  expect(isStructuralEdit(BASE, next, { index: idx, remove: 8, insert: "`free`" })).toBe(true)
  const bodyIdx = BASE.indexOf("[n]hi") + 5
  expect(isStructuralEdit(BASE, BASE.replace("hi", "hii"), { index: bodyIdx, remove: 0, insert: "i" })).toBe(false)
})


test("undo/redo refuse to replay a snapshot when the document changed externally", () => {
  const h = new DocumentHistory()
  const skip = BASE.replace("### p01_002 `bubble`", "### p01_002 `bubble` #skip")
  const peer = skip + "\n[n]peer line\n"
  h.record(BASE, skip, { now: 0 })
  // A remote edit lands: current no longer equals entry.after.
  expect(h.undo(peer)).toBeNull()
  expect(h.canUndo).toBe(true)
  expect(h.undo(skip)).toBe(BASE)
  expect(h.redo(peer)).toBeNull()
  expect(h.redo(BASE)).toBe(skip)
})

test("clear() drops both stacks", () => {
  const h = new DocumentHistory()
  h.record(BASE, BASE + "x", { now: 0 })
  h.clear()
  expect(h.canUndo).toBe(false)
  expect(h.canRedo).toBe(false)
})

test("unescapeScriptMarkdown: independent expected bytes", () => {
  const B = "\\"
  expect(unescapeScriptMarkdown(`### p01${B}_001 \`bubble\``)).toBe("### p01_001 `bubble`")
  expect(unescapeScriptMarkdown(`### p01${B}_002 \`free\` #skip`)).toBe("### p01_002 `free` #skip")
  // non-script H3 is not a block heading: its literal escapes stay
  expect(unescapeScriptMarkdown(`### ${B}_word${B}_ example`)).toBe(`### ${B}_word${B}_ example`)
  expect(unescapeScriptMarkdown(`snake${B}_case ơi${B}~`)).toBe("snake_case ơi~")
  // manga dialogue: Lexical-added escapes dropped when no pair forms
  expect(unescapeScriptMarkdown(`[n]Chủ tịch ơi${B}~${B}~`)).toBe("[n]Chủ tịch ơi~~")
  expect(unescapeScriptMarkdown(`[n]Hả${B}~${B}~${B}~!?`)).toBe("[n]Hả~~~!?")
  expect(unescapeScriptMarkdown(`[n]vui quá ^${B}_^`)).toBe("[n]vui quá ^_^")
  expect(unescapeScriptMarkdown(`[n]${B}_${B}_${B}_${B}_`)).toBe("[n]____")
  expect(unescapeScriptMarkdown(`http://x.com/a${B}_b`)).toBe("http://x.com/a_b")
  const fence = `\`\`\`\nre = a${B}_b${B}~\n\`\`\``
  expect(unescapeScriptMarkdown(fence)).toBe(fence)
  const inline = `use \`a${B}_b\` here`
  expect(unescapeScriptMarkdown(inline)).toBe(inline)
  const link = `[doc](https://x.test/a${B}_b)`
  expect(unescapeScriptMarkdown(link)).toBe(link)
  const comment = `%% TN: a${B}_b %%`
  expect(unescapeScriptMarkdown(comment)).toBe(comment)
  // escapes that guard a real pair stay
  expect(unescapeScriptMarkdown(`${B}_not italic${B}_`)).toBe(`${B}_not italic${B}_`)
  expect(unescapeScriptMarkdown(`${B}~~x${B}~~`)).toBe(`${B}~~x${B}~~`)
  expect(unescapeScriptMarkdown(`a${B}${B}_b`)).toBe(`a${B}${B}_b`)
})

test("older entries survive an outside change and are undoable once it is reverted", () => {
  const h = new DocumentHistory()
  const a = BASE + "a"
  const peer = "[n]peer\n" + a
  h.record(BASE, a, { now: 0 })
  // Within the coalescing window, but not a continuation of the first edit.
  h.record(peer, peer + "b", { now: 10 })

  expect(h.undo(peer + "b")).toBe(peer)
  expect(h.canUndo).toBe(true)
  expect(h.undo(peer)).toBeNull()
  expect(h.undo(a)).toBe(BASE)
  expect(h.redo(BASE)).toBe(a)
  expect(h.redo(a)).toBeNull()
  expect(h.redo(peer)).toBe(peer + "b")
})

test("a patch that does not describe the edit cannot make undo restore wrong text", () => {
  const next = BASE.replace("hi", "hello")
  const patches: TextRangePatch[] = [
    { index: 0, remove: 5, insert: "zzz" },
    { index: -4, remove: 2, insert: "" },
    { index: 9999, remove: 9999, insert: "x" },
  ]
  for (const patch of patches) {
    const h = new DocumentHistory()
    h.record(BASE, next, { patch, now: 0 })
    expect(h.undo(next)).toBe(BASE)
    expect(h.redo(BASE)).toBe(next)
  }
})

test("100 edits of a long document do not store copies of it", () => {
  const h = new DocumentHistory()
  let text = BASE.repeat(2000)
  for (let i = 0; i < 100; i++) {
    const at = i * 500 + 3
    // Every tenth edit follows an outside change.
    if (i % 10 === 9) text = "peer\n" + text
    const next = text.slice(0, at) + "x" + text.slice(at)
    h.record(text, next, { now: i * 2000 })
    text = next
  }
  expect(JSON.stringify(h).length).toBeLessThan(text.length * 3)
})

/** The whole-document snapshot history DocumentHistory must stay equal to. */
class SnapshotHistory {
  undoStack: HistoryEntry[] = []
  redoStack: HistoryEntry[] = []

  record(
    before: string,
    after: string,
    opts: { patch?: TextRangePatch; now: number }
  ): void {
    if (before === after) return
    const { now } = opts
    const structural = isStructuralEdit(before, after, opts.patch)
    this.redoStack = []
    const top = this.undoStack.at(-1)
    if (
      top &&
      !structural &&
      !top.structural &&
      top.after === before &&
      now - top.at <= 1000
    ) {
      top.after = after
      top.at = now
      return
    }
    this.undoStack.push({ before, after, structural, at: now })
    if (this.undoStack.length > 100) this.undoStack.shift()
  }

  undo(current: string): string | null {
    const entry = this.undoStack.at(-1)
    if (!entry || entry.after !== current) return null
    this.undoStack.pop()
    this.redoStack.push(entry)
    return entry.before
  }

  redo(current: string): string | null {
    const entry = this.redoStack.at(-1)
    if (!entry || entry.before !== current) return null
    this.redoStack.pop()
    this.undoStack.push(entry)
    return entry.after
  }
}

test("matches whole-document snapshots over random edits, outside changes and replays", () => {
  let seed = 7
  const rand = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
    return (seed >>> 8) % n
  }
  // Half emoji on purpose: ranges may start or end inside a surrogate pair.
  const inserts = ["a", "😀", "😁", "\ud83d", "\ude00", "\n", "### z\n", "đ", ""]
  const splice = (text: string): [string, TextRangePatch] => {
    const index = rand(text.length + 1)
    const remove = Math.min(rand(4), text.length - index)
    const insert = inserts[rand(inserts.length)]
    return [
      text.slice(0, index) + insert + text.slice(index + remove),
      { index, remove, insert },
    ]
  }
  const seen = { undo: 0, redo: 0, returned: 0, capped: 0, coalesced: 0 }

  for (let run = 0; run < 60; run++) {
    const expected = new SnapshotHistory()
    const actual = new DocumentHistory()
    // Every third document is longer than the chunks the diff compares.
    const start = "### x\nabc😀\n### y\nđéf\n".repeat(run % 3 ? 1 : 600)
    // Every fourth run mostly edits, to push entries past the cap.
    const editShare = run % 4 ? 50 : 88
    let text = start
    let now = 0
    for (let i = 0; i < 300; i++) {
      const op = rand(100)
      now += rand(run % 4 ? 1800 : 6000)
      if (op < editShare) {
        let [next, patch]: [string, TextRangePatch | undefined] = splice(text)
        const kind = rand(20)
        if (kind === 0) next = rand(2) ? start : "😁" + text.slice(3, 40)
        if (kind === 1) patch = { index: rand(50) - 5, remove: rand(9), insert: "?" }
        else if (kind === 0 || kind < 8) patch = undefined
        const depth = expected.undoStack.length
        expected.record(text, next, { patch, now })
        actual.record(text, next, { patch, now })
        if (next !== text && depth > 0 && depth < 100 && expected.undoStack.length === depth) {
          seen.coalesced++
        }
        if (depth === 100) seen.capped++
        text = next
      } else if (op < 80) {
        const command = rand(5) < 3 ? "undo" : "redo"
        const replay = expected[command](text)
        expect(actual[command](text)).toBe(replay)
        if (replay !== null) {
          seen[command]++
          text = replay
        }
      } else if (op < 90) {
        text = splice(text)[0]
      } else {
        // The outside change is reverted: back to text the history can replay.
        const back = rand(2)
          ? expected.undoStack.at(-1)?.after
          : expected.redoStack.at(-1)?.before
        if (back !== undefined && back !== text) {
          seen.returned++
          text = back
        }
      }
      expect(actual.canUndo).toBe(expected.undoStack.length > 0)
      expect(actual.canRedo).toBe(expected.redoStack.length > 0)
      expect(actual.peekUndo()).toEqual(expected.undoStack.at(-1) ?? null)
    }
    // Drain both ways, returning to each entry's own text across every gap.
    while (expected.undoStack.length > 0) {
      text = expected.undoStack.at(-1)!.after
      expect(actual.undo(text)).toBe(expected.undo(text))
    }
    expect(actual.canUndo).toBe(false)
    while (expected.redoStack.length > 0) {
      text = expected.redoStack.at(-1)!.before
      expect(actual.redo(text)).toBe(expected.redo(text))
    }
    expect(actual.canRedo).toBe(false)
  }
  for (const count of Object.values(seen)) expect(count).toBeGreaterThan(50)
})
