import {
  parseComicScript,
  patchComicScriptBlock,
  reparseComicScriptIncremental,
  validateComicScript,
} from "@havoc/shared"
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { describe, expect, test, vi } from "vitest"
import { App, collectBlockLines, resolveJumpTarget } from "../App"
import { buildBlockByIdMap } from "../lib/blockIndex"
import { documentEngine } from "../lib/documentEngine"
import { createMemoryApiClient } from "../lib/memoryApi"

const MULTI_PAGE_SCRIPT = [
  "---",
  "chapter: ch51",
  "src: ja",
  "tgt: vi",
  "status: draft",
  "---",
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
  "### p02_002 `bubble`",
  "> Duplicate block on page 2",
  "",
  "[n]Duplicate tl",
  "",
  "### ???",
  "",
].join("\n")

describe("Issue #51 web offset helpers, validation shifting, and jump-to-line", () => {
  test("collectBlockLines and resolveJumpTarget match full-parse line numbers after multi-line edits to block 1 without flattening bodyLines", () => {
    let md = MULTI_PAGE_SCRIPT
    let doc = parseComicScript(md)

    // Multi-line edit to block 1 via patchComicScriptBlock (+4 lines)
    const patched = patchComicScriptBlock(md, doc, 0, 0, (b) => ({
      ...b,
      tl: "[n]Line 1\nLine 2\nLine 3\nLine 4\nLine 5",
    }))
    expect(patched).not.toBeNull()
    md = patched!.markdown
    doc = patched!.doc

    // Second multi-line edit to block 1 via reparseComicScriptIncremental (+2 more lines)
    const targetText = "Line 5"
    const targetIdx = md.indexOf(targetText)
    const replacement = "Line 5\nLine 6\nLine 7"
    const nextMd =
      md.slice(0, targetIdx) + replacement + md.slice(targetIdx + targetText.length)
    doc = reparseComicScriptIncremental(md, doc, nextMd, {
      start: targetIdx,
      oldEnd: targetIdx + targetText.length,
      newEnd: targetIdx + replacement.length,
    })
    md = nextMd

    // Spy on bodyLines getter to ensure web helpers never trigger flattening
    const desc = Object.getOwnPropertyDescriptor(doc, "bodyLines")
    expect(desc?.get).toBeTypeOf("function")
    const getterSpy = vi.fn(() => desc!.get!.call(doc))
    Object.defineProperty(doc, "bodyLines", {
      enumerable: true,
      configurable: true,
      get: getterSpy,
    })

    const fullDoc = parseComicScript(md)
    const fullBlockLines = collectBlockLines(fullDoc)
    const incrementalBlockLines = collectBlockLines(doc, documentEngine)

    expect(incrementalBlockLines).toEqual(fullBlockLines)
    expect(documentEngine.getBodyLineCount(doc)).toBe(fullDoc.bodyLines!.length)

    // Jump by blockId (without explicit line) on page 1 and page 2
    const blockById = buildBlockByIdMap(doc)
    const jumpP01B2 = resolveJumpTarget(
      doc,
      { blockId: "p01_002" },
      blockById,
      documentEngine
    )
    const jumpP02B2 = resolveJumpTarget(
      doc,
      { blockId: "p02_002" },
      blockById,
      documentEngine
    )
    const jumpP02B2NoMap = resolveJumpTarget(
      doc,
      { blockId: "p02_002" },
      undefined,
      documentEngine
    )

    expect(jumpP01B2).toEqual({
      blockId: "p01_002",
      pageIndex: 0,
      line: fullDoc.pages[0].blocks[1].line,
    })
    expect(jumpP02B2).toEqual({
      blockId: "p02_002",
      pageIndex: 1,
      line: fullDoc.pages[1].blocks[1].line,
    })
    expect(jumpP02B2NoMap).toEqual(jumpP02B2)

    // Jump by line number inside Page 02 block 2 resolves the exact shifted block
    const targetLineInsideP02B2 = fullDoc.pages[1].blocks[1].line + 1
    const jumpByLine = resolveJumpTarget(
      doc,
      { line: targetLineInsideP02B2 },
      blockById,
      documentEngine
    )
    expect(jumpByLine).toEqual({
      blockId: "p02_002",
      pageIndex: 1,
      line: targetLineInsideP02B2,
    })

    // None of collectBlockLines, getBodyLineCount, or resolveJumpTarget flattened bodyLines
    expect(getterSpy).not.toHaveBeenCalled()
  })

  test("App validation issue shifting and jump-to-line navigation match full parse on Page 02 after multi-line edit to block 1", async () => {
    const api = createMemoryApiClient()
    await api.createDocument({
      path: "chapters/ch51.md",
      content: MULTI_PAGE_SCRIPT,
      author: "Tester",
      snapshotMessage: "seed",
    })

    render(<App apiClient={api} collabEnabled={false} />)
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch51.md"))

    await waitFor(() => {
      expect(screen.getByLabelText("TL for p01_001")).toBeTruthy()
    })

    fireEvent.click(screen.getByLabelText(/Panel: Proof Validator/))
    const validatorPanel = await screen.findByLabelText("Proof Validator Panel")

    const initialIssues = validateComicScript(MULTI_PAGE_SCRIPT, "chapters/ch51.md")
    const initialDup = initialIssues.find((i) => i.blockId === "p02_002")!
    const initialMalformed = initialIssues.find((i) => !i.blockId)!
    expect(initialDup).toBeTruthy()
    expect(initialMalformed).toBeTruthy()

    await waitFor(() => {
      expect(within(validatorPanel).getByText(`Ln ${initialDup.line}`)).toBeTruthy()
      expect(
        within(validatorPanel).getByText(`Ln ${initialMalformed.line}`)
      ).toBeTruthy()
    })

    // Add 4 lines to block 1 on Page 01
    const tlInput = screen.getByLabelText("TL for p01_001")
    const nextTl = "[n]Page 1 block 1 tl\nExtra 1\nExtra 2\nExtra 3\nExtra 4"
    fireEvent.input(tlInput, { target: { value: nextTl } })
    fireEvent.blur(tlInput)

    const expectedMd = MULTI_PAGE_SCRIPT.replace("[n]Page 1 block 1 tl", nextTl)
    const expectedIssues = validateComicScript(expectedMd, "chapters/ch51.md")
    const expectedDup = expectedIssues.find((i) => i.blockId === "p02_002")!
    const expectedMalformed = expectedIssues.find((i) => !i.blockId)!
    expect(expectedDup.line).toBe(initialDup.line + 4)
    expect(expectedMalformed.line).toBe(initialMalformed.line + 4)

    await waitFor(() => {
      expect(within(validatorPanel).getByText(`Ln ${expectedDup.line}`)).toBeTruthy()
      expect(
        within(validatorPanel).getByText(`Ln ${expectedMalformed.line}`)
      ).toBeTruthy()
      expect(within(validatorPanel).getByText(expectedDup.message)).toBeTruthy()
    })

    // Click the shifted Page 02 duplicate issue in Split mode -> jumps to Page 02 / p02_002
    fireEvent.click(within(validatorPanel).getByText(expectedDup.message))
    await waitFor(() => {
      const readout = screen.getByTestId("cursor-readout")
      expect(readout.querySelector("span:not(.sr-only)")?.textContent).toBe(
        "PG 02/02 · p02_002"
      )
      // Wait for SplitScriptEditor's focus RAF to consume the jump and focus the target block
      expect(screen.queryByLabelText("Proof Validator Panel")).toBeNull()
    })

    // Switch to Markdown Code mode, reopen Proof Validator panel, and click the shifted malformed issue -> lands on exact shifted line
    fireEvent.click(screen.getByRole("button", { name: "Code" }))
    const codeArea = (await screen.findByLabelText(
      "Obsidian Markdown Source"
    )) as HTMLTextAreaElement
    fireEvent.click(screen.getByLabelText(/Panel: Proof Validator/))
    const codeValidatorPanel = await screen.findByLabelText(
      "Proof Validator Panel"
    )
    fireEvent.click(
      within(codeValidatorPanel).getByText(expectedMalformed.message)
    )
    await waitFor(() => {
      const readout = screen.getByTestId("cursor-readout")
      expect(readout.querySelector("span:not(.sr-only)")?.textContent).toBe(
        `Ln ${expectedMalformed.line}, Col 1`
      )
      expect(codeArea.value.slice(codeArea.selectionStart).startsWith("### ???")).toBe(
        true
      )
    })
  })
})
