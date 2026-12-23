import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { App } from "../App"
import {
  createHttpApiClient,
  createMemoryApiClient,
  type DocumentPayload,
  type VaultTreeNode,
} from "../lib/api"
import { PANEL_STORAGE_KEY } from "../lib/panelLayout"

function makeTyperExportJson(id: string, name: string) {
  return {
    id,
    name,
    version: "3.0.1",
    folders: [{ id: "f1", name: "General", parentId: null, order: 0 }],
    styles: [
      {
        id: `s-${id}`,
        name: `[n] ${name}`,
        folder: "f1",
        prefixes: ["[n]"],
        prefixColor: "#FFF3B0",
        fontName: "CCVictorySpeech",
        fontPostScriptName: "CCVictorySpeech",
        fontSize: 20,
        alignment: "center",
        syntheticBold: false,
        syntheticItalic: false,
        color: "#000000",
      },
    ],
    ignoreLinePrefixes: ["##"],
    ignoreTags: [],
  }
}

describe("Issue #107 (91f2dec4): workbench mutation waterfalls & document ETag cache", () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    window.localStorage.clear()
  })

  test("createHttpApiClient().getDocument caches ETag, sends If-None-Match, serves 304 from cache, and invalidates on mutations", async () => {
    const docPath = "chapters/ch01.md"
    const payloadV1: DocumentPayload = {
      path: docPath,
      content: "# Version 1\n",
      kind: "note",
      updatedAt: 1000,
      revisionCount: 1,
    }
    const payloadV2: DocumentPayload = {
      path: docPath,
      content: "# Version 2\n",
      kind: "note",
      updatedAt: 2000,
      revisionCount: 2,
    }

    const fetchSpy = vi.spyOn(globalThis, "fetch")
    const api = createHttpApiClient("http://127.0.0.1:3001")

    // 1. Cold GET stores ETag.
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify(payloadV1), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          ETag: 'W/"etag-v1"',
        },
      })
    )
    const first = await api.getDocument(docPath)
    expect(first).toEqual(payloadV1)
    expect(fetchSpy.mock.calls[0]?.[1]).toBeUndefined()

    // Mutating returned object must not corrupt cached copy.
    first.content = "mutated locally"

    // 2. Warm GET sends If-None-Match and returns cached payload on 304.
    fetchSpy.mockResolvedValueOnce(
      new Response(null, {
        status: 304,
        headers: { ETag: 'W/"etag-v1-revalidated"' },
      })
    )
    const second = await api.getDocument(docPath)
    expect(second).toEqual(payloadV1)
    expect(fetchSpy.mock.calls[1]?.[1]).toEqual({
      headers: { "If-None-Match": 'W/"etag-v1"' },
    })

    // 3. Subsequent GET sends updated ETag from 304 response.
    fetchSpy.mockResolvedValueOnce(
      new Response(null, {
        status: 304,
      })
    )
    await api.getDocument(docPath)
    expect(fetchSpy.mock.calls[2]?.[1]).toEqual({
      headers: { "If-None-Match": 'W/"etag-v1-revalidated"' },
    })

    // 4. saveDocument invalidates cached ETag for docPath.
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ path: docPath, kind: "note", revisionCount: 2 }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    )
    await api.saveDocument(docPath, { content: "# Version 2\n" })

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify(payloadV2), {
        status: 200,
        headers: { "Content-Type": "application/json", ETag: 'W/"etag-v2"' },
      })
    )
    const afterSave = await api.getDocument(docPath)
    expect(afterSave).toEqual(payloadV2)
    expect(fetchSpy.mock.calls[4]?.[1]).toBeUndefined()

    // 5. createRevision invalidates cached ETag for docPath.
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ revision: null }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      })
    )
    await api.createRevision(docPath, { message: "Manual", author: "Tester" })

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify(payloadV2), {
        status: 200,
        headers: { "Content-Type": "application/json", ETag: 'W/"etag-v3"' },
      })
    )
    await api.getDocument(docPath)
    expect(fetchSpy.mock.calls[6]?.[1]).toBeUndefined()

    // 6. restoreRevision invalidates cached ETag for docPath.
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify(payloadV1), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    )
    await api.restoreRevision(1, docPath, "Tester")

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify(payloadV1), {
        status: 200,
        headers: { "Content-Type": "application/json", ETag: 'W/"etag-v4"' },
      })
    )
    await api.getDocument(docPath)
    expect(fetchSpy.mock.calls[8]?.[1]).toBeUndefined()

    // 7. deleteDocument invalidates cached ETag for docPath.
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    )
    await api.deleteDocument(docPath)

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify(payloadV1), {
        status: 200,
        headers: { "Content-Type": "application/json", ETag: 'W/"etag-v5"' },
      })
    )
    await api.getDocument(docPath)
    expect(fetchSpy.mock.calls[10]?.[1]).toBeUndefined()

    // 8. Bounded LRU cache (64 entries): caching 65 distinct paths evicts the oldest entry.
    fetchSpy.mockClear()
    const lruApi = createHttpApiClient("http://127.0.0.1:3001")
    for (let i = 0; i < 65; i++) {
      const p = `notes/lru-${i}.md`
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            path: p,
            content: `# Doc ${i}\n`,
            kind: "note",
            revisionCount: 1,
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              ETag: `W/"etag-lru-${i}"`,
            },
          }
        )
      )
      await lruApi.getDocument(p)
    }
    // Oldest entry (lru-0) should have been evicted -> no If-None-Match header.
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          path: "notes/lru-0.md",
          content: "# Doc 0\n",
          kind: "note",
          revisionCount: 1,
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            ETag: 'W/"etag-lru-0-new"',
          },
        }
      )
    )
    await lruApi.getDocument("notes/lru-0.md")
    expect(fetchSpy.mock.calls[65]?.[1]).toBeUndefined()

    // Newer entry (lru-64) should still be cached -> sends If-None-Match.
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 304 }))
    await lruApi.getDocument("notes/lru-64.md")
    expect(fetchSpy.mock.calls[66]?.[1]).toEqual({
      headers: { "If-None-Match": 'W/"etag-lru-64"' },
    })
  })

  test("handleCommitSnapshot and handleRestoreRevision with SCM open update revisions in 1 request without listRevisions, and fall back when revision is omitted", async () => {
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

    const api = createMemoryApiClient()
    const listRevSpy = vi.spyOn(api, "listRevisions")
    const saveDocSpy = vi.spyOn(api, "saveDocument")
    const restoreRevSpy = vi.spyOn(api, "restoreRevision")

    render(<App apiClient={api} collabEnabled={false} />)
    fireEvent.click(await screen.findByText("ch01.md"))

    await waitFor(() => {
      expect(screen.getByText("Revisions (1)")).toBeTruthy()
    })
    const initialListCalls = listRevSpy.mock.calls.length

    // 1. Commit snapshot with returned revision -> 0 extra listRevisions calls, prepends revision.
    const commitInput = screen.getByPlaceholderText("Finished Page 01 translation")
    fireEvent.input(commitInput, { target: { value: "First inline snapshot" } })
    fireEvent.click(screen.getByRole("button", { name: /Commit Snapshot/i }))

    await waitFor(() => {
      expect(screen.getByText("Revisions (2)")).toBeTruthy()
    })
    expect(screen.getByText(/#\d+\s*·\s*First inline snapshot/)).toBeTruthy()
    expect(saveDocSpy).toHaveBeenCalledTimes(1)
    expect(listRevSpy.mock.calls.length).toBe(initialListCalls)

    // 2. Restore revision with returned revision -> 0 extra listRevisions calls, prepends restored revision.
    const diffButtons = screen.getAllByRole("button", { name: /^Diff/i })
    fireEvent.click(diffButtons[diffButtons.length - 1]!)
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Restore Revision/i })).toBeTruthy()
    })
    fireEvent.click(screen.getByRole("button", { name: /Restore Revision/i }))
    fireEvent.click(await screen.findByRole("button", { name: /Confirm Restore/i }))

    await waitFor(() => {
      expect(screen.getByText("Revisions (3)")).toBeTruthy()
    })
    expect(restoreRevSpy).toHaveBeenCalledTimes(1)
    expect(listRevSpy.mock.calls.length).toBe(initialListCalls)

    // 3. When saveDocument omits revision (e.g. legacy server or quota skip), falls back to listRevisions.
    const origSave = api.saveDocument.bind(api)
    saveDocSpy.mockImplementationOnce(async (docPath, input) => {
      const result = await origSave(docPath, input)
      return {
        path: result.path,
        kind: result.kind,
        revisionCount: result.revisionCount,
      }
    })
    fireEvent.input(screen.getByPlaceholderText("Finished Page 01 translation"), {
      target: { value: "Fallback snapshot" },
    })
    fireEvent.click(screen.getByRole("button", { name: /Commit Snapshot/i }))

    await waitFor(() => {
      expect(screen.getByText("Revisions (4)")).toBeTruthy()
    })
    expect(screen.getByText(/#\d+\s*·\s*Fallback snapshot/)).toBeTruthy()
    expect(listRevSpy.mock.calls.length).toBe(initialListCalls + 1)
  })

  test("handleCommitSnapshot caps locally prepended SCM revisions at 50 entries without calling listRevisions", async () => {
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

    const api = createMemoryApiClient()
    for (let i = 1; i <= 50; i++) {
      await api.createRevision("chapters/ch01.md", {
        message: `Seed rev ${i}`,
        author: "Tester",
      })
    }
    // Mirror server listRevisions default 50-item cap.
    const origListRevs = api.listRevisions.bind(api)
    const listRevSpy = vi
      .spyOn(api, "listRevisions")
      .mockImplementation(async (docPath) => (await origListRevs(docPath)).slice(0, 50))

    render(<App apiClient={api} collabEnabled={false} />)
    fireEvent.click(await screen.findByText("ch01.md"))

    await waitFor(() => {
      expect(screen.getByText("Revisions (50)")).toBeTruthy()
    })
    const initialListCalls = listRevSpy.mock.calls.length

    fireEvent.input(screen.getByPlaceholderText("Finished Page 01 translation"), {
      target: { value: "Rev 51 cap check" },
    })
    fireEvent.click(screen.getByRole("button", { name: /Commit Snapshot/i }))

    await waitFor(() => {
      expect(screen.getByText(/#\d+\s*·\s*Rev 51 cap check/)).toBeTruthy()
    })
    expect(screen.getByText("Revisions (50)")).toBeTruthy()
    expect(listRevSpy.mock.calls.length).toBe(initialListCalls)
  })

  test("handleSelectProfile and handleImportProfile update local profiles in 1 request without listTyperProfiles and keep state untouched on rejection", async () => {
    window.localStorage.setItem(
      PANEL_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        left: { activeId: "explorer", pinned: true },
        right: { activeId: "typer", pinned: true },
        order: {
          left: ["explorer", "search", "extensions"],
          right: ["typer", "scm", "validator", "outline", "collab", "dataset"],
        },
      })
    )

    const api = createMemoryApiClient({
      profiles: [
        {
          name: "Alpha Profile",
          json: makeTyperExportJson("alpha", "Alpha Profile"),
          active: true,
        },
        {
          name: "Beta Profile",
          json: makeTyperExportJson("beta", "Beta Profile"),
          active: false,
        },
      ],
    })
    const listProfilesSpy = vi.spyOn(api, "listTyperProfiles")
    const activateSpy = vi.spyOn(api, "activateTyperProfile")
    const importSpy = vi.spyOn(api, "importTyperProfile")

    render(<App apiClient={api} collabEnabled={false} />)
    await waitFor(() => {
      expect(listProfilesSpy).toHaveBeenCalledTimes(1)
    })
    await waitFor(() => {
      expect(screen.getByText("Alpha Profile")).toBeTruthy()
    })

    // 1. Selecting Beta Profile updates local state with 0 extra listTyperProfiles calls.
    const profileTrigger = screen.getByRole("combobox", {
      name: /TypeR Profile/i,
    })
    fireEvent.click(profileTrigger)
    const betaOption = await screen.findByRole("option", {
      name: /Beta Profile/i,
    })
    fireEvent.click(betaOption)

    await waitFor(() => {
      expect(activateSpy).toHaveBeenCalledWith("beta-profile")
      expect(profileTrigger.textContent).toContain("Beta Profile")
    })
    expect(listProfilesSpy).toHaveBeenCalledTimes(1)

    // 2. Rejected activation leaves local state untouched (still Beta Profile).
    activateSpy.mockRejectedValueOnce(new Error("Activation rejected"))
    fireEvent.click(profileTrigger)
    const alphaOption = await screen.findByRole("option", {
      name: /Alpha Profile/i,
    })
    fireEvent.click(alphaOption)

    await waitFor(() => {
      expect(screen.getByText("Activation rejected")).toBeTruthy()
    })
    expect(profileTrigger.textContent).toContain("Beta Profile")
    expect(listProfilesSpy).toHaveBeenCalledTimes(1)

    // 3. Importing a new profile updates local state in 1 request with 0 extra listTyperProfiles calls.
    const gammaText = JSON.stringify(makeTyperExportJson("gamma", "Gamma Profile"))
    const gammaFile = new File([gammaText], "Gamma Profile.json", {
      type: "application/json",
    })
    Object.defineProperty(gammaFile, "text", { value: async () => gammaText })
    const fileInput = document.querySelector(
      'input[type="file"]:not([data-testid="open-file-input"])'
    ) as HTMLInputElement
    expect(fileInput).toBeTruthy()
    fireEvent.change(fileInput, { target: { files: [gammaFile] } })

    await waitFor(() => {
      expect(importSpy).toHaveBeenCalledTimes(1)
      expect(profileTrigger.textContent).toContain("Gamma Profile")
    })
    expect(listProfilesSpy).toHaveBeenCalledTimes(1)

    // 4. Rejected import leaves local state untouched (still Gamma Profile).
    importSpy.mockRejectedValueOnce(new Error("Quota exceeded"))
    const badText = JSON.stringify(makeTyperExportJson("delta", "Delta Profile"))
    const badFile = new File([badText], "Delta Profile.json", {
      type: "application/json",
    })
    Object.defineProperty(badFile, "text", { value: async () => badText })
    fireEvent.change(fileInput, { target: { files: [badFile] } })

    await waitFor(() => {
      expect(
        screen.getByText(/Could not import the profile: Quota exceeded/i)
      ).toBeTruthy()
    })
    expect(profileTrigger.textContent).toContain("Gamma Profile")
    expect(listProfilesSpy).toHaveBeenCalledTimes(1)
  })

  test("handleDeleteDoc with another open tab starts getVaultTree and getDocument concurrently before either resolves", async () => {
    window.localStorage.setItem(
      PANEL_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        left: { activeId: "explorer", pinned: true },
        right: { activeId: null, pinned: false },
        order: {
          left: ["explorer", "search", "extensions"],
          right: ["scm", "validator", "typer", "outline", "collab", "dataset"],
        },
      })
    )

    const api = createMemoryApiClient()
    const origGetTree = api.getVaultTree.bind(api)
    const origGetDoc = api.getDocument.bind(api)

    render(<App apiClient={api} collabEnabled={false} />)

    // Open two documents so both tabs are open, with welcome.md active.
    fireEvent.click(await screen.findByText("ch01.md"))
    await waitFor(() => {
      expect(screen.getByLabelText("Script Status")).toBeTruthy()
    })
    fireEvent.click(await screen.findByText("welcome.md"))
    await waitFor(() => {
      expect(document.title).toContain("welcome.md")
    })

    // Defer both getVaultTree and getDocument after deleteDocument resolves.
    let resolveTree!: (tree: VaultTreeNode[]) => void
    let resolveNextDoc!: (doc: DocumentPayload) => void
    const getTreeSpy = vi.spyOn(api, "getVaultTree").mockImplementationOnce(
      () =>
        new Promise<VaultTreeNode[]>((resolve) => {
          resolveTree = resolve
        })
    )
    const getDocSpy = vi.spyOn(api, "getDocument").mockImplementationOnce(
      () =>
        new Promise<DocumentPayload>((resolve) => {
          resolveNextDoc = resolve
        })
    )

    // Delete active welcome.md via Explorer delete button + confirmation dialog.
    const deleteButtons = screen.getAllByRole("button", {
      name: "Delete Document",
    })
    // Trigger delete on the active document row (welcome.md is the second doc in tree: chapters/ch01.md, notes/welcome.md).
    fireEvent.click(deleteButtons[deleteButtons.length - 1]!)
    fireEvent.click(await screen.findByRole("button", { name: /Confirm Delete/i }))

    // Both getVaultTree and getDocument("chapters/ch01.md") must be in flight concurrently BEFORE either resolves.
    await waitFor(() => {
      expect(getTreeSpy).toHaveBeenCalledTimes(1)
      expect(getDocSpy).toHaveBeenCalledWith("chapters/ch01.md")
    })

    const [realTree, realDoc] = await Promise.all([
      origGetTree(),
      origGetDoc("chapters/ch01.md"),
    ])
    await act(async () => {
      resolveTree(realTree)
      resolveNextDoc(realDoc)
    })

    await waitFor(() => {
      expect(screen.getByLabelText("Script Status")).toBeTruthy()
    })
  })
})
