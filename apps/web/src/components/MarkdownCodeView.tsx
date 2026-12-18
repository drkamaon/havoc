import { computeSurrogateSafeDiff } from "@havoc/shared"
import { Field, FieldLabel } from "@ui-sdk/react/field"
import { Textarea } from "@ui-sdk/react/textarea"
import * as React from "react"
import { normalizeBcp47Lang } from "../lib/a11y"
import { useScaledRowHeight } from "../lib/scaledRowHeight"
import { useVirtualizedScrollWindow } from "../lib/useVirtualizedScrollWindow"
import type { EditorFocusRequest, MarkdownChangeMeta } from "./types"

interface CodeGutterWindow {
  startLine: number
  visibleCount: number
}

function isSameCodeGutterWindow(
  a: CodeGutterWindow,
  b: CodeGutterWindow
): boolean {
  return a.startLine === b.startLine && a.visibleCount === b.visibleCount
}

const ROW_HEIGHT_REM = 1.5
const FALLBACK_ROW_HEIGHT = 24
const OVERSCAN = 10
const FALLBACK_VIEWPORT_HEIGHT = 600
const DRAFT_FLUSH_MS = 135

function countLines(text: string): number {
  let count = 1
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++
  }
  return count
}

function countNewlinesInRange(text: string, start: number, end: number): number {
  let count = 0
  const clampedStart = Math.max(0, start)
  const clampedEnd = Math.min(text.length, end)
  for (let i = clampedStart; i < clampedEnd; i++) {
    if (text.charCodeAt(i) === 10) count++
  }
  return count
}

function computeNewlineDelta(
  prev: string,
  next: string,
  prevSelStart: number,
  prevSelEnd: number,
  nextSelStart: number
): number {
  if (prev === next) return 0
  if (next.length > prev.length && next.startsWith(prev)) {
    return countNewlinesInRange(next, prev.length, next.length)
  }
  if (prev.length > next.length && prev.startsWith(next)) {
    return -countNewlinesInRange(prev, next.length, prev.length)
  }
  const removedLen = prevSelEnd - prevSelStart
  const insertedLen = nextSelStart - prevSelStart
  if (
    prevSelStart >= 0 &&
    prevSelEnd >= prevSelStart &&
    prevSelEnd <= prev.length &&
    insertedLen >= 0 &&
    nextSelStart <= next.length &&
    next.length === prev.length - removedLen + insertedLen &&
    prev.slice(0, prevSelStart) === next.slice(0, prevSelStart) &&
    prev.slice(prevSelEnd) === next.slice(nextSelStart)
  ) {
    return (
      countNewlinesInRange(next, prevSelStart, nextSelStart) -
      countNewlinesInRange(prev, prevSelStart, prevSelEnd)
    )
  }
  const patch = computeSurrogateSafeDiff(prev, next)
  if (!patch) return 0
  return (
    countNewlinesInRange(patch.insert, 0, patch.insert.length) -
    countNewlinesInRange(prev, patch.index, patch.index + patch.remove)
  )
}

function lineStartOffset(text: string, targetLine: number): number {
  const clamped = Math.max(1, targetLine)
  if (clamped === 1) return 0
  let currentLine = 1
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      currentLine++
      if (currentLine === clamped) return i + 1
    }
  }
  return text.length
}

function cursorPositionAt(text: string, pos: number): [number, number] {
  let line = 1
  let lastNewline = -1
  const limit = Math.min(pos, text.length)
  for (let i = 0; i < limit; i++) {
    if (text.charCodeAt(i) === 10) {
      line++
      lastNewline = i
    }
  }
  return [line, limit - lastNewline]
}

function measureTextareaLineHeight(
  textarea: HTMLTextAreaElement | null,
  fallbackPx: number
): number {
  if (!textarea || typeof window === "undefined") return fallbackPx
  const computed = window.getComputedStyle(textarea)
  const rawLineHeight = computed.lineHeight.trim()
  if (!rawLineHeight || rawLineHeight === "normal") return fallbackPx
  if (rawLineHeight.endsWith("px")) {
    const px = Number.parseFloat(rawLineHeight)
    return Number.isFinite(px) && px > 0 ? px : fallbackPx
  }
  const numeric = Number.parseFloat(rawLineHeight)
  if (!Number.isFinite(numeric) || numeric <= 0) return fallbackPx
  if (rawLineHeight.endsWith("rem")) {
    const rootFontSize = Number.parseFloat(
      window.getComputedStyle(document.documentElement).fontSize
    )
    const base = Number.isFinite(rootFontSize) && rootFontSize > 0 ? rootFontSize : 16
    const px = numeric * base
    return Number.isFinite(px) && px > 0 ? px : fallbackPx
  }
  const fontSize = Number.parseFloat(computed.fontSize)
  if (Number.isFinite(fontSize) && fontSize > 0) {
    const px = rawLineHeight.endsWith("%")
      ? (numeric / 100) * fontSize
      : numeric * fontSize
    if (Number.isFinite(px) && px > 0) return px
  }
  return fallbackPx
}

export const MarkdownCodeView = React.memo(function MarkdownCodeView({
  docKey,
  markdown,
  wordWrap,
  srcLang,
  tlLang,
  focusRequest,
  onChange,
  onCursorChange,
}: {
  docKey?: string | null
  markdown: string
  wordWrap: boolean
  srcLang?: string
  tlLang?: string
  focusRequest?: EditorFocusRequest | null
  onChange: (next: string, meta?: MarkdownChangeMeta) => void
  onCursorChange?: (line: number, col: number) => void
}) {
  const contentLang = normalizeBcp47Lang(tlLang) || normalizeBcp47Lang(srcLang)
  const scaledRowHeight = useScaledRowHeight(ROW_HEIGHT_REM, FALLBACK_ROW_HEIGHT)
  const [rowHeight, setRowHeight] = React.useState(scaledRowHeight)
  const rowHeightRef = React.useRef(rowHeight)
  rowHeightRef.current = rowHeight
  const [draft, setDraft] = React.useState(markdown)
  const [lineCount, setLineCount] = React.useState(() => countLines(markdown))
  const containerRef = React.useRef<HTMLDivElement>(null)
  const gutterRef = React.useRef<HTMLDivElement>(null)
  const draftRef = React.useRef(markdown)
  const lastCommittedRef = React.useRef(markdown)
  const lastEmittedRef = React.useRef<string | null>(null)
  const pendingFlushRef = React.useRef(false)
  const flushTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevDocKeyRef = React.useRef(docKey)
  const prevSelectionRef = React.useRef({ start: 0, end: 0 })
  const cursorRafRef = React.useRef<number | null>(null)
  const pendingCursorTargetRef = React.useRef<HTMLTextAreaElement | null>(null)
  const onChangeRef = React.useRef(onChange)
  onChangeRef.current = onChange
  const onCursorChangeRef = React.useRef(onCursorChange)
  onCursorChangeRef.current = onCursorChange
  const lastHandledFocusSeqRef = React.useRef<number>(0)
  const latestScrollTopRef = React.useRef(0)
  const viewportHeightRef = React.useRef(FALLBACK_VIEWPORT_HEIGHT)

  const computeCodeWindow = React.useCallback((): CodeGutterWindow => {
    const effectiveRowHeight =
      rowHeightRef.current > 0 ? rowHeightRef.current : FALLBACK_ROW_HEIGHT
    const startLine = Math.max(
      0,
      Math.floor(latestScrollTopRef.current / effectiveRowHeight) - OVERSCAN
    )
    const visibleCount =
      Math.ceil(viewportHeightRef.current / effectiveRowHeight) + OVERSCAN * 2
    return { startLine, visibleCount }
  }, [])

  const {
    window: gutterWindow,
    schedule: scheduleGutterWindow,
    flush: flushGutterWindow,
    cancel: cancelGutterWindow,
  } = useVirtualizedScrollWindow<CodeGutterWindow>({
    initialWindow: computeCodeWindow,
    computeWindow: computeCodeWindow,
    isEqual: isSameCodeGutterWindow,
    resetKey: docKey ?? "",
  })

  const cancelPendingFlush = React.useCallback(() => {
    if (flushTimerRef.current !== null) {
      clearTimeout(flushTimerRef.current)
      flushTimerRef.current = null
    }
    pendingFlushRef.current = false
  }, [])

  const cancelCursorRaf = React.useCallback(() => {
    if (cursorRafRef.current !== null) {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(cursorRafRef.current)
      }
      cursorRafRef.current = null
    }
    pendingCursorTargetRef.current = null
  }, [])

  const flushDraft = React.useCallback(() => {
    if (flushTimerRef.current !== null) {
      clearTimeout(flushTimerRef.current)
      flushTimerRef.current = null
    }
    if (!pendingFlushRef.current) return
    pendingFlushRef.current = false
    const next = draftRef.current
    const base = lastCommittedRef.current
    if (next === base) return
    const patch = computeSurrogateSafeDiff(base, next)
    lastCommittedRef.current = next
    lastEmittedRef.current = next
    onChangeRef.current(next, patch ? { patch } : undefined)
  }, [])

  React.useLayoutEffect(() => {
    const docChanged = docKey !== prevDocKeyRef.current
    if (docChanged) {
      prevDocKeyRef.current = docKey
      cancelPendingFlush()
      cancelCursorRaf()
      cancelGutterWindow()
      latestScrollTopRef.current = 0
      const textarea =
        containerRef.current?.querySelector<HTMLTextAreaElement>("textarea")
      if (textarea) {
        textarea.scrollTop = 0
      }
      if (gutterRef.current) {
        gutterRef.current.scrollTop = 0
      }
      flushGutterWindow()
      lastCommittedRef.current = markdown
      lastEmittedRef.current = null
      draftRef.current = markdown
      prevSelectionRef.current = { start: 0, end: 0 }
      setDraft(markdown)
      setLineCount(countLines(markdown))
      return
    }
    if (markdown === lastEmittedRef.current) {
      lastEmittedRef.current = null
      return
    }
    if (markdown === lastCommittedRef.current) {
      return
    }
    cancelPendingFlush()
    lastCommittedRef.current = markdown
    lastEmittedRef.current = null
    draftRef.current = markdown
    setDraft(markdown)
    setLineCount(countLines(markdown))
  }, [
    markdown,
    docKey,
    cancelPendingFlush,
    cancelCursorRaf,
    cancelGutterWindow,
    flushGutterWindow,
  ])

  React.useEffect(() => {
    return () => {
      flushDraft()
      cancelCursorRaf()
      cancelGutterWindow()
    }
  }, [flushDraft, cancelCursorRaf, cancelGutterWindow])

  React.useLayoutEffect(() => {
    const textarea =
      containerRef.current?.querySelector<HTMLTextAreaElement>("textarea") ??
      null
    const syncRowHeight = () => {
      const next = measureTextareaLineHeight(textarea, scaledRowHeight)
      if (Math.abs(rowHeightRef.current - next) < 0.01) return
      rowHeightRef.current = next
      setRowHeight(next)
    }

    syncRowHeight()

    const observers: Array<{ disconnect: () => void }> = []
    if (typeof MutationObserver !== "undefined") {
      if (document.head) {
        const headObserver = new MutationObserver(syncRowHeight)
        headObserver.observe(document.head, {
          childList: true,
          subtree: true,
          characterData: true,
        })
        observers.push(headObserver)
      }
      const attrObserver = new MutationObserver(syncRowHeight)
      attrObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["style", "class"],
      })
      if (textarea) {
        attrObserver.observe(textarea, {
          attributes: true,
          attributeFilter: ["style", "class"],
        })
      }
      observers.push(attrObserver)
    }

    if (textarea && typeof ResizeObserver !== "undefined") {
      const resizeObserver = new ResizeObserver(syncRowHeight)
      resizeObserver.observe(textarea)
      observers.push(resizeObserver)
    }

    let cancelled = false
    const fontsReady = document.fonts?.ready
    if (fontsReady && typeof fontsReady.then === "function") {
      void fontsReady.then(() => {
        if (!cancelled) syncRowHeight()
      })
    }

    return () => {
      cancelled = true
      for (const observer of observers) {
        observer.disconnect()
      }
    }
  }, [scaledRowHeight])

  React.useEffect(() => {
    if (
      !focusRequest ||
      focusRequest.consumed ||
      focusRequest.seq === lastHandledFocusSeqRef.current
    ) {
      return
    }
    lastHandledFocusSeqRef.current = focusRequest.seq
    const targetLine = Math.max(1, focusRequest.line ?? 1)
    const run = () => {
      const textarea = containerRef.current?.querySelector<HTMLTextAreaElement>(
        "textarea"
      )
      if (!textarea) return
      focusRequest.consumed = true
      const text = textarea.value || draftRef.current
      const offset = lineStartOffset(text, targetLine)
      textarea.focus()
      if (typeof textarea.setSelectionRange === "function") {
        textarea.setSelectionRange(offset, offset)
      }
      prevSelectionRef.current = { start: offset, end: offset }
      const effectiveRowHeight = measureTextareaLineHeight(
        textarea,
        rowHeightRef.current
      )
      rowHeightRef.current = effectiveRowHeight
      const nextScrollTop = Math.max(0, (targetLine - 3) * effectiveRowHeight)
      textarea.scrollTop = nextScrollTop
      if (gutterRef.current) {
        gutterRef.current.scrollTop = nextScrollTop
      }
      latestScrollTopRef.current = nextScrollTop
      flushGutterWindow()
      onCursorChangeRef.current?.(targetLine, 1)
    }
    const rafId =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(run)
        : null
    if (rafId === null) run()
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId)
      }
    }
  }, [focusRequest, flushGutterWindow])

  React.useLayoutEffect(() => {
    flushGutterWindow()
  }, [rowHeight, flushGutterWindow])

  React.useEffect(() => {
    const el = gutterRef.current
    if (!el || typeof ResizeObserver === "undefined") return
    const update = (height: number) => {
      if (height > 0 && Math.abs(viewportHeightRef.current - height) >= 0.5) {
        viewportHeightRef.current = height
        flushGutterWindow()
      }
    }
    update(el.clientHeight)
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        update(entry.contentRect.height)
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [flushGutterWindow])

  const { startLine, visibleCount } = gutterWindow
  const endLine = Math.min(lineCount, startLine + visibleCount)

  const gutterLines: React.ReactNode[] = []
  for (let line = startLine + 1; line <= endLine; line++) {
    gutterLines.push(
      <div
        key={line}
        data-gutter-line={line}
        className="flex items-center justify-end overflow-hidden"
        style={{ height: rowHeight, lineHeight: `${rowHeight}px` }}
      >
        {line}
      </div>
    )
  }

  const handleValueChange = React.useCallback(
    (next: string) => {
      const prev = draftRef.current
      if (next === prev) return
      const textarea =
        containerRef.current?.querySelector<HTMLTextAreaElement>("textarea")
      const nextSelStart = textarea?.selectionStart ?? next.length
      const nextSelEnd = textarea?.selectionEnd ?? nextSelStart
      const delta = computeNewlineDelta(
        prev,
        next,
        prevSelectionRef.current.start,
        prevSelectionRef.current.end,
        nextSelStart
      )
      prevSelectionRef.current = { start: nextSelStart, end: nextSelEnd }
      draftRef.current = next
      setDraft(next)
      if (delta !== 0) {
        setLineCount((current) => Math.max(1, current + delta))
      }
      pendingFlushRef.current = true
      if (flushTimerRef.current !== null) {
        clearTimeout(flushTimerRef.current)
      }
      flushTimerRef.current = setTimeout(() => {
        flushTimerRef.current = null
        flushDraft()
      }, DRAFT_FLUSH_MS)
    },
    [flushDraft]
  )

  const scheduleCursorReport = React.useCallback((el: HTMLTextAreaElement) => {
    prevSelectionRef.current = {
      start: el.selectionStart ?? 0,
      end: el.selectionEnd ?? 0,
    }
    if (!onCursorChangeRef.current) return
    pendingCursorTargetRef.current = el
    if (typeof requestAnimationFrame !== "function") {
      const [line, col] = cursorPositionAt(el.value, el.selectionStart ?? 0)
      onCursorChangeRef.current(line, col)
      pendingCursorTargetRef.current = null
      return
    }
    if (cursorRafRef.current !== null) return
    cursorRafRef.current = requestAnimationFrame(() => {
      cursorRafRef.current = null
      const target = pendingCursorTargetRef.current
      pendingCursorTargetRef.current = null
      if (!target || !onCursorChangeRef.current) return
      const [line, col] = cursorPositionAt(
        target.value,
        target.selectionStart ?? 0
      )
      onCursorChangeRef.current(line, col)
    })
  }, [])

  const handleTextareaScroll = React.useCallback(
    (e: React.UIEvent<HTMLTextAreaElement>) => {
      const nextScrollTop = e.currentTarget.scrollTop
      if (gutterRef.current) {
        gutterRef.current.scrollTop = nextScrollTop
      }
      latestScrollTopRef.current = nextScrollTop
      scheduleGutterWindow()
    },
    [scheduleGutterWindow]
  )

  const handleCursorEvent = React.useCallback(
    (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
      scheduleCursorReport(e.currentTarget)
    },
    [scheduleCursorReport]
  )

  // Memoize the Field/Textarea subtree so virtualized gutter scroll updates
  // never re-render the textarea or its ui-sdk primitives.
  const editorField = React.useMemo(
    () => (
      <Field className="flex min-h-0 flex-1 flex-col">
        <FieldLabel className="sr-only">Obsidian Markdown Source</FieldLabel>
        <Textarea
          lang={contentLang}
          value={draft}
          onValueChange={handleValueChange}
          onBlur={flushDraft}
          onScroll={handleTextareaScroll}
          onSelect={handleCursorEvent}
          onKeyUp={handleCursorEvent}
          onClick={handleCursorEvent}
          wrap={wordWrap ? "soft" : "off"}
          className="h-full min-h-0 w-full flex-1 resize-none rounded-none border-0 bg-transparent px-4 py-3 font-mono text-[0.8125rem] leading-6 text-[var(--ui-foreground)] focus:outline-none"
        />
      </Field>
    ),
    [
      contentLang,
      draft,
      handleValueChange,
      flushDraft,
      handleTextareaScroll,
      handleCursorEvent,
      wordWrap,
    ]
  )

  return (
    <div
      ref={containerRef}
      className="flex h-full min-h-0 bg-[var(--havoc-sheet-bg)] font-mono text-[0.8125rem] leading-6"
    >
      <div
        ref={gutterRef}
        aria-hidden="true"
        className="w-12 shrink-0 overflow-hidden border-r border-[var(--ui-border)] bg-[var(--havoc-sheet-bg)] py-3 pr-3 text-right text-xs leading-6 text-[var(--ui-muted-foreground)] select-none"
      >
        <div style={{ height: lineCount * rowHeight, position: "relative" }}>
          <div style={{ transform: `translateY(${startLine * rowHeight}px)` }}>
            {gutterLines}
          </div>
        </div>
      </div>

      {editorField}
    </div>
  )
})
