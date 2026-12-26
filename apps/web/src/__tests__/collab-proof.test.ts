import { createHash, webcrypto } from "node:crypto"
import { afterEach, expect, test, vi } from "vitest"
import { createCollabPersistVerifier } from "../lib/collabPersistVerify"
import { createHttpApiClient } from "../lib/httpApi"

const path = "notes/a #.md"
const text = "saved \u{1F680}"
const proof = { sha256: createHash("sha256").update(text).digest("hex") }

afterEach(() => {
  vi.unstubAllGlobals()
})

function setup() {
  vi.stubGlobal("crypto", webcrypto)
  const getDocumentProof = vi.fn().mockResolvedValue(proof)
  const getDocumentContent = vi.fn().mockResolvedValue(text)
  const onVerified = vi.fn()
  const verifier = createCollabPersistVerifier({
    getDocumentProof,
    getDocumentContent,
    isLatestContent: () => true,
    onVerified,
    initialDelayMs: 0,
    maxDelayMs: 0,
    maxRetries: 2,
  })
  return { ...verifier, getDocumentProof, getDocumentContent, onVerified }
}

test("requests fresh disk proof for the encoded path", async () => {
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => proof })
  vi.stubGlobal("fetch", fetch)
  expect(await createHttpApiClient().getDocumentProof!(path)).toEqual(proof)
  expect(fetch).toHaveBeenCalledWith(
    "/api/documents?path=notes%2Fa%20%23.md&fields=sha256",
    { cache: "no-store" }
  )
})

test("a disconnect and a digest mismatch both retry before confirming", async () => {
  const v = setup()
  v.getDocumentProof.mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ sha256: "0".repeat(64) })
  v.schedule(path, text)
  await vi.waitFor(() => expect(v.onVerified).toHaveBeenCalledWith(path, text))
  expect(v.getDocumentProof).toHaveBeenCalledTimes(3)
  expect(v.getDocumentContent).not.toHaveBeenCalled()
})

test("an older matching response cannot clear a newer edit", async () => {
  const v = setup()
  const newer = text + "!"
  let resolve!: (value: typeof proof) => void
  v.getDocumentProof.mockReturnValueOnce(new Promise((r) => { resolve = r }))
    .mockResolvedValue({ content: newer })
  v.schedule(path, text)
  await vi.waitFor(() => expect(v.getDocumentProof).toHaveBeenCalled())
  v.schedule(path, newer)
  resolve(proof)
  await vi.waitFor(() => expect(v.onVerified).toHaveBeenCalledWith(path, newer))
  expect(v.onVerified).toHaveBeenCalledTimes(1)
})

test.each(["insecure", "unsupported", "surrogate", "malformed", "null"])(
  "full text fallback for %s",
  async (reason) => {
    const v = setup()
    if (reason === "insecure") vi.stubGlobal("crypto", {})
    if (reason === "unsupported") {
      vi.stubGlobal("crypto", { subtle: { digest: vi.fn().mockRejectedValue(new Error()) } })
    }
    if (reason === "malformed") v.getDocumentProof.mockResolvedValue({})
    if (reason === "null") v.getDocumentProof.mockResolvedValue(null)
    const expected = reason === "surrogate" ? "\ud800" : text
    v.getDocumentContent.mockResolvedValue(expected)
    v.schedule(path, expected)
    await vi.waitFor(() => expect(v.onVerified).toHaveBeenCalledWith(path, expected))
    expect(v.getDocumentContent).toHaveBeenCalledOnce()
    expect(v.getDocumentProof).toHaveBeenCalledTimes(
      reason === "malformed" || reason === "null" ? 1 : 0
    )
  }
)
