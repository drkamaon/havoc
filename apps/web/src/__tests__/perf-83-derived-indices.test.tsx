import {
  parseComicScript,
  patchComicScriptBlock,
  reparseComicScriptIncremental,
  type ComicScriptDocument,
} from "@havoc/shared"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { describe, expect, test, vi } from "vitest"
import { App, resolveJumpTarget } from "../App"
import {
  buildBlockByIdMap,
  getBlockByIdMap,
  reconcileBlockFormatMap,
} from "../lib/blockIndex"
import { documentEngine } from "../lib/documentEngine"
import { createMemoryApiClient } from "../lib/memoryApi"

const ORPHAN_AND_PAGED_SCRIPT = [
  "---",
  "chapter: ch83",
  "src: ja",
  "tgt: vi",
  "status: draft",
  "---",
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

describe("Issue #83 cached BlockByIdMap, resolveJumpTarget, and derived views", () => {
  test("getBlockByIdMap & buildBlockByIdMap preserve referential identity across body-only edits and keep reconcileBlockFormatMap O(1)", () => {
    let md = ORPHAN_AND_PAGED_SCRIPT
    let doc = parseComicScript(md)

    const map0 = getBlockByIdMap(doc)
    expect(buildBlockByIdMap(doc)).toBe(map0)
    const format0 = reconcileBlockFormatMap(map0, new Map())

    // Body-only multiline patch on Page 01 block 1 -> unchanged structuralRevision.
    const patched = patchComicScriptBlock(md, doc, 0, 0, (b) => ({
      ...b,
      tl: "[n]Line 1\nLine 2\nLine 3\nLine 4",
    }))
    expect(patched).not.toBeNull()
    const prevDoc = doc
    md = patched!.markdown
    doc = patched!.doc
    expect(doc.structuralRevision).toBe(prevDoc.structuralRevision)

    const spy1 = spyOnLazyBodyLines(doc)
    const map1 = getBlockByIdMap(doc, { doc: prevDoc, map: map0 })
    expect(map1).toBe(map0)
    expect(buildBlockByIdMap(doc)).toBe(map0)
    expect(reconcileBlockFormatMap(map1, format0)).toBe(format0)
    expect(spy1).not.toHaveBeenCalled()

    // Body-only multiline reparse on orphan_001 -> still same BlockByIdMap reference.
    const orphanNeedle = "Orphan 1 tl"
    const orphanIdx = md.indexOf(orphanNeedle)
    const orphanReplacement = "Orphan 1 line 1\nOrphan 1 line 2\nOrphan 1 line 3"
    const nextMd =
      md.slice(0, orphanIdx) +
      orphanReplacement +
      md.slice(orphanIdx + orphanNeedle.length)
    const doc2 = reparseComicScriptIncremental(md, doc, nextMd, {
      start: orphanIdx,
      oldEnd: orphanIdx + orphanNeedle.length,
      newEnd: orphanIdx + orphanReplacement.length,
    })
    expect(doc2.structuralRevision).toBe(prevDoc.structuralRevision)

    const spy2 = spyOnLazyBodyLines(doc2)
    const map2 = getBlockByIdMap(doc2, { doc, map: map1 })
    expect(map2).toBe(map0)
    expect(buildBlockByIdMap(doc2)).toBe(map0)
    expect(spy2).not.toHaveBeenCalled()

    // Structural edit (toggle #skip + free) bumps structuralRevision and produces a fresh map.
    const structuralPatch = patchComicScriptBlock(nextMd, doc2, 0, 0, (b) => ({
      ...b,
      type: "free",
      skip: true,
    }))
    expect(structuralPatch).not.toBeNull()
    expect(structuralPatch!.doc.structuralRevision).toBeGreaterThan(
      doc2.structuralRevision!
    )
    const map3 = getBlockByIdMap(structuralPatch!.doc, { doc: doc2, map: map2 })
    expect(map3).not.toBe(map0)
    expect(map3.get("p01_001")?.block.type).toBe("free")
    expect(map3.get("p01_001")?.block.skip).toBe(true)

    const format3 = reconcileBlockFormatMap(map3, format0)
    expect(format3).not.toBe(format0)
    expect(format3.get("p01_001")?.block).toEqual({ type: "free", skip: true })
  })

  test("resolveJumpTarget returns accurate shifted lines for both orphan and paged blocks using a carried-forward BlockByIdMap without flattening bodyLines", () => {
    let md = ORPHAN_AND_PAGED_SCRIPT
    const doc0 = parseComicScript(md)
    const carriedBlockById = getBlockByIdMap(doc0)

    // 1. Multiline edit on orphan_001 (+3 lines) shifts orphan_002 and all paged blocks.
    const needle = "Orphan 1 tl"
    const idx = md.indexOf(needle)
    const replacement = "Orphan 1 A\nOrphan 1 B\nOrphan 1 C\nOrphan 1 D"
    let nextMd = md.slice(0, idx) + replacement + md.slice(idx + needle.length)
    let doc = reparseComicScriptIncremental(md, doc0, nextMd, {
      start: idx,
      oldEnd: idx + needle.length,
      newEnd: idx + replacement.length,
    })
    md = nextMd

    // 2. Multiline edit on p01_001 (+4 lines) shifts p01_002 and Page 02 blocks.
    const patched = patchComicScriptBlock(md, doc, 0, 0, (b) => ({
      ...b,
      tl: "[n]L1\nL2\nL3\nL4\nL5",
    }))
    expect(patched).not.toBeNull()
    md = patched!.markdown
    doc = patched!.doc

    // Confirm blockById reference is still identical (entry.block.line holds the pre-edit line!).
    const mapAfter = getBlockByIdMap(doc, { doc: doc0, map: carriedBlockById })
    expect(mapAfter).toBe(carriedBlockById)

    const fullDoc = parseComicScript(md)
    expect(mapAfter.get("orphan_002")!.block.line).not.toBe(
      fullDoc.orphanBlocks[1].line
    )
    expect(mapAfter.get("p02_002")!.block.line).not.toBe(
      fullDoc.pages[1].blocks[1].line
    )

    const spy = spyOnLazyBodyLines(doc)

    // Orphan lookup via carried-forward map resolves exact shifted line (with and without engine).
    expect(
      resolveJumpTarget(doc, { blockId: "orphan_002" }, mapAfter, documentEngine)
    ).toEqual({
      blockId: "orphan_002",
      line: fullDoc.orphanBlocks[1].line,
    })
    expect(
      resolveJumpTarget(doc, { blockId: "orphan_002" }, mapAfter, null)
    ).toEqual({
      blockId: "orphan_002",
      line: fullDoc.orphanBlocks[1].line,
    })

    // Paged block lookup via carried-forward map resolves exact shifted line via documentEngine.
    expect(
      resolveJumpTarget(doc, { blockId: "p01_002" }, mapAfter, documentEngine)
    ).toEqual({
      blockId: "p01_002",
      pageIndex: 0,
      line: fullDoc.pages[0].blocks[1].line,
    })
    expect(
      resolveJumpTarget(doc, { blockId: "p02_002" }, mapAfter, documentEngine)
    ).toEqual({
      blockId: "p02_002",
      pageIndex: 1,
      line: fullDoc.pages[1].blocks[1].line,
    })

    // Without engine on a fully materialized doc, paged lookup still reads doc.pages rather than stale entry.block.line.
    expect(
      resolveJumpTarget(fullDoc, { blockId: "p02_002" }, mapAfter, null)
    ).toEqual({
      blockId: "p02_002",
      pageIndex: 1,
      line: fullDoc.pages[1].blocks[1].line,
    })

    expect(spy).not.toHaveBeenCalled()
  })

  test("App outline panel shifts symbol lines accurately after multiline body edits while keeping manual split page navigation stable", async () => {
    const api = createMemoryApiClient({
      docs: { "chapters/ch83.md": ORPHAN_AND_PAGED_SCRIPT },
    })

    render(<App apiClient={api} collabEnabled={false} />)
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch83.md"))
    await screen.findByLabelText("TL for p01_001")

    fireEvent.click(screen.getByLabelText(/Panel: Outline/))
    const outlinePanel = await screen.findByLabelText("Outline Panel")

    const initialOutline = documentEngine.extractComicScriptOutline(
      ORPHAN_AND_PAGED_SCRIPT
    )
    const initialP02B2 = initialOutline.find((s) => s.blockId === "p02_002")!
    expect(initialP02B2).toBeTruthy()
    await waitFor(() => {
      expect(
        within(outlinePanel).getByRole("button", {
          name: new RegExp(`p02_002.*:${initialP02B2.line}, Jump to outline`),
        })
      ).toBeTruthy()
    })

    // Add 3 lines to p01_001 TL in Split mode.
    const tlInput = screen.getByLabelText("TL for p01_001")
    const nextTl = "[n]Page 1 block 1 tl\nExtra A\nExtra B\nExtra C"
    fireEvent.input(tlInput, { target: { value: nextTl } })
    fireEvent.blur(tlInput)

    const expectedP02B2Line = initialP02B2.line + 3
    let shiftedOutlineButton!: HTMLElement
    await waitFor(() => {
      shiftedOutlineButton = within(outlinePanel).getByRole("button", {
        name: new RegExp(`p02_002.*:${expectedP02B2Line}, Jump to outline`),
      })
      expect(shiftedOutlineButton).toBeTruthy()
    })

    // Clicking shifted p02_002 outline entry jumps to Page 02 / p02_002.
    fireEvent.click(shiftedOutlineButton)
    await waitFor(() => {
      const readout = screen.getByTestId("cursor-readout")
      expect(readout.querySelector("span:not(.sr-only)")?.textContent).toBe(
        "PG 02/02 · p02_002"
      )
    })
  })
})
