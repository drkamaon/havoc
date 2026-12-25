import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, test, vi } from "vitest"
import {
  parseComicScript,
  patchComicScriptBlock,
  reparseComicScriptIncremental,
} from "../script-format.js"
import {
  applyStylePrefix,
  exportToTyperScript,
  matchLinePrefix,
  MAX_TYPER_PROFILE_ID_BYTES,
  parseTyperExport,
} from "../typer.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SPEC_DEMO_DIR = path.resolve(__dirname, "../../../../test-fixtures/demo")

describe("typer", () => {
  test("parses v3 custom, v3 default, and legacy TypeR exports", () => {
    const customRaw = readFileSync(
      path.join(SPEC_DEMO_DIR, "TypeR_Export_v3_custom.json"),
      "utf8"
    )
    const custom = parseTyperExport(customRaw)
    expect(custom.folders.length).toBeGreaterThanOrEqual(4)
    expect(custom.styles.length).toBeGreaterThan(10)

    const match = matchLinePrefix("[n]Chào buổi sáng!", custom)
    expect(match).not.toBeNull()
    expect(match?.prefix).toBe("[x]")
    expect(match?.body).toBe("Chào buổi sáng!")
    expect(match?.style.fontName).toContain("Victory")

    const updated = applyStylePrefix("[n]Chào buổi sáng!", "[hw]", custom)
    expect(updated).toBe("[hw]Chào buổi sáng!")

    const defaultRaw = readFileSync(
      path.join(SPEC_DEMO_DIR, "TypeR_Export_v3_default.json"),
      "utf8"
    )
    const defProfile = parseTyperExport(defaultRaw)
    expect(defProfile.name).toBe("default")

    const legacyRaw = readFileSync(
      path.join(SPEC_DEMO_DIR, "TypeR_Export_legacy.json"),
      "utf8"
    )
    const legacy = parseTyperExport(legacyRaw)
    expect(legacy.styles.length).toBeGreaterThan(5)
  })

  test("exports ComicScriptDocument to TypeR-compatible plain text", () => {
    const md = `---
chapter: ch01
src: ja
tgt: vi
status: draft
---

## Page 01
![[p01.png]]

### p01_001 \`bubble\`
> お前、本当に

[n]Mày định làm thật đấy à?
%% TN: casual %%

### p01_002 \`free\` #skip
> SFX
`
    const txt = exportToTyperScript(md)
    expect(txt).toContain("Page 1")
    expect(txt).toContain("[n]Mày định làm thật đấy à?")
    expect(txt).toContain("## TN: casual")
    expect(txt).not.toContain("SFX")
  })

  test("caps generated profile IDs to MAX_TYPER_PROFILE_ID_BYTES while keeping normal slugs", () => {
    const normal = parseTyperExport({ styles: [] }, "Custom Scanlation")
    expect(normal.id).toBe("custom-scanlation")

    const longFallback = parseTyperExport({ styles: [] }, "A".repeat(5000))
    expect(Buffer.byteLength(longFallback.id, "utf8")).toBeLessThanOrEqual(
      MAX_TYPER_PROFILE_ID_BYTES
    )
    expect(longFallback.id.length).toBe(MAX_TYPER_PROFILE_ID_BYTES)

    const longProfileName = parseTyperExport({
      profileName: "B".repeat(5000),
      styles: [],
    })
    expect(Buffer.byteLength(longProfileName.id, "utf8")).toBeLessThanOrEqual(
      MAX_TYPER_PROFILE_ID_BYTES
    )

    const longFolderExport = parseTyperExport({
      name: "C".repeat(5000),
      exportedStyles: [],
    })
    expect(Buffer.byteLength(longFolderExport.id, "utf8")).toBeLessThanOrEqual(
      MAX_TYPER_PROFILE_ID_BYTES
    )
  })

  test("preserves byte-for-byte parity between incremental docs and full parse across edits", () => {
    const initialMd = `---
chapter: ch01
src: ja
tgt: vi
status: draft
---

### orphan_001 \`bubble\`
> 序文

[n]Orphan [[Glossary|link]]
%% note line 1
note line 2 %%

## Page 01
![[p01.png]]

### p01_001 \`bubble\`
> 原文1

[n]Hello [[World]]

### p01_002 \`free\` #skip
> SFX

[s]BOOM

## Page 02

## Page 03
![[p03.png]]

### p03_001 \`bubble\`
> 原文3

[n]Third page line
`

    let md = initialMd
    let doc = parseComicScript(md)
    expect(exportToTyperScript(doc)).toBe(exportToTyperScript(md))

    // 1. Body edit that changes length and shifts Page 02 & Page 03
    const bodyEditMd = md.replace(
      "[n]Hello [[World]]",
      "[n]Hello [[World|Earth]]\n%% TN: updated\nsecond line %%"
    )
    doc = reparseComicScriptIncremental(md, doc, bodyEditMd)
    md = bodyEditMd
    expect(exportToTyperScript(doc)).toBe(
      exportToTyperScript(parseComicScript(md))
    )
    expect(exportToTyperScript(doc)).toBe(exportToTyperScript(md))

    // 2. #skip toggle (unskip p01_002, then skip p03_001)
    const unskipMd = md.replace(
      "### p01_002 `free` #skip",
      "### p01_002 `free`"
    )
    doc = reparseComicScriptIncremental(md, doc, unskipMd)
    md = unskipMd
    expect(exportToTyperScript(doc)).toBe(
      exportToTyperScript(parseComicScript(md))
    )
    expect(exportToTyperScript(doc)).toContain("[s]BOOM")

    const skipMd = md.replace(
      "### p03_001 `bubble`",
      "### p03_001 `bubble` #skip"
    )
    doc = reparseComicScriptIncremental(md, doc, skipMd)
    md = skipMd
    expect(exportToTyperScript(doc)).toBe(
      exportToTyperScript(parseComicScript(md))
    )
    expect(exportToTyperScript(doc)).not.toContain("[n]Third page line")

    // 3. Page heading edit
    const headingMd = md.replace("## Page 03", "## Page 30")
    doc = reparseComicScriptIncremental(md, doc, headingMd)
    md = headingMd
    expect(exportToTyperScript(doc)).toBe(
      exportToTyperScript(parseComicScript(md))
    )
    expect(exportToTyperScript(doc)).toContain("Page 30")
    expect(exportToTyperScript(doc)).not.toContain("Page 3\n")

    // 4. Block insertion
    const insertMd = md.replace(
      "## Page 02\n",
      "## Page 02\n\n### p02_001 `bubble`\n> 新規\n\n[n]Inserted block\n"
    )
    doc = reparseComicScriptIncremental(md, doc, insertMd)
    md = insertMd
    expect(exportToTyperScript(doc)).toBe(
      exportToTyperScript(parseComicScript(md))
    )
    expect(exportToTyperScript(doc)).toContain("[n]Inserted block")

    // 5. Block deletion
    const deleteMd = md.replace(
      "\n### p02_001 `bubble`\n> 新規\n\n[n]Inserted block\n",
      ""
    )
    doc = reparseComicScriptIncremental(md, doc, deleteMd)
    md = deleteMd
    expect(exportToTyperScript(doc)).toBe(
      exportToTyperScript(parseComicScript(md))
    )
    expect(exportToTyperScript(doc)).not.toContain("[n]Inserted block")

    // 6. Targeted patchComicScriptBlock edit + #skip toggle
    const patched = patchComicScriptBlock(md, doc, 0, 0, (block) => ({
      ...block,
      tl: "[n]Patched via patchComicScriptBlock",
    }))
    expect(patched).not.toBeNull()
    expect(exportToTyperScript(patched!.doc)).toBe(
      exportToTyperScript(parseComicScript(patched!.markdown))
    )
    const patchedSkip = patchComicScriptBlock(
      patched!.markdown,
      patched!.doc,
      0,
      0,
      (block) => ({
        ...block,
        skip: true,
      })
    )
    expect(patchedSkip).not.toBeNull()
    expect(exportToTyperScript(patchedSkip!.doc)).toBe(
      exportToTyperScript(parseComicScript(patchedSkip!.markdown))
    )
    expect(exportToTyperScript(patchedSkip!.doc)).not.toContain(
      "Patched via patchComicScriptBlock"
    )
  })

  test("reuses per-page and per-block WeakMap caches across unchanged/shifted pages and invalidates on edits", () => {
    const pages: string[] = [
      "---\nchapter: ch01\nsrc: ja\ntgt: vi\nstatus: draft\n---",
    ]
    for (let p = 1; p <= 20; p++) {
      const pStr = String(p).padStart(2, "0")
      pages.push(`## Page ${pStr}`)
      for (let b = 1; b <= 5; b++) {
        const id = `p${pStr}_00${b}`
        pages.push(
          `### ${id} \`bubble\`\n> 原文${p}_${b}\n\n[n]Page ${p} [[Term|Block ${b}]] %% note %%`
        )
      }
    }
    const baseMd = `${pages.join("\n\n")}\n`
    const baseDoc = parseComicScript(baseMd)

    // Warm both per-block and per-page WeakMap caches.
    const initialOutput = exportToTyperScript(baseDoc)
    expect(initialOutput).toBe(exportToTyperScript(baseMd))

    const replaceSpy = vi.spyOn(String.prototype, "replace")
    try {
      // Exact same doc hits per-page cache for every page (0 regex calls).
      expect(exportToTyperScript(baseDoc)).toBe(initialOutput)
      expect(replaceSpy).not.toHaveBeenCalled()

      // Edit 1 block on Page 10 with a length-changing body so Pages 11..20 shift via shiftPage
      // while preserving their page.blocks array references and Page 10's sibling ScriptBlock refs.
      const nextMd = baseMd.replace(
        "[n]Page 10 [[Term|Block 3]] %% note %%",
        "[n]Page 10 [[Term|Edited Block 3]] %% updated note %%"
      )
      const nextDoc = reparseComicScriptIncremental(baseMd, baseDoc, nextMd)

      // Confirm structural sharing invariants assumed by the cache.
      expect(nextDoc.pages[0].blocks).toBe(baseDoc.pages[0].blocks)
      expect(nextDoc.pages[9].blocks).not.toBe(baseDoc.pages[9].blocks)
      expect(nextDoc.pages[9].blocks[0]).toBe(baseDoc.pages[9].blocks[0])
      expect(nextDoc.pages[10]).not.toBe(baseDoc.pages[10])
      expect(nextDoc.pages[10].blocks).toBe(baseDoc.pages[10].blocks)

      replaceSpy.mockClear()
      const updatedOutput = exportToTyperScript(nextDoc)
      // Only the single edited block runs cleanTyperBlockText (3 regex .replace calls),
      // not all 100 blocks (300 calls) and not the 4 unchanged sibling blocks on Page 10.
      expect(replaceSpy).toHaveBeenCalledTimes(3)
      expect(updatedOutput).toBe(exportToTyperScript(parseComicScript(nextMd)))

      // Page heading / pageNumber change with the same page.blocks reference must invalidate.
      const renamedHeadingDoc = {
        ...nextDoc,
        pages: nextDoc.pages.map((page, idx) =>
          idx === 0
            ? { ...page, pageNumber: null, heading: "Cover Spread" }
            : page
        ),
      }
      expect(renamedHeadingDoc.pages[0].blocks).toBe(nextDoc.pages[0].blocks)
      replaceSpy.mockClear()
      const renamedOutput = exportToTyperScript(renamedHeadingDoc)
      expect(renamedOutput).toContain("Cover Spread\n[n]Page 1 Block 1")
      expect(renamedOutput).not.toContain("Page 1\n[n]Page 1 Block 1")
      // Even when page chunk recomputes for the new title, its 5 blocks hit the block cache (0 regex calls).
      expect(replaceSpy).not.toHaveBeenCalled()

      // In-place mutation of a ScriptBlock's `tl` and `skip` invalidates the per-block cache.
      const mutableBlock = { ...nextDoc.pages[0].blocks[0] }
      const orphanDoc = {
        ...nextDoc,
        pages: [],
        orphanBlocks: [mutableBlock],
      }
      expect(exportToTyperScript(orphanDoc)).toBe(
        "[n]Page 1 Block 1 ## note\n"
      )
      mutableBlock.tl = "[n]Mutated [[Alias|Label]]"
      expect(exportToTyperScript(orphanDoc)).toBe("[n]Mutated Label\n")
      mutableBlock.skip = true
      expect(exportToTyperScript(orphanDoc)).toBe("\n")
      mutableBlock.skip = false
      expect(exportToTyperScript(orphanDoc)).toBe("[n]Mutated Label\n")
    } finally {
      replaceSpy.mockRestore()
    }
  })
})
