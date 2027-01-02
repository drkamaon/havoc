import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import * as React from "react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { App } from "../App"
import { createMemoryApiClient } from "../lib/api"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function makeRevision(id: number) {
  return {
    id,
    doc_path: "chapters/ch01.md",
    author: "Tester",
    message: `Snapshot ${id}`,
    content_hash: `h${id}`,
    created_at: 1765929600000 + id * 60_000,
    bytes: 16,
    lines: 2,
  }
}

async function openCh01AndScm(listRevisionsSpy: ReturnType<typeof vi.spyOn>) {
  fireEvent.click(screen.getByLabelText("Panel: Explorer"))
  fireEvent.click(await screen.findByText("ch01.md"))
  await waitFor(() => {
    expect(document.title).toBe("ch01.md — Split — Havoc")
  })
  fireEvent.click(screen.getByLabelText(/Panel: Source Control$/))
  await waitFor(() => {
    expect(listRevisionsSpy).toHaveBeenCalledWith("chapters/ch01.md")
  })
}

describe("Revision History load error & retry", () => {
  test("failed listRevisions surfaces error + Retry, does not wipe known count, and Retry recovers", async () => {
    const api = createMemoryApiClient()
    // Default fixture gives ch01.md one "Initial fixture" revision, so getDocument
    // reports revisionCount 1 and the Source Control badge shows 1. A failed list
    // refresh must NOT wipe that known count to 0.
    const listRevisionsSpy = vi.spyOn(api, "listRevisions")

    // First load of ch01's revisions fails.
    listRevisionsSpy.mockRejectedValue(new Error("network down"))

    render(<App apiClient={api} collabEnabled={false} />)

    await openCh01AndScm(listRevisionsSpy)

    // Inline error + accessible Retry button, and the known count badge stays 1.
    expect(await screen.findByText(/Couldn't load revisions/)).toBeTruthy()
    expect(await screen.findByText(/network down/)).toBeTruthy()
    const retryBtn = screen.getByRole("button", { name: "Retry" })
    expect(retryBtn).toBeTruthy()
    expect(screen.getByLabelText("1, Panel: Source Control")).toBeTruthy()

    // Retry must clear the error, render rows, and re-track the doc.
    listRevisionsSpy.mockResolvedValueOnce([makeRevision(2)])
    fireEvent.click(retryBtn)

    await waitFor(() => {
      expect(screen.queryByText(/Couldn't load revisions/)).toBeNull()
    })
    expect(await screen.findByText(/Snapshot 2/)).toBeTruthy()
  })

  test("closing and reopening Source Control triggers a real retry after a failure (no false-empty cache)", async () => {
    const api = createMemoryApiClient()
    const listRevisionsSpy = vi.spyOn(api, "listRevisions")

    // First load fails — must NOT mark the doc as successfully loaded.
    listRevisionsSpy.mockRejectedValueOnce(new Error("boom"))
    render(<App apiClient={api} collabEnabled={false} />)
    await openCh01AndScm(listRevisionsSpy)
    expect(await screen.findByText(/Couldn't load revisions/)).toBeTruthy()

    // Close Source Control, then reopen it. Because the failed load did not cache
    // the doc path as loaded, reopening must issue a real new listRevisions request.
    listRevisionsSpy.mockResolvedValueOnce([makeRevision(3)])
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(screen.getByLabelText(/Panel: Source Control/))
    await waitFor(() => {
      expect(screen.queryByText(/Couldn't load revisions/)).toBeNull()
    })
    expect(await screen.findByText(/Snapshot 3/)).toBeTruthy()
  })

  test("switching documents clears a previous document's load error", async () => {
    const api = createMemoryApiClient({
      docs: {
        "chapters/ch01.md":
          "---\nchapter: ch01\n---\n\n## Page 01\n\n[n]Hello\n",
        "chapters/ch02.md":
          "---\nchapter: ch02\n---\n\n## Page 01\n\n[n]Hi\n",
      },
    })

    const listRevisionsSpy = vi.spyOn(api, "listRevisions")
    listRevisionsSpy.mockRejectedValue(new Error("boom"))
    render(<App apiClient={api} collabEnabled={false} />)

    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    fireEvent.click(screen.getByLabelText(/Panel: Source Control/))
    expect(await screen.findByText(/Couldn't load revisions/)).toBeTruthy()

    // Switch to ch02 — the error from ch01 must be cleared.
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch02.md"))
    await waitFor(() => {
      expect(screen.queryByText(/Couldn't load revisions/)).toBeNull()
    })
  })

  test("stale out-of-order rejection after switching docs is ignored", async () => {
    const api = createMemoryApiClient({
      docs: {
        "chapters/ch01.md":
          "---\nchapter: ch01\n---\n\n## Page 01\n\n[n]Hello\n",
        "chapters/ch02.md":
          "---\nchapter: ch02\n---\n\n## Page 01\n\n[n]Hi\n",
      },
    })

    let rejectCh01: ((reason: Error) => void) | null = null
    const listRevisionsSpy = vi.spyOn(api, "listRevisions")
    const rejectHolder: { current: ((reason: Error) => void) | null } = {
      current: null,
    }
    listRevisionsSpy.mockImplementation((docPath) => {
      if (docPath === "chapters/ch01.md") {
        return new Promise((_resolve, reject) => {
          rejectHolder.current = reject
        })
      }
      return Promise.resolve([])
    })

    render(<App apiClient={api} collabEnabled={false} />)

    // Open ch01's Source Control with a pending request.
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    fireEvent.click(screen.getByLabelText(/Panel: Source Control/))
    await waitFor(() => {
      expect(listRevisionsSpy).toHaveBeenCalledWith("chapters/ch01.md")
    })

    // Switch to ch02 and open its Source Control (real request resolves cleanly).
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch02.md"))
    fireEvent.click(screen.getByLabelText(/Panel: Source Control/))
    await waitFor(() => {
      expect(listRevisionsSpy).toHaveBeenCalledWith("chapters/ch02.md")
    })

    // ch01's request rejects late — it must be ignored (no error for ch02).
    rejectHolder.current?.(new Error("late failure"))
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByText(/Couldn't load revisions/)).toBeNull()
  })
})
