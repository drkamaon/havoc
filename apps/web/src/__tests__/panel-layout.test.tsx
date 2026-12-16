import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, test } from "vitest"
import { App } from "../App"
import { createMemoryApiClient } from "../lib/api"
import { PANEL_STORAGE_KEY, defaultPanelLayout } from "../lib/panelLayout"

function renderApp() {
  return render(<App apiClient={createMemoryApiClient()} collabEnabled={false} />)
}

function storedLayout() {
  const raw = window.localStorage.getItem(PANEL_STORAGE_KEY)
  return raw ? JSON.parse(raw) : null
}

describe("panel rail layout: floating default, pin/dock, move, persistence", () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  test("panels open floating by default with no layout shift and close on Escape", async () => {
    renderApp()

    expect(screen.queryByLabelText("Explorer Panel")).toBeNull()
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))

    const frame = await screen.findByLabelText("Explorer Panel")
    expect(frame.getAttribute("data-mode")).toBe("floating")

    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => {
      expect(screen.queryByLabelText("Explorer Panel")).toBeNull()
    })
  })

  test("pinning docks the panel and persists the preference", async () => {
    renderApp()
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    await screen.findByLabelText("Explorer Panel")

    fireEvent.click(screen.getByLabelText("Pin Panel"))

    await waitFor(() => {
      expect(screen.getByLabelText("Explorer Panel").getAttribute("data-mode")).toBe(
        "docked"
      )
    })
    const persisted = storedLayout()
    expect(persisted.left.pinned).toBe(true)
    expect(persisted.left.activeId).toBe("explorer")
  })

  test("a pinned panel moved across rails rehydrates in its new rail", async () => {
    const first = renderApp()
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    await screen.findByLabelText("Explorer Panel")

    fireEvent.click(screen.getByLabelText("Pin Panel"))
    await waitFor(() => {
      expect(storedLayout().left.pinned).toBe(true)
    })

    fireEvent.click(screen.getByLabelText("Move Explorer to Right Rail"))
    await waitFor(() => {
      expect(storedLayout().right.activeId).toBe("explorer")
    })
    expect(storedLayout().left.activeId).toBeNull()
    first.unmount()

    renderApp()
    await waitFor(() => {
      expect(screen.getByLabelText("Explorer Panel")).toBeTruthy()
    })
    expect(screen.getByLabelText("Move Explorer to Left Rail")).toBeTruthy()
  })

  test("unpinned floating panels stay transient across reloads", async () => {
    const first = renderApp()
    fireEvent.click(screen.getByLabelText("Panel: Search"))
    await screen.findByLabelText("Search Panel")

    first.unmount()
    renderApp()
    expect(screen.queryByLabelText("Search Panel")).toBeNull()
  })

  test("closing a panel persists the closed side", async () => {
    renderApp()
    fireEvent.click(screen.getByLabelText("Panel: Proof Validator"))
    const frame = await screen.findByLabelText("Proof Validator Panel")
    fireEvent.click(
      frame.querySelector('[aria-label="Close Panel"]') as HTMLElement
    )

    await waitFor(() => {
      expect(storedLayout().right.activeId).toBeNull()
    })
  })

  test("invalid persisted layout falls back to defaults with both rails closed", async () => {
    window.localStorage.setItem(
      PANEL_STORAGE_KEY,
      JSON.stringify({ version: 99, left: "nonsense" })
    )
    renderApp()

    expect(screen.queryByLabelText("Explorer Panel")).toBeNull()
    expect(screen.queryByLabelText("Proof Validator Panel")).toBeNull()
    expect(defaultPanelLayout().left.activeId).toBeNull()
  })
})
