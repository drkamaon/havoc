export interface CollabPersistVerifierOptions {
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
        options
          .getDocumentContent(docPath)
          .then((diskContent) => {
            if (gens.get(docPath) !== gen) return
            if (!options.isLatestContent(docPath, expectedContent)) return
            if (diskContent === expectedContent) {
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
