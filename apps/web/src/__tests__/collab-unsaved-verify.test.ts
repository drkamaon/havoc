import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { createCollabPersistVerifier } from "../lib/collabPersistVerify"

describe("Bug 1: collab persist verifier", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test("clears dirty once disk content matches local edit", async () => {
    const onVerified = vi.fn()
    const getDocumentContent = vi.fn().mockResolvedValue("synced content")
    const verifier = createCollabPersistVerifier({
      getDocumentContent,
      isLatestContent: () => true,
      onVerified,
    })

    verifier.schedule("chapters/ch01.md", "synced content")
    await vi.advanceTimersByTimeAsync(999)
    expect(getDocumentContent).not.toHaveBeenCalled()
    expect(onVerified).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(getDocumentContent).toHaveBeenCalledTimes(1)
    expect(onVerified).toHaveBeenCalledWith("chapters/ch01.md", "synced content")
  })

  test("retries with bounded backoff when disk has not caught up yet", async () => {
    const onVerified = vi.fn()
    const getDocumentContent = vi
      .fn()
      .mockResolvedValueOnce("old")
      .mockResolvedValueOnce("new")
    const verifier = createCollabPersistVerifier({
      getDocumentContent,
      isLatestContent: () => true,
      onVerified,
    })

    verifier.schedule("chapters/ch01.md", "new")
    await vi.advanceTimersByTimeAsync(1000)
    expect(onVerified).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2000)
    expect(getDocumentContent).toHaveBeenCalledTimes(2)
    expect(onVerified).toHaveBeenCalledWith("chapters/ch01.md", "new")
  })

  test("stays dirty if disk content differs across bounded retries", async () => {
    const onVerified = vi.fn()
    const getDocumentContent = vi.fn().mockResolvedValue("stale")
    const verifier = createCollabPersistVerifier({
      getDocumentContent,
      isLatestContent: () => true,
      onVerified,
      maxRetries: 2,
    })

    verifier.schedule("chapters/ch01.md", "latest")
    await vi.advanceTimersByTimeAsync(20000)
    expect(getDocumentContent).toHaveBeenCalledTimes(3)
    expect(onVerified).not.toHaveBeenCalled()
  })

  test("retries transient GET errors with bounded backoff and clears once recovered", async () => {
    const onVerified = vi.fn()
    const getDocumentContent = vi
      .fn()
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce("local")
    const verifier = createCollabPersistVerifier({
      getDocumentContent,
      isLatestContent: () => true,
      onVerified,
      maxRetries: 2,
    })

    verifier.schedule("chapters/ch01.md", "local")
    await vi.advanceTimersByTimeAsync(1000)
    expect(onVerified).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2000)
    expect(getDocumentContent).toHaveBeenCalledTimes(2)
    expect(onVerified).toHaveBeenCalledWith("chapters/ch01.md", "local")
  })

  test("stays dirty if GET keeps failing past maxRetries", async () => {
    const onVerified = vi.fn()
    const getDocumentContent = vi
      .fn()
      .mockRejectedValue(new Error("network down"))
    const verifier = createCollabPersistVerifier({
      getDocumentContent,
      isLatestContent: () => true,
      onVerified,
      maxRetries: 2,
    })

    verifier.schedule("chapters/ch01.md", "local")
    await vi.advanceTimersByTimeAsync(20000)
    expect(getDocumentContent).toHaveBeenCalledTimes(3)
    expect(onVerified).not.toHaveBeenCalled()
  })

  test("clearAll ignores in-flight GET responses after unmount", async () => {
    const onVerified = vi.fn()
    let resolveInFlight!: (val: string) => void
    const getDocumentContent = vi.fn().mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveInFlight = resolve
        })
    )
    const verifier = createCollabPersistVerifier({
      getDocumentContent,
      isLatestContent: () => true,
      onVerified,
    })

    verifier.schedule("chapters/ch01.md", "local")
    await vi.advanceTimersByTimeAsync(1000)
    expect(getDocumentContent).toHaveBeenCalledTimes(1)

    verifier.clearAll()
    resolveInFlight("local")
    await Promise.resolve()
    expect(onVerified).not.toHaveBeenCalled()
  })

  test("background tab verification rejects stale cached content", async () => {
    const onVerified = vi.fn()
    const cache = new Map<string, string>([["chapters/ch02.md", "v1"]])
    const verifier = createCollabPersistVerifier({
      getDocumentContent: vi.fn().mockResolvedValue("v1"),
      isLatestContent: (docPath, expected) => cache.get(docPath) === expected,
      onVerified,
    })

    verifier.schedule("chapters/ch02.md", "v1")
    cache.set("chapters/ch02.md", "v2")
    await vi.advanceTimersByTimeAsync(1000)
    expect(onVerified).not.toHaveBeenCalled()
  })

  test("newer local edit during check keeps dirty until newer content matches", async () => {
    const onVerified = vi.fn()
    let latest = "edit 1"
    let disk = "edit 1"
    let resolveFirst!: (val: string) => void
    const getDocumentContent = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockImplementation(async () => disk)

    const verifier = createCollabPersistVerifier({
      getDocumentContent,
      isLatestContent: (_docPath, expected) => latest === expected,
      onVerified,
    })

    verifier.schedule("chapters/ch01.md", "edit 1")
    await vi.advanceTimersByTimeAsync(1000)

    // User edits again while the first GET is in flight.
    latest = "edit 2"
    verifier.schedule("chapters/ch01.md", "edit 2")

    // First GET resolves with edit 1 — must be ignored.
    resolveFirst("edit 1")
    await Promise.resolve()
    expect(onVerified).not.toHaveBeenCalled()

    // Second check sees disk still at edit 1 — must stay dirty.
    await vi.advanceTimersByTimeAsync(1000)
    expect(onVerified).not.toHaveBeenCalled()

    // Now disk catches up to edit 2 — clears dirty.
    disk = "edit 2"
    await vi.advanceTimersByTimeAsync(2000)
    expect(onVerified).toHaveBeenCalledTimes(1)
    expect(onVerified).toHaveBeenCalledWith("chapters/ch01.md", "edit 2")
  })
})
