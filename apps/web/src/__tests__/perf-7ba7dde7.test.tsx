import * as shared from "@havoc/shared"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import * as Y from "yjs"
import { App } from "../App"
import { createMemoryApiClient } from "../lib/api"

let latestMockProvider: {
  doc: Y.Doc
  emitSync: (synced: boolean) => void
} | null = null

vi.mock("y-websocket", () => ({
  WebsocketProvider: class {
    doc: Y.Doc
    synced = false
    private listeners = new Map<string, Set<(...args: unknown[]) => void>>()
    awareness = {
      clientID: 1,
      setLocalStateField() {},
      getStates: () => new Map(),
      on() {},
      off() {},
    }
    constructor(_url: string, _room: string, doc: Y.Doc) {
      this.doc = doc
      latestMockProvider = {
        doc,
        emitSync: (synced: boolean) => {
          this.synced = synced
          for (const fn of this.listeners.get("sync") ?? []) fn(synced)
        },
      }
    }
    on(event: string, fn: (...args: unknown[]) => void) {
      let set = this.listeners.get(event)
      if (!set) {
        set = new Set()
        this.listeners.set(event, set)
      }
      set.add(fn)
    }
    off(event: string, fn: (...args: unknown[]) => void) {
      this.listeners.get(event)?.delete(fn)
    }
    destroy() {}
  },
}))

const SAMPLE_CHAPTER = `---
chapter: ch01
src: ja
tgt: vi
status: draft
tags:
  - comic-tl
---

## Page 01
![[p01.png]]

### p01_001 \`bubble\`
> お前、本当に
> やる気か？

[n]Mày định làm thật đấy à?

### p01_002 \`free\`
> マジかよ…

Thật luôn á…?
`

describe("Perf insight 7ba7dde7: zero full parseComicScript on local Split edits & incremental remote updates", () => {
  beforeEach(() => {
    window.localStorage.clear()
    latestMockProvider = null
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test("HavocWorkbench + SplitScriptEditor runs ZERO parseComicScript calls on local Split edits and at most ONE on remote Yjs updates", async () => {
    const api = createMemoryApiClient({
      docs: {
        "chapters/ch01.md": SAMPLE_CHAPTER,
      },
    })

    const parseSpy = vi.spyOn(shared, "parseComicScript")
    const serializeSpy = vi.spyOn(shared, "serializeComicScript")
    const patchSpy = vi.spyOn(shared, "patchComicScriptBlock")
    const reparseSpy = vi.spyOn(shared, "reparseComicScriptIncremental")

    render(<App apiClient={api} collabEnabled={true} />)
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))

    const tlInput = await screen.findByLabelText<HTMLTextAreaElement>(
      "TL for p01_001"
    )
    expect(tlInput.value).toBe("[n]Mày định làm thật đấy à?")

    // Seed Yjs doc from remote peer sync so collab mirror is active
    await waitFor(() => {
      expect(latestMockProvider).not.toBeNull()
    })
    const clientYDoc = latestMockProvider!.doc
    const peerDoc = new Y.Doc()
    peerDoc.getText("markdown").insert(0, SAMPLE_CHAPTER)
    await act(async () => {
      Y.applyUpdate(clientYDoc, Y.encodeStateAsUpdate(peerDoc))
      latestMockProvider!.emitSync(true)
    })

    // Verify the spy genuinely intercepts App.tsx's parseComicScript calls on initial load,
    // then clear spy counts after initial open + initial Yjs sync.
    expect(parseSpy.mock.calls.length).toBeGreaterThan(0)
    parseSpy.mockClear()
    serializeSpy.mockClear()
    patchSpy.mockClear()
    reparseSpy.mockClear()

    // 1. Local Split block text edit (flush on blur) -> ZERO full parseComicScript calls!
    const clientYText = clientYDoc.getText("markdown")
    const yTextToStringSpy = vi.spyOn(
      clientYText as unknown as { toString: () => string },
      "toString"
    )
    fireEvent.input(tlInput, {
      target: { value: "[n]Local targeted edit 🚀" },
    })
    fireEvent.blur(tlInput)

    expect(parseSpy).toHaveBeenCalledTimes(0)
    expect(serializeSpy).toHaveBeenCalledTimes(0)
    expect(patchSpy.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(yTextToStringSpy).toHaveBeenCalledTimes(0)
    expect(clientYDoc.getText("markdown").toString()).toContain(
      "[n]Local targeted edit 🚀"
    )

    // 2. Local Split block skip toggle -> ZERO full parseComicScript / serializeComicScript calls!
    patchSpy.mockClear()
    yTextToStringSpy.mockClear()
    const skipSwitch = screen.getByRole("switch", { name: "Skip p01_001" })
    fireEvent.click(skipSwitch)

    expect(parseSpy).toHaveBeenCalledTimes(0)
    expect(serializeSpy).toHaveBeenCalledTimes(0)
    expect(patchSpy.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(yTextToStringSpy).toHaveBeenCalledTimes(0)
    expect(clientYDoc.getText("markdown").toString()).toContain(
      "### p01_001 `bubble` #skip"
    )

    // 3. Incoming remote single-block Yjs update -> ZERO full parseComicScript calls!
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(clientYDoc))
    const peerText = peerDoc.getText("markdown")
    const currentStr = peerText.toString()
    const remoteTarget = "Thật luôn á…?"
    const remoteIdx = currentStr.indexOf(remoteTarget)
    expect(remoteIdx).toBeGreaterThan(0)

    parseSpy.mockClear()
    yTextToStringSpy.mockClear()
    peerDoc.transact(() => {
      peerText.delete(remoteIdx, remoteTarget.length)
      peerText.insert(remoteIdx, "Remote peer edit ✨")
    })
    await act(async () => {
      Y.applyUpdate(clientYDoc, Y.encodeStateAsUpdate(peerDoc))
    })

    expect(parseSpy).toHaveBeenCalledTimes(0)
    expect(serializeSpy).toHaveBeenCalledTimes(0)
    expect(reparseSpy.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(yTextToStringSpy).toHaveBeenCalledTimes(0)
    await waitFor(() => {
      expect(
        screen.getByLabelText<HTMLTextAreaElement>("TL for p01_002").value
      ).toBe("Remote peer edit ✨")
    })

    // 4. Incoming remote structural Yjs update (adding a new block heading) -> at most ONE parseComicScript call!
    parseSpy.mockClear()
    const beforeStructural = peerText.toString()
    peerDoc.transact(() => {
      peerText.insert(
        beforeStructural.length,
        "\n### p01_003 `bubble`\n> 新規\n\nNew block\n"
      )
    })
    await act(async () => {
      Y.applyUpdate(clientYDoc, Y.encodeStateAsUpdate(peerDoc))
    })

    expect(parseSpy.mock.calls.length).toBeLessThanOrEqual(1)
    await waitFor(() => {
      expect(screen.getByLabelText("TL for p01_003")).toBeTruthy()
    })

    peerDoc.destroy()
  })
})
