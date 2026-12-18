import { describe, expect, test } from "vitest"
import {
  computeSurrogateSafeDiff,
  extractComicScriptOutline,
  extractDatasetPairs,
  parseComicScript,
  patchComicScriptBlock,
  reparseComicScriptIncremental,
  serializeComicScript,
  validateComicScript,
  type ComicScriptDocument,
} from "../script-format.js"

const MULTI_PAGE_SCRIPT = `---
chapter: ch07
src: ja
tgt: vi
status: done
tags:
  - comic-tl
---

### p00_001 \`bubble\`
> orphan src 😀

orphan tl 🔥

## Page 01
![[p01.png]]

### p01_001 \`bubble\`
> お前、本当に
> やる気か？😀

[n]Mày định làm thật đấy à? 🔥

### p01_002 \`free\`
> マジかよ…

Thật luôn á…?
%% TN: keep casual %%

### p01_003 \`free\` #skip
> ドゴォォン

## Page 02
![[p02.png]]

### p02_001 \`bubble\`
> 二ページ目

[n]Trang hai
`

function stripStructuralRevision(doc: ComicScriptDocument) {
  const { structuralRevision: _structuralRevision, ...rest } = doc
  return rest
}

function expectFullDocParity(
  actualDoc: ComicScriptDocument,
  actualMarkdown: string
) {
  const expectedDoc = parseComicScript(actualMarkdown)
  expect(stripStructuralRevision(actualDoc)).toEqual(
    stripStructuralRevision(expectedDoc)
  )
  expect(validateComicScript(actualDoc, "chapters/ch07.md")).toEqual(
    validateComicScript(actualMarkdown, "chapters/ch07.md")
  )
  expect(extractComicScriptOutline(actualDoc)).toEqual(
    extractComicScriptOutline(actualMarkdown)
  )
  expect(extractDatasetPairs(actualDoc, "chapters/ch07.md")).toEqual(
    extractDatasetPairs(actualMarkdown, "chapters/ch07.md")
  )
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

describe("span-indexed ComicScriptDocument & incremental patch/re-parse", () => {
  test("parseComicScript populates exact UTF-16 spans for frontmatter, pages, and blocks", () => {
    const doc = parseComicScript(MULTI_PAGE_SCRIPT)
    expect(doc.frontmatterSpan).toBeDefined()
    expect(
      MULTI_PAGE_SCRIPT.slice(
        doc.frontmatterSpan!.start,
        doc.frontmatterSpan!.end
      )
    ).toBe(`---\nchapter: ch07\nsrc: ja\ntgt: vi\nstatus: done\ntags:\n  - comic-tl\n---`)

    expect(doc.orphanBlocks[0].span).toBeDefined()
    expect(
      MULTI_PAGE_SCRIPT.slice(
        doc.orphanBlocks[0].span!.start,
        doc.orphanBlocks[0].span!.end
      )
    ).toBe("### p00_001 `bubble`\n> orphan src 😀\n\norphan tl 🔥")

    expect(doc.pages[0].span).toBeDefined()
    expect(
      MULTI_PAGE_SCRIPT.slice(doc.pages[0].span!.start, doc.pages[0].span!.end)
    ).toMatch(/^## Page 01[\s\S]*> ドゴォォン$/)

    expect(doc.pages[0].blocks[0].span).toBeDefined()
    expect(
      MULTI_PAGE_SCRIPT.slice(
        doc.pages[0].blocks[0].span!.start,
        doc.pages[0].blocks[0].span!.end
      )
    ).toBe(
      "### p01_001 `bubble`\n> お前、本当に\n> やる気か？😀\n\n[n]Mày định làm thật đấy à? 🔥"
    )
  })

  test("patchComicScriptBlock matches full serializeComicScript + parseComicScript across ASCII, CJK, emoji, multi-line, and metadata edits", () => {
    let md = MULTI_PAGE_SCRIPT
    let doc = parseComicScript(md)

    const edits: Array<{
      name: string
      pageIndex: number
      blockIndex: number
      updater: (b: ComicScriptDocument["pages"][0]["blocks"][0]) => ComicScriptDocument["pages"][0]["blocks"][0]
    }> = [
      {
        name: "ASCII TL edit growing length",
        pageIndex: 0,
        blockIndex: 0,
        updater: (b) => ({ ...b, tl: "[n]Updated translation with extra words!" }),
      },
      {
        name: "multi-line CJK + emoji surrogate pairs in SRC and TL",
        pageIndex: 0,
        blockIndex: 0,
        updater: (b) => ({
          ...b,
          src: "新しい行1 😀\n\n新しい行3 😄",
          tl: "[n]Dòng 1 🚀\nDòng 2 👨‍👩‍👧‍👦\n%% TN: note %%",
        }),
      },
      {
        name: "toggle skip and change type on middle block",
        pageIndex: 0,
        blockIndex: 1,
        updater: (b) => ({ ...b, type: "bubble", skip: true }),
      },
      {
        name: "clear TL to empty on block with previous TL",
        pageIndex: 0,
        blockIndex: 1,
        updater: (b) => ({ ...b, tl: "" }),
      },
      {
        name: "add TL to previously empty skipped block on page 1",
        pageIndex: 0,
        blockIndex: 2,
        updater: (b) => ({ ...b, skip: false, tl: "Rumble 💥" }),
      },
      {
        name: "edit last block on last page (EOF boundary)",
        pageIndex: 1,
        blockIndex: 0,
        updater: (b) => ({ ...b, tl: "[n]Trang hai đã sửa ✨\nDòng phụ" }),
      },
    ]

    for (const edit of edits) {
      const expectedMutatedDoc: ComicScriptDocument = {
        ...doc,
        pages: doc.pages.map((p, pi) =>
          pi === edit.pageIndex
            ? {
                ...p,
                blocks: p.blocks.map((b, bi) =>
                  bi === edit.blockIndex ? edit.updater(b) : b
                ),
              }
            : p
        ),
      }
      const expectedMarkdown = serializeComicScript(expectedMutatedDoc)

      const result = patchComicScriptBlock(
        md,
        doc,
        edit.pageIndex,
        edit.blockIndex,
        edit.updater
      )
      expect(result, edit.name).not.toBeNull()
      expect(result!.markdown, edit.name).toBe(expectedMarkdown)

      // Applying the returned TextRangePatch to previous markdown must produce the exact next markdown.
      const { index, remove, insert } = result!.patch
      expect(md.slice(0, index) + insert + md.slice(index + remove)).toBe(
        result!.markdown
      )

      expectFullDocParity(result!.doc, result!.markdown)
      md = result!.markdown
      doc = result!.doc
    }
  })

  test("patchComicScriptBlock returns null on stale offsets, missing spans, or structural headings", () => {
    const doc = parseComicScript(MULTI_PAGE_SCRIPT)

    // Stale markdown (offsets shifted by prepended text)
    expect(
      patchComicScriptBlock("extra\n" + MULTI_PAGE_SCRIPT, doc, 0, 0, (b) => ({
        ...b,
        tl: "changed",
      }))
    ).toBeNull()

    // Structural headings or frontmatter fence injected into TL
    expect(
      patchComicScriptBlock(MULTI_PAGE_SCRIPT, doc, 0, 0, (b) => ({
        ...b,
        tl: "line 1\n## Page 99",
      }))
    ).toBeNull()
    expect(
      patchComicScriptBlock(MULTI_PAGE_SCRIPT, doc, 0, 0, (b) => ({
        ...b,
        tl: "line 1\n### p99_001 `bubble`",
      }))
    ).toBeNull()
    expect(
      patchComicScriptBlock(MULTI_PAGE_SCRIPT, doc, 0, 0, (b) => ({
        ...b,
        tl: "line 1\n---",
      }))
    ).toBeNull()

    // Missing span falls back cleanly
    const withoutSpan: ComicScriptDocument = {
      ...doc,
      pages: doc.pages.map((p, pi) =>
        pi === 0
          ? {
              ...p,
              blocks: p.blocks.map((b, bi) =>
                bi === 0 ? { ...b, span: undefined } : b
              ),
            }
          : p
      ),
    }
    expect(
      patchComicScriptBlock(MULTI_PAGE_SCRIPT, withoutSpan, 0, 0, (b) => ({
        ...b,
        tl: "changed",
      }))
    ).toBeNull()

    // Out of bounds
    expect(
      patchComicScriptBlock(MULTI_PAGE_SCRIPT, doc, -1, 0, (b) => b)
    ).toBeNull()
    expect(
      patchComicScriptBlock(MULTI_PAGE_SCRIPT, doc, 0, 99, (b) => b)
    ).toBeNull()
  })

  test("reparseComicScriptIncremental matches full parseComicScript on single-block, orphan, multi-line, emoji, and structural fallback edits", () => {
    const baseDoc = parseComicScript(MULTI_PAGE_SCRIPT)

    // 1. Single-block TL edit with explicit deltaRange (including emoji + multi-line)
    const target = "[n]Mày định làm thật đấy à? 🔥"
    const replacement = "[n]Đã sửa xong 😄\nThêm dòng mới 🇯🇵"
    const idx = MULTI_PAGE_SCRIPT.indexOf(target)
    const next1 =
      MULTI_PAGE_SCRIPT.slice(0, idx) +
      replacement +
      MULTI_PAGE_SCRIPT.slice(idx + target.length)
    const doc1 = reparseComicScriptIncremental(
      MULTI_PAGE_SCRIPT,
      baseDoc,
      next1,
      { start: idx, oldEnd: idx + target.length, newEnd: idx + replacement.length }
    )
    expectFullDocParity(doc1, next1)
    // Earlier orphan block reference is reused without re-parsing
    expect(doc1.orphanBlocks).toBe(baseDoc.orphanBlocks)

    // 2. Clearing TL completely shrinks block.span.end back to `> ...` line
    const tlTarget = "Thật luôn á…?\n%% TN: keep casual %%"
    const tlIdx = next1.indexOf(tlTarget)
    const next2 = next1.slice(0, tlIdx) + next1.slice(tlIdx + tlTarget.length)
    const doc2 = reparseComicScriptIncremental(next1, doc1, next2, {
      start: tlIdx,
      oldEnd: tlIdx + tlTarget.length,
      newEnd: tlIdx,
    })
    expectFullDocParity(doc2, next2)

    // 3. Orphan block edit without explicit deltaRange (uses surrogate-safe diff)
    const next3 = next2.replace("orphan tl 🔥", "orphan updated ✨\nline 2")
    const doc3 = reparseComicScriptIncremental(next2, doc2, next3)
    expectFullDocParity(doc3, next3)

    // 4. Structural fallback: inserting `## Page 99`
    const nextPageInsert = MULTI_PAGE_SCRIPT.replace(
      "[n]Trang hai",
      "[n]Trang hai\n\n## Page 99\n\n### p99_001 `bubble`\n> hi\n\nhi"
    )
    const docPageInsert = reparseComicScriptIncremental(
      MULTI_PAGE_SCRIPT,
      baseDoc,
      nextPageInsert
    )
    expectFullDocParity(docPageInsert, nextPageInsert)
    expect(docPageInsert.pages).toHaveLength(3)

    // 5. Structural fallback: inserting `### p01_999`
    const nextBlockInsert = MULTI_PAGE_SCRIPT.replace(
      "[n]Mày định làm thật đấy à? 🔥",
      "[n]Mày định làm thật đấy à? 🔥\n\n### p01_999 `bubble`\n> new\n\nnew tl"
    )
    const docBlockInsert = reparseComicScriptIncremental(
      MULTI_PAGE_SCRIPT,
      baseDoc,
      nextBlockInsert
    )
    expectFullDocParity(docBlockInsert, nextBlockInsert)
    expect(docBlockInsert.pages[0].blocks).toHaveLength(4)

    // 6. Structural fallback: editing frontmatter
    const nextFm = MULTI_PAGE_SCRIPT.replace("status: done", "status: draft")
    const docFm = reparseComicScriptIncremental(
      MULTI_PAGE_SCRIPT,
      baseDoc,
      nextFm
    )
    expectFullDocParity(docFm, nextFm)
    expect(docFm.frontmatter.status).toBe("draft")

    // 7. Structural fallback: editing `### ` heading line directly
    const nextHeading = MULTI_PAGE_SCRIPT.replace(
      "### p01_001 `bubble`",
      "### p01_001 `free` #skip"
    )
    const docHeading = reparseComicScriptIncremental(
      MULTI_PAGE_SCRIPT,
      baseDoc,
      nextHeading
    )
    expectFullDocParity(docHeading, nextHeading)
    expect(docHeading.pages[0].blocks[0].type).toBe("free")
    expect(docHeading.pages[0].blocks[0].skip).toBe(true)
  })

  test("computeSurrogateSafeDiff converges identically on ASCII, CJK, and emoji without splitting surrogate pairs", () => {
    const cases: Array<[string, string]> = [
      ["hello world", "hello world"],
      ["hello world", "hello brave world"],
      ["abc", ""],
      ["", "abc"],
      ["お前、本当にやる気か？", "お前、マジでやる気か？"],
      ["prefix 😀 suffix", "prefix 😄 suffix"],
      ["😀", "a😀"],
      ["😀", "😀b"],
      ["\uD83D\uDE00", "\uD83C\uDE00"],
      ["a".repeat(500) + "😀🔥" + "b".repeat(500), "a".repeat(500) + "😄🚀" + "b".repeat(500)],
      ["🚀✨🎉", "🚀🔥🎉"],
    ]

    for (const [prev, next] of cases) {
      const patch = computeSurrogateSafeDiff(prev, next)
      if (prev === next) {
        expect(patch).toBeNull()
        continue
      }
      expect(patch).not.toBeNull()
      const { index, remove, insert } = patch!
      const applied = prev.slice(0, index) + insert + prev.slice(index + remove)
      expect(applied).toBe(next)

      // Never split a surrogate pair at deletion start or end in `prev`
      if (index > 0 && index < prev.length) {
        expect(
          isHighSurrogate(prev.charCodeAt(index - 1)) &&
            isLowSurrogate(prev.charCodeAt(index))
        ).toBe(false)
      }
      const removeEnd = index + remove
      if (removeEnd > 0 && removeEnd < prev.length) {
        expect(
          isHighSurrogate(prev.charCodeAt(removeEnd - 1)) &&
            isLowSurrogate(prev.charCodeAt(removeEnd))
        ).toBe(false)
      }
      // Never emit an unpaired leading low surrogate or trailing high surrogate
      if (insert.length > 0) {
        expect(isLowSurrogate(insert.charCodeAt(0))).toBe(false)
        expect(isHighSurrogate(insert.charCodeAt(insert.length - 1))).toBe(false)
      }
    }
  })

  test("structuralRevision stays stable on body-only edits and increments on structural edits", () => {
    const baseDoc = parseComicScript(MULTI_PAGE_SCRIPT)
    expect(typeof baseDoc.structuralRevision).toBe("number")
    const baseRev = baseDoc.structuralRevision!

    // Body-only patchComicScriptBlock keeps structuralRevision identical
    const patchedBody = patchComicScriptBlock(
      MULTI_PAGE_SCRIPT,
      baseDoc,
      0,
      0,
      (b) => ({
        ...b,
        src: "新しい行1\n新しい行2",
        tl: "[n]Updated line 1\nUpdated line 2",
      })
    )
    expect(patchedBody).not.toBeNull()
    expect(patchedBody!.doc.structuralRevision).toBe(baseRev)

    // Body-only reparseComicScriptIncremental keeps structuralRevision identical
    const reparsedBody = reparseComicScriptIncremental(
      patchedBody!.markdown,
      patchedBody!.doc,
      patchedBody!.markdown.replace("Updated line 2", "Updated line 2 ✨\nLine 3")
    )
    expect(reparsedBody.structuralRevision).toBe(baseRev)

    // Heading/type/skip mutation via patchComicScriptBlock increments structuralRevision
    const patchedHeading = patchComicScriptBlock(
      patchedBody!.markdown,
      patchedBody!.doc,
      0,
      1,
      (b) => ({ ...b, type: "bubble", skip: true })
    )
    expect(patchedHeading).not.toBeNull()
    expect(patchedHeading!.doc.structuralRevision).toBeGreaterThan(baseRev)

    // Frontmatter edit via reparseComicScriptIncremental increments structuralRevision
    const fmEdited = reparseComicScriptIncremental(
      MULTI_PAGE_SCRIPT,
      baseDoc,
      MULTI_PAGE_SCRIPT.replace("status: done", "status: draft")
    )
    expect(fmEdited.structuralRevision).toBeGreaterThan(baseRev)

    // Block insertion via reparseComicScriptIncremental increments structuralRevision
    const blockInserted = reparseComicScriptIncremental(
      MULTI_PAGE_SCRIPT,
      baseDoc,
      MULTI_PAGE_SCRIPT.replace(
        "[n]Trang hai",
        "[n]Trang hai\n\n### p02_002 `bubble`\n> hi\n\nhi"
      )
    )
    expect(blockInserted.structuralRevision).toBeGreaterThan(baseRev)

    // Fresh parseComicScript allocates a strictly newer structuralRevision
    const fresh = parseComicScript(MULTI_PAGE_SCRIPT)
    expect(fresh.structuralRevision).toBeGreaterThan(baseRev)
  })

  test("extractDatasetPairs reuses precomputed issues and bounds preview pairs with exact counts", () => {
    const blocks = Array.from({ length: 12 }, (_, idx) => {
      const id = `p01_${String(idx + 1).padStart(3, "0")}`
      if (idx === 2) {
        return `### ${id} \`bubble\` #skip\n> skipped src\n\nskipped tl`
      }
      if (idx === 5) {
        // Only Obsidian comment + embed in TL -> sanitized TL becomes empty -> skipped
        return `### ${id} \`bubble\`\n> comment-only src\n\n%% TN: only comment %% ![[p01.png]]`
      }
      if (idx === 8) {
        // Missing TL -> skipped
        return `### ${id} \`bubble\`\n> missing tl src`
      }
      return `### ${id} \`bubble\`\n> ソース ${idx + 1}\n\n[n]Translation ${idx + 1} %% note %%`
    }).join("\n\n")

    const md = `---\nchapter: ch09\nsrc: ja\ntgt: vi\nstatus: done\n---\n\n## Page 01\n\n${blocks}\n`
    const doc = parseComicScript(md)
    const precomputedIssues = validateComicScript(doc, "chapters/ch09.md")
    expect(precomputedIssues).toEqual([])

    const full = extractDatasetPairs(doc, "chapters/ch09.md")
    const preview = extractDatasetPairs(doc, "chapters/ch09.md", {
      issues: precomputedIssues,
      previewLimit: 6,
    })

    expect(full.eligible).toBe(true)
    expect(full.pairs).toHaveLength(9)
    expect(full.pairCount).toBe(9)
    expect(full.skippedCount).toBe(3)

    expect(preview.eligible).toBe(true)
    expect(preview.pairs).toHaveLength(6)
    expect(preview.pairCount).toBe(9)
    expect(preview.skippedCount).toBe(3)
    expect(preview.pairs).toEqual(full.pairs.slice(0, 6))

    // Passing precomputed issues reuses them verbatim without re-running validation
    const customIssues = [
      {
        severity: "error" as const,
        line: 10,
        message: "Simulated error",
      },
    ]
    const reused = extractDatasetPairs(doc, "chapters/ch09.md", {
      issues: customIssues,
      previewLimit: 6,
    })
    expect(reused.eligible).toBe(true)
    expect(reused.issues).toBe(customIssues)
    expect(reused.pairs).toHaveLength(6)
    expect(reused.pairCount).toBe(9)
    expect(reused.skippedCount).toBe(3)

    // Non-done status remains ineligible while still returning precomputed issues
    const draftDoc = parseComicScript(md.replace("status: done", "status: draft"))
    const gated = extractDatasetPairs(draftDoc, "chapters/ch09.md", {
      issues: customIssues,
      previewLimit: 6,
    })
    expect(gated.eligible).toBe(false)
    expect(gated.issues).toBe(customIssues)
    expect(gated.pairs).toEqual([])
    expect(gated.pairCount).toBe(0)
  })

  test("patchComicScriptBlock canonically normalizes leading/trailing blank lines and whitespace-only TL without falling back", () => {
    let md = MULTI_PAGE_SCRIPT
    let doc = parseComicScript(md)
    const baseRev = doc.structuralRevision!

    const cases: Array<{
      name: string
      pageIndex: number
      blockIndex: number
      rawTl: string
      expectedTl: string
    }> = [
      {
        name: "single trailing newline after pressing Enter",
        pageIndex: 0,
        blockIndex: 0,
        rawTl: "[n]Trailing newline draft 🚀\n",
        expectedTl: "[n]Trailing newline draft 🚀",
      },
      {
        name: "multi-line TL with trailing newline and Vietnamese/CJK/emoji",
        pageIndex: 0,
        blockIndex: 0,
        rawTl: "[n]Dòng đầu tiên 🇯🇵\nDòng thứ hai 👨‍👩‍👧‍👦\n\n",
        expectedTl: "[n]Dòng đầu tiên 🇯🇵\nDòng thứ hai 👨‍👩‍👧‍👦",
      },
      {
        name: "leading and trailing blank lines preserving internal blank line",
        pageIndex: 0,
        blockIndex: 1,
        rawTl: "\n   \nĐoạn 1 😀\n\nĐoạn 2 🔥\n\t\n",
        expectedTl: "Đoạn 1 😀\n\nĐoạn 2 🔥",
      },
      {
        name: "untranslated last block receiving trailing-newline draft",
        pageIndex: 0,
        blockIndex: 2,
        rawTl: "Ầm ầm 💥\n",
        expectedTl: "Ầm ầm 💥",
      },
      {
        name: "whitespace-only TL clears translation canonically",
        pageIndex: 0,
        blockIndex: 1,
        rawTl: "   \n\t\n  ",
        expectedTl: "",
      },
      {
        name: "EOF block trailing newline draft",
        pageIndex: 1,
        blockIndex: 0,
        rawTl: "[n]Trang hai 漢字\n",
        expectedTl: "[n]Trang hai 漢字",
      },
    ]

    for (const c of cases) {
      const patched = patchComicScriptBlock(
        md,
        doc,
        c.pageIndex,
        c.blockIndex,
        (b) => ({ ...b, tl: c.rawTl })
      )
      expect(patched, c.name).not.toBeNull()
      expect(patched!.doc.structuralRevision, c.name).toBe(baseRev)
      expect(
        patched!.doc.pages[c.pageIndex].blocks[c.blockIndex].tl,
        c.name
      ).toBe(c.expectedTl)

      const { index, remove, insert } = patched!.patch
      expect(
        md.slice(0, index) + insert + md.slice(index + remove),
        c.name
      ).toBe(patched!.markdown)

      expectFullDocParity(patched!.doc, patched!.markdown)
      md = patched!.markdown
      doc = patched!.doc
    }

    // Structural headings or CR inside leading/trailing blank TL still safely return null
    expect(
      patchComicScriptBlock(md, doc, 0, 0, (b) => ({
        ...b,
        tl: "\n## Page 99\n",
      }))
    ).toBeNull()
    expect(
      patchComicScriptBlock(md, doc, 0, 0, (b) => ({
        ...b,
        tl: "\n### p99_001 `bubble`\n",
      }))
    ).toBeNull()
    expect(
      patchComicScriptBlock(md, doc, 0, 0, (b) => ({
        ...b,
        tl: "\n# Title\n",
      }))
    ).toBeNull()
    expect(
      patchComicScriptBlock(md, doc, 0, 0, (b) => ({
        ...b,
        tl: "\n---\n",
      }))
    ).toBeNull()
    expect(
      patchComicScriptBlock(md, doc, 0, 0, (b) => ({
        ...b,
        tl: "line\r\n",
      }))
    ).toBeNull()
  })

  test("reparseComicScriptIncremental preserves structuralRevision and exact parity across trailing blank-line edits", () => {
    // 1. Post-Enter multiline typing at the end of a mid-page block (step-by-step Enter then typing)
    let md = MULTI_PAGE_SCRIPT
    let doc = parseComicScript(md)
    const baseRev = doc.structuralRevision!

    const b0End = doc.pages[0].blocks[0].span!.end
    // Step 1a: Press Enter at end of block 0 TL
    const afterEnter = md.slice(0, b0End) + "\n" + md.slice(b0End)
    doc = reparseComicScriptIncremental(md, doc, afterEnter, {
      start: b0End,
      oldEnd: b0End,
      newEnd: b0End + 1,
    })
    md = afterEnter
    expect(doc.structuralRevision).toBe(baseRev)
    expect(doc.pages[0].blocks[0].span!.end).toBe(b0End)
    expectFullDocParity(doc, md)

    // Step 1b: Type second line in the newly opened trailing blank line (start > block.span.end)
    const line2Text = "Dòng thứ hai 🇯🇵👨‍👩‍👧‍👦"
    const insertAt = b0End + 1
    const afterLine2 = md.slice(0, insertAt) + line2Text + md.slice(insertAt)
    doc = reparseComicScriptIncremental(md, doc, afterLine2, {
      start: insertAt,
      oldEnd: insertAt,
      newEnd: insertAt + line2Text.length,
    })
    md = afterLine2
    expect(doc.structuralRevision).toBe(baseRev)
    expect(doc.pages[0].blocks[0].tl).toBe(
      `[n]Mày định làm thật đấy à? 🔥\n${line2Text}`
    )
    expectFullDocParity(doc, md)

    // Step 1c: Repeat post-Enter typing WITHOUT explicit deltaRange (computeSurrogateSafeDiff path)
    const beforeImplicit = md
    const afterImplicitEnter = beforeImplicit.replace(
      `${line2Text}\n\n### p01_002`,
      `${line2Text}\n\n\n### p01_002`
    )
    doc = reparseComicScriptIncremental(beforeImplicit, doc, afterImplicitEnter)
    md = afterImplicitEnter
    expect(doc.structuralRevision).toBe(baseRev)
    expectFullDocParity(doc, md)

    const afterImplicitType = md.replace(
      `${line2Text}\n\n\n### p01_002`,
      `${line2Text}\n\nDòng 3 漢字 😀\n### p01_002`
    )
    doc = reparseComicScriptIncremental(md, doc, afterImplicitType)
    md = afterImplicitType
    expect(doc.structuralRevision).toBe(baseRev)
    expectFullDocParity(doc, md)

    // 2. Starting a first translation on the blank line below `>` in an untranslated last block of Page 01
    const lastBlockP1 = doc.pages[0].blocks[2]
    const lastBlockP1End = lastBlockP1.span!.end
    expect(doc.pages[0].span!.end).toBe(lastBlockP1End)

    // 2a: Add a blank line in the trailing gap -> page.span.end stays anchored to lastNonBlankEnd
    const p1BlankAt = lastBlockP1End + 1
    const afterP1Blank = md.slice(0, p1BlankAt) + "\n" + md.slice(p1BlankAt)
    doc = reparseComicScriptIncremental(md, doc, afterP1Blank, {
      start: p1BlankAt,
      oldEnd: p1BlankAt,
      newEnd: p1BlankAt + 1,
    })
    md = afterP1Blank
    expect(doc.structuralRevision).toBe(baseRev)
    expect(doc.pages[0].blocks[2].span!.end).toBe(lastBlockP1End)
    expect(doc.pages[0].span!.end).toBe(lastBlockP1End)
    expectFullDocParity(doc, md)

    // 2b: Type first translation on the blank line below `> ドゴォォン` -> block & page span grow
    const firstTl = "RẦM!! 💥"
    const p1TypeAt = lastBlockP1End + 2
    const afterFirstTl = md.slice(0, p1TypeAt) + firstTl + md.slice(p1TypeAt)
    doc = reparseComicScriptIncremental(md, doc, afterFirstTl, {
      start: p1TypeAt,
      oldEnd: p1TypeAt,
      newEnd: p1TypeAt + firstTl.length,
    })
    md = afterFirstTl
    expect(doc.structuralRevision).toBe(baseRev)
    expect(doc.pages[0].blocks[2].tl).toBe(firstTl)
    expect(doc.pages[0].span!.end).toBe(doc.pages[0].blocks[2].span!.end)
    expectFullDocParity(doc, md)

    // 2c: Delete that translation back to blank -> block & page span shrink back to `> ドゴォォン`
    const afterDeleteFirstTl =
      md.slice(0, p1TypeAt) + md.slice(p1TypeAt + firstTl.length)
    doc = reparseComicScriptIncremental(md, doc, afterDeleteFirstTl, {
      start: p1TypeAt,
      oldEnd: p1TypeAt + firstTl.length,
      newEnd: p1TypeAt,
    })
    md = afterDeleteFirstTl
    expect(doc.structuralRevision).toBe(baseRev)
    expect(doc.pages[0].blocks[2].tl).toBe("")
    expect(doc.pages[0].span!.end).toBe(lastBlockP1End)
    expectFullDocParity(doc, md)

    // 2d: Untranslated block first translation WITHOUT explicit deltaRange (diff slides onto `## Page 02`)
    const afterImplicitUntranslated = md.replace(
      "> ドゴォォン\n\n\n## Page 02",
      "> ドゴォォン\n\nĐùng đoàng ✨\n## Page 02"
    )
    doc = reparseComicScriptIncremental(md, doc, afterImplicitUntranslated)
    md = afterImplicitUntranslated
    expect(doc.structuralRevision).toBe(baseRev)
    expect(doc.pages[0].blocks[2].tl).toBe("Đùng đoàng ✨")
    expectFullDocParity(doc, md)

    // 3. Last-block-of-page blank-line edits at EOF (typing on trailing blank line at EOF)
    const eofPos = md.length
    const eofText = "Dòng cuối EOF 🔥"
    const afterEofType = md + eofText
    doc = reparseComicScriptIncremental(md, doc, afterEofType, {
      start: eofPos,
      oldEnd: eofPos,
      newEnd: eofPos + eofText.length,
    })
    md = afterEofType
    expect(doc.structuralRevision).toBe(baseRev)
    expect(doc.pages[1].blocks[0].tl).toBe(`[n]Trang hai\n${eofText}`)
    expect(doc.pages[1].span!.end).toBe(doc.pages[1].blocks[0].span!.end)
    expectFullDocParity(doc, md)

    // Add trailing blank lines at EOF and delete one -> page.span.end remains anchored
    const eofLastNonBlank = doc.pages[1].span!.end
    const afterEofBlank = md + "\n   \t\n"
    doc = reparseComicScriptIncremental(md, doc, afterEofBlank)
    md = afterEofBlank
    expect(doc.structuralRevision).toBe(baseRev)
    expect(doc.pages[1].span!.end).toBe(eofLastNonBlank)
    expectFullDocParity(doc, md)

    // Type inside a space/tab trailing blank line at EOF
    const spaceLinePos = md.lastIndexOf("\t")
    const afterSpaceLineType =
      md.slice(0, spaceLinePos) + "Sau khoảng trắng" + md.slice(spaceLinePos + 1)
    doc = reparseComicScriptIncremental(md, doc, afterSpaceLineType, {
      start: spaceLinePos,
      oldEnd: spaceLinePos + 1,
      newEnd: spaceLinePos + "Sau khoảng trắng".length,
    })
    md = afterSpaceLineType
    expect(doc.structuralRevision).toBe(baseRev)
    expectFullDocParity(doc, md)
  })

  test("reparseComicScriptIncremental handles orphan-block blank-line edits (mid-orphan, before Page 1, after non-page H2, and EOF)", () => {
    const scriptWithOrphans = `---
chapter: ch08
src: ja
tgt: vi
status: done
---

### o01 \`bubble\`
> orphan one

tl one

### o02 \`bubble\`
> orphan two

## Page 01
![[p01.png]]

### p01_001 \`bubble\`
> page src

page tl

## Notes
Non-page note line

### o03 \`free\`
> trailing orphan
`
    let md = scriptWithOrphans
    let doc = parseComicScript(md)
    const baseRev = doc.structuralRevision!

    // 1. Mid-orphan blank-line edit (between o01 and o02)
    const o01End = doc.orphanBlocks[0].span!.end
    const o01InsertAt = o01End + 1
    const next1 = md.slice(0, o01InsertAt) + "tl one line 2\n" + md.slice(o01InsertAt)
    doc = reparseComicScriptIncremental(md, doc, next1, {
      start: o01InsertAt,
      oldEnd: o01InsertAt,
      newEnd: o01InsertAt + "tl one line 2\n".length,
    })
    md = next1
    expect(doc.structuralRevision).toBe(baseRev)
    expect(doc.orphanBlocks[0].tl).toBe("tl one\ntl one line 2")
    expectFullDocParity(doc, md)

    // 2. Last orphan before Page 01 (typing first TL in blank line below o02)
    const o02End = doc.orphanBlocks[1].span!.end
    const o02InsertAt = o02End + 1
    const next2 = md.slice(0, o02InsertAt) + "orphan two tl 😀\n" + md.slice(o02InsertAt)
    doc = reparseComicScriptIncremental(md, doc, next2, {
      start: o02InsertAt,
      oldEnd: o02InsertAt,
      newEnd: o02InsertAt + "orphan two tl 😀\n".length,
    })
    md = next2
    expect(doc.structuralRevision).toBe(baseRev)
    expect(doc.orphanBlocks[1].tl).toBe("orphan two tl 😀")
    expectFullDocParity(doc, md)

    // 3. Blank-line edit on last block of Page 01 strictly BEFORE `## Notes` stays incremental
    const p01End = doc.pages[0].blocks[0].span!.end
    const p01InsertAt = p01End + 1
    const next3 = md.slice(0, p01InsertAt) + "page tl line 2\n" + md.slice(p01InsertAt)
    doc = reparseComicScriptIncremental(md, doc, next3, {
      start: p01InsertAt,
      oldEnd: p01InsertAt,
      newEnd: p01InsertAt + "page tl line 2\n".length,
    })
    md = next3
    expect(doc.structuralRevision).toBe(baseRev)
    expect(doc.pages[0].blocks[0].tl).toBe("page tl\npage tl line 2")
    expectFullDocParity(doc, md)

    // 4. Orphan block after `## Notes` at EOF (typing on trailing blank line at EOF)
    const o03Eof = md.length
    const next4 = md + "trailing orphan tl 🔥\n"
    doc = reparseComicScriptIncremental(md, doc, next4, {
      start: o03Eof,
      oldEnd: o03Eof,
      newEnd: o03Eof + "trailing orphan tl 🔥\n".length,
    })
    md = next4
    expect(doc.structuralRevision).toBe(baseRev)
    expect(doc.orphanBlocks[2].tl).toBe("trailing orphan tl 🔥")
    expectFullDocParity(doc, md)

    // 5. Editing inside the non-page `## Notes` section MUST fall back to full parse (non-blank gap)
    const notePos = md.indexOf("Non-page note line") + "Non-page note line".length
    const nextNote = md.slice(0, notePos) + " updated" + md.slice(notePos)
    const noteDoc = reparseComicScriptIncremental(md, doc, nextNote, {
      start: notePos,
      oldEnd: notePos,
      newEnd: notePos + " updated".length,
    })
    expect(noteDoc.structuralRevision).toBeGreaterThan(baseRev)
    expectFullDocParity(noteDoc, nextNote)
  })

  test("reparseComicScriptIncremental safely falls back on structural gap edits, pre-block edits, and CRLF", () => {
    const baseDoc = parseComicScript(MULTI_PAGE_SCRIPT)
    const baseRev = baseDoc.structuralRevision!
    const p1LastEnd = baseDoc.pages[0].blocks[2].span!.end
    const gapPos = p1LastEnd + 1

    const structuralGapInserts = [
      "## Page 99\n",
      "### p01_999 `bubble`\n> hi\n",
      "---\n",
      "# Chapter Heading\n",
      "line with cr\r\n",
    ]

    for (const inserted of structuralGapInserts) {
      const nextMd =
        MULTI_PAGE_SCRIPT.slice(0, gapPos) +
        inserted +
        MULTI_PAGE_SCRIPT.slice(gapPos)
      const nextDoc = reparseComicScriptIncremental(
        MULTI_PAGE_SCRIPT,
        baseDoc,
        nextMd,
        {
          start: gapPos,
          oldEnd: gapPos,
          newEnd: gapPos + inserted.length,
        }
      )
      expect(nextDoc.structuralRevision, inserted).toBeGreaterThan(baseRev)
      expectFullDocParity(nextDoc, nextMd)
    }

    // Edit strictly before the first block (preamble before Page 01 & inside empty page header)
    const noOrphanScript = `---
chapter: ch09
src: ja
tgt: vi
status: draft
---

## Page 01
![[p01.png]]

## Page 02
![[p02.png]]

### p02_001 \`bubble\`
> hi
`
    const noOrphanDoc = parseComicScript(noOrphanScript)
    const noOrphanRev = noOrphanDoc.structuralRevision!

    // Before Page 01 (preamble blank line)
    const preamblePos = noOrphanScript.indexOf("\n## Page 01")
    const withPreamble =
      noOrphanScript.slice(0, preamblePos) +
      "Preamble text\n" +
      noOrphanScript.slice(preamblePos)
    const preambleDoc = reparseComicScriptIncremental(
      noOrphanScript,
      noOrphanDoc,
      withPreamble,
      {
        start: preamblePos,
        oldEnd: preamblePos,
        newEnd: preamblePos + "Preamble text\n".length,
      }
    )
    expect(preambleDoc.structuralRevision).toBeGreaterThan(noOrphanRev)
    expectFullDocParity(preambleDoc, withPreamble)

    // Inside Page 01 (which has zero blocks)
    const emptyPagePos = noOrphanScript.indexOf("\n## Page 02")
    const withPage01Text =
      noOrphanScript.slice(0, emptyPagePos) +
      "Stray page text\n" +
      noOrphanScript.slice(emptyPagePos)
    const emptyPageDoc = reparseComicScriptIncremental(
      noOrphanScript,
      noOrphanDoc,
      withPage01Text,
      {
        start: emptyPagePos,
        oldEnd: emptyPagePos,
        newEnd: emptyPagePos + "Stray page text\n".length,
      }
    )
    expect(emptyPageDoc.structuralRevision).toBeGreaterThan(noOrphanRev)
    expectFullDocParity(emptyPageDoc, withPage01Text)

    // Inside Page 02 header before first block
    const p2HeaderPos = noOrphanScript.indexOf("\n### p02_001")
    const withP2HeaderText =
      noOrphanScript.slice(0, p2HeaderPos) +
      "Header note\n" +
      noOrphanScript.slice(p2HeaderPos)
    const p2HeaderDoc = reparseComicScriptIncremental(
      noOrphanScript,
      noOrphanDoc,
      withP2HeaderText,
      {
        start: p2HeaderPos,
        oldEnd: p2HeaderPos,
        newEnd: p2HeaderPos + "Header note\n".length,
      }
    )
    expect(p2HeaderDoc.structuralRevision).toBeGreaterThan(noOrphanRev)
    expectFullDocParity(p2HeaderDoc, withP2HeaderText)
  })
})
