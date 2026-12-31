// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { App } from "../App"
import { createMemoryApiClient } from "../lib/api"
import { PANEL_STORAGE_KEY } from "../lib/panelLayout"

beforeEach(() => {
  window.localStorage.clear()
  window.localStorage.setItem(
    PANEL_STORAGE_KEY,
    JSON.stringify({
      version: 1,
      left: { activeId: "explorer", pinned: true },
      right: { activeId: "scm", pinned: true },
      order: {
        left: ["explorer", "search", "extensions"],
        right: ["scm", "validator", "typer", "outline", "collab", "dataset"],
      },
    })
  )
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe("App external edit conflict banner integration", () => {
  test("renders ExternalEditConflictBanner on real App saveDocument returning externalEditPreserved: true, refreshes revisions, and dismisses cleanly", async () => {
    const api = createMemoryApiClient()
    const origSave = api.saveDocument.bind(api)
    vi.spyOn(api, "saveDocument").mockImplementation(async (docPath, input) => {
      const saved = await origSave(docPath, input)
      return {
        ...saved,
        externalEditPreserved: true,
      }
    })
    const listRevSpy = vi.spyOn(api, "listRevisions")

    render(<App apiClient={api} collabEnabled={false} />)
    fireEvent.click(await screen.findByText("ch01.md"))

    await waitFor(() => {
      expect(screen.getByText("Revisions (1)")).toBeTruthy()
    })

    const commitInput = screen.getByPlaceholderText("Finished Page 01 translation")
    fireEvent.input(commitInput, { target: { value: "Conflict save" } })
    fireEvent.click(screen.getByRole("button", { name: /Commit Snapshot/i }))

    const banner = await screen.findByTestId("external-edit-conflict-banner")
    expect(banner.textContent).toContain("modified outside Havoc")
    expect(banner.textContent).toContain("Your open edits were kept")

    const callsBefore = listRevSpy.mock.calls.length
    fireEvent.click(screen.getByRole("button", { name: /open revision history/i }))
    await waitFor(() => {
      expect(listRevSpy.mock.calls.length).toBeGreaterThan(callsBefore)
    })

    fireEvent.click(screen.getByRole("button", { name: /dismiss external edit warning/i }))
    expect(screen.queryByTestId("external-edit-conflict-banner")).toBeNull()
  })
})
