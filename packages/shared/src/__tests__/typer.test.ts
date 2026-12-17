import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, test } from "vitest"
import {
  applyStylePrefix,
  exportToTyperScript,
  matchLinePrefix,
  MAX_TYPER_PROFILE_ID_BYTES,
  parseTyperExport,
} from "../typer.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SPEC_DEMO_DIR = path.resolve(__dirname, "../../../../.spec/demo")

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
    expect(match?.prefix).toBe("[n]")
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
})
