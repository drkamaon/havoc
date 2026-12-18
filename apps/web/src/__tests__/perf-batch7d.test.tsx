import * as shared from "@havoc/shared"
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import * as React from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import * as Y from "yjs"

const { renderCounts, MockWebsocketProvider } = vi.hoisted(() => {
  const renderCounts = {
    titleBar: 0,
    leftRail: 0,
    rightRail: 0,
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

  return { renderCounts, MockWebsocketProvider }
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
import { MarkdownCodeView } from "../components/MarkdownCodeView"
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
