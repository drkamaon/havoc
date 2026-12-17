import * as React from "react"

export const DEFAULT_LOADING_ANNOUNCEMENT_DELAY_MS = 120

export interface LoadingAnnouncementContextValue {
  register: (label: string, delayMs?: number) => () => void
}

const LoadingAnnouncementContext =
  React.createContext<LoadingAnnouncementContextValue | null>(null)

export function useLoadingAnnouncement(): LoadingAnnouncementContextValue | null {
  return React.useContext(LoadingAnnouncementContext)
}

function formatActiveLabels(counts: Map<string, number>): string {
  return Array.from(counts.keys()).join(" ")
}

export function LoadingAnnouncementProvider({
  children,
  delayMs = DEFAULT_LOADING_ANNOUNCEMENT_DELAY_MS,
}: {
  children: React.ReactNode
  delayMs?: number
}) {
  const [announcement, setAnnouncement] = React.useState("")
  const countsRef = React.useRef<Map<string, number>>(new Map())
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const announcedRef = React.useRef(false)
  const delayMsRef = React.useRef(delayMs)
  delayMsRef.current = delayMs

  const clearTimer = React.useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  React.useEffect(() => clearTimer, [clearTimer])

  const register = React.useCallback(
    (rawLabel: string, overrideDelayMs?: number) => {
      const label = rawLabel.trim()
      if (!label) return () => {}

      const counts = countsRef.current
      counts.set(label, (counts.get(label) ?? 0) + 1)

      const nextMessage = formatActiveLabels(counts)
      const effectiveDelay = overrideDelayMs ?? delayMsRef.current

      if (announcedRef.current || effectiveDelay <= 0) {
        clearTimer()
        announcedRef.current = true
        setAnnouncement(nextMessage)
      } else if (timerRef.current === null) {
        timerRef.current = setTimeout(() => {
          timerRef.current = null
          if (countsRef.current.size === 0) return
          announcedRef.current = true
          setAnnouncement(formatActiveLabels(countsRef.current))
        }, effectiveDelay)
      }

      let released = false
      return () => {
        if (released) return
        released = true
        const current = countsRef.current.get(label)
        if (current === undefined) return
        if (current <= 1) {
          countsRef.current.delete(label)
        } else {
          countsRef.current.set(label, current - 1)
        }

        if (countsRef.current.size === 0) {
          clearTimer()
          announcedRef.current = false
          setAnnouncement("")
        } else if (announcedRef.current) {
          setAnnouncement(formatActiveLabels(countsRef.current))
        }
      }
    },
    [clearTimer]
  )

  const contextValue = React.useMemo<LoadingAnnouncementContextValue>(
    () => ({ register }),
    [register]
  )

  return (
    <LoadingAnnouncementContext.Provider value={contextValue}>
      {children}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-loading-announcement=""
        className="sr-only"
      >
        {announcement}
      </div>
    </LoadingAnnouncementContext.Provider>
  )
}

export function LoadingStatusFallback({
  label,
  className,
  delayMs,
}: {
  label: string
  className?: string
  delayMs?: number
}) {
  const announcementCtx = useLoadingAnnouncement()
  const [standaloneAnnouncement, setStandaloneAnnouncement] = React.useState("")

  React.useEffect(() => {
    if (announcementCtx) {
      return announcementCtx.register(label, delayMs)
    }

    const effectiveDelay = delayMs ?? DEFAULT_LOADING_ANNOUNCEMENT_DELAY_MS
    if (effectiveDelay <= 0) {
      setStandaloneAnnouncement(label)
      return () => setStandaloneAnnouncement("")
    }

    const timer = setTimeout(() => {
      setStandaloneAnnouncement(label)
    }, effectiveDelay)
    return () => {
      clearTimeout(timer)
      setStandaloneAnnouncement("")
    }
  }, [announcementCtx, label, delayMs])

  if (announcementCtx) {
    return (
      <div aria-hidden="true" className={className}>
        {label}
      </div>
    )
  }

  return (
    <div className={className}>
      <span aria-hidden="true">{label}</span>
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {standaloneAnnouncement}
      </span>
    </div>
  )
}
