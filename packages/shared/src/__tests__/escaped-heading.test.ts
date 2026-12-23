import { describe, expect, test } from "vitest"
import {
  extractComicScriptOutline,
  parseComicScript,
  serializeComicScript,
  validateComicScript,
} from "../script-format.js"

const DAMAGED = `---
chapter: ch01
src: ja
tgt: vi
status: draft
---

## Page 01

### p01\\_001 \`bubble\`
> こんにちは

[n]Chủ tịch ơi\\~

### p01\\_002 \`free\` #skip
> ドゴォ
`

describe("escaped block ids from damaged Rich-mode saves", () => {
  test("parser reads p01\\_001 as p01_001 and keeps type/skip", () => {
    const doc = parseComicScript(DAMAGED)
    const blocks = doc.pages[0].blocks
    expect(blocks.map((b) => b.id)).toEqual(["p01_001", "p01_002"])
    expect(blocks[0].type).toBe("bubble")
    expect(blocks[1].type).toBe("free")
    expect(blocks[1].skip).toBe(true)
  })

  test("validator raises no malformed-heading flags", () => {
    const messages = validateComicScript(DAMAGED).map((i) => i.message)
    expect(messages.some((m) => m.includes("Malformed block heading"))).toBe(false)
  })

  test("re-serializing heals headings", () => {
    const out = serializeComicScript(parseComicScript(DAMAGED))
    expect(out).toContain("### p01_001 `bubble`")
    expect(out).not.toContain("\\_")
  })

  test("outline exposes the clean block id", () => {
    const symbols = extractComicScriptOutline(parseComicScript(DAMAGED))
    expect(symbols.some((s) => s.blockId === "p01_001")).toBe(true)
  })
})
