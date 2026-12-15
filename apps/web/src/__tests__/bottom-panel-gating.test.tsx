import { parseComicScript } from "@havoc/shared"
import type { ComicScriptDocument, ValidationIssue } from "@havoc/shared"
import { render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { BottomPanel } from "../components/BottomPanel"
import type { BottomPanelTab } from "../components/types"

const sharedSpies = vi.hoisted(() => ({
  extractDatasetPairs: vi.fn(),
  exportToTyperScript: vi.fn(),
}))

vi.mock("@havoc/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@havoc/shared")>()
  return {
    ...actual,
    extractDatasetPairs: ((input, filePath) => {
      sharedSpies.extractDatasetPairs(input, filePath)
      return actual.extractDatasetPairs(input, filePath)
    }) as typeof actual.extractDatasetPairs,
    exportToTyperScript: ((input) => {
      sharedSpies.exportToTyperScript(input)
      return actual.exportToTyperScript(input)
    }) as typeof actual.exportToTyperScript,
  }
})

const MARKDOWN = `---
chapter: ch01
src: ja
tgt: vi
status: draft
---

## Page 01
![[p01.png]]

### p01_001 \`bubble\`
> テスト

[n]Xin chào
`

const PARSED: ComicScriptDocument = parseComicScript(MARKDOWN)
const ISSUES: ValidationIssue[] = []

function renderPanel(isOpen: boolean, activeTab: BottomPanelTab) {
  return render(
    <BottomPanel
      activeTab={activeTab}
      onTabChange={() => {}}
      onClose={() => {}}
      docPath="chapters/ch01.md"
      markdown={MARKDOWN}
      parsedDoc={PARSED}
      issues={ISSUES}
      isOpen={isOpen}
      peers={[]}
      syncStatus="offline"
      onNotify={() => {}}
    />
  )
}

describe("BottomPanel panel-local work gating", () => {
  beforeEach(() => {
    sharedSpies.extractDatasetPairs.mockClear()
    sharedSpies.exportToTyperScript.mockClear()
  })

  test("skips dataset and typer work while collapsed", () => {
    renderPanel(false, "dataset")

    expect(sharedSpies.extractDatasetPairs).not.toHaveBeenCalled()
    expect(sharedSpies.exportToTyperScript).not.toHaveBeenCalled()
    expect(screen.getByLabelText("Bottom Panel")).toBeTruthy()
  })

  test("skips dataset and typer work while the Problems tab is active", () => {
    renderPanel(true, "problems")

    expect(sharedSpies.extractDatasetPairs).not.toHaveBeenCalled()
    expect(sharedSpies.exportToTyperScript).not.toHaveBeenCalled()
  })

  test("skips dataset and typer work while the Collab tab is active", () => {
    renderPanel(true, "collab")

    expect(sharedSpies.extractDatasetPairs).not.toHaveBeenCalled()
    expect(sharedSpies.exportToTyperScript).not.toHaveBeenCalled()
  })

  test("extracts dataset pairs only when the Dataset tab is active", () => {
    renderPanel(true, "dataset")

    expect(sharedSpies.extractDatasetPairs).toHaveBeenCalled()
    expect(sharedSpies.exportToTyperScript).not.toHaveBeenCalled()
    const [input] = sharedSpies.extractDatasetPairs.mock.calls[0]
    expect(input).toBe(PARSED)
    expect(screen.getByText(/Gate locked/)).toBeTruthy()
  })

  test("exports TypeR only when the Typer tab is active", () => {
    renderPanel(true, "typer")

    expect(sharedSpies.exportToTyperScript).toHaveBeenCalled()
    expect(sharedSpies.extractDatasetPairs).not.toHaveBeenCalled()
    const [input] = sharedSpies.exportToTyperScript.mock.calls[0]
    expect(input).toBe(PARSED)
    expect(screen.getByText(/\[n\]Xin chào/)).toBeTruthy()
  })
})
