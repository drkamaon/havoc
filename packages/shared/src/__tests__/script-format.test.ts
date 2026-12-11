import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, test } from "vitest"
import {
  extractDatasetPairs,
  importLegacyScript,
  isComicScript,
  parseComicScript,
  sanitizeText,
  serializeComicScript,
  validateComicScript,
} from "../script-format.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SPEC_DEMO_DIR = path.resolve(__dirname, "../../../../.spec/demo")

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
    expect(validateComicScript(converted)).toEqual([])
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
    expect(validateComicScript(convertedOneshot)).toEqual([])
    const parsedOneshot = parseComicScript(convertedOneshot)
    expect(parsedOneshot.pages[0].blocks.length).toBeGreaterThan(5)
  })
})
