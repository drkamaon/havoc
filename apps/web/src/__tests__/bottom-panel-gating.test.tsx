import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { App } from "../App"
import { createMemoryApiClient } from "../lib/api"

const sharedSpies = vi.hoisted(() => ({
  extractDatasetPairs: vi.fn(),
  exportToTyperScript: vi.fn(),
}))

vi.mock("@havoc/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@havoc/shared")>()
  return {
    ...actual,
    extractDatasetPairs: ((doc, filePath) => {
      sharedSpies.extractDatasetPairs(doc, filePath)
      return actual.extractDatasetPairs(doc, filePath)
    }) as typeof actual.extractDatasetPairs,
    exportToTyperScript: ((doc) => {
      sharedSpies.exportToTyperScript(doc)
      return actual.exportToTyperScript(doc)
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

async function renderWithGateDoc(content = MARKDOWN) {
  const api = createMemoryApiClient()
  await api.createDocument({
    path: "chapters/gate.md",
    content,
    author: "Tester",
    snapshotMessage: "seed",
  })
  render(<App apiClient={api} collabEnabled={false} />)
  fireEvent.click(screen.getByLabelText("Panel: Explorer"))
  fireEvent.click(await screen.findByText("gate.md"))
  await waitFor(() => {
    expect(screen.getByLabelText("Script Status")).toBeTruthy()
  })
  return api
}

describe("panel-local derivation gating", () => {
  beforeEach(() => {
    sharedSpies.extractDatasetPairs.mockClear()
    sharedSpies.exportToTyperScript.mockClear()
    window.localStorage.clear()
  })

  test("collapsed panels and unrelated panels never derive dataset or TypeR output", async () => {
    await renderWithGateDoc()

    expect(sharedSpies.extractDatasetPairs).not.toHaveBeenCalled()
    expect(sharedSpies.exportToTyperScript).not.toHaveBeenCalled()

    fireEvent.click(screen.getByLabelText("Panel: Outline"))
    await waitFor(() => {
      expect(screen.getByLabelText("Outline Panel")).toBeTruthy()
    })
    expect(sharedSpies.extractDatasetPairs).not.toHaveBeenCalled()
    expect(sharedSpies.exportToTyperScript).not.toHaveBeenCalled()

    fireEvent.click(screen.getByLabelText(/Panel: Source Control/))
    expect(sharedSpies.extractDatasetPairs).not.toHaveBeenCalled()
    expect(sharedSpies.exportToTyperScript).not.toHaveBeenCalled()
  })

  test("dataset panel derives pairs only for itself and keeps the done-status gate", async () => {
    await renderWithGateDoc()

    fireEvent.click(screen.getByLabelText("Panel: Dataset Pairs"))
    await waitFor(() => {
      expect(sharedSpies.extractDatasetPairs).toHaveBeenCalled()
    })
    expect(sharedSpies.extractDatasetPairs).toHaveBeenCalledWith(
      expect.objectContaining({ pages: expect.any(Array) }),
      "chapters/gate.md"
    )
    expect(sharedSpies.exportToTyperScript).not.toHaveBeenCalled()
    expect(screen.getByText(/Gate locked/)).toBeTruthy()
  })

  test("typer panel derives TypeR output only for itself", async () => {
    await renderWithGateDoc()

    fireEvent.click(screen.getByLabelText("Panel: TypeR Export"))
    await waitFor(() => {
      expect(sharedSpies.exportToTyperScript).toHaveBeenCalled()
    })
    expect(sharedSpies.extractDatasetPairs).not.toHaveBeenCalled()
    const typerPanel = screen.getByLabelText("TypeR Export Panel")
    expect(within(typerPanel).getAllByText(/\[n\]Xin chào/).length).toBeGreaterThan(0)
  })

  test("removing the translation from a done script locks dataset export until repaired", async () => {
    await renderWithGateDoc(MARKDOWN.replace("status: draft", "status: done"))
    fireEvent.click(screen.getByLabelText("Panel: Dataset Pairs"))
    const download = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Download .jsonl",
    })
    expect(download.disabled).toBe(false)

    const translation = screen.getByRole("textbox", { name: "TL for p01_001" })
    fireEvent.input(translation, { target: { value: "" } })
    fireEvent.blur(translation)
    await waitFor(() => expect(download.disabled).toBe(true))
    expect(screen.getByText("Resolve Proof Validator flags before exporting.")).toBeTruthy()

    fireEvent.input(translation, { target: { value: "Xin chào" } })
    fireEvent.blur(translation)
    await waitFor(() => expect(download.disabled).toBe(false))
  })

  test("closing the active panel stops further derivation on edits", async () => {
    await renderWithGateDoc()

    fireEvent.click(screen.getByLabelText("Panel: Dataset Pairs"))
    await waitFor(() => {
      expect(sharedSpies.extractDatasetPairs).toHaveBeenCalled()
    })
    const callsWhileOpen = sharedSpies.extractDatasetPairs.mock.calls.length

    const datasetPanel = screen.getByLabelText("Dataset Pairs Panel")
    fireEvent.click(within(datasetPanel).getByLabelText("Close Panel"))
    await waitFor(() => {
      expect(screen.queryByLabelText("Dataset Pairs Panel")).toBeNull()
    })
    // Let any deferred-markdown settle pass finish before sampling the counter.
    await new Promise((resolve) => setTimeout(resolve, 60))
    const callsAfterClose = sharedSpies.extractDatasetPairs.mock.calls.length

    fireEvent.click(screen.getByLabelText("Panel: Proof Validator"))
    await waitFor(() => {
      expect(screen.getByLabelText("Proof Validator Panel")).toBeTruthy()
    })
    await new Promise((resolve) => setTimeout(resolve, 60))
    const settled = sharedSpies.extractDatasetPairs.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, 120))
    // No background re-derivation while the dataset panel is unmounted.
    expect(sharedSpies.extractDatasetPairs.mock.calls.length).toBe(settled)
    expect(callsAfterClose).toBeGreaterThan(callsWhileOpen - 1)
  })
})
