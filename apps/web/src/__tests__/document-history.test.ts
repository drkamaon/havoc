import { expect, test } from "vitest"
import { DocumentHistory, isStructuralEdit } from "../lib/documentHistory"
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
