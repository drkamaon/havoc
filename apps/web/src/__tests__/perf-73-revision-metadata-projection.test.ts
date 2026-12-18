import { afterEach, describe, expect, test, vi } from "vitest"
import { createHttpApiClient, type RevisionSummary } from "../lib/httpApi"

describe("Issue #73 (5597f2c7): createRevision fields=metadata client contract", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test("createHttpApiClient.createRevision requests POST /api/documents/revisions?path=...&fields=metadata and resolves RevisionSummary without content", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          revision: {
            id: 42,
            doc_path: "chapters/ch01.md",
            message: "Manual checkpoint",
            author: "Tester",
            created_at: 1700000000000,
            bytes: 128,
            lines: 5,
          },
        }),
        {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }
      )
    )

    const api = createHttpApiClient("http://127.0.0.1:3001")
    const created: RevisionSummary | null = await api.createRevision(
      "chapters/ch01.md",
      {
        message: "Manual checkpoint",
        author: "Tester",
        content: "## Page 01\n\n### p01_001 `bubble`\n> hi\nhello",
      }
    )

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [requestUrl, requestInit] = fetchSpy.mock.calls[0]
    expect(requestUrl).toBe(
      "http://127.0.0.1:3001/api/documents/revisions?path=chapters%2Fch01.md&fields=metadata"
    )
    expect(requestInit).toEqual({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Manual checkpoint",
        author: "Tester",
        content: "## Page 01\n\n### p01_001 `bubble`\n> hi\nhello",
      }),
    })

    expect(created).toEqual({
      id: 42,
      doc_path: "chapters/ch01.md",
      message: "Manual checkpoint",
      author: "Tester",
      created_at: 1700000000000,
      bytes: 128,
      lines: 5,
    })
    expect("content" in created!).toBe(false)
    expect("content_hash" in created!).toBe(false)
  })

  test("createHttpApiClient.createRevision resolves null when server returns { revision: null }", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ revision: null }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      })
    )

    const api = createHttpApiClient("http://127.0.0.1:3001")
    const created = await api.createRevision("chapters/ch01.md", {
      message: "Deduped",
      author: "Tester",
    })
    expect(created).toBeNull()
  })
})
