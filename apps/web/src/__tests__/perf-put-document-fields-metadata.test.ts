import { afterEach, describe, expect, test, vi } from "vitest"
import {
  createHttpApiClient,
  type SaveDocumentResponse,
} from "../lib/httpApi"
import { createMemoryApiClient } from "../lib/memoryApi"

describe("Issue #45 (83c6b2d9): saveDocument fields=metadata client contract", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test("createHttpApiClient.saveDocument requests PUT /api/documents?path=...&fields=metadata and resolves SaveDocumentResponse without content", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          path: "chapters/ch01.md",
          kind: "script",
          revisionCount: 4,
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      )
    )

    const api = createHttpApiClient("http://127.0.0.1:3001")
    const saved: SaveDocumentResponse = await api.saveDocument(
      "chapters/ch01.md",
      {
        content: "## Page 01\n\n### p01_001 `bubble`\n> hi\n\nhello\n",
        author: "Tester",
        snapshotMessage: "Checkpoint",
      }
    )

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [requestUrl, requestInit] = fetchSpy.mock.calls[0]
    expect(requestUrl).toBe(
      "http://127.0.0.1:3001/api/documents?path=chapters%2Fch01.md&fields=metadata"
    )
    expect(requestInit).toEqual({
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "## Page 01\n\n### p01_001 `bubble`\n> hi\n\nhello\n",
        author: "Tester",
        snapshotMessage: "Checkpoint",
      }),
    })

    expect(saved).toEqual({
      path: "chapters/ch01.md",
      kind: "script",
      revisionCount: 4,
    })
    expect("content" in saved).toBe(false)
  })

  test("createMemoryApiClient.saveDocument returns { path, kind, revisionCount } without content while persisting updates", async () => {
    const api = createMemoryApiClient({
      docs: {
        "notes/draft.md": "# Draft\n",
      },
    })

    const autosaved: SaveDocumentResponse = await api.saveDocument(
      "notes/draft.md",
      {
        content: "# Updated Draft\n",
        author: "Tester",
      }
    )
    expect(autosaved).toEqual({
      path: "notes/draft.md",
      kind: "note",
      revisionCount: 1,
    })
    expect("content" in autosaved).toBe(false)

    const scriptContent =
      "---\nchapter: ch02\n---\n\n## Page 01\n\n### p01_001 `bubble`\n> src\n\ntl\n"
    const snapshotted: SaveDocumentResponse = await api.saveDocument(
      "notes/draft.md",
      {
        content: scriptContent,
        author: "Tester",
        snapshotMessage: "Converted to script",
      }
    )
    expect(snapshotted).toEqual({
      path: "notes/draft.md",
      kind: "script",
      revisionCount: 2,
      revision: expect.objectContaining({
        doc_path: "notes/draft.md",
        message: "Converted to script",
        author: "Tester",
      }),
    })
    expect("content" in snapshotted).toBe(false)
    expect("content" in (snapshotted.revision ?? {})).toBe(false)

    const fetched = await api.getDocument("notes/draft.md")
    expect(fetched.content).toBe(scriptContent)
    expect(fetched.revisionCount).toBe(2)
  })
})
