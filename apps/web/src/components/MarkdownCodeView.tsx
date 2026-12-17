import { Field, FieldLabel } from "@ui-sdk/react/field"
import { Textarea } from "@ui-sdk/react/textarea"
import * as React from "react"
import { normalizeBcp47Lang } from "../lib/a11y"
import type { EditorFocusRequest } from "./types"

const ROW_HEIGHT = 24
const OVERSCAN = 10
const FALLBACK_VIEWPORT_HEIGHT = 600

function countLines(text: string): number {
  let count = 1
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++
  }
  return count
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
  markdown,
  wordWrap,
  srcLang,
  tlLang,
  focusRequest,
  onChange,
  onCursorChange,
}: {
  markdown: string
  wordWrap: boolean
  srcLang?: string
  tlLang?: string
  focusRequest?: EditorFocusRequest | null
  onChange: (next: string) => void
  onCursorChange?: (line: number, col: number) => void
}) {
  const contentLang = normalizeBcp47Lang(tlLang) || normalizeBcp47Lang(srcLang)
  const lineCount = React.useMemo(() => countLines(markdown), [markdown])
  const containerRef = React.useRef<HTMLDivElement>(null)
  const gutterRef = React.useRef<HTMLDivElement>(null)
  const markdownRef = React.useRef(markdown)
  markdownRef.current = markdown
  const onCursorChangeRef = React.useRef(onCursorChange)
  onCursorChangeRef.current = onCursorChange
  const lastHandledFocusSeqRef = React.useRef<number>(0)
  const [scrollTop, setScrollTop] = React.useState(0)
  const [viewportHeight, setViewportHeight] = React.useState(
    FALLBACK_VIEWPORT_HEIGHT
  )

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
      const text = textarea.value || markdownRef.current
      const offset = lineStartOffset(text, targetLine)
      textarea.focus()
      if (typeof textarea.setSelectionRange === "function") {
        textarea.setSelectionRange(offset, offset)
      }
      const nextScrollTop = Math.max(0, (targetLine - 3) * ROW_HEIGHT)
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

  const startLine = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN)
  const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN * 2
  const endLine = Math.min(lineCount, startLine + visibleCount)

  const gutterLines: React.ReactNode[] = []
  for (let line = startLine + 1; line <= endLine; line++) {
    gutterLines.push(
      <div key={line} data-gutter-line={line} className="h-6">
        {line}
      </div>
    )
  }

  const handleCursor = React.useCallback(
    (el: HTMLTextAreaElement) => {
      if (!onCursorChange) return
      const [line, col] = cursorPositionAt(el.value, el.selectionStart ?? 0)
      onCursorChange(line, col)
    },
    [onCursorChange]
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
        <div style={{ height: lineCount * ROW_HEIGHT, position: "relative" }}>
          <div style={{ transform: `translateY(${startLine * ROW_HEIGHT}px)` }}>
            {gutterLines}
          </div>
        </div>
      </div>

      <Field className="flex min-h-0 flex-1 flex-col">
        <FieldLabel className="sr-only">Obsidian Markdown Source</FieldLabel>
        <Textarea
          lang={contentLang}
          value={markdown}
          onValueChange={onChange}
          onScroll={(e) => {
            const nextScrollTop = e.currentTarget.scrollTop
            if (gutterRef.current) {
              gutterRef.current.scrollTop = nextScrollTop
            }
            setScrollTop(nextScrollTop)
          }}
          onKeyUp={(e) => handleCursor(e.currentTarget)}
          onClick={(e) => handleCursor(e.currentTarget)}
          wrap={wordWrap ? "soft" : "off"}
          className="h-full min-h-0 w-full flex-1 resize-none rounded-none border-0 bg-transparent px-4 py-3 font-mono text-[0.8125rem] leading-6 text-[var(--ui-foreground)] focus:outline-none"
        />
      </Field>
    </div>
  )
})
