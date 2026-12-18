import { Button } from "@ui-sdk/react/button"
import { Input } from "@ui-sdk/react/input"
import * as React from "react"

export const DEFAULT_PREVIEW_PAGE_SIZE = 40

export interface PagedTextPreviewProps {
  lines: readonly string[]
  ariaLabel: string
  emptyText?: string
  lang?: string
  getLineLang?: (lineIndex: number) => string | undefined
  lineDataAttr?: string
  pageSize?: number
  resetKey?: string | number | boolean
  className?: string
  preClassName?: string
}

export const PagedTextPreview = React.memo(function PagedTextPreview({
  lines,
  ariaLabel,
  emptyText,
  lang,
  getLineLang,
  lineDataAttr,
  pageSize = DEFAULT_PREVIEW_PAGE_SIZE,
  resetKey,
  className,
  preClassName,
}: PagedTextPreviewProps) {
  const safePageSize = Math.max(1, Math.floor(pageSize))
  const totalPages = Math.max(1, Math.ceil(lines.length / safePageSize))

  const [page, setPage] = React.useState(1)
  const [jumpValue, setJumpValue] = React.useState("1")
  const [announcement, setAnnouncement] = React.useState("")
  const preRef = React.useRef<HTMLPreElement | null>(null)
  const paginationBarRef = React.useRef<HTMLDivElement | null>(null)
  const jumpInputRef = React.useRef<HTMLInputElement | null>(null)
  const jumpId = React.useId()
  const hasPagination = totalPages > 1

  const effectivePage = Math.min(page, totalPages)
  const pageRef = React.useRef(effectivePage)
  pageRef.current = effectivePage

  const prevHasPaginationRef = React.useRef(hasPagination)
  const restoreFocusToPre =
    !hasPagination &&
    prevHasPaginationRef.current &&
    typeof document !== "undefined" &&
    Boolean(paginationBarRef.current?.contains(document.activeElement))

  React.useLayoutEffect(() => {
    prevHasPaginationRef.current = hasPagination
    if (restoreFocusToPre) {
      preRef.current?.focus()
    }
  }, [hasPagination, restoreFocusToPre])

  const prevResetKeyRef = React.useRef(resetKey)
  React.useLayoutEffect(() => {
    if (prevResetKeyRef.current === resetKey) return
    prevResetKeyRef.current = resetKey
    pageRef.current = 1
    setPage(1)
    setJumpValue("1")
    setAnnouncement("")
    if (preRef.current) {
      preRef.current.scrollTop = 0
    }
  }, [resetKey])

  React.useLayoutEffect(() => {
    if (page === effectivePage) return
    pageRef.current = effectivePage
    setPage(effectivePage)
    setJumpValue(String(effectivePage))
    if (preRef.current) {
      preRef.current.scrollTop = 0
    }
  }, [effectivePage, page])

  const goToPage = React.useCallback(
    (requestedPage: number) => {
      const clamped = Math.min(totalPages, Math.max(1, requestedPage))
      setJumpValue(String(clamped))
      if (clamped === pageRef.current) return
      pageRef.current = clamped
      setPage(clamped)
      if (preRef.current) {
        preRef.current.scrollTop = 0
      }
      const nextStart = (clamped - 1) * safePageSize
      const nextEnd = Math.min(lines.length, nextStart + safePageSize)
      setAnnouncement(
        `Page ${clamped} of ${totalPages}, lines ${nextStart + 1} to ${nextEnd} of ${lines.length}`
      )
    },
    [lines.length, safePageSize, totalPages]
  )

  const commitJump = React.useCallback(
    (rawValue: string) => {
      const parsed = Number.parseInt(rawValue.trim(), 10)
      if (Number.isNaN(parsed)) {
        setJumpValue(String(pageRef.current))
        return
      }
      goToPage(parsed)
    },
    [goToPage]
  )

  // Listen for native change so number-input spinners commit even when React deduplicates onChange.
  React.useEffect(() => {
    const input = jumpInputRef.current
    if (!hasPagination || !input) return
    const handleNativeChange = () => {
      commitJump(input.value)
    }
    input.addEventListener("change", handleNativeChange)
    return () => {
      input.removeEventListener("change", handleNativeChange)
    }
  }, [commitJump, hasPagination])

  const startLine = (effectivePage - 1) * safePageSize
  const endLine = Math.min(lines.length, startLine + safePageSize)
  const pageLines = lines.slice(startLine, endLine)

  return (
    <div className={className ? `min-w-0 ${className}` : "min-w-0"}>
      <pre
        ref={preRef}
        tabIndex={0}
        role="region"
        aria-label={ariaLabel}
        lang={lines.length > 0 ? lang : undefined}
        className={`min-w-0 max-w-full whitespace-pre-wrap break-words overflow-x-hidden overflow-y-auto ${preClassName ?? ""}`.trim()}
      >
        {lines.length > 0
          ? pageLines.map((line, offset) => {
              const lineIndex = startLine + offset
              const lineLang = getLineLang?.(lineIndex)
              const lineAttrs: Record<string, number> | undefined = lineDataAttr
                ? { [lineDataAttr]: lineIndex }
                : undefined
              return (
                <React.Fragment key={lineIndex}>
                  {offset > 0 ? "\n" : null}
                  <span lang={lineLang} {...lineAttrs}>
                    {line}
                  </span>
                </React.Fragment>
              )
            })
          : (emptyText ?? null)}
      </pre>

      {hasPagination ? (
        <div
          ref={paginationBarRef}
          className="mt-2 flex flex-wrap items-center justify-between gap-2"
        >
          <span className="min-w-0 break-words text-[0.6875rem] tabular-nums text-[var(--ui-muted-foreground)]">
            Page {effectivePage} of {totalPages} (Lines {startLine + 1}–{endLine}{" "}
            of {lines.length})
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              aria-label="Previous preview page"
              disabled={effectivePage <= 1}
              focusableWhenDisabled
              onClick={() => goToPage(effectivePage - 1)}
              className="h-auto min-h-8 shrink-0 whitespace-normal px-2 py-1 text-xs"
            >
              Previous
            </Button>
            <Button
              type="button"
              aria-label="Next preview page"
              disabled={effectivePage >= totalPages}
              focusableWhenDisabled
              onClick={() => goToPage(effectivePage + 1)}
              className="h-auto min-h-8 shrink-0 whitespace-normal px-2 py-1 text-xs"
            >
              Next
            </Button>
            <label
              htmlFor={jumpId}
              className="shrink-0 text-[0.6875rem] text-[var(--ui-muted-foreground)]"
            >
              Go to page
            </label>
            <Input
              ref={jumpInputRef}
              id={jumpId}
              type="number"
              inputMode="numeric"
              min={1}
              max={totalPages}
              value={jumpValue}
              onValueChange={(value) => {
                setJumpValue(value)
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault()
                  commitJump(event.currentTarget.value)
                }
              }}
              onBlur={(event) => {
                commitJump(event.currentTarget.value)
              }}
              className="min-h-8 w-16 shrink-0 px-2 py-1 text-xs tabular-nums"
            />
          </div>
        </div>
      ) : null}

      <p
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-preview-status=""
        className="sr-only"
      >
        {announcement}
      </p>
    </div>
  )
})
