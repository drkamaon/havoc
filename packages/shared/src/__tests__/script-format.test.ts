import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, test } from "vitest"
import {
  extractDatasetPairs,
  importLegacyScript,
  importLegacyScriptWithMetadata,
  isComicScript,
  parseComicScript,
  parseFrontmatter,
  patchComicScriptBlock,
  sanitizeText,
  serializeComicScript,
  shiftValidationIssuesIncremental,
  validateComicScript,
} from "../script-format.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SPEC_DEMO_DIR = path.resolve(__dirname, "../../../../.spec/demo")

const legacyLanguages = { chapter: "ch14", srcLang: "ja", tgtLang: "vi" }

test.each([
  { srcLang: "ja-JP", tgtLang: "vi-VN", sourceSection: "ja", targetSection: "vi" },
  { srcLang: "ja", tgtLang: "vi", sourceSection: "ja-JP", targetSection: "vi-VN" },
])("matches $srcLang and $tgtLang to {$sourceSection} and {$targetSection}", ({
  srcLang, tgtLang, sourceSection, targetSection,
}) => {
  const options = {
    ...legacyLanguages,
    srcLang,
    tgtLang,
    srcText: "{" + sourceSection + "}\n一\n{" + targetSection + "}\nMột",
  }
  const result = importLegacyScriptWithMetadata(options)
  expect(result.pages[0].blocks).toEqual([
    expect.objectContaining({ src: "一", tl: "Một" }),
  ])
  expect(result.unusedLanguageTags).toEqual([])
  expect(result.markdown).toBe(importLegacyScript(options))
})

test("prefers exact labels and reports ambiguous populated sections without reusing a section", () => {
  const result = importLegacyScriptWithMetadata({
    ...legacyLanguages,
    srcLang: "ja-JP",
    tgtLang: "ja",
    srcText: "{ja}\n一\n{ja-Osaka}\n二\n{ja-Kyoto}\n三\n{en}",
  })
  expect(result.pages[0].blocks).toEqual([
    expect.objectContaining({ src: "", tl: "一" }),
  ])
  expect(result.unusedLanguageTags).toEqual(["ja-osaka", "ja-kyoto"])
})

test("a lone named target section leaves the source empty", () => {
  const result = importLegacyScriptWithMetadata({
    ...legacyLanguages,
    srcText: "{vi}\nXin chào",
  })
  expect(result.pages[0].blocks).toEqual([
    expect.objectContaining({ src: "", tl: "Xin chào" }),
  ])
  expect(extractDatasetPairs(result.markdown.replace("status: draft", "status: done")))
    .toMatchObject({ eligible: false, pairs: [] })
})

test("repeated page markers append both languages' lines in input order", () => {
  const result = importLegacyScriptWithMetadata({
    ...legacyLanguages,
    srcText: "==01\nA\n==02\nC\n==01\nB",
    tlText: "==01 X\n==02 Z\n==01 Y\n==01\nExtra",
  })
  expect(result.pages.map((page) => page.pageNumber)).toEqual([1, 2])
  expect(result.pages[0].blocks.map(({ id, src, tl }) => [id, src, tl])).toEqual([
    ["p01_001", "A", "X"],
    ["p01_002", "B", "Y"],
    ["p01_003", "", "Extra"],
  ])
})

test.each([
  { srcText: "A\nB", tlText: "[n]A\n[n] %% note %%", code: "MISSING_TRANSLATION" },
  { srcText: "A", tlText: "[n]A\nExtra", code: "MISSING_SOURCE" },
])("blocks dataset export for $code until the pair is repaired", ({ srcText, tlText, code }) => {
  const markdown = importLegacyScript({ ...legacyLanguages, srcText, tlText })
    .replace("status: draft", "status: done")
  const doc = parseComicScript(markdown)
  const issues = validateComicScript(doc)
  expect(issues).toEqual([expect.objectContaining({ code, blockId: "p01_002" })])
  expect(extractDatasetPairs(doc, undefined, { issues })).toMatchObject({
    eligible: false,
    pairs: [],
  })
  const fixed = patchComicScriptBlock(markdown, doc, 0, 1, (block) => ({
    ...block,
    src: "B",
    tl: "[n]Extra",
  }))!
  expect(shiftValidationIssuesIncremental(doc, fixed.doc, issues)).toBeNull()
  expect(extractDatasetPairs(fixed.doc)).toMatchObject({
    eligible: true,
    pairs: [{ tl: "[n]A" }, { tl: "[n]Extra" }],
  })
})

test("an uneven legacy import flags untranslated source and blocks dataset export until repaired", () => {
  const markdown = importLegacyScript({
    chapter: "ch14",
    srcLang: "ja",
    tgtLang: "vi",
    srcText: "{ja}\n一\n二\n{vi}\nMột",
  }).replace("status: draft", "status: done")
  const doc = parseComicScript(markdown)
  const issues = validateComicScript(doc)
  expect(issues).toEqual(validateComicScript(markdown))
  expect(issues).toEqual([
    expect.objectContaining({ code: "MISSING_TRANSLATION", blockId: "p01_002" }),
  ])
  expect(extractDatasetPairs(doc)).toMatchObject({ eligible: false, pairs: [], issues })

  const fixed = patchComicScriptBlock(markdown, doc, 0, 1, (block) => ({
    ...block,
    tl: "Hai",
  }))!
  expect(shiftValidationIssuesIncremental(doc, fixed.doc, issues)).toBeNull()
  expect(shiftValidationIssuesIncremental(fixed.doc, doc, [])).toBeNull()
  expect(validateComicScript(fixed.doc)).toEqual([])
  expect(extractDatasetPairs(fixed.doc)).toMatchObject({ eligible: true, pairCount: 2 })
})

const REFERENCE_SCRIPT = `---
chapter: ch01
src: ja
tgt: vi
status: draft
tags:
  - comic-tl
---

## Page 01
![[p01.png]]

### p01_001 \`bubble\`
> お前、本当に
> やる気か？

Mày định làm thật đấy à?

### p01_002 \`free\`
> マジかよ…

Thật luôn á…?
%% TN: keep casual tone here %%

### p01_003 \`free\` #skip
> ドゴォォン
`

describe("script-format", () => {
  test("parses and round-trips reference script", () => {
    expect(isComicScript(REFERENCE_SCRIPT)).toBe(true)
    const doc = parseComicScript(REFERENCE_SCRIPT)
    expect(doc.frontmatter.chapter).toBe("ch01")
    expect(doc.frontmatter.src).toBe("ja")
    expect(doc.frontmatter.tgt).toBe("vi")
    expect(doc.frontmatter.status).toBe("draft")
    expect(doc.pages).toHaveLength(1)
    expect(doc.pages[0].imageEmbed).toBe("p01.png")
    expect(doc.pages[0].blocks).toHaveLength(3)
    expect(doc.pages[0].blocks[0]).toMatchObject({
      id: "p01_001",
      type: "bubble",
      skip: false,
      src: "お前、本当に\nやる気か？",
      tl: "Mày định làm thật đấy à?",
    })
    expect(doc.pages[0].blocks[2]).toMatchObject({
      id: "p01_003",
      type: "free",
      skip: true,
      src: "ドゴォォン",
      tl: "",
    })

    const reserialized = serializeComicScript(doc)
    const reparsed = parseComicScript(reserialized)
    expect(reparsed.pages[0].blocks).toEqual(
      doc.pages[0].blocks.map((b, i) => ({
        ...b,
        line: reparsed.pages[0].blocks[i].line,
      }))
    )
  })

  test("preserves blank lines in SRC with bare > and literal > inside TL", () => {
    const md = `---
chapter: ch02
src: ja
tgt: en
status: done
---

## Page 01

### p01_001 \`bubble\`
> Line one
>
> Line three

First paragraph of TL.
> Literal quote inside TL
`
    const doc = parseComicScript(md)
    const block = doc.pages[0].blocks[0]
    expect(block.src).toBe("Line one\n\nLine three")
    expect(block.tl).toBe("First paragraph of TL.\n> Literal quote inside TL")

    const roundTrip = parseComicScript(serializeComicScript(doc))
    expect(roundTrip.pages[0].blocks[0].src).toBe("Line one\n\nLine three")
    expect(roundTrip.pages[0].blocks[0].tl).toBe(
      "First paragraph of TL.\n> Literal quote inside TL"
    )
  })

  test("validates missing keys, invalid status, duplicate IDs, and malformed headings", () => {
    const broken = `---
chapter: ch01
src: ja
status: review
---

## Page 01

### p01_001 \`bubble\`
> A

a

### p01_001 \`free\`
> B

b

### bad heading with spaces
> C

c
`
    const issues = validateComicScript(broken, "ch01.md")
    const messages = issues.map((i) => i.message)
    expect(messages.some((m) => m.includes("'tgt'"))).toBe(true)
    expect(messages.some((m) => m.includes("Invalid frontmatter status"))).toBe(true)
    expect(messages.some((m) => m.includes("Duplicate block ID 'p01_001'"))).toBe(true)
    expect(messages.some((m) => m.includes("Malformed block heading"))).toBe(true)
  })

  test("enforces status: done gate, #skip filtering, and sanitization", () => {
    const draftResult = extractDatasetPairs(REFERENCE_SCRIPT)
    expect(draftResult.eligible).toBe(false)
    expect(draftResult.pairs).toEqual([])

    const doneMd = REFERENCE_SCRIPT.replace("status: draft", "status: done").replace(
      "Thật luôn á…?",
      "[[Character|Thật]] luôn [[á]]…?\n![[inline.png]]"
    )
    const doneResult = extractDatasetPairs(doneMd)
    expect(doneResult.eligible).toBe(true)
    expect(doneResult.skippedCount).toBe(1)
    expect(doneResult.pairs).toEqual([
      {
        id: "p01_001",
        src: "お前、本当に\nやる気か？",
        tl: "Mày định làm thật đấy à?",
      },
      {
        id: "p01_002",
        src: "マジかよ…",
        tl: "Thật luôn á…?",
      },
    ])

    expect(sanitizeText("%% note %%\n[[page|Alias]] [[Plain]]\n![[img.png]]", "tl")).toBe(
      "Alias Plain"
    )
  })

  test("imports legacy ==01 paired scripts and {ja}/{vi} oneshots", () => {
    const srcText = readFileSync(
      path.join(SPEC_DEMO_DIR, "script/multiple chapters/exhibit 1/text.txt"),
      "utf8"
    )
    const tlText = readFileSync(
      path.join(SPEC_DEMO_DIR, "script/multiple chapters/exhibit 1/text2.txt"),
      "utf8"
    )
    const converted = importLegacyScript({
      chapter: "exhibit-1",
      srcLang: "ja",
      tgtLang: "vi",
      srcText,
      tlText,
      imageExt: "jpg",
    })
    expect(validateComicScript(converted).map(({ code, blockId }) => [code, blockId]))
      .toEqual([
        ...["p02_004", "p08_007", "p08_008", "p11_007", "p11_008", "p15_012", "p20_009"]
          .map((id) => ["MISSING_TRANSLATION", id]),
        ["MISSING_SOURCE", "p22_002"],
      ])
    const parsed = parseComicScript(converted)
    expect(parsed.pages.length).toBeGreaterThan(10)
    expect(parsed.pages[0].imageEmbed).toBe("p01.jpg")
    expect(parsed.pages[0].blocks[0].tl).toContain("Kei")

    const oneshot = readFileSync(
      path.join(SPEC_DEMO_DIR, "script/oneshots/new/172.txt"),
      "utf8"
    )
    const convertedOneshot = importLegacyScript({
      chapter: "172",
      srcLang: "ja",
      tgtLang: "vi",
      srcText: oneshot,
    })
    expect(validateComicScript(convertedOneshot)).toEqual([
      expect.objectContaining({ code: "MISSING_SOURCE", blockId: "p01_012" }),
    ])
    const parsedOneshot = parseComicScript(convertedOneshot)
    expect(parsedOneshot.pages[0].blocks.length).toBeGreaterThan(5)
  })

  test("parseFrontmatter matches parseComicScript across BOM, line endings, fences, and invalid YAML", () => {
    const cases: Array<{ name: string; input: string }> = [
      {
        name: "BOM + valid LF frontmatter",
        input: "\uFEFF---\nchapter: ch01\nsrc: ja\ntgt: vi\n---\n\nHello\nWorld",
      },
      {
        name: "BOM + plain note without frontmatter",
        input: "\uFEFF# Plain Note\nJust text\n",
      },
      {
        name: "CRLF frontmatter and body",
        input: "---\r\nchapter: ch02\r\nsrc: ja\r\n---\r\n\r\nLine 1\r\nLine 2\r\n",
      },
      {
        name: "lone CR frontmatter and body",
        input: "---\rchapter: ch03\r---\rBody 1\rBody 2",
      },
      {
        name: "trailing spaces and tabs on fences",
        input: "---  \t \nchapter: ch04\n---   \t\nBody after fence",
      },
      {
        name: "empty frontmatter block",
        input: "---\n---\nBody text",
      },
      {
        name: "closing fence at EOF with no trailing newline",
        input: "---\nchapter: ch05\n---",
      },
      {
        name: "closing fence with single trailing newline",
        input: "---\nchapter: ch06\n---\n",
      },
      {
        name: "unterminated single-line fence",
        input: "---",
      },
      {
        name: "unterminated fence with trailing newline",
        input: "---\n",
      },
      {
        name: "unterminated fence with blank lines",
        input: "---\n\n",
      },
      {
        name: "unterminated frontmatter with key-value body",
        input: "---\nchapter: ch07\nstill open\n",
      },
      {
        name: "unterminated CRLF frontmatter",
        input: "---\r\nchapter: ch08\r\nstill open",
      },
      {
        name: "malformed YAML syntax",
        input: "---\nchapter: [unclosed\n---\nBody",
      },
      {
        name: "non-mapping YAML array",
        input: "---\n- alpha\n- beta\n---\nBody",
      },
      {
        name: "non-mapping YAML scalar",
        input: "---\njust a string\n---\nBody",
      },
      {
        name: "plain note with horizontal rule",
        input: "# Note\n\n---\n\nParagraph",
      },
      {
        name: "frontmatter followed by horizontal rule in body",
        input: "---\nchapter: ch09\n---\n\nIntro\n\n---\n\nOutro",
      },
    ]

    for (const { name, input } of cases) {
      const fm = parseFrontmatter(input)
      const doc = parseComicScript(input)
      expect(fm.hasFrontmatter, `${name}: hasFrontmatter`).toBe(doc.hasFrontmatter)
      expect(fm.frontmatter, `${name}: frontmatter`).toEqual(doc.frontmatter)
      expect(fm.rawFrontmatter, `${name}: rawFrontmatter`).toBe(doc.rawFrontmatter)
      expect(fm.body, `${name}: body`).toBe((doc.bodyLines ?? []).join("\n"))
      expect(fm.bodyStartLine, `${name}: bodyStartLine`).toBe(doc.bodyStartLine)
      expect(fm.error, `${name}: error`).toBe(doc.frontmatterError)
    }
  })

  test("isComicScript accepts ParsedFrontmatter and detects block headings accurately", () => {
    const withChapter = "---\nchapter: ch01\n---\n\nPlain body"
    expect(isComicScript(parseFrontmatter(withChapter))).toBe(true)
    expect(isComicScript(withChapter)).toBe(true)

    const withLangPair = "---\nsrc: ja\ntgt: en\n---\n\nPlain body"
    expect(isComicScript(parseFrontmatter(withLangPair))).toBe(true)

    const headingAtStart = "### p01_001 `bubble`\n> Hi\n\nHello"
    expect(isComicScript(parseFrontmatter(headingAtStart))).toBe(true)
    expect(isComicScript(headingAtStart)).toBe(true)

    const headingAfterNewline = "## Page 01\n\n### p01_002 `free` #skip\n> SFX"
    expect(isComicScript(parseFrontmatter(headingAfterNewline))).toBe(true)

    const inlineNotHeading = "Prose mentioning ### p01_001 `bubble` inline\nNext line"
    expect(isComicScript(parseFrontmatter(inlineNotHeading))).toBe(false)
    expect(isComicScript(inlineNotHeading)).toBe(false)

    const h4AndMalformed = "#### p01_001 `bubble`\n### malformed heading with spaces\n"
    expect(isComicScript(parseFrontmatter(h4AndMalformed))).toBe(false)

    const plainWithFrontmatter = "---\ntitle: Glossary\ntags:\n  - ref\n---\n\n# Glossary\n"
    expect(isComicScript(parseFrontmatter(plainWithFrontmatter))).toBe(false)
  })

  test("importLegacyScriptWithMetadata matches importLegacyScript and parseComicScript line roles", () => {
    const cases = [
      {
        name: "equals-page paired",
        options: {
          chapter: "ch02",
          srcLang: "ja",
          tgtLang: "vi",
          srcText: "==01\n対話1\n対話2\n==02\n次ページ",
          tlText: "==01\n[n]Xin chào\n==02\n[n]Trang tiếp",
          imageExt: "jpg",
        },
      },
      {
        name: "braced oneshot",
        options: {
          chapter: "oneshot",
          srcLang: "ja",
          tgtLang: "vi",
          srcText: "{ja}\nはじめまして\nよろしく\n{vi}\nRất vui được gặp",
        },
      },
      {
        name: "plain fallback lines",
        options: {
          chapter: "ch03",
          srcLang: "ja",
          tgtLang: "en",
          srcText: "一行目\n二行目",
          tlText: "First line\nSecond line",
        },
      },
    ]

    for (const { name, options } of cases) {
      const legacyMarkdown = importLegacyScript(options)
      const meta = importLegacyScriptWithMetadata(options)

      expect(meta.markdown, `${name}: markdown`).toBe(legacyMarkdown)
      expect(meta.lines, `${name}: lines`).toEqual(legacyMarkdown.split("\n"))
      expect(meta.lineRoles.length, `${name}: lineRoles length`).toBe(
        meta.lines.length
      )

      const parsed = parseComicScript(meta.markdown)
      const expectedRoles: Array<"src" | "tl" | null> = new Array(
        meta.lines.length
      ).fill(null)
      for (const page of parsed.pages) {
        for (const block of page.blocks) {
          const srcCount = block.src.split("\n").length
          for (let i = 0; i < srcCount; i++) {
            expectedRoles[block.line + i] = "src"
          }
          if (block.tl) {
            const tlStart = block.line + srcCount + 1
            for (let i = 0; i < block.tl.split("\n").length; i++) {
              expectedRoles[tlStart + i] = "tl"
            }
          }
        }
      }

      expect(meta.lineRoles, `${name}: lineRoles vs parseComicScript`).toEqual(
        expectedRoles
      )
    }
  })
})

describe("Batch 1B: lossless split writes", () => {
  test("preserves invalid YAML frontmatter verbatim in serializeComicScript", () => {
    const input = [
      "---",
      "source: raw, unquoted: bad",
      "credits: Alice, Bob",
      "status: draft",
      "---",
      "",
      "## Page 01",
      "",
      "### p01-b01 `bubble`",
      "> Hello",
      "",
      "Hi",
      "",
    ].join("\n")

    const doc = parseComicScript(input)
    expect(doc.frontmatterError).toBeTruthy()
    const out = serializeComicScript(doc)
    expect(out).toContain("source: raw, unquoted: bad")
    expect(out).toContain("credits: Alice, Bob")
    expect(out).toContain("status: draft")
    expect(out).not.toContain("---\n{}\n---")
  })

  test("does not prepend {} frontmatter for unclosed frontmatter", () => {
    const input = [
      "---",
      "source: ch1",
      "credits: Alice",
      "status: draft",
      "",
      "## Page 01",
      "",
      "### p01-b01 `bubble`",
      "> Hello",
      "",
      "Hi",
      "",
    ].join("\n")

    const doc = parseComicScript(input)
    expect(doc.frontmatterError).toMatch(/Unterminated/i)
    const out = serializeComicScript(doc)
    expect(out).not.toContain("---\n{}\n---")
    expect(out.startsWith("---\nsource: ch1")).toBe(true)
  })

  test("preserves closed invalid YAML even when the error message contains 'Unterminated'", () => {
    const input = [
      "---",
      'source: "Unterminated quote',
      "credits: Alice, Bob",
      "status: draft",
      "---",
      "",
      "## Page 01",
      "",
      "### p01-b01 `bubble`",
      "> Hello",
      "",
      "Hi",
      "",
    ].join("\n")

    const doc = parseComicScript(input)
    expect(doc.frontmatterError).toBeTruthy()
    expect(doc.frontmatterSpan).toBeDefined()
    const out = serializeComicScript(doc)
    expect(out.startsWith('---\nsource: "Unterminated quote\ncredits: Alice, Bob\nstatus: draft\n---')).toBe(true)
    expect(out).not.toContain("---\n{}\n---")
  })

  test("patchComicScriptBlock leaves invalid frontmatter, prose, ## Notes, and extra blank lines byte-for-byte untouched", () => {
    const prefix = [
      "---",
      "source: raw, unquoted: bad",
      "credits: Alice, Bob",
      "status: draft",
      "---",
      "",
      "## Page 01",
      "Stray prose under the page heading.",
      "",
      "",
    ].join("\n")
    const targetBlock = [
      "### p01-b01 `bubble`",
      "> Hello",
      "",
      "",
      "Old TL",
    ].join("\n")
    const suffix = [
      "",
      "",
      "### p01-b02 `bubble`",
      "> Second line",
      "",
      "Second TL",
      "",
      "",
      "## Notes",
      "Keep this translator note intact.",
      "",
    ].join("\n")
    const input = prefix + targetBlock + suffix

    const doc = parseComicScript(input)
    expect(doc.frontmatterError).toBeTruthy()
    const patched = patchComicScriptBlock(input, doc, 0, 0, (block) => ({
      ...block,
      tl: "New TL",
    }))

    expect(patched).not.toBeNull()
    const expectedBlock = "### p01-b01 `bubble`\n> Hello\n\nNew TL"
    expect(patched!.markdown).toBe(prefix + expectedBlock + suffix)

    // Verify subsequent block can still be patched cleanly using shifted offset
    const patchedSecond = patchComicScriptBlock(
      patched!.markdown,
      patched!.doc,
      0,
      1,
      (block) => ({ ...block, tl: "Second TL updated" })
    )
    expect(patchedSecond).not.toBeNull()
    expect(patchedSecond!.markdown).toBe(
      prefix +
        expectedBlock +
        suffix.replace("Second TL", "Second TL updated")
    )
  })

  test("patchComicScriptBlock supports CRLF documents losslessly", () => {
    const prefix = [
      "---",
      "source: ch1",
      "status: draft",
      "---",
      "",
      "## Page 01",
      "Prose line.",
      "",
    ].join("\r\n")
    const targetBlock = ["### p01-b01 `bubble`", "> Hello", "", "Old"].join("\r\n")
    const suffix = ["", "", "## Notes", "Keep CRLF notes.", ""].join("\r\n")
    const input = prefix + targetBlock + suffix

    const doc = parseComicScript(input)
    const patched = patchComicScriptBlock(input, doc, 0, 0, (block) => ({
      ...block,
      tl: "New",
    }))

    expect(patched).not.toBeNull()
    expect(patched!.markdown).toBe(
      prefix + ["### p01-b01 `bubble`", "> Hello", "", "New"].join("\r\n") + suffix
    )
  })

  test("patchComicScriptBlock returns null for stale body spans (length-changed and same-length)", () => {
    const input = [
      "## Page 01",
      "",
      "### p01-b01 `bubble`",
      "> Hello",
      "",
      "Old TL",
      "",
    ].join("\n")

    const doc = parseComicScript(input)
    const sameLengthStale = input.replace("> Hello", "> World")
    expect(
      patchComicScriptBlock(sameLengthStale, doc, 0, 0, (b) => ({ ...b, tl: "New" }))
    ).toBeNull()

    const lengthChangedStale = input.replace("> Hello", "> Hello there friend")
    expect(
      patchComicScriptBlock(lengthChangedStale, doc, 0, 0, (b) => ({ ...b, tl: "New" }))
    ).toBeNull()

    const appendedLineStale = input.replace("Old TL\n", "Old TL\nExtra appended line\n")
    expect(
      patchComicScriptBlock(appendedLineStale, doc, 0, 0, (b) => ({ ...b, tl: "New" }))
    ).toBeNull()

    const appendedLooseH3Stale = input.replace("Old TL\n", "Old TL\n### two words\n")
    expect(
      patchComicScriptBlock(appendedLooseH3Stale, doc, 0, 0, (b) => ({ ...b, tl: "New" }))
    ).toBeNull()
  })

  test("patchComicScriptBlock preserves CRLF when patching a heading-only block", () => {
    const prefix = ["---", "source: ch1", "status: draft", "---", "", "## Page 01", ""].join("\r\n")
    const headingOnly = "### p01-b01 `bubble`"
    const suffix = ["", "", "## Notes", "Keep notes.", ""].join("\r\n")
    const input = prefix + headingOnly + suffix

    const doc = parseComicScript(input)
    const patched = patchComicScriptBlock(input, doc, 0, 0, (b) => ({
      ...b,
      src: "Hello",
      tl: "Xin chao",
    }))

    expect(patched).not.toBeNull()
    expect(patched!.markdown).toBe(
      prefix + ["### p01-b01 `bubble`", "> Hello", "", "Xin chao"].join("\r\n") + suffix
    )
  })
})
