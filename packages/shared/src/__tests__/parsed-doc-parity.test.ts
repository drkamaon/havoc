import { describe, expect, test } from "vitest"
import {
  createPrefixMatcher,
  exportToTyperScript,
  matchLinePrefix,
  type PrefixMatchResult,
  type TyperProfile,
  type TyperStyleSummary,
} from "../typer.js"
import {
  extractComicScriptOutline,
  extractDatasetPairs,
  isComicScript,
  parseComicScript,
  validateComicScript,
} from "../script-format.js"

const DONE_SCRIPT = `---
chapter: ch02
src: ja
tgt: vi
status: done
tags:
  - comic-tl
---

### p00_001 \`bubble\`
> orphan source

orphan tl

## Page 01
![[p01.png]]

### p01_001 \`bubble\`
> お前、本当に
> やる気か？

[n]Mày định làm thật đấy à?
%% TN: keep casual %%

### p01_002 \`free\` #skip
> ドゴォォン

### p01_003 \`bubble\`
> テスト

[[hw]]Viết tay

## Page 02

### p02_001 \`bubble\`
> 二ページ目

[n]Trang hai
`

const MALFORMED_SCRIPT = `---
chapter: ch03
src: ja
status: done
---

## Page 01

### bad heading here
> x

### p01_001 \`bubble\`
> dup

### p01_001 \`bubble\`
> dup again
`

const NO_FRONTMATTER_SCRIPT = `## Page 01

### p01_001 \`free\`
> source

translation
`

const PARITY_CASES: Array<{ name: string; markdown: string }> = [
  { name: "complete chapter (orphan, skip, notes, wikilinks)", markdown: DONE_SCRIPT },
  { name: "malformed headings and duplicate IDs", markdown: MALFORMED_SCRIPT },
  { name: "script without frontmatter", markdown: NO_FRONTMATTER_SCRIPT },
  { name: "plain note that is not a comic script", markdown: "# Notes\n\nNothing here\n" },
  { name: "empty document", markdown: "" },
]

describe("parsed-document helpers match string helpers", () => {
  for (const { name, markdown } of PARITY_CASES) {
    test(name, () => {
      const doc = parseComicScript(markdown)

      expect(isComicScript(doc)).toBe(isComicScript(markdown))
      expect(validateComicScript(doc, "chapters/x.md")).toEqual(
        validateComicScript(markdown, "chapters/x.md")
      )
      expect(extractComicScriptOutline(doc)).toEqual(
        extractComicScriptOutline(markdown)
      )
      expect(extractDatasetPairs(doc, "chapters/x.md")).toEqual(
        extractDatasetPairs(markdown, "chapters/x.md")
      )
      expect(exportToTyperScript(doc)).toBe(exportToTyperScript(markdown))
    })
  }

  test("the done chapter exercises real content instead of empty results", () => {
    const doc = parseComicScript(DONE_SCRIPT)

    expect(isComicScript(doc)).toBe(true)
    expect(validateComicScript(doc, "chapters/ch02.md")).toEqual([])
    expect(doc.pages).toHaveLength(2)
    expect(doc.orphanBlocks).toHaveLength(1)

    const outline = extractComicScriptOutline(doc)
    expect(outline.filter((symbol) => symbol.level === 3)).toHaveLength(5)

    const dataset = extractDatasetPairs(doc, "chapters/ch02.md")
    expect(dataset.eligible).toBe(true)
    expect(dataset.pairs.map((pair) => pair.id)).toEqual([
      "p00_001",
      "p01_001",
      "p01_003",
      "p02_001",
    ])
    expect(dataset.skippedCount).toBe(1)
    // sanitizeText keeps TypeR prefixes, strips %%notes%% and [[wikilinks]]
    expect(dataset.pairs[1].tl).toBe("[n]Mày định làm thật đấy à?")
    expect(dataset.pairs[2].tl).toBe("hwViết tay")

    const typer = exportToTyperScript(doc)
    expect(typer).toContain("Page 1")
    expect(typer).toContain("Page 2")
    expect(typer).toContain("## TN: keep casual")
    expect(typer).not.toContain("ドゴォォン")

    expect(extractDatasetPairs(doc, "chapters/ch02.md").issues).toEqual(
      validateComicScript(doc, "chapters/ch02.md")
    )
  })

  test("malformed frontmatter is reported identically for both inputs", () => {
    const brokenYaml = `---\nchapter: [unclosed\n---\n\n## Page 01\n\n### p01_001 \`bubble\`\n> x\n`
    const doc = parseComicScript(brokenYaml)

    expect(doc.frontmatterError).toBeTruthy()
    const fromDoc = validateComicScript(doc, "chapters/bad.md")
    const fromString = validateComicScript(brokenYaml, "chapters/bad.md")
    expect(fromDoc).toEqual(fromString)
    expect(fromDoc.length).toBeGreaterThan(0)
  })
})

function style(
  name: string,
  prefixes: string[],
  folder: string | null = null
): TyperStyleSummary {
  return {
    id: `style_${name}`,
    name,
    folder,
    prefixes,
    prefixColor: "#E5E7EB",
    fontName: "System Sans",
    fontPostScriptName: "SystemSans",
    fontSize: 20,
    alignment: "center",
    syntheticBold: false,
    syntheticItalic: false,
    color: "#111111",
  }
}

const PROFILE: TyperProfile = {
  id: "parity",
  name: "Parity",
  version: "3.0.1",
  folders: [],
  styles: [
    style("n", ["[n]"]),
    style("nb", ["[n][b]"]),
    style("hw", ["[hw]", "hw:"], "folder_hand"),
    style("slash", ["//", "///"]),
    style("empty-prefix", ["", "  "]),
    style("sfx-colon", ["SFX:"]),
    style("sfx", ["SFX"]),
    style("dup-first", ["[x]"]),
    style("dup-second", ["[x]"]),
  ],
  ignoreLinePrefixes: ["##", ""],
  ignoreTags: [],
  raw: null,
}

const LINES = [
  "[n]hello",
  "   [n]hello",
  "\t[n]\thello",
  "[n][b]bold",
  "[n] [b] spaced",
  "[hw]hand",
  "hw:hand",
  "## heading",
  "//comment",
  "/// triple",
  "SFX: boom",
  "SFXboom",
  "[x] tie",
  "[N] case sensitive",
  "[n]",
  "[n]   ",
  "",
  "   ",
  "plain text",
  "[n.b] regex chars",
]

const shape = (result: PrefixMatchResult | null) =>
  result === null
    ? null
    : { prefix: result.prefix, body: result.body, style: result.style.name }

describe("createPrefixMatcher matches matchLinePrefix", () => {
  const fast = createPrefixMatcher(PROFILE)

  for (const line of LINES) {
    test(`line ${JSON.stringify(line)}`, () => {
      expect(shape(fast(line))).toEqual(shape(matchLinePrefix(line, PROFILE)))
    })
  }

  test("folder filtering matches", () => {
    for (const line of LINES) {
      expect(shape(fast(line, "folder_hand"))).toEqual(
        shape(matchLinePrefix(line, PROFILE, "folder_hand"))
      )
      expect(shape(fast(line, "folder_other"))).toEqual(
        shape(matchLinePrefix(line, PROFILE, "folder_other"))
      )
    }
  })

  test("missing profiles and empty lines return null for both", () => {
    const halfProfile: TyperProfile = { ...PROFILE, styles: [] }

    expect(createPrefixMatcher(null)("[n]x")).toBeNull()
    expect(createPrefixMatcher(undefined)("[n]x")).toBeNull()
    expect(matchLinePrefix("[n]x", null)).toBeNull()
    expect(matchLinePrefix("", PROFILE)).toBeNull()
    expect(fast("")).toBeNull()
    expect(createPrefixMatcher(halfProfile)("[n]x")).toBeNull()
    expect(matchLinePrefix("[n]x", halfProfile)).toBeNull()
  })

  test("independent expectations: longest prefix, tie order, ignore list, empty prefix", () => {
    expect(shape(fast("[n][b]bold"))).toEqual({
      prefix: "[n][b]",
      body: "bold",
      style: "nb",
    })
    expect(shape(matchLinePrefix("[n][b]bold", PROFILE))).toEqual({
      prefix: "[n][b]",
      body: "bold",
      style: "nb",
    })

    expect(shape(fast("[x] tie"))?.style).toBe("dup-first")
    expect(shape(matchLinePrefix("[x] tie", PROFILE))?.style).toBe("dup-first")

    expect(fast("## heading")).toBeNull()
    expect(matchLinePrefix("## heading", PROFILE)).toBeNull()

    expect(fast("plain text")).toBeNull()
    expect(matchLinePrefix("plain text", PROFILE)).toBeNull()

    expect(shape(fast("[n]   spaced"))).toEqual({
      prefix: "[n]",
      body: "spaced",
      style: "n",
    })
    expect(shape(fast("[N] case sensitive"))).toBeNull()
    expect(shape(fast("[hw]hand", "folder_hand"))?.style).toBe("hw")
    expect(fast("[hw]hand", "folder_other")).toBeNull()
  })
})
