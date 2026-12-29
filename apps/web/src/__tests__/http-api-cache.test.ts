import { afterEach, describe, expect, test, vi } from "vitest"
import { createHttpApiClient } from "../lib/httpApi"

describe("httpApi document cache byte cap", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test("evicts oldest cached documents once total UTF-16 byte size exceeds 16 MiB", async () => {
    const oneMillionChars = "a".repeat(1024 * 1024) // 2 MiB in UTF-16 JS string memory
    const seenIfNoneMatch = new Map<string, string | null>()

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), "http://localhost")
        const docPath = url.searchParams.get("path") ?? ""
        const headers = new Headers(init?.headers)
        seenIfNoneMatch.set(docPath, headers.get("If-None-Match"))
        return new Response(
          JSON.stringify({
            path: docPath,
            content: oneMillionChars,
            revisionCount: 1,
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              ETag: `"etag-${docPath}"`,
            },
          }
        )
      })
    )

    const client = createHttpApiClient("http://localhost")

    // Load 9 distinct 2 MiB (UTF-16) documents -> 18 MiB total, exceeding 16 MiB cap.
    for (let i = 0; i < 9; i++) {
      await client.getDocument(`doc-${i}.md`)
    }

    // Oldest document (doc-0.md) should have been evicted (no If-None-Match sent).
    await client.getDocument("doc-0.md")
    expect(seenIfNoneMatch.get("doc-0.md")).toBeNull()

    // A recent document (doc-8.md) should still be cached (If-None-Match sent).
    await client.getDocument("doc-8.md")
    expect(seenIfNoneMatch.get("doc-8.md")).toBe('"etag-doc-8.md"')
  })
})
