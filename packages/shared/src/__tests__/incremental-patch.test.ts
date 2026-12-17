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

    // Trailing blank line in TL falls back cleanly
    expect(
      patchComicScriptBlock(MULTI_PAGE_SCRIPT, doc, 0, 0, (b) => ({
        ...b,
        tl: "trailing newline\n",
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
})
