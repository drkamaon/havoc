import { describe, expect, test, vi } from "vitest"
import {
  collectBodyEditLineDeltas,
  extractComicScriptOutline,
  parseComicScript,
  patchComicScriptBlock,
  reparseComicScriptIncremental,
  shiftValidationIssuesIncremental,
  validateComicScript,
  type ComicScriptDocument,
} from "../script-format.js"

const BASE_SCRIPT = [
  "---",
  "chapter: ch83",
  "src: ja",
  "tgt: vi",
  "status: draft",
  "---",
  "",
  "# Chapter 83 Title",
  "",
  "### orphan_001 `bubble`",
  "> Orphan 1 src",
  "",
  "Orphan 1 tl",
  "",
  "### orphan_002 `free`",
  "> Orphan 2 src",
  "",
  "Orphan 2 tl",
  "",
  "## Page 01",
  "![[p01.png]]",
  "",
  "### p01_001 `bubble`",
  "> Page 1 block 1 src",
  "",
  "[n]Page 1 block 1 tl",
  "",
  "### p01_002 `bubble`",
  "> Page 1 block 2 src",
  "",
  "[n]Page 1 block 2 tl",
  "",
  "## Page 02",
  "![[p02.png]]",
  "",
  "### p02_001 `bubble`",
  "> Page 2 block 1 src",
  "",
  "[n]Page 2 block 1 tl",
  "",
  "### p02_002 `bubble`",
  "> Page 2 block 2 src",
  "",
  "[n]Page 2 block 2 tl",
  "",
].join("\n")

const VALIDATION_SCRIPT = [
  "---",
  "chapter: ch83",
  "src: ja",
  "tgt: vi",
  "status: invalid-status",
  "---",
  "",
  "### orphan_001 `bubble`",
  "> Orphan 1 src",
  "",
  "Orphan 1 tl",
  "",
  "### orphan_002 `bubble`",
  "> Orphan 2 src",
  "",
  "Orphan 2 tl",
  "",
  "## Page 01",
  "![[p01.png]]",
  "",
  "### p01_001 `bubble`",
  "> Page 1 block 1 src",
  "",
  "[n]Page 1 block 1 tl",
  "",
  "### p01_002 `bubble`",
  "> Page 1 block 2 src",
  "",
  "[n]Page 1 block 2 tl",
  "",
  "## Page 02",
  "![[p02.png]]",
  "",
  "### p01_002 `bubble`",
  "> Duplicate of p01_002 on page 2",
  "",
  "[n]Dup 1 tl",
  "",
  "### orphan_002 `bubble`",
  "> Duplicate of orphan_002 on page 2",
  "",
  "[n]Dup 2 tl",
  "",
  "## Notes",
  "",
  "### ??? malformed",
  "",
].join("\n")

function spyOnLazyBodyLines(doc: ComicScriptDocument) {
  const desc = Object.getOwnPropertyDescriptor(doc, "bodyLines")
  expect(desc?.get).toBeTypeOf("function")
  const getterSpy = vi.fn(() => desc!.get!.call(doc))
  Object.defineProperty(doc, "bodyLines", {
    enumerable: true,
    configurable: true,
    get: getterSpy,
  })
  return getterSpy
}

function applyTextReplace(
  md: string,
  doc: ComicScriptDocument,
  needle: string,
  replacement: string
): { markdown: string; doc: ComicScriptDocument } {
  const idx = md.indexOf(needle)
  expect(idx).toBeGreaterThanOrEqual(0)
  const nextMd = md.slice(0, idx) + replacement + md.slice(idx + needle.length)
  const nextDoc = reparseComicScriptIncremental(md, doc, nextMd, {
    start: idx,
    oldEnd: idx + needle.length,
    newEnd: idx + replacement.length,
  })
  return { markdown: nextMd, doc: nextDoc }
}

describe("Issue #83 incremental outline cache and validation line-delta journal", () => {
  test("extractComicScriptOutline caches per doc, carries references across same-line edits, shifts ids+lines on multiline/orphan edits without flattening bodyLines, and invalidates on heading edits", () => {
    let md = BASE_SCRIPT
    let doc = parseComicScript(md)
    const baseRev = doc.structuralRevision!

    const outline0 = extractComicScriptOutline(doc)
    expect(outline0).toEqual(extractComicScriptOutline(md))
    // Repeat call returns exact cached array reference.
    expect(extractComicScriptOutline(doc)).toBe(outline0)

    // 1. Same-line edit via patchComicScriptBlock -> exact same outline reference.
    const sameLinePatch = patchComicScriptBlock(md, doc, 0, 0, (b) => ({
      ...b,
      tl: "[n]Page 1 block 1 tl edited",
    }))
    expect(sameLinePatch).not.toBeNull()
    md = sameLinePatch!.markdown
    doc = sameLinePatch!.doc
    expect(doc.structuralRevision).toBe(baseRev)
    const spy1 = spyOnLazyBodyLines(doc)
    const outline1 = extractComicScriptOutline(doc)
    expect(outline1).toBe(outline0)
    expect(outline1).toEqual(extractComicScriptOutline(md))
    expect(spy1).not.toHaveBeenCalled()

    // 2. Same-line edit via reparseComicScriptIncremental -> exact same reference.
    const sameLineReparse = applyTextReplace(
      md,
      doc,
      "[n]Page 1 block 1 tl edited",
      "[n]Page 1 block 1 tl edited twice"
    )
    md = sameLineReparse.markdown
    doc = sameLineReparse.doc
    expect(doc.structuralRevision).toBe(baseRev)
    const spy2 = spyOnLazyBodyLines(doc)
    const outline2 = extractComicScriptOutline(doc)
    expect(outline2).toBe(outline0)
    expect(outline2).toEqual(extractComicScriptOutline(md))
    expect(spy2).not.toHaveBeenCalled()

    // 3. Multiline orphan block edit (+3 lines) via reparseComicScriptIncremental -> shifts all downstream H2/H3 ids & lines.
    const orphanMultiline = applyTextReplace(
      md,
      doc,
      "Orphan 1 tl",
      "Orphan 1 line A\nOrphan 1 line B\nOrphan 1 line C\nOrphan 1 line D"
    )
    md = orphanMultiline.markdown
    doc = orphanMultiline.doc
    expect(doc.structuralRevision).toBe(baseRev)
    const spy3 = spyOnLazyBodyLines(doc)
    const outline3 = extractComicScriptOutline(doc)
    expect(outline3).not.toBe(outline0)
    expect(outline3).toEqual(extractComicScriptOutline(md))
    // Symbols before/at orphan_001 keep their exact object references.
    expect(outline3[0]).toBe(outline0[0]) // # Chapter 83 Title
    expect(outline3[1]).toBe(outline0[1]) // ### orphan_001
    // Symbols after orphan_001 update both line and id.
    expect(outline3[2].line).toBe(outline0[2].line + 3)
    expect(outline3[2].id).toBe(`h3-${outline0[2].line + 3}`)
    expect(spy3).not.toHaveBeenCalled()

    // 4. Multiline paged block edit (+2 lines) via patchComicScriptBlock.
    const pagedMultiline = patchComicScriptBlock(md, doc, 0, 0, (b) => ({
      ...b,
      tl: "[n]Line 1\nLine 2\nLine 3",
    }))
    expect(pagedMultiline).not.toBeNull()
    md = pagedMultiline!.markdown
    doc = pagedMultiline!.doc
    expect(doc.structuralRevision).toBe(baseRev)
    const spy4 = spyOnLazyBodyLines(doc)
    const outline4 = extractComicScriptOutline(doc)
    expect(outline4).toEqual(extractComicScriptOutline(md))
    expect(spy4).not.toHaveBeenCalled()

    // 5. Multiline edit on the VERY LAST block (no headings follow) -> carries outline reference in O(1).
    const lastBlockEdit = patchComicScriptBlock(md, doc, 1, 1, (b) => ({
      ...b,
      tl: "[n]Last block line 1\nLast block line 2\nLast block line 3",
    }))
    expect(lastBlockEdit).not.toBeNull()
    md = lastBlockEdit!.markdown
    doc = lastBlockEdit!.doc
    expect(doc.structuralRevision).toBe(baseRev)
    const spy5 = spyOnLazyBodyLines(doc)
    const outline5 = extractComicScriptOutline(doc)
    expect(outline5).toBe(outline4)
    expect(outline5).toEqual(extractComicScriptOutline(md))
    expect(spy5).not.toHaveBeenCalled()

    // 6. Shrinking lines (-2 lines) in Page 01 block 1.
    const shrinkEdit = patchComicScriptBlock(md, doc, 0, 0, (b) => ({
      ...b,
      tl: "[n]Single line again",
    }))
    expect(shrinkEdit).not.toBeNull()
    md = shrinkEdit!.markdown
    doc = shrinkEdit!.doc
    expect(doc.structuralRevision).toBe(baseRev)
    const spy6 = spyOnLazyBodyLines(doc)
    const outline6 = extractComicScriptOutline(doc)
    expect(outline6).toEqual(extractComicScriptOutline(md))
    expect(spy6).not.toHaveBeenCalled()

    // 7. Heading/metadata edit (`#skip` + `free`) via patchComicScriptBlock invalidates cache and matches fresh parse.
    const headingPatch = patchComicScriptBlock(md, doc, 0, 1, (b) => ({
      ...b,
      type: "free",
      skip: true,
    }))
    expect(headingPatch).not.toBeNull()
    md = headingPatch!.markdown
    doc = headingPatch!.doc
    expect(doc.structuralRevision).toBeGreaterThan(baseRev)
    const spy7 = spyOnLazyBodyLines(doc)
    const outline7 = extractComicScriptOutline(doc)
    expect(outline7).toEqual(extractComicScriptOutline(md))
    expect(spy7).not.toHaveBeenCalled()

    // 8. Inserting a new heading via reparseComicScriptIncremental falls back & updates outline.
    const headingInsert = applyTextReplace(
      md,
      doc,
      "[n]Single line again",
      "[n]Single line again\n\n# Inserted Section"
    )
    md = headingInsert.markdown
    doc = headingInsert.doc
    expect(extractComicScriptOutline(doc)).toEqual(extractComicScriptOutline(md))
  })

  test("patchComicScriptBlock bumps structuralRevision and skips outline/delta propagation when removing a pre-existing heading line inside block tl", () => {
    const scriptWithEmbeddedH1 = [
      "---",
      "chapter: ch83",
      "src: ja",
      "tgt: vi",
      "status: draft",
      "---",
      "",
      "## Page 01",
      "",
      "### p01_001 `bubble`",
      "> src 1",
      "",
      "tl line",
      "# Embedded H1 Inside Block",
      "",
      "### p01_002 `bubble`",
      "> src 2",
      "",
      "tl 2",
      "",
    ].join("\n")

    const doc0 = parseComicScript(scriptWithEmbeddedH1)
    const outline0 = extractComicScriptOutline(doc0)
    expect(outline0.some((s) => s.label === "Embedded H1 Inside Block")).toBe(true)

    const patched = patchComicScriptBlock(
      scriptWithEmbeddedH1,
      doc0,
      0,
      0,
      (b) => ({ ...b, tl: "clean tl" })
    )
    expect(patched).not.toBeNull()
    expect(patched!.doc.structuralRevision).toBeGreaterThan(
      doc0.structuralRevision!
    )
    expect(collectBodyEditLineDeltas(doc0, patched!.doc)).toBeNull()
    expect(extractComicScriptOutline(patched!.doc)).toEqual(
      extractComicScriptOutline(patched!.markdown)
    )
    expect(
      extractComicScriptOutline(patched!.doc).some(
        (s) => s.label === "Embedded H1 Inside Block"
      )
    ).toBe(false)
  })

  test("shiftValidationIssuesIncremental matches full validateComicScript across batched multiline edits (useDeferredValue) without flattening bodyLines", () => {
    const filePath = "chapters/ch83.md"
    let md = VALIDATION_SCRIPT
    const doc0 = parseComicScript(md)
    const issues0 = validateComicScript(doc0, filePath)
    expect(issues0.length).toBeGreaterThanOrEqual(4)

    let doc = doc0

    // Batch 1: 4 rapid multiline + same-line edits before validation catches up.
    // Edit 1: orphan_001 grows by +3 lines (shifts orphan_002, p01_001, p01_002, duplicates, malformed).
    let step = applyTextReplace(
      md,
      doc,
      "Orphan 1 tl",
      "Orphan 1 A\nOrphan 1 B\nOrphan 1 C\nOrphan 1 D"
    )
    md = step.markdown
    doc = step.doc

    // Edit 2: p01_001 grows by +2 lines via patchComicScriptBlock (shifts p01_002 and downstream).
    const patch2 = patchComicScriptBlock(md, doc, 0, 0, (b) => ({
      ...b,
      tl: "[n]P1B1 line 1\nP1B1 line 2\nP1B1 line 3",
    }))
    expect(patch2).not.toBeNull()
    md = patch2!.markdown
    doc = patch2!.doc

    // Edit 3: p01_002 grows by +4 lines (shifts duplicates on Page 02 and malformed heading, NOT p01_002's own line!).
    const patch3 = patchComicScriptBlock(md, doc, 0, 1, (b) => ({
      ...b,
      tl: "[n]P1B2 a\nb\nc\nd\ne",
    }))
    expect(patch3).not.toBeNull()
    md = patch3!.markdown
    doc = patch3!.doc

    // Edit 4: orphan_001 shrinks by -1 line.
    step = applyTextReplace(md, doc, "Orphan 1 C\nOrphan 1 D", "Orphan 1 CD")
    md = step.markdown
    doc = step.doc

    expect(doc.structuralRevision).toBe(doc0.structuralRevision)
    const spy = spyOnLazyBodyLines(doc)

    const deltas = collectBodyEditLineDeltas(doc0, doc)
    expect(deltas).not.toBeNull()
    expect(deltas!.length).toBe(4)

    const shifted = shiftValidationIssuesIncremental(doc0, doc, issues0)
    expect(shifted).not.toBeNull()
    expect(shifted).toEqual(validateComicScript(md, filePath))
    // Frontmatter issue stays at line 1.
    expect(shifted![0].line).toBe(1)
    expect(spy).not.toHaveBeenCalled()

    // 70 consecutive same-line edits (lineDelta === 0) stay connected and return the exact same issues reference in O(1).
    let sameLineDoc = doc
    let sameLineMd = md
    for (let i = 0; i < 70; i++) {
      const next = patchComicScriptBlock(sameLineMd, sameLineDoc, 0, 0, (b) => ({
        ...b,
        tl: `[n]P1B1 iter ${i}\nP1B1 line 2\nP1B1 line 3`,
      }))
      expect(next).not.toBeNull()
      sameLineMd = next!.markdown
      sameLineDoc = next!.doc
    }
    const spySameLine = spyOnLazyBodyLines(sameLineDoc)
    const shiftedSameLine = shiftValidationIssuesIncremental(
      doc,
      sameLineDoc,
      shifted!
    )
    expect(shiftedSameLine).toBe(shifted)
    expect(shiftedSameLine).toEqual(validateComicScript(sameLineMd, filePath))
    expect(spySameLine).not.toHaveBeenCalled()
  })

  test("shiftValidationIssuesIncremental returns null on structuralRevision changes, journal bound overflow, branching, or reverse history", () => {
    const filePath = "chapters/ch83.md"
    let md = VALIDATION_SCRIPT
    const doc0 = parseComicScript(md)
    const issues0 = validateComicScript(doc0, filePath)

    // Branch A vs Branch B from doc0.
    const branchA = patchComicScriptBlock(md, doc0, 0, 0, (b) => ({
      ...b,
      tl: "[n]Branch A\nLine 2",
    }))!
    const branchB = patchComicScriptBlock(md, doc0, 0, 0, (b) => ({
      ...b,
      tl: "[n]Branch B\nLine 2",
    }))!
    expect(
      shiftValidationIssuesIncremental(branchA.doc, branchB.doc, issues0)
    ).toBeNull()
    // Reverse direction (branchA -> doc0) returns null.
    expect(
      shiftValidationIssuesIncremental(branchA.doc, doc0, issues0)
    ).toBeNull()

    // Structural edit bumps structuralRevision -> returns null.
    const structural = patchComicScriptBlock(md, doc0, 0, 0, (b) => ({
      ...b,
      skip: true,
    }))!
    expect(
      shiftValidationIssuesIncremental(doc0, structural.doc, issues0)
    ).toBeNull()

    // Exceeding the 64 non-zero line-delta journal bound falls back cleanly to null from doc0,
    // while shifting from a recent intermediate snapshot within 64 steps still succeeds.
    let curMd = md
    let curDoc = doc0
    let docAtStep10: ComicScriptDocument = doc0
    let issuesAtStep10 = issues0
    for (let i = 1; i <= 70; i++) {
      const next = patchComicScriptBlock(curMd, curDoc, 0, 0, (b) => ({
        ...b,
        tl: i % 2 === 1 ? `[n]Grow ${i}\nExtra line` : `[n]Shrink ${i}`,
      }))
      expect(next).not.toBeNull()
      curMd = next!.markdown
      curDoc = next!.doc
      if (i === 10) {
        docAtStep10 = curDoc
        issuesAtStep10 = validateComicScript(curMd, filePath)
      }
    }

    expect(shiftValidationIssuesIncremental(doc0, curDoc, issues0)).toBeNull()
    const shiftedFromStep10 = shiftValidationIssuesIncremental(
      docAtStep10,
      curDoc,
      issuesAtStep10
    )
    expect(shiftedFromStep10).not.toBeNull()
    expect(shiftedFromStep10).toEqual(validateComicScript(curMd, filePath))
  })
})
