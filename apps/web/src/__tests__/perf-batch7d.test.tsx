import * as shared from "@havoc/shared"
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import * as React from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import * as Y from "yjs"

const { renderCounts, MockWebsocketProvider, yjsStats } = vi.hoisted(() => {
  const renderCounts = {
    titleBar: 0,
    leftRail: 0,
    rightRail: 0,
  }
  const yjsStats = {
    encodeStateAsUpdateCalls: 0,
  }

  type AwarenessListener = (...args: unknown[]) => void
  type ProviderListener = (...args: unknown[]) => void
  type SyncMessageHandler = (
    encoder: unknown,
    decoder: unknown,
    provider: unknown,
    emitSynced: boolean,
    messageType: number
  ) => void

  class MockAwareness {
    clientID: number
    states = new Map<number, Record<string, unknown>>()
    setLocalStateFieldCalls: Array<{ field: string; value: unknown }> = []
    private listeners = new Map<string, Set<AwarenessListener>>()

    constructor(clientID: number) {
      this.clientID = clientID
    }

    getStates() {
      return this.states
    }

    setLocalStateField(field: string, value: unknown) {
      this.setLocalStateFieldCalls.push({ field, value })
      const prev = this.states.get(this.clientID) ?? {}
      this.states.set(this.clientID, { ...prev, [field]: value })
      this.emit("change", [{ added: [], updated: [this.clientID], removed: [] }, "local"])
      this.emit("update", [{ added: [], updated: [this.clientID], removed: [] }, "local"])
    }

    setRemoteState(clientId: number, state: Record<string, unknown> | null) {
      const had = this.states.has(clientId)
      if (state === null) {
        this.states.delete(clientId)
        this.emit("change", [{ added: [], updated: [], removed: [clientId] }, "remote"])
        this.emit("update", [{ added: [], updated: [], removed: [clientId] }, "remote"])
        return
      }
      this.states.set(clientId, state)
      const change = had
        ? { added: [], updated: [clientId], removed: [] }
        : { added: [clientId], updated: [], removed: [] }
      this.emit("change", [change, "remote"])
      this.emit("update", [change, "remote"])
    }

    emitHeartbeat(clientIds: number[]) {
      const payload = { added: [], updated: clientIds, removed: [] }
      this.emit("update", [payload, "remote"])
      this.emit("change", [payload, "remote"])
    }

    on(event: string, fn: AwarenessListener) {
      let set = this.listeners.get(event)
      if (!set) {
        set = new Set()
        this.listeners.set(event, set)
      }
      set.add(fn)
    }

    off(event: string, fn: AwarenessListener) {
      this.listeners.get(event)?.delete(fn)
    }

    emit(event: string, args: unknown[]) {
      for (const fn of this.listeners.get(event) ?? []) {
        fn(...args)
      }
    }
  }

  class MockWebsocketProvider {
    static instances: MockWebsocketProvider[] = []
    static activeCount = 0
    static nextClientId = 1

    url: string
    roomname: string
    doc: Y.Doc
    synced = false
    destroyed = false
    disconnected = false
    origSyncHandlerCalls = 0
    awareness: MockAwareness
    messageHandlers: Array<SyncMessageHandler | undefined>
    private listeners = new Map<string, Set<ProviderListener>>()

    constructor(url: string, roomname: string, doc: Y.Doc) {
      this.url = url
      this.roomname = roomname
      this.doc = doc
      this.awareness = new MockAwareness(MockWebsocketProvider.nextClientId++)
      this.messageHandlers = [
        () => {
          this.origSyncHandlerCalls += 1
        },
      ]
      MockWebsocketProvider.instances.push(this)
      MockWebsocketProvider.activeCount += 1
    }

    on(event: string, fn: ProviderListener) {
      let set = this.listeners.get(event)
      if (!set) {
        set = new Set()
        this.listeners.set(event, set)
      }
      set.add(fn)
    }

    off(event: string, fn: ProviderListener) {
      this.listeners.get(event)?.delete(fn)
    }

    emitStatus(status: "connecting" | "connected" | "disconnected") {
      for (const fn of this.listeners.get("status") ?? []) {
        fn({ status })
      }
    }

    emitSync(synced: boolean) {
      this.synced = synced
      for (const fn of this.listeners.get("sync") ?? []) {
        fn(synced)
      }
    }

    disconnect() {
      this.disconnected = true
    }

    destroy() {
      if (!this.destroyed) {
        this.destroyed = true
        MockWebsocketProvider.activeCount = Math.max(
          0,
          MockWebsocketProvider.activeCount - 1
        )
      }
    }
  }

  return { renderCounts, MockWebsocketProvider, yjsStats }
})

function sendServerSyncStep1(
  provider: InstanceType<typeof MockWebsocketProvider>,
  serverStateVector: Uint8Array
) {
  const out = encoding.createEncoder()
  encoding.writeVarUint(out, 0)
  encoding.writeVarUint8Array(out, serverStateVector)
  const decoder = decoding.createDecoder(encoding.toUint8Array(out))
  const replyEncoder = encoding.createEncoder()
  provider.messageHandlers[0]?.(replyEncoder, decoder, provider, true, 0)
}

vi.mock("y-websocket", () => ({
  WebsocketProvider: MockWebsocketProvider,
}))

vi.mock("yjs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("yjs")>()
  return {
    ...actual,
    encodeStateAsUpdate: (
      ...args: Parameters<typeof actual.encodeStateAsUpdate>
    ) => {
      yjsStats.encodeStateAsUpdateCalls += 1
      return actual.encodeStateAsUpdate(...args)
    },
  }
})

vi.mock("../components/TitleBar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/TitleBar")>()
  const Real = actual.TitleBar
  const TrackedTitleBar = React.memo(function TrackedTitleBar(
    props: React.ComponentProps<typeof Real>
  ) {
    renderCounts.titleBar += 1
    return React.createElement(Real, props)
  })
  return {
    ...actual,
    TitleBar: TrackedTitleBar,
  }
})

vi.mock("../components/ActivityBar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/ActivityBar")>()
  const Real = actual.PanelRail
  const TrackedPanelRail = React.memo(function TrackedPanelRail(
    props: React.ComponentProps<typeof Real>
  ) {
    if (props.side === "left") renderCounts.leftRail += 1
    else renderCounts.rightRail += 1
    return React.createElement(Real, props)
  })
  return {
    ...actual,
    PanelRail: TrackedPanelRail,
  }
})

import { $createParagraphNode, $createTextNode, $getRoot } from "lexical"
import { App } from "../App"
import {
  computeNewlineDelta,
  countLines,
  cursorPositionAt,
  MarkdownCodeView,
  resolveCursorAnchor,
  shiftCursorAnchorOnEdit,
  type CursorAnchor,
  type PendingInputIntent,
} from "../components/MarkdownCodeView"
import type { MarkdownChangeMeta } from "../components/types"
import { LexicalObsidianEditor } from "../editor/LexicalObsidianEditor"
import { createMemoryApiClient } from "../lib/api"
import { createYDocPool, useCollabSession } from "../lib/collab"

const CHAPTER_A = `---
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
> テストA

[n]Xin chào A

### p01_002 \`free\`
> もう一つ

Thử nghiệm A
`

const CHAPTER_B = `---
chapter: ch02
src: ja
tgt: vi
status: draft
tags:
  - comic-tl
---

## Page 01
![[p01.png]]

### p01_001 \`bubble\`
> テストB

[n]Xin chào B
`

function resetRenderCounts() {
  renderCounts.titleBar = 0
  renderCounts.leftRail = 0
  renderCounts.rightRail = 0
}

describe("Batch 7D-Web-Perf-1 optimizations", () => {
  beforeEach(() => {
    window.localStorage.clear()
    MockWebsocketProvider.instances = []
    MockWebsocketProvider.activeCount = 0
    MockWebsocketProvider.nextClientId = 1
    resetRenderCounts()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test("[c533a721] awareness heartbeats and remote activeBlockId updates avoid re-rendering TitleBar and PanelRails", async () => {
    const api = createMemoryApiClient({
      docs: { "chapters/ch01.md": CHAPTER_A },
    })

    render(<App apiClient={api} collabEnabled={true} />)

    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    await screen.findByLabelText("TL for p01_001")

    await waitFor(() => {
      expect(MockWebsocketProvider.instances.length).toBeGreaterThan(0)
    })
    const provider =
      MockWebsocketProvider.instances[MockWebsocketProvider.instances.length - 1]
    expect(provider).toBeTruthy()

    await act(async () => {
      provider.emitStatus("connected")
      provider.emitSync(true)
      provider.awareness.setRemoteState(42, {
        user: { name: "Proofreader", color: "#059669", activeBlockId: "p01_001" },
      })
    })

    // Open Co-Authoring panel on right rail so CollabPanel is mounted.
    fireEvent.click(screen.getByLabelText("Panel: Co-Authoring"))
    expect(await screen.findByText(/editing p01_001/)).toBeTruthy()
    expect(screen.getByText("Synced (2)")).toBeTruthy()

    // 1. Unchanged awareness heartbeats cause ZERO re-renders everywhere.
    resetRenderCounts()
    await act(async () => {
      for (let i = 0; i < 10; i++) {
        provider.awareness.emitHeartbeat([provider.awareness.clientID, 42])
      }
    })
    expect(renderCounts.titleBar).toBe(0)
    expect(renderCounts.leftRail).toBe(0)
    expect(renderCounts.rightRail).toBe(0)

    // 2. Remote activeBlockId switch updates ONLY CollabPanel (0 TitleBar/PanelRail renders).
    resetRenderCounts()
    await act(async () => {
      provider.awareness.setRemoteState(42, {
        user: { name: "Proofreader", color: "#059669", activeBlockId: "p01_002" },
      })
    })
    expect(screen.getByText(/editing p01_002/)).toBeTruthy()
    expect(renderCounts.titleBar).toBe(0)
    expect(renderCounts.leftRail).toBe(0)
    expect(renderCounts.rightRail).toBe(0)

    // 3. Peer join updates TitleBar count without re-rendering right PanelRail.
    resetRenderCounts()
    await act(async () => {
      provider.awareness.setRemoteState(99, {
        user: { name: "Typesetter", color: "#d97706" },
      })
    })
    expect(screen.getByText("Synced (3)")).toBeTruthy()
    expect(renderCounts.rightRail).toBe(0)
    expect(renderCounts.leftRail).toBe(0)
  })

  test("[c533a721] setActiveBlockAwareness no-ops duplicate writes without firing store notifications", () => {
    const onRemoteMarkdown = vi.fn()
    const { result, unmount } = renderHook(() =>
      useCollabSession({
        enabled: true,
        docPath: "chapters/ch01.md",
        userName: "Translator",
        onRemoteMarkdown,
      })
    )

    const provider = MockWebsocketProvider.instances[0]
    expect(provider).toBeTruthy()
    const storeListener = vi.fn()
    const unsubscribe = result.current.awarenessStore.subscribe(storeListener)

    provider.awareness.setLocalStateFieldCalls = []
    act(() => {
      result.current.setActiveBlockAwareness("p01_001")
      result.current.setActiveBlockAwareness("p01_001")
      result.current.setActiveBlockAwareness("p01_001")
    })

    expect(provider.awareness.setLocalStateFieldCalls).toHaveLength(1)
    expect(storeListener).toHaveBeenCalledTimes(1)

    // Unchanged heartbeats fire 0 store notifications; activeBlockId changes preserve
    // peerCount and identities snapshot references while updating full peers snapshot.
    const countBefore = result.current.awarenessStore.getPeerCountSnapshot()
    const identitiesBefore =
      result.current.awarenessStore.getPeerIdentitiesSnapshot()
    const peersBefore = result.current.awarenessStore.getPeersSnapshot()
    storeListener.mockClear()

    act(() => {
      for (let i = 0; i < 10; i++) {
        provider.awareness.emitHeartbeat([provider.awareness.clientID])
      }
    })
    expect(storeListener).toHaveBeenCalledTimes(0)
    expect(result.current.awarenessStore.getPeersSnapshot()).toBe(peersBefore)

    act(() => {
      result.current.setActiveBlockAwareness("p01_002")
    })
    expect(result.current.awarenessStore.getPeerCountSnapshot()).toBe(
      countBefore
    )
    expect(result.current.awarenessStore.getPeerIdentitiesSnapshot()).toBe(
      identitiesBefore
    )
    expect(result.current.awarenessStore.getPeersSnapshot()).not.toBe(
      peersBefore
    )

    unsubscribe()
    unmount()
  })

  test("[67b50456] tab switch reuses pooled Y.Doc + cached parsedDoc, skips getDocument refetch, and lazy-loads revisions", async () => {
    const api = createMemoryApiClient({
      docs: {
        "chapters/ch01.md": CHAPTER_A,
        "chapters/ch02.md": CHAPTER_B,
      },
    })
    // Seed an extra revision on ch01 so revisionCount badge is 2.
    await api.saveDocument("chapters/ch01.md", {
      content: CHAPTER_A,
      author: "Tester",
      snapshotMessage: "Second checkpoint",
    })

    const getDocSpy = vi.spyOn(api, "getDocument")
    const listRevSpy = vi.spyOn(api, "listRevisions")
    const parseSpy = vi.spyOn(shared, "parseComicScript")

    render(<App apiClient={api} collabEnabled={true} />)

    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    await screen.findByLabelText("TL for p01_001")

    await waitFor(() => {
      expect(MockWebsocketProvider.instances.length).toBeGreaterThan(0)
    })
    const providerA1 = MockWebsocketProvider.instances[0]
    const yDocA = providerA1.doc
    expect(MockWebsocketProvider.activeCount).toBe(1)

    // Seed Yjs doc A with CHAPTER_A and mark synced.
    const serverDocA = new Y.Doc()
    serverDocA.getText("markdown").insert(0, CHAPTER_A)
    await act(async () => {
      Y.applyUpdate(yDocA, Y.encodeStateAsUpdate(serverDocA))
      providerA1.emitStatus("connected")
      providerA1.emitSync(true)
    })

    // Lazy revisions: listRevisions was NOT called while SCM panel is closed,
    // yet the Source Control rail badge still shows revisionCount (2).
    expect(listRevSpy).toHaveBeenCalledTimes(0)
    expect(
      screen.getByLabelText("2, Panel: Source Control")
    ).toBeTruthy()

    // Open Tab B (ch02.md) -> providerA1 is destroyed, active socket count remains 1.
    fireEvent.click(screen.getByText("ch02.md"))
    await waitFor(() => {
      expect(
        screen.getByLabelText<HTMLTextAreaElement>("TL for p01_001").value
      ).toBe("[n]Xin chào B")
    })
    expect(providerA1.destroyed).toBe(true)
    expect(MockWebsocketProvider.activeCount).toBe(1)
    const providerB = MockWebsocketProvider.instances[1]
    expect(providerB.doc).not.toBe(yDocA)

    // Switch back to Tab A (ch01.md):
    // - Reuses Tab A's pooled Y.Doc instance
    // - Runs 0 parseComicScript calls when unchanged
    // - Skips api.getDocument refetch while collabEnabled=true
    // - Still 0 api.listRevisions calls while SCM panel is closed
    parseSpy.mockClear()
    getDocSpy.mockClear()
    listRevSpy.mockClear()

    fireEvent.click(screen.getByRole("button", { name: "ch01.md" }))
    await waitFor(() => {
      expect(
        screen.getByLabelText<HTMLTextAreaElement>("TL for p01_001").value
      ).toBe("[n]Xin chào A")
    })

    const providerA2 = MockWebsocketProvider.instances[2]
    expect(providerB.destroyed).toBe(true)
    expect(MockWebsocketProvider.activeCount).toBe(1)
    expect(providerA2.doc).toBe(yDocA)

    await act(async () => {
      providerA2.emitStatus("connected")
      providerA2.emitSync(true)
    })

    expect(parseSpy).toHaveBeenCalledTimes(0)
    expect(getDocSpy).toHaveBeenCalledTimes(0)
    expect(listRevSpy).toHaveBeenCalledTimes(0)

    // Opening the Source Control panel now fetches revisions lazily.
    fireEvent.click(screen.getByLabelText("2, Panel: Source Control"))
    await waitFor(() => {
      expect(listRevSpy).toHaveBeenCalledWith("chapters/ch01.md")
    })
    expect(
      await screen.findByText(/Second checkpoint/)
    ).toBeTruthy()

    // Closing Tab A destroys and evicts its pooled Y.Doc.
    const destroySpy = vi.spyOn(yDocA, "destroy")
    fireEvent.click(screen.getByLabelText("Close ch01.md"))
    await waitFor(() => {
      expect(destroySpy).toHaveBeenCalled()
    })

    serverDocA.destroy()
  })

  test("[67b50456] YDocPool enforces LRU count and byte bounds without evicting the active doc", () => {
    const pool = createYDocPool({ maxEntries: 2, maxTotalBytes: 256 })

    const a = pool.acquire("chapters/a.md")
    a.entry.yDoc.getText("markdown").insert(0, "a".repeat(20))
    const destroyA = vi.spyOn(a.entry.yDoc, "destroy")
    pool.release("chapters/a.md")

    const b = pool.acquire("chapters/b.md")
    b.entry.yDoc.getText("markdown").insert(0, "b".repeat(20))
    const destroyB = vi.spyOn(b.entry.yDoc, "destroy")
    pool.release("chapters/b.md")

    expect(pool.size()).toBe(2)

    // Acquiring c.md exceeds maxEntries=2 and evicts LRU inactive entry (a.md).
    const c = pool.acquire("chapters/c.md")
    expect(destroyA).toHaveBeenCalledTimes(1)
    expect(pool.has("chapters/a.md")).toBe(false)
    expect(pool.has("chapters/b.md")).toBe(true)
    expect(pool.has("chapters/c.md")).toBe(true)

    // Growing c.md beyond maxTotalBytes=256 evicts inactive b.md while retaining active c.md.
    c.entry.yDoc.getText("markdown").insert(0, "c".repeat(300))
    pool.release("chapters/c.md", { activeDocPath: "chapters/c.md" })
    expect(destroyB).toHaveBeenCalledTimes(1)
    expect(pool.has("chapters/b.md")).toBe(false)
    expect(pool.has("chapters/c.md")).toBe(true)

    pool.clear()
    expect(pool.size()).toBe(0)
  })

  test("[f9509ae7] YDocPool tracks local and remote update bytes incrementally without calling Y.encodeStateAsUpdate on release", () => {
    const pool = createYDocPool({ maxEntries: 4, maxTotalBytes: 256 })

    const a = pool.acquire("chapters/a.md")
    expect(a.entry.estimatedBytes).toBe(0)
    expect(pool.totalBytes()).toBe(0)

    let expectedABytes = 0
    const observeA = (update: Uint8Array) => {
      expectedABytes += update.byteLength
    }
    a.entry.yDoc.on("update", observeA)
    a.entry.yDoc.getText("markdown").insert(0, "a".repeat(32))
    a.entry.yDoc.off("update", observeA)
    expect(expectedABytes).toBeGreaterThan(0)

    const destroyA = vi.spyOn(a.entry.yDoc, "destroy")
    yjsStats.encodeStateAsUpdateCalls = 0
    pool.release("chapters/a.md")
    expect(yjsStats.encodeStateAsUpdateCalls).toBe(0)
    expect(a.entry.estimatedBytes).toBe(expectedABytes)
    expect(pool.totalBytes()).toBe(expectedABytes)

    // Remote sync update via Y.applyUpdate increments tracked bytes without full re-encoding.
    const peerDoc1 = new Y.Doc()
    peerDoc1.getText("markdown").insert(0, "r".repeat(48))
    const remoteUpdate1 = Y.encodeStateAsUpdate(peerDoc1)
    expect(yjsStats.encodeStateAsUpdateCalls).toBe(1)

    const b = pool.acquire("chapters/b.md")
    let expectedBBytes = 0
    const observeB = (update: Uint8Array) => {
      expectedBBytes += update.byteLength
    }
    b.entry.yDoc.on("update", observeB)

    yjsStats.encodeStateAsUpdateCalls = 0
    Y.applyUpdate(b.entry.yDoc, remoteUpdate1)
    pool.release("chapters/b.md")
    expect(yjsStats.encodeStateAsUpdateCalls).toBe(0)
    expect(expectedBBytes).toBeGreaterThan(0)
    expect(b.entry.estimatedBytes).toBe(expectedBBytes)
    expect(pool.totalBytes()).toBe(expectedABytes + expectedBBytes)

    // Re-acquiring b.md and applying a larger remote update exceeds maxTotalBytes=256 and evicts LRU a.md.
    const peerDoc2 = new Y.Doc()
    peerDoc2.getText("markdown").insert(0, "z".repeat(300))
    const remoteUpdate2 = Y.encodeStateAsUpdate(peerDoc2)

    yjsStats.encodeStateAsUpdateCalls = 0
    const bReused = pool.acquire("chapters/b.md")
    expect(bReused.reused).toBe(true)
    expect(bReused.entry).toBe(b.entry)
    Y.applyUpdate(bReused.entry.yDoc, remoteUpdate2)
    b.entry.yDoc.off("update", observeB)

    pool.release("chapters/b.md", { activeDocPath: "chapters/b.md" })
    expect(yjsStats.encodeStateAsUpdateCalls).toBe(0)
    expect(destroyA).toHaveBeenCalledTimes(1)
    expect(pool.has("chapters/a.md")).toBe(false)
    expect(pool.has("chapters/b.md")).toBe(true)
    expect(b.entry.estimatedBytes).toBe(expectedBBytes)
    expect(b.entry.estimatedBytes).toBeGreaterThan(256)
    expect(pool.totalBytes()).toBe(expectedBBytes)

    peerDoc1.destroy()
    peerDoc2.destroy()
    pool.clear()
    expect(pool.size()).toBe(0)
    expect(pool.totalBytes()).toBe(0)
  })

  test("[f9509ae7] YDocPool detaches update listeners on active/inactive evict, release(destroy), and clear", () => {
    const attachedListeners = new Map<Y.Doc, Set<(...args: unknown[]) => void>>()
    const detachedListeners = new Map<Y.Doc, Set<(...args: unknown[]) => void>>()

    const origOn = Y.Doc.prototype.on
    const origOff = Y.Doc.prototype.off
    vi.spyOn(Y.Doc.prototype, "on").mockImplementation((function (
      this: Y.Doc,
      name: string,
      fn: (...args: unknown[]) => void
    ) {
      if (name === "update") {
        let set = attachedListeners.get(this)
        if (!set) {
          set = new Set()
          attachedListeners.set(this, set)
        }
        set.add(fn)
      }
      return origOn.call(this, name as never, fn as never)
    }) as typeof origOn)
    vi.spyOn(Y.Doc.prototype, "off").mockImplementation((function (
      this: Y.Doc,
      name: string,
      fn: (...args: unknown[]) => void
    ) {
      if (name === "update") {
        let set = detachedListeners.get(this)
        if (!set) {
          set = new Set()
          detachedListeners.set(this, set)
        }
        set.add(fn)
      }
      return origOff.call(this, name as never, fn as never)
    }) as typeof origOff)

    const getSoleUpdateListener = (doc: Y.Doc) => {
      const listeners = Array.from(attachedListeners.get(doc) ?? [])
      expect(listeners).toHaveLength(1)
      return listeners[0]
    }

    yjsStats.encodeStateAsUpdateCalls = 0
    const pool = createYDocPool({ maxEntries: 4, maxTotalBytes: 4096 })

    // 1. Active evict detaches listener without destroying the active Y.Doc, and later mutations do not affect pool accounting.
    const active = pool.acquire("chapters/active.md")
    const activeListener = getSoleUpdateListener(active.entry.yDoc)
    active.entry.yDoc.getText("markdown").insert(0, "active-content")
    pool.release("chapters/active.md")
    const activeBytes = active.entry.estimatedBytes
    expect(activeBytes).toBeGreaterThan(0)

    const inactive = pool.acquire("chapters/inactive.md")
    const inactiveListener = getSoleUpdateListener(inactive.entry.yDoc)
    inactive.entry.yDoc.getText("markdown").insert(0, "inactive-content")
    pool.release("chapters/inactive.md")
    const inactiveBytes = inactive.entry.estimatedBytes
    expect(pool.totalBytes()).toBe(activeBytes + inactiveBytes)

    const destroyActive = vi.spyOn(active.entry.yDoc, "destroy")
    expect(pool.evict("chapters/active.md", "chapters/active.md")).toBe(true)
    expect(destroyActive).not.toHaveBeenCalled()
    expect(detachedListeners.get(active.entry.yDoc)?.has(activeListener)).toBe(true)
    expect(pool.has("chapters/active.md")).toBe(false)
    expect(pool.totalBytes()).toBe(inactiveBytes)

    expect(() => {
      active.entry.yDoc.getText("markdown").insert(0, "post-evict-edit".repeat(10))
    }).not.toThrow()
    expect(pool.totalBytes()).toBe(inactiveBytes)
    expect(active.entry.estimatedBytes).toBe(activeBytes)
    active.entry.yDoc.destroy()

    // 2. Inactive evict detaches listener and destroys the Y.Doc.
    const destroyInactive = vi.spyOn(inactive.entry.yDoc, "destroy")
    expect(pool.evict("chapters/inactive.md", "chapters/other.md")).toBe(true)
    expect(detachedListeners.get(inactive.entry.yDoc)?.has(inactiveListener)).toBe(true)
    expect(destroyInactive).toHaveBeenCalledTimes(1)
    expect(pool.totalBytes()).toBe(0)

    // 3. release(..., { destroy: true }) detaches listener and destroys the Y.Doc.
    const temp = pool.acquire("chapters/temp.md")
    const tempListener = getSoleUpdateListener(temp.entry.yDoc)
    temp.entry.yDoc.getText("markdown").insert(0, "temporary")
    const destroyTemp = vi.spyOn(temp.entry.yDoc, "destroy")
    pool.release("chapters/temp.md", { destroy: true })
    expect(detachedListeners.get(temp.entry.yDoc)?.has(tempListener)).toBe(true)
    expect(destroyTemp).toHaveBeenCalledTimes(1)
    expect(pool.has("chapters/temp.md")).toBe(false)
    expect(pool.totalBytes()).toBe(0)

    // 4. clear(activeDocPath) detaches/destroys only non-active entries; clear() detaches/destroys the rest.
    const keep = pool.acquire("chapters/keep.md")
    const keepListener = getSoleUpdateListener(keep.entry.yDoc)
    keep.entry.yDoc.getText("markdown").insert(0, "keep-me")
    pool.release("chapters/keep.md")
    const keepBytesBefore = keep.entry.estimatedBytes

    const drop = pool.acquire("chapters/drop.md")
    const dropListener = getSoleUpdateListener(drop.entry.yDoc)
    drop.entry.yDoc.getText("markdown").insert(0, "drop-me")
    pool.release("chapters/drop.md")

    const destroyKeep = vi.spyOn(keep.entry.yDoc, "destroy")
    const destroyDrop = vi.spyOn(drop.entry.yDoc, "destroy")

    pool.clear("chapters/keep.md")
    expect(detachedListeners.get(drop.entry.yDoc)?.has(dropListener)).toBe(true)
    expect(destroyDrop).toHaveBeenCalledTimes(1)
    expect(pool.has("chapters/drop.md")).toBe(false)
    expect(detachedListeners.get(keep.entry.yDoc)?.has(keepListener)).toBeFalsy()
    expect(destroyKeep).not.toHaveBeenCalled()
    expect(pool.has("chapters/keep.md")).toBe(true)

    keep.entry.yDoc.getText("markdown").insert(0, "more-kept-text")
    pool.release("chapters/keep.md")
    expect(keep.entry.estimatedBytes).toBeGreaterThan(keepBytesBefore)
    expect(pool.totalBytes()).toBe(keep.entry.estimatedBytes)

    pool.clear()
    expect(detachedListeners.get(keep.entry.yDoc)?.has(keepListener)).toBe(true)
    expect(destroyKeep).toHaveBeenCalledTimes(1)
    expect(pool.size()).toBe(0)
    expect(pool.totalBytes()).toBe(0)
    expect(yjsStats.encodeStateAsUpdateCalls).toBe(0)
  })

  test("[67b50456] regressed server SyncStep1 state vector invalidates stale pooled Y.Doc and reconnects cleanly", async () => {
    const onRemoteMarkdown = vi.fn()
    const { result, rerender, unmount } = renderHook(
      ({ docPath, enabled }: { docPath: string | null; enabled: boolean }) =>
        useCollabSession({
          enabled,
          docPath,
          userName: "Translator",
          onRemoteMarkdown,
        }),
      { initialProps: { docPath: "chapters/a.md", enabled: true } }
    )

    const provA1 = MockWebsocketProvider.instances[0]
    const yDocA1 = provA1.doc
    const serverDoc1 = new Y.Doc()
    serverDoc1.getText("markdown").insert(0, "Version 1\n")

    await act(async () => {
      Y.applyUpdate(yDocA1, Y.encodeStateAsUpdate(serverDoc1))
      provA1.emitStatus("connected")
      provA1.emitSync(true)
    })

    // Switch to Tab B, then return to Tab A (reusing pooled yDocA1).
    rerender({ docPath: "chapters/b.md", enabled: true })
    rerender({ docPath: "chapters/a.md", enabled: true })

    const provA2 = MockWebsocketProvider.instances[2]
    expect(provA2.doc).toBe(yDocA1)

    // Server room was discarded/restored: server sends a SyncStep1 with empty state vector.
    const freshServerDoc = new Y.Doc()
    freshServerDoc.getText("markdown").insert(0, "Restored clean text\n")
    const emptyServerSv = Y.encodeStateVector(new Y.Doc())
    const destroyA1Spy = vi.spyOn(yDocA1, "destroy")

    await act(async () => {
      sendServerSyncStep1(provA2, emptyServerSv)
    })

    // Stale sync handler must NOT have replied with SyncStep2; stale Y.Doc destroyed and fresh Y.Doc connected.
    expect(provA2.origSyncHandlerCalls).toBe(0)
    expect(destroyA1Spy).toHaveBeenCalled()
    const provA3 =
      MockWebsocketProvider.instances[MockWebsocketProvider.instances.length - 1]
    expect(provA3).not.toBe(provA2)
    expect(provA3.doc).not.toBe(yDocA1)

    await act(async () => {
      Y.applyUpdate(provA3.doc, Y.encodeStateAsUpdate(freshServerDoc))
      provA3.emitSync(true)
    })
    expect(provA3.doc.getText("markdown").toString()).toBe(
      "Restored clean text\n"
    )

    // Disabling collab destroys all pooled docs.
    const destroyA3Spy = vi.spyOn(provA3.doc, "destroy")
    rerender({ docPath: "chapters/a.md", enabled: false })
    expect(destroyA3Spy).toHaveBeenCalled()
    expect(result.current.status).toBe("offline")

    serverDoc1.destroy()
    freshServerDoc.destroy()
    unmount()
  })

  test("[404c965f] MarkdownCodeView buffers rapid typing, emits a single incremental patch, flushes on blur/unmount, and cancels on docKey switch", () => {
    vi.useFakeTimers()
    const calls: Array<{ next: string; meta?: MarkdownChangeMeta }> = []
    const onChange = vi.fn((next: string, meta?: MarkdownChangeMeta) => {
      calls.push({ next, meta })
    })

    const initial = "# Title\nHello"
    const { rerender, unmount } = render(
      <MarkdownCodeView
        docKey="chapters/ch01.md"
        markdown={initial}
        wordWrap={false}
        onChange={onChange}
      />
    )

    const textarea = screen.getByLabelText<HTMLTextAreaElement>(
      "Obsidian Markdown Source"
    )

    // Type 50 consecutive characters rapidly.
    let current = initial
    for (let i = 0; i < 50; i++) {
      current += String.fromCharCode(97 + (i % 26))
      fireEvent.input(textarea, { target: { value: current } })
      expect(textarea.value).toBe(current)
    }

    // Before 135ms debounce: 0 parent emissions.
    act(() => {
      vi.advanceTimersByTime(100)
    })
    expect(onChange).toHaveBeenCalledTimes(0)

    // At 135ms: single emission with an exact incremental patch.
    act(() => {
      vi.advanceTimersByTime(40)
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(calls[0].next).toBe(current)
    expect(calls[0].meta?.patch).toEqual({
      index: initial.length,
      remove: 0,
      insert: current.slice(initial.length),
    })

    // Re-rendering with our own self-echo does not clobber subsequent drafts.
    rerender(
      <MarkdownCodeView
        docKey="chapters/ch01.md"
        markdown={current}
        wordWrap={false}
        onChange={onChange}
      />
    )

    // Blur flushes pending edits synchronously.
    const afterBlurText = `${current}\nSecond line`
    fireEvent.input(textarea, { target: { value: afterBlurText } })
    expect(onChange).toHaveBeenCalledTimes(1)
    fireEvent.blur(textarea)
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(calls[1].next).toBe(afterBlurText)
    expect(calls[1].meta?.patch).toEqual({
      index: current.length,
      remove: 0,
      insert: "\nSecond line",
    })

    rerender(
      <MarkdownCodeView
        docKey="chapters/ch01.md"
        markdown={afterBlurText}
        wordWrap={false}
        onChange={onChange}
      />
    )

    // Switching docKey cancels pending timers without leaking Tab A edits into Tab B.
    fireEvent.input(textarea, {
      target: { value: `${afterBlurText}\nLEAKED` },
    })
    rerender(
      <MarkdownCodeView
        docKey="chapters/ch02.md"
        markdown={CHAPTER_B}
        wordWrap={false}
        onChange={onChange}
      />
    )
    expect(textarea.value).toBe(CHAPTER_B)
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(onChange).toHaveBeenCalledTimes(2)

    // Unmount flushes pending edits synchronously.
    const beforeUnmount = `${CHAPTER_B}trailing`
    fireEvent.input(textarea, { target: { value: beforeUnmount } })
    expect(onChange).toHaveBeenCalledTimes(2)
    unmount()
    expect(onChange).toHaveBeenCalledTimes(3)
    expect(calls[2].next).toBe(beforeUnmount)
    expect(calls[2].meta?.patch).toEqual({
      index: CHAPTER_B.length,
      remove: 0,
      insert: "trailing",
    })
  })

  test("[404c965f] MarkdownCodeView updates gutter lineCount incrementally without scanning the full document", async () => {
    const bigDoc = Array.from({ length: 2000 }, (_, i) => `Line ${i + 1}`).join(
      "\n"
    )
    const { container } = render(
      <MarkdownCodeView
        docKey="chapters/big.md"
        markdown={bigDoc}
        wordWrap={false}
        onChange={vi.fn()}
      />
    )

    const textarea = screen.getByLabelText<HTMLTextAreaElement>(
      "Obsidian Markdown Source"
    )
    const charCodeAtSpy = vi.spyOn(String.prototype, "charCodeAt")

    fireEvent.input(textarea, { target: { value: `${bigDoc}x` } })
    fireEvent.input(textarea, {
      target: { value: `${bigDoc}x\nLine 2001\nLine 2002` },
    })

    // Incremental newline delta inspects only the appended tail, not all 2000 lines.
    expect(charCodeAtSpy.mock.calls.length).toBeLessThan(100)

    fireEvent.scroll(textarea, { target: { scrollTop: 24 * 1995 } })
    await act(async () => {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve())
      })
    })
    expect(container.querySelector('[data-gutter-line="2002"]')).toBeTruthy()
  })

  test("[404c965f] MarkdownCodeView and LexicalObsidianEditor edits hit incremental reparse & Yjs patch path", async () => {
    const api = createMemoryApiClient({
      docs: { "chapters/ch01.md": CHAPTER_A },
    })
    const parseSpy = vi.spyOn(shared, "parseComicScript")
    const reparseSpy = vi.spyOn(shared, "reparseComicScriptIncremental")

    render(<App apiClient={api} collabEnabled={true} />)
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    await screen.findByLabelText("TL for p01_001")

    await waitFor(() => {
      expect(MockWebsocketProvider.instances.length).toBeGreaterThan(0)
    })
    const provider =
      MockWebsocketProvider.instances[MockWebsocketProvider.instances.length - 1]
    const yDoc = provider.doc
    const seedDoc = new Y.Doc()
    seedDoc.getText("markdown").insert(0, CHAPTER_A)
    await act(async () => {
      Y.applyUpdate(yDoc, Y.encodeStateAsUpdate(seedDoc))
      provider.emitStatus("connected")
      provider.emitSync(true)
    })

    // Switch to Code mode and edit a single block line.
    fireEvent.click(screen.getByText("Code"))
    const codeBox = await screen.findByLabelText<HTMLTextAreaElement>(
      "Obsidian Markdown Source"
    )

    parseSpy.mockClear()
    reparseSpy.mockClear()
    const yTextToStringSpy = vi.spyOn(
      yDoc.getText("markdown") as unknown as { toString: () => string },
      "toString"
    )

    const editedCode = CHAPTER_A.replace("[n]Xin chào A", "[n]Xin chào Code")
    fireEvent.input(codeBox, { target: { value: editedCode } })
    fireEvent.blur(codeBox)

    expect(parseSpy).toHaveBeenCalledTimes(0)
    expect(reparseSpy).toHaveBeenCalledTimes(1)
    expect(yTextToStringSpy).toHaveBeenCalledTimes(0)
    expect(yDoc.getText("markdown").toString()).toContain("[n]Xin chào Code")

    seedDoc.destroy()
  })

  test("[404c965f] LexicalObsidianEditor emits an incremental patch on flush", async () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    const initial = "# Hello\n\nInitial paragraph\n"
    render(
      <LexicalObsidianEditor
        docKey="notes/sample.md"
        markdown={initial}
        onChange={onChange}
        onOpenWikilink={vi.fn()}
        resolveAssetUrl={(r) => r}
        extraActions={[
          {
            id: "append-test-line",
            label: "Append Test Line",
            onRun: (editor) => {
              editor.update(() => {
                const p = $createParagraphNode()
                p.append($createTextNode("Appended rich text"))
                $getRoot().append(p)
              })
            },
          },
        ]}
      />
    )

    await act(async () => {})
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Append Test Line" }))
    })

    await act(async () => {
      vi.advanceTimersByTime(150)
    })

    expect(onChange).toHaveBeenCalledTimes(1)
    const [nextMd, meta] = onChange.mock.calls[0] as [
      string,
      MarkdownChangeMeta | undefined,
    ]
    expect(nextMd).toContain("Appended rich text")
    expect(meta?.patch).toBeTruthy()
    const p = meta!.patch!
    const reconstructed =
      initial.slice(0, p.index) +
      p.insert +
      initial.slice(p.index + p.remove)
    expect(reconstructed).toBe(nextMd)
  })
})

function referenceCountLines(text: string): number {
  let lines = 1
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines++
  }
  return lines
}

function referenceCursorPosition(text: string, pos: number): [number, number] {
  let line = 1
  let lastNewline = -1
  const limit = Math.max(0, Math.min(pos, text.length))
  for (let i = 0; i < limit; i++) {
    if (text.charCodeAt(i) === 10) {
      line++
      lastNewline = i
    }
  }
  return [line, limit - lastNewline]
}

function dispatchBeforeInput(
  el: HTMLTextAreaElement,
  inputType: string,
  isComposing = false
) {
  const evt = new Event("beforeinput", { bubbles: true, cancelable: true })
  Object.defineProperty(evt, "inputType", { value: inputType })
  Object.defineProperty(evt, "isComposing", { value: isComposing })
  el.dispatchEvent(evt)
}

function applyNativeEdit(
  el: HTMLTextAreaElement,
  opts: {
    inputType: string
    isComposing?: boolean
    selStart: number
    selEnd?: number
    nextValue: string
    nextSelStart: number
    nextSelEnd?: number
  }
) {
  const {
    inputType,
    isComposing = false,
    selStart,
    selEnd = selStart,
    nextValue,
    nextSelStart,
    nextSelEnd = nextSelStart,
  } = opts
  el.setSelectionRange(selStart, selEnd)
  dispatchBeforeInput(el, inputType, isComposing)
  fireEvent.input(el, {
    target: {
      value: nextValue,
      selectionStart: nextSelStart,
      selectionEnd: nextSelEnd,
    },
  })
  el.setSelectionRange(nextSelStart, nextSelEnd)
  fireEvent.select(el)
}

describe("[866cc1b2] MarkdownCodeView O(1) keystroke & cursor anchor", () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test("computeNewlineDelta and shiftCursorAnchorOnEdit match full scans across all local, non-local, CRLF, emoji, and synthetic edits", () => {
    const intent = (
      inputType: string,
      selectionStart: number,
      selectionEnd = selectionStart,
      isComposing = false
    ): PendingInputIntent => ({
      inputType,
      isComposing,
      selectionStart,
      selectionEnd,
      active: true,
    })

    const assertStep = (
      label: string,
      prev: string,
      next: string,
      prevSelStart: number,
      prevSelEnd: number,
      nextSelStart: number,
      pendingIntent: PendingInputIntent | null,
      expectFallback: boolean,
      anchorOffsetBefore: number
    ) => {
      const prevLines = referenceCountLines(prev)
      const res = computeNewlineDelta(
        prev,
        next,
        prevLines,
        prevSelStart,
        prevSelEnd,
        nextSelStart,
        pendingIntent
      )
      expect(res.usedFallback, `${label}: usedFallback`).toBe(expectFallback)
      expect(res.lineCount, `${label}: lineCount`).toBe(
        referenceCountLines(next)
      )
      expect(countLines(next), `${label}: countLines`).toBe(
        referenceCountLines(next)
      )

      const anchorBefore = resolveCursorAnchor(prev, anchorOffsetBefore, null)
      const shifted = shiftCursorAnchorOnEdit(
        anchorBefore,
        prev,
        next,
        res.localEdit,
        res.removedNewlines,
        res.insertedNewlines
      )
      if (expectFallback) {
        expect(shifted, `${label}: fallback resets anchor`).toBeNull()
      } else {
        expect(shifted, `${label}: local edit keeps anchor`).not.toBeNull()
        const shiftedPos: [number, number] = [
          shifted!.line,
          shifted!.offset - shifted!.lineStart + 1,
        ]
        expect(shiftedPos, `${label}: shifted anchor parity`).toEqual(
          referenceCursorPosition(next, shifted!.offset)
        )
        const resolvedNext = resolveCursorAnchor(next, nextSelStart, shifted)
        expect(
          [resolvedNext.line, resolvedNext.offset - resolvedNext.lineStart + 1],
          `${label}: resolved cursor parity`
        ).toEqual(referenceCursorPosition(next, nextSelStart))
      }
    }

    const base = "Alpha line 1\r\nBeta 😀 line 2\nGamma line 3\nDelta line 4"

    // 1. Mid-document single-char insert
    {
      const pos = 19 // inside "Beta 😀 line 2"
      const next = `${base.slice(0, pos)}X${base.slice(pos)}`
      assertStep(
        "mid-doc insertText",
        base,
        next,
        pos,
        pos,
        pos + 1,
        intent("insertText", pos),
        false,
        pos
      )
    }

    // 2. Mid-document newline insert (insertLineBreak)
    {
      const pos = 22
      const next = `${base.slice(0, pos)}\n${base.slice(pos)}`
      assertStep(
        "mid-doc insertLineBreak",
        base,
        next,
        pos,
        pos,
        pos + 1,
        intent("insertLineBreak", pos),
        false,
        pos
      )
    }

    // 3. EOF append (single and multi-line)
    {
      const eof = base.length
      const inserted = "\nEpsilon\nZeta"
      const next = `${base}${inserted}`
      assertStep(
        "EOF append insertText",
        base,
        next,
        eof,
        eof,
        next.length,
        intent("insertText", eof),
        false,
        eof
      )
    }

    // 4. Collapsed Backspace on ASCII char
    {
      const pos = 5 // right after "Alpha"
      const next = `${base.slice(0, pos - 1)}${base.slice(pos)}`
      assertStep(
        "collapsed Backspace ASCII",
        base,
        next,
        pos,
        pos,
        pos - 1,
        intent("deleteContentBackward", pos),
        false,
        pos
      )
    }

    // 5. Collapsed Backspace on UTF-16 surrogate pair (emoji 😀 = 2 code units)
    {
      const emojiStart = base.indexOf("😀")
      const emojiEnd = emojiStart + 2
      const next = `${base.slice(0, emojiStart)}${base.slice(emojiEnd)}`
      assertStep(
        "collapsed Backspace surrogate pair",
        base,
        next,
        emojiEnd,
        emojiEnd,
        emojiStart,
        intent("deleteContentBackward", emojiEnd),
        false,
        emojiEnd
      )
    }

    // 6. Collapsed Backspace deleting LF across CRLF (\r\n -> \r or full \r\n)
    {
      const lfEnd = base.indexOf("\r\n") + 2
      const nextLfOnly = `${base.slice(0, lfEnd - 1)}${base.slice(lfEnd)}`
      assertStep(
        "collapsed Backspace LF of CRLF",
        base,
        nextLfOnly,
        lfEnd,
        lfEnd,
        lfEnd - 1,
        intent("deleteContentBackward", lfEnd),
        false,
        lfEnd
      )
      const nextCrLf = `${base.slice(0, lfEnd - 2)}${base.slice(lfEnd)}`
      assertStep(
        "collapsed Backspace full CRLF",
        base,
        nextCrLf,
        lfEnd,
        lfEnd,
        lfEnd - 2,
        intent("deleteContentBackward", lfEnd),
        false,
        lfEnd
      )
    }

    // 7. Non-collapsed Backspace deleting multi-line selection (anchor inside & at end)
    {
      const s = 6
      const e = base.indexOf("Gamma") + 3
      const next = `${base.slice(0, s)}${base.slice(e)}`
      assertStep(
        "selection Backspace (anchor at selEnd)",
        base,
        next,
        s,
        e,
        s,
        intent("deleteContentBackward", s, e),
        false,
        e
      )
      assertStep(
        "selection Backspace (anchor inside selection)",
        base,
        next,
        s,
        e,
        s,
        intent("deleteContentBackward", s, e),
        false,
        s + 10
      )
    }

    // 8. Collapsed Forward Delete on ASCII, LF, and UTF-16 surrogate pair (emoji)
    {
      const emojiStart = base.indexOf("😀")
      const nextEmoji = `${base.slice(0, emojiStart)}${base.slice(emojiStart + 2)}`
      assertStep(
        "collapsed Forward Delete surrogate pair",
        base,
        nextEmoji,
        emojiStart,
        emojiStart,
        emojiStart,
        intent("deleteContentForward", emojiStart),
        false,
        emojiStart
      )
      const lfPos = base.indexOf("\nGamma")
      const nextLf = `${base.slice(0, lfPos)}${base.slice(lfPos + 1)}`
      assertStep(
        "collapsed Forward Delete LF",
        base,
        nextLf,
        lfPos,
        lfPos,
        lfPos,
        intent("deleteContentForward", lfPos),
        false,
        lfPos
      )
    }

    // 9. Non-collapsed Forward Delete, deleteWordBackward, deleteWordForward, deleteByCut
    {
      const s = 14
      const e = 30
      const next = `${base.slice(0, s)}${base.slice(e)}`
      assertStep(
        "selection Forward Delete",
        base,
        next,
        s,
        e,
        s,
        intent("deleteContentForward", s, e),
        false,
        s
      )
      assertStep(
        "deleteByCut",
        base,
        next,
        s,
        e,
        s,
        intent("deleteByCut", s, e),
        false,
        e + 5
      )
      assertStep(
        "deleteWordBackward",
        base,
        next,
        e,
        e,
        s,
        intent("deleteWordBackward", e, e),
        false,
        e
      )
      assertStep(
        "deleteWordForward",
        base,
        next,
        s,
        s,
        s,
        intent("deleteWordForward", s, s),
        false,
        s
      )
    }

    // 10. Multi-line paste replacing multi-line selection (with anchor before & after)
    {
      const s = 6
      const e = 32
      const pasted = "Pasted 1\r\nPasted 2\nPasted 3"
      const next = `${base.slice(0, s)}${pasted}${base.slice(e)}`
      assertStep(
        "insertFromPaste multi-line (anchor at start)",
        base,
        next,
        s,
        e,
        s + pasted.length,
        intent("insertFromPaste", s, e),
        false,
        s
      )
      assertStep(
        "insertFromPaste multi-line (anchor after edit on later line)",
        base,
        next,
        s,
        e,
        s + pasted.length,
        intent("insertFromPaste", s, e),
        false,
        base.length - 2
      )
    }

    // 11. Non-local intents fall back cleanly to countLines(next)
    for (const nonLocalType of [
      "historyUndo",
      "historyRedo",
      "insertFromDrop",
      "deleteByDrag",
      "insertReplacementText",
    ]) {
      const next = "Completely\nreplaced\ndocument\nstate"
      assertStep(
        `non-local ${nonLocalType}`,
        base,
        next,
        5,
        5,
        10,
        intent(nonLocalType, 5, 5),
        true,
        5
      )
    }

    // 12. IME composing falls back cleanly
    {
      const pos = 10
      const next = `${base.slice(0, pos)}かな\n漢字${base.slice(pos)}`
      assertStep(
        "IME composing",
        base,
        next,
        pos,
        pos,
        pos + 5,
        intent("insertCompositionText", pos, pos, true),
        true,
        pos
      )
    }

    // 13. Failed boundary check (out-of-band edit outside claimed range) falls back cleanly
    {
      const next = `MODIFIED${base.slice(8)}X`
      assertStep(
        "failed boundary check",
        base,
        next,
        base.length,
        base.length,
        next.length,
        intent("insertText", base.length, base.length),
        true,
        base.length
      )
    }

    // 14. Synthetic edits without beforeinput (intent = null)
    {
      // Selection-guided mid-doc insert
      const pos = 16
      const next = `${base.slice(0, pos)}SYN\n${base.slice(pos)}`
      assertStep("synthetic mid-doc insert", base, next, pos, pos, pos + 4, null, false, pos)

      // Selection-guided collapsed Backspace
      const nextBs = `${base.slice(0, pos - 1)}${base.slice(pos)}`
      assertStep("synthetic collapsed Backspace", base, nextBs, pos, pos, pos - 1, null, false, pos)

      // Selection-guided collapsed Forward Delete
      const nextDel = `${base.slice(0, pos)}${base.slice(pos + 1)}`
      assertStep("synthetic collapsed Forward Delete", base, nextDel, pos, pos, pos, null, false, pos)

      // EOF append with stale selection at 0
      const nextEof = `${base}\nTail`
      assertStep("synthetic EOF append", base, nextEof, 0, 0, nextEof.length, null, false, 0)

      // Ambiguous full replacement falls back without corrupting lineCount
      const fullReplace = "One\nTwo\nThree\nFour\nFive\nSix"
      assertStep("synthetic full replace fallback", base, fullReplace, 0, 0, fullReplace.length, null, true, 0)
    }

    // 15. Adjacent forward/backward cursor moves across CRLF, emoji, and line boundaries
    let anchor: CursorAnchor | null = null
    for (let pos = 0; pos <= base.length; pos++) {
      anchor = resolveCursorAnchor(base, pos, anchor)
      expect([anchor.line, anchor.offset - anchor.lineStart + 1]).toEqual(
        referenceCursorPosition(base, pos)
      )
      expect(cursorPositionAt(base, pos, anchor)).toEqual(
        referenceCursorPosition(base, pos)
      )
    }
    for (let pos = base.length; pos >= 0; pos--) {
      anchor = resolveCursorAnchor(base, pos, anchor)
      expect([anchor.line, anchor.offset - anchor.lineStart + 1]).toEqual(
        referenceCursorPosition(base, pos)
      )
    }
  })

  test("mounted MarkdownCodeView maintains exact lineCount & onCursorChange parity across beforeinput, IME, CRLF, emoji, synthetic input, focusRequest, and doc switches", async () => {
    const flushRaf = async () => {
      await act(async () => {
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => resolve())
        })
      })
    }

    const onCursorChange = vi.fn()
    // Note: HTML <textarea> normalizes CRLF to LF in its DOM value; CRLF strings
    // are also directly exercised in the pure helper parity test above.
    const initial = "Line 1\nLine 2 😀 end\nLine 3\nLine 4"
    const { container, rerender } = render(
      <MarkdownCodeView
        docKey="chapters/parity.md"
        markdown={initial}
        wordWrap={false}
        onChange={vi.fn()}
        onCursorChange={onCursorChange}
      />
    )

    const textarea = screen.getByLabelText<HTMLTextAreaElement>(
      "Obsidian Markdown Source"
    )

    const assertGutterAndCursor = async (expectedText: string, offset: number) => {
      await flushRaf()
      const domText = textarea.value
      expect(domText).toBe(expectedText.replace(/\r\n/g, "\n"))
      const expectedLines = referenceCountLines(domText)
      expect(
        container.querySelector(`[data-gutter-line="${expectedLines}"]`)
      ).toBeTruthy()
      expect(
        container.querySelector(`[data-gutter-line="${expectedLines + 1}"]`)
      ).toBeNull()
      const lastCall =
        onCursorChange.mock.calls[onCursorChange.mock.calls.length - 1]
      expect(lastCall).toEqual(referenceCursorPosition(domText, offset))
    }

    // Initial click in middle of doc (after emoji 😀)
    let text = initial
    const afterEmoji = text.indexOf("😀") + 2
    textarea.setSelectionRange(afterEmoji, afterEmoji)
    fireEvent.click(textarea)
    await assertGutterAndCursor(text, afterEmoji)

    // 1. Mid-doc insertText + insertLineBreak
    text = `${text.slice(0, afterEmoji)}!\nNewLine${text.slice(afterEmoji)}`
    applyNativeEdit(textarea, {
      inputType: "insertText",
      selStart: afterEmoji,
      nextValue: text,
      nextSelStart: afterEmoji + 9,
    })
    await assertGutterAndCursor(text, afterEmoji + 9)

    // 2. Collapsed Backspace over UTF-16 surrogate pair emoji
    const emojiStart = text.indexOf("😀")
    text = `${text.slice(0, emojiStart)}${text.slice(emojiStart + 2)}`
    applyNativeEdit(textarea, {
      inputType: "deleteContentBackward",
      selStart: emojiStart + 2,
      nextValue: text,
      nextSelStart: emojiStart,
    })
    await assertGutterAndCursor(text, emojiStart)

    // 3. Collapsed Forward Delete over "\n"
    const nlPos = text.indexOf("\nNewLine")
    text = `${text.slice(0, nlPos)}${text.slice(nlPos + 1)}`
    applyNativeEdit(textarea, {
      inputType: "deleteContentForward",
      selStart: nlPos,
      nextValue: text,
      nextSelStart: nlPos,
    })
    await assertGutterAndCursor(text, nlPos)

    // 4. Multi-line insertFromPaste replacing selection
    const pasteStart = 4
    const pasteEnd = 12
    const pasteStr = "A\nB\nC"
    text = `${text.slice(0, pasteStart)}${pasteStr}${text.slice(pasteEnd)}`
    applyNativeEdit(textarea, {
      inputType: "insertFromPaste",
      selStart: pasteStart,
      selEnd: pasteEnd,
      nextValue: text,
      nextSelStart: pasteStart + pasteStr.length,
    })
    await assertGutterAndCursor(text, pasteStart + pasteStr.length)

    // 5. historyUndo & historyRedo fallback
    const beforeUndo = text
    text = initial
    applyNativeEdit(textarea, {
      inputType: "historyUndo",
      selStart: 10,
      nextValue: text,
      nextSelStart: 6,
    })
    await assertGutterAndCursor(text, 6)

    text = beforeUndo
    applyNativeEdit(textarea, {
      inputType: "historyRedo",
      selStart: 6,
      nextValue: text,
      nextSelStart: pasteStart + pasteStr.length,
    })
    await assertGutterAndCursor(text, pasteStart + pasteStr.length)

    // 6. IME compositionstart -> composing input -> compositionend -> committed input
    textarea.dispatchEvent(new Event("compositionstart", { bubbles: true }))
    const imePos = 3
    const composingText = `${text.slice(0, imePos)}にほん${text.slice(imePos)}`
    applyNativeEdit(textarea, {
      inputType: "insertCompositionText",
      isComposing: true,
      selStart: imePos,
      nextValue: composingText,
      nextSelStart: imePos + 3,
    })
    textarea.dispatchEvent(new Event("compositionend", { bubbles: true }))
    text = `${text.slice(0, imePos)}日本\n語${text.slice(imePos)}`
    // Post-composition input without beforeinput (Firefox-style order)
    fireEvent.input(textarea, { target: { value: text } })
    textarea.setSelectionRange(imePos + 4, imePos + 4)
    fireEvent.select(textarea)
    await assertGutterAndCursor(text, imePos + 4)

    // 7. Synthetic fireEvent.input without beforeinput (EOF append & full replacement)
    text = `${text}\nSynth1\nSynth2`
    fireEvent.input(textarea, { target: { value: text } })
    textarea.setSelectionRange(text.length, text.length)
    fireEvent.select(textarea)
    await assertGutterAndCursor(text, text.length)

    text = "Changed\nVia\nSynthetic\nReplacement"
    fireEvent.input(textarea, { target: { value: text } })
    textarea.setSelectionRange(10, 10)
    fireEvent.select(textarea)
    await assertGutterAndCursor(text, 10)

    // 8. Adjacent forward & backward cursor moves
    for (const nextPos of [11, 12, 13, 12, 11, 8, 7, 0]) {
      textarea.setSelectionRange(nextPos, nextPos)
      fireEvent.keyUp(textarea)
      await assertGutterAndCursor(text, nextPos)
    }

    // 9. focusRequest seeds cursor anchor cleanly
    const focusReq = { seq: 1, line: 3, consumed: false }
    rerender(
      <MarkdownCodeView
        docKey="chapters/parity.md"
        markdown={initial}
        wordWrap={false}
        focusRequest={focusReq}
        onChange={vi.fn()}
        onCursorChange={onCursorChange}
      />
    )
    await flushRaf()
    expect(focusReq.consumed).toBe(true)
    const afterJumpPos = (textarea.selectionStart ?? 0) + 2
    textarea.setSelectionRange(afterJumpPos, afterJumpPos)
    fireEvent.select(textarea)
    await assertGutterAndCursor(textarea.value, afterJumpPos)

    // 10. External markdown prop & docKey switch reset anchor cleanly
    const doc2 = "Doc2 Line 1\nDoc2 Line 2\nDoc2 Line 3"
    rerender(
      <MarkdownCodeView
        docKey="chapters/doc2.md"
        markdown={doc2}
        wordWrap={false}
        onChange={vi.fn()}
        onCursorChange={onCursorChange}
      />
    )
    textarea.setSelectionRange(doc2.length - 3, doc2.length - 3)
    fireEvent.select(textarea)
    await assertGutterAndCursor(doc2, doc2.length - 3)
  })

  test("does NOT call querySelector('textarea') during handleValueChange typing or focusRequest after mount", async () => {
    const initial = Array.from({ length: 200 }, (_, i) => `Line ${i + 1}`).join(
      "\n"
    )
    const { container, rerender } = render(
      <MarkdownCodeView
        docKey="chapters/cached-ref.md"
        markdown={initial}
        wordWrap={false}
        onChange={vi.fn()}
      />
    )

    const textarea = screen.getByLabelText<HTMLTextAreaElement>(
      "Obsidian Markdown Source"
    )
    const rootDiv = container.firstElementChild as HTMLElement
    const origQuerySelector = rootDiv.querySelector.bind(rootDiv)
    let textareaQueryCalls = 0
    vi.spyOn(rootDiv, "querySelector").mockImplementation((selector: string) => {
      if (selector === "textarea") textareaQueryCalls += 1
      return origQuerySelector(selector)
    })

    // Type 25 keystrokes via native beforeinput + input.
    let current = initial
    let pos = Math.floor(initial.length / 2)
    for (let i = 0; i < 25; i++) {
      const ch = i % 5 === 0 ? "\n" : "a"
      current = `${current.slice(0, pos)}${ch}${current.slice(pos)}`
      applyNativeEdit(textarea, {
        inputType: ch === "\n" ? "insertLineBreak" : "insertText",
        selStart: pos,
        nextValue: current,
        nextSelStart: pos + 1,
      })
      pos += 1
    }

    // Trigger focusRequest jump as well.
    rerender(
      <MarkdownCodeView
        docKey="chapters/cached-ref.md"
        markdown={initial}
        wordWrap={false}
        focusRequest={{ seq: 1, line: 50, consumed: false }}
        onChange={vi.fn()}
      />
    )
    await act(async () => {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve())
      })
    })

    expect(textareaQueryCalls).toBe(0)
  })

  test("O(1) complexity anti-regression on ~512 KiB doc: zero startsWith/diff scans, bounded slice lengths, and sub-0.1ms per op", () => {
    const lineCount0 = 12_000
    const lines = Array.from(
      { length: lineCount0 },
      (_, i) => `Line ${String(i + 1).padStart(5, "0")}: payload-segment-abcdef0123456789`
    )
    const largeDoc = lines.join("\n")
    expect(largeDoc.length).toBeGreaterThan(500_000)

    const midOffset = Math.floor(largeDoc.length / 2)
    const startsWithSpy = vi.spyOn(String.prototype, "startsWith")
    const diffSpy = vi.spyOn(shared, "computeSurrogateSafeDiff")

    // Track maximum slice length during hot-path operations.
    let maxSliceLen = 0
    const origSlice = String.prototype.slice
    const sliceSpy = vi
      .spyOn(String.prototype, "slice")
      .mockImplementation(function (this: string, start?: number, end?: number) {
        const res = origSlice.call(this, start, end)
        if (res.length > maxSliceLen) maxSliceLen = res.length
        return res
      })

    // Seed cursor anchor once at midOffset (outside hot-path measurement).
    let anchor: CursorAnchor | null = resolveCursorAnchor(largeDoc, midOffset, null)
    const seededLine = anchor.line
    maxSliceLen = 0
    startsWithSpy.mockClear()
    diffSpy.mockClear()

    // 1. Mid-document insert + anchor shift + cursor report
    const insertedDoc = `${origSlice.call(largeDoc, 0, midOffset)}z${origSlice.call(largeDoc, midOffset)}`
    const insertRes = computeNewlineDelta(
      largeDoc,
      insertedDoc,
      lineCount0,
      midOffset,
      midOffset,
      midOffset + 1,
      {
        inputType: "insertText",
        isComposing: false,
        selectionStart: midOffset,
        selectionEnd: midOffset,
        active: true,
      }
    )
    expect(insertRes.usedFallback).toBe(false)
    expect(insertRes.lineCount).toBe(lineCount0)
    anchor = shiftCursorAnchorOnEdit(
      anchor,
      largeDoc,
      insertedDoc,
      insertRes.localEdit,
      insertRes.removedNewlines,
      insertRes.insertedNewlines
    )
    expect(anchor).not.toBeNull()
    expect(anchor!.line).toBe(seededLine)

    // 2. Collapsed Backspace + anchor shift
    const bsRes = computeNewlineDelta(
      insertedDoc,
      largeDoc,
      lineCount0,
      midOffset + 1,
      midOffset + 1,
      midOffset,
      {
        inputType: "deleteContentBackward",
        isComposing: false,
        selectionStart: midOffset + 1,
        selectionEnd: midOffset + 1,
        active: true,
      }
    )
    expect(bsRes.usedFallback).toBe(false)
    expect(bsRes.lineCount).toBe(lineCount0)
    anchor = shiftCursorAnchorOnEdit(
      anchor,
      insertedDoc,
      largeDoc,
      bsRes.localEdit,
      bsRes.removedNewlines,
      bsRes.insertedNewlines
    )
    expect(anchor).not.toBeNull()
    expect(anchor!.offset).toBe(midOffset)

    // 3. Adjacent forward and backward cursor moves (+1, +50, -1, -50)
    for (const delta of [1, 50, -1, -50]) {
      const nextPos = anchor!.offset + delta
      anchor = resolveCursorAnchor(largeDoc, nextPos, anchor)
      expect([anchor.line, anchor.offset - anchor.lineStart + 1]).toEqual(
        referenceCursorPosition(largeDoc, nextPos)
      )
    }

    expect(startsWithSpy).toHaveBeenCalledTimes(0)
    expect(diffSpy).toHaveBeenCalledTimes(0)
    // Every slice inspected on the 528 KiB doc is O(1) / O(lineLen), never full-document.
    expect(maxSliceLen).toBeLessThanOrEqual(256)

    // Restore slice spy before micro-benchmark timing so spy overhead isn't measured.
    sliceSpy.mockRestore()
    startsWithSpy.mockRestore()
    diffSpy.mockRestore()

    const ops = 500
    const docA = largeDoc
    const docB = `${largeDoc.slice(0, midOffset)}q${largeDoc.slice(midOffset)}`
    const insertIntent: PendingInputIntent = {
      inputType: "insertText",
      isComposing: false,
      selectionStart: midOffset,
      selectionEnd: midOffset,
      active: true,
    }
    const bsIntent: PendingInputIntent = {
      inputType: "deleteContentBackward",
      isComposing: false,
      selectionStart: midOffset + 1,
      selectionEnd: midOffset + 1,
      active: true,
    }

    const tInsert0 = performance.now()
    for (let i = 0; i < ops; i++) {
      const r = computeNewlineDelta(
        docA,
        docB,
        lineCount0,
        midOffset,
        midOffset,
        midOffset + 1,
        insertIntent
      )
      if (r.usedFallback) throw new Error("unexpected insert fallback")
    }
    const insertMsPerOp = (performance.now() - tInsert0) / ops

    const tBs0 = performance.now()
    for (let i = 0; i < ops; i++) {
      const r = computeNewlineDelta(
        docB,
        docA,
        lineCount0,
        midOffset + 1,
        midOffset + 1,
        midOffset,
        bsIntent
      )
      if (r.usedFallback) throw new Error("unexpected backspace fallback")
    }
    const bsMsPerOp = (performance.now() - tBs0) / ops

    let curAnchor = resolveCursorAnchor(docA, midOffset, null)
    const tCursor0 = performance.now()
    for (let i = 0; i < ops; i++) {
      const targetOffset = i % 2 === 0 ? midOffset + 45 : midOffset - 45
      curAnchor = resolveCursorAnchor(docA, targetOffset, curAnchor)
    }
    const cursorMsPerOp = (performance.now() - tCursor0) / ops

    expect(insertMsPerOp).toBeLessThan(0.1)
    expect(bsMsPerOp).toBeLessThan(0.1)
    expect(cursorMsPerOp).toBeLessThan(0.1)
  })
})
