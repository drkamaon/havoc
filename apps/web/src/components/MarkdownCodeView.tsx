import { computeSurrogateSafeDiff } from "@havoc/shared"
import { Field, FieldLabel } from "@ui-sdk/react/field"
import { Textarea } from "@ui-sdk/react/textarea"
import * as React from "react"
import { normalizeBcp47Lang } from "../lib/a11y"
import { useScaledRowHeight } from "../lib/scaledRowHeight"
import type { EditorFocusRequest, MarkdownChangeMeta } from "./types"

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
  const rowHeight = useScaledRowHeight(ROW_HEIGHT_REM, FALLBACK_ROW_HEIGHT)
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
  const [scrollTop, setScrollTop] = React.useState(0)
  const [viewportHeight, setViewportHeight] = React.useState(
    FALLBACK_VIEWPORT_HEIGHT
  )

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
  }, [markdown, docKey, cancelPendingFlush, cancelCursorRaf])

  React.useEffect(() => {
    return () => {
      flushDraft()
      cancelCursorRaf()
    }
  }, [flushDraft, cancelCursorRaf])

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
      const nextScrollTop = Math.max(0, (targetLine - 3) * rowHeightRef.current)
      textarea.scrollTop = nextScrollTop
      if (gutterRef.current) {
        gutterRef.current.scrollTop = nextScrollTop
      }
      setScrollTop(nextScrollTop)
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
  }, [focusRequest])

  React.useEffect(() => {
    const el = gutterRef.current
    if (!el || typeof ResizeObserver === "undefined") return
    const update = (height: number) => {
      if (height > 0) setViewportHeight(height)
    }
    update(el.clientHeight)
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        update(entry.contentRect.height)
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const startLine = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN)
  const visibleCount = Math.ceil(viewportHeight / rowHeight) + OVERSCAN * 2
  const endLine = Math.min(lineCount, startLine + visibleCount)

  const gutterLines: React.ReactNode[] = []
  for (let line = startLine + 1; line <= endLine; line++) {
    gutterLines.push(
      <div key={line} data-gutter-line={line} className="h-6">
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

      <Field className="flex min-h-0 flex-1 flex-col">
        <FieldLabel className="sr-only">Obsidian Markdown Source</FieldLabel>
        <Textarea
          lang={contentLang}
          value={draft}
          onValueChange={handleValueChange}
          onBlur={flushDraft}
          onScroll={(e) => {
            const nextScrollTop = e.currentTarget.scrollTop
            if (gutterRef.current) {
              gutterRef.current.scrollTop = nextScrollTop
            }
            setScrollTop(nextScrollTop)
          }}
          onSelect={(e) => scheduleCursorReport(e.currentTarget)}
          onKeyUp={(e) => scheduleCursorReport(e.currentTarget)}
          onClick={(e) => scheduleCursorReport(e.currentTarget)}
          wrap={wordWrap ? "soft" : "off"}
          className="h-full min-h-0 w-full flex-1 resize-none rounded-none border-0 bg-transparent px-4 py-3 font-mono text-[0.8125rem] leading-6 text-[var(--ui-foreground)] focus:outline-none"
        />
      </Field>
    </div>
  )
})
