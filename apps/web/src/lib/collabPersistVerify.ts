export interface CollabPersistVerifierOptions {
  getDocumentProof?: (docPath: string) => Promise<{ sha256: string } | { content: string }>
  getDocumentContent: (docPath: string) => Promise<string>
  isLatestContent: (docPath: string, expectedContent: string) => boolean
  onVerified: (docPath: string, content: string) => void
  initialDelayMs?: number
  maxDelayMs?: number
  maxRetries?: number
}

export interface CollabPersistVerifier {
  schedule: (docPath: string, expectedContent: string, attempt?: number) => void
  clear: (docPath: string) => void
  clearAll: () => void
}

async function matchesDisk(
  options: CollabPersistVerifierOptions,
  path: string,
  expected: string
): Promise<boolean> {
  // UTF-8 encoders replace lone surrogates, so digest equality would lose
  // distinctions that the original string comparison preserves.
  const subtle = globalThis.crypto?.subtle
  if (options.getDocumentProof && subtle && !/[\uD800-\uDFFF]/u.test(expected)) {
    let digest: ArrayBuffer | undefined
    try {
      digest = await subtle.digest("SHA-256", new TextEncoder().encode(expected))
    } catch {
      // Some WebViews expose Web Crypto without supporting SHA-256.
    }
    if (digest) {
      const proof = await options.getDocumentProof(path)
      if (proof && typeof proof === "object") {
        // Older servers ignore the projection and return the full document.
        if ("content" in proof && typeof proof.content === "string") {
          return proof.content === expected
        }
        if ("sha256" in proof && typeof proof.sha256 === "string" && /^[0-9a-f]{64}$/.test(proof.sha256)) {
          return proof.sha256 === Array.from(new Uint8Array(digest), (byte) =>
            byte.toString(16).padStart(2, "0")
          ).join("")
        }
      }
    }
  }
  return (await options.getDocumentContent(path)) === expected
}

export function createCollabPersistVerifier(
  options: CollabPersistVerifierOptions
): CollabPersistVerifier {
  const initialDelayMs = options.initialDelayMs ?? 1000
  const maxDelayMs = options.maxDelayMs ?? 4000
  const maxRetries = options.maxRetries ?? 4
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const gens = new Map<string, number>()

  const clear = (docPath: string) => {
    const pending = timers.get(docPath)
    if (pending) {
      clearTimeout(pending)
      timers.delete(docPath)
    }
    gens.set(docPath, (gens.get(docPath) ?? 0) + 1)
  }

  const clearAll = () => {
    for (const timer of timers.values()) {
      clearTimeout(timer)
    }
    timers.clear()
    for (const [docPath, gen] of gens.entries()) {
      gens.set(docPath, gen + 1)
    }
  }

  const schedule = (docPath: string, expectedContent: string, attempt = 0) => {
    clear(docPath)
    const gen = gens.get(docPath) ?? 0
    const delay =
      attempt === 0
        ? initialDelayMs
        : Math.min(initialDelayMs + attempt * 1000, maxDelayMs)
    timers.set(
      docPath,
      setTimeout(() => {
        timers.delete(docPath)
        matchesDisk(options, docPath, expectedContent)
          .then((matches) => {
            if (gens.get(docPath) !== gen) return
            if (!options.isLatestContent(docPath, expectedContent)) return
            if (matches) {
              options.onVerified(docPath, expectedContent)
              return
            }
            if (attempt < maxRetries) {
              schedule(docPath, expectedContent, attempt + 1)
            }
          })
          .catch(() => {
            if (gens.get(docPath) !== gen) return
            if (attempt < maxRetries) {
              schedule(docPath, expectedContent, attempt + 1)
            }
          })
      }, delay)
    )
  }

  return { schedule, clear, clearAll }
}
