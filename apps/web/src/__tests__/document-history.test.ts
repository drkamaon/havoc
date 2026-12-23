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

  expect(h.undo()).toBe(free)
  expect(h.undo()).toBe(skip)
  expect(h.undo()).toBe(BASE)
  expect(h.undo()).toBeNull()
  expect(h.redo()).toBe(skip)
  expect(h.redo()).toBe(free)
  expect(h.redo()).toBe(deleted)
  expect(h.redo()).toBeNull()
})

test("typing coalesces but never merges into a structural entry; new edit clears redo", () => {
  const h = new DocumentHistory()
  const t1 = BASE.replace("[n]hi", "[n]hi!")
  const t2 = t1.replace("[n]hi!", "[n]hi!!")
  h.record(BASE, t1, { now: 0 })
  h.record(t1, t2, { now: 100 })
  expect(h.undo()).toBe(BASE)
  h.redo()
  const skip = t2.replace("### p01_002 `bubble`", "### p01_002 `bubble` #skip")
  h.record(t2, skip, { now: 150 })
  expect(h.undo()).toBe(t2)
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

test("unescapeScriptMarkdown drops Lexical's _ and ~ escapes but keeps literal backslashes", () => {
  expect(unescapeScriptMarkdown("### p01\\_001 `bubble`\n[n]ơi\\~")).toBe(
    "### p01_001 `bubble`\n[n]ơi~"
  )
  expect(unescapeScriptMarkdown("a\\\\\\_b")).toBe("a\\\\_b")
  expect(unescapeScriptMarkdown("a\\\\_b")).toBe("a\\\\_b")
})
