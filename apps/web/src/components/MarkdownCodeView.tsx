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
const BOUNDARY_WINDOW = 16

export interface PendingInputIntent {
  inputType: string
  isComposing: boolean
  selectionStart: number
  selectionEnd: number
  active: boolean
}

export interface LocalEditRange {
  editStart: number
  prevEditEnd: number
  nextEditEnd: number
}

export interface NewlineDeltaResult {
  lineCount: number
  delta: number
  localEdit: LocalEditRange | null
  removedNewlines: number
  insertedNewlines: number
  usedFallback: boolean
}

export interface CursorAnchor {
  text: string
  offset: number
  line: number
  lineStart: number
}

const LOCAL_INSERT_INPUT_TYPES = new Set([
  "insertText",
  "insertLineBreak",
  "insertParagraph",
  "insertFromPaste",
])

const LOCAL_DELETE_BACKWARD_INPUT_TYPES = new Set([
  "deleteContentBackward",
  "deleteWordBackward",
  "deleteSoftLineBackward",
  "deleteHardLineBackward",
])

const LOCAL_DELETE_FORWARD_INPUT_TYPES = new Set([
  "deleteContentForward",
  "deleteWordForward",
  "deleteSoftLineForward",
  "deleteHardLineForward",
])

const LOCAL_DELETE_SELECTION_INPUT_TYPES = new Set([
  "deleteByCut",
  "deleteContent",
])

export function countLines(text: string): number {
  let count = 1
  let pos = 0
  while (true) {
    const idx = text.indexOf("\n", pos)
    if (idx === -1) break
    count++
    pos = idx + 1
  }
  return count
}

export function countNewlinesInRange(
  text: string,
  start: number,
  end: number
): number {
  const clampedStart = Math.max(0, start)
  const clampedEnd = Math.min(text.length, end)
  if (clampedStart >= clampedEnd) return 0
  const slice =
    clampedStart === 0 && clampedEnd === text.length
      ? text
      : text.slice(clampedStart, clampedEnd)
  let count = 0
  let pos = 0
  while (true) {
    const idx = slice.indexOf("\n", pos)
    if (idx === -1) break
    count++
    pos = idx + 1
  }
  return count
}

function sliceEqual(
  a: string,
  aStart: number,
  b: string,
  bStart: number,
  len: number
): boolean {
  if (len <= 0) return true
  return a.slice(aStart, aStart + len) === b.slice(bStart, bStart + len)
}

export function verifyLocalEditWindow(
  prev: string,
  next: string,
  range: LocalEditRange
): boolean {
  const { editStart, prevEditEnd, nextEditEnd } = range
  if (
    editStart < 0 ||
    prevEditEnd < editStart ||
    prevEditEnd > prev.length ||
    nextEditEnd < editStart ||
    nextEditEnd > next.length
  ) {
    return false
  }
  const suffixLen = prev.length - prevEditEnd
  if (suffixLen !== next.length - nextEditEnd) {
    return false
  }

  // O(1) prefix verification: window right before editStart + start/mid sentinels.
  if (editStart > 0) {
    const preWindow = Math.min(BOUNDARY_WINDOW, editStart)
    if (
      !sliceEqual(
        prev,
        editStart - preWindow,
        next,
        editStart - preWindow,
        preWindow
      )
    ) {
      return false
    }
    if (editStart > BOUNDARY_WINDOW) {
      const startWindow = Math.min(BOUNDARY_WINDOW, editStart - BOUNDARY_WINDOW)
      if (!sliceEqual(prev, 0, next, 0, startWindow)) {
        return false
      }
    }
    if (editStart > BOUNDARY_WINDOW * 3) {
      const mid = editStart >>> 1
      if (!sliceEqual(prev, mid, next, mid, BOUNDARY_WINDOW)) {
        return false
      }
    }
  }

  // O(1) suffix verification: window right after editEnd + end/mid sentinels.
  if (suffixLen > 0) {
    const postWindow = Math.min(BOUNDARY_WINDOW, suffixLen)
    if (!sliceEqual(prev, prevEditEnd, next, nextEditEnd, postWindow)) {
      return false
    }
    if (suffixLen > BOUNDARY_WINDOW) {
      const endWindow = Math.min(BOUNDARY_WINDOW, suffixLen - BOUNDARY_WINDOW)
      if (
        !sliceEqual(
          prev,
          prev.length - endWindow,
          next,
          next.length - endWindow,
          endWindow
        )
      ) {
        return false
      }
    }
    if (suffixLen > BOUNDARY_WINDOW * 3) {
      const midOffset = suffixLen >>> 1
      if (
        !sliceEqual(
          prev,
          prevEditEnd + midOffset,
          next,
          nextEditEnd + midOffset,
          BOUNDARY_WINDOW
        )
      ) {
        return false
      }
    }
  }

  return true
}

export function inferLocalEditRange(
  prev: string,
  next: string,
  prevSelStart: number,
  prevSelEnd: number,
  nextSelStart: number,
  intent?: PendingInputIntent | null
): LocalEditRange | null {
  const prevLen = prev.length
  const nextLen = next.length

  if (intent?.active) {
    if (intent.isComposing) return null
    const selStart = intent.selectionStart
    const selEnd = intent.selectionEnd
    const inputType = intent.inputType

    if (LOCAL_INSERT_INPUT_TYPES.has(inputType)) {
      const candidate: LocalEditRange = {
        editStart: selStart,
        prevEditEnd: selEnd,
        nextEditEnd: nextSelStart,
      }
      if (
        (candidate.prevEditEnd > candidate.editStart ||
          candidate.nextEditEnd > candidate.editStart) &&
        verifyLocalEditWindow(prev, next, candidate)
      ) {
        return candidate
      }
      return null
    }

    if (LOCAL_DELETE_BACKWARD_INPUT_TYPES.has(inputType)) {
      if (selEnd > selStart) {
        if (nextSelStart !== selStart) return null
        const candidate: LocalEditRange = {
          editStart: selStart,
          prevEditEnd: selEnd,
          nextEditEnd: selStart,
        }
        return verifyLocalEditWindow(prev, next, candidate) ? candidate : null
      }
      if (nextSelStart < selStart) {
        const candidate: LocalEditRange = {
          editStart: nextSelStart,
          prevEditEnd: selStart,
          nextEditEnd: nextSelStart,
        }
        return verifyLocalEditWindow(prev, next, candidate) ? candidate : null
      }
      return null
    }

    if (LOCAL_DELETE_FORWARD_INPUT_TYPES.has(inputType)) {
      const removedLen = prevLen - nextLen
      if (removedLen <= 0 || nextSelStart !== selStart) return null
      if (selEnd > selStart && removedLen !== selEnd - selStart) return null
      const candidate: LocalEditRange = {
        editStart: selStart,
        prevEditEnd: selStart + removedLen,
        nextEditEnd: selStart,
      }
      return verifyLocalEditWindow(prev, next, candidate) ? candidate : null
    }

    if (LOCAL_DELETE_SELECTION_INPUT_TYPES.has(inputType)) {
      if (selEnd <= selStart || nextSelStart !== selStart) return null
      const candidate: LocalEditRange = {
        editStart: selStart,
        prevEditEnd: selEnd,
        nextEditEnd: selStart,
      }
      return verifyLocalEditWindow(prev, next, candidate) ? candidate : null
    }

    // Non-local edits (historyUndo, historyRedo, insertFromDrop, deleteByDrag,
    // insertReplacementText, composition types, etc.) fall back to full count.
    return null
  }

  // Synthetic input fallback (no beforeinput fired, e.g. programmatic/test events):
  // infer candidate ranges from selection bounds and verify in O(1).
  if (
    prevSelStart >= 0 &&
    prevSelEnd >= prevSelStart &&
    prevSelEnd <= prevLen &&
    nextSelStart >= prevSelStart &&
    nextSelStart <= nextLen
  ) {
    const removedLen = prevSelEnd - prevSelStart
    const insertedLen = nextSelStart - prevSelStart
    if (
      (removedLen > 0 || insertedLen > 0) &&
      nextLen === prevLen - removedLen + insertedLen
    ) {
      const candidate: LocalEditRange = {
        editStart: prevSelStart,
        prevEditEnd: prevSelEnd,
        nextEditEnd: nextSelStart,
      }
      if (verifyLocalEditWindow(prev, next, candidate)) {
        return candidate
      }
    }
  }

  if (
    prevSelStart === prevSelEnd &&
    prevSelStart <= prevLen &&
    nextSelStart >= 0 &&
    nextSelStart < prevSelStart &&
    prevLen - nextLen === prevSelStart - nextSelStart
  ) {
    const candidate: LocalEditRange = {
      editStart: nextSelStart,
      prevEditEnd: prevSelStart,
      nextEditEnd: nextSelStart,
    }
    if (verifyLocalEditWindow(prev, next, candidate)) {
      return candidate
    }
  }

  if (
    prevSelStart === prevSelEnd &&
    nextSelStart === prevSelStart &&
    nextLen < prevLen
  ) {
    const removedLen = prevLen - nextLen
    if (prevSelStart >= 0 && prevSelStart + removedLen <= prevLen) {
      const candidate: LocalEditRange = {
        editStart: prevSelStart,
        prevEditEnd: prevSelStart + removedLen,
        nextEditEnd: prevSelStart,
      }
      if (verifyLocalEditWindow(prev, next, candidate)) {
        return candidate
      }
    }
  }

  if (nextSelStart === nextLen && nextLen > prevLen) {
    const candidate: LocalEditRange = {
      editStart: prevLen,
      prevEditEnd: prevLen,
      nextEditEnd: nextLen,
    }
    if (verifyLocalEditWindow(prev, next, candidate)) {
      return candidate
    }
  }

  if (nextSelStart === nextLen && nextLen < prevLen) {
    const candidate: LocalEditRange = {
      editStart: nextLen,
      prevEditEnd: prevLen,
      nextEditEnd: nextLen,
    }
    if (verifyLocalEditWindow(prev, next, candidate)) {
      return candidate
    }
  }

  return null
}

export function computeNewlineDelta(
  prev: string,
  next: string,
  prevLineCount: number,
  prevSelStart: number,
  prevSelEnd: number,
  nextSelStart: number,
  intent?: PendingInputIntent | null
): NewlineDeltaResult {
  if (prev === next) {
    return {
      lineCount: prevLineCount,
      delta: 0,
      localEdit: {
        editStart: prevSelStart,
        prevEditEnd: prevSelStart,
        nextEditEnd: prevSelStart,
      },
      removedNewlines: 0,
      insertedNewlines: 0,
      usedFallback: false,
    }
  }

  const localEdit = inferLocalEditRange(
    prev,
    next,
    prevSelStart,
    prevSelEnd,
    nextSelStart,
    intent
  )
  if (localEdit) {
    const removedNewlines = countNewlinesInRange(
      prev,
      localEdit.editStart,
      localEdit.prevEditEnd
    )
    const insertedNewlines = countNewlinesInRange(
      next,
      localEdit.editStart,
      localEdit.nextEditEnd
    )
    const delta = insertedNewlines - removedNewlines
    return {
      lineCount: Math.max(1, prevLineCount + delta),
      delta,
      localEdit,
      removedNewlines,
      insertedNewlines,
      usedFallback: false,
    }
  }

  const lineCount = countLines(next)
  return {
    lineCount,
    delta: lineCount - prevLineCount,
    localEdit: null,
    removedNewlines: 0,
    insertedNewlines: 0,
    usedFallback: true,
  }
}

function lineStartAnchor(text: string, targetLine: number): CursorAnchor {
  const clamped = Math.max(1, targetLine)
  if (clamped === 1) {
    return { text, offset: 0, line: 1, lineStart: 0 }
  }
  let currentLine = 1
  let lastLineStart = 0
  let pos = 0
  while (true) {
    const idx = text.indexOf("\n", pos)
    if (idx === -1) {
      return {
        text,
        offset: text.length,
        line: currentLine,
        lineStart: lastLineStart,
      }
    }
    currentLine++
    lastLineStart = idx + 1
    if (currentLine === clamped) {
      return {
        text,
        offset: lastLineStart,
        line: currentLine,
        lineStart: lastLineStart,
      }
    }
    pos = idx + 1
  }
}

export function lineStartOffset(text: string, targetLine: number): number {
  return lineStartAnchor(text, targetLine).offset
}

export function resolveCursorAnchor(
  text: string,
  pos: number,
  anchor?: CursorAnchor | null
): CursorAnchor {
  const limit = Math.max(0, Math.min(pos, text.length))
  if (limit === 0) {
    return { text, offset: 0, line: 1, lineStart: 0 }
  }

  if (
    anchor &&
    anchor.text === text &&
    anchor.offset >= 0 &&
    anchor.offset <= text.length
  ) {
    if (limit === anchor.offset) {
      return anchor
    }

    if (limit > anchor.offset) {
      const forwardDist = limit - anchor.offset
      if (forwardDist < limit) {
        const segment = text.slice(anchor.offset, limit)
        let line = anchor.line
        let lastRelNl = -1
        let scan = 0
        while (true) {
          const idx = segment.indexOf("\n", scan)
          if (idx === -1) break
          line++
          lastRelNl = idx
          scan = idx + 1
        }
        const lineStart =
          lastRelNl === -1 ? anchor.lineStart : anchor.offset + lastRelNl + 1
        return { text, offset: limit, line, lineStart }
      }
    } else {
      const backwardDist = anchor.offset - limit
      if (backwardDist < limit) {
        if (limit >= anchor.lineStart) {
          return {
            text,
            offset: limit,
            line: anchor.line,
            lineStart: anchor.lineStart,
          }
        }
        const removedLines = countNewlinesInRange(text, limit, anchor.lineStart)
        const line = anchor.line - removedLines
        const lineStart = text.lastIndexOf("\n", limit - 1) + 1
        return { text, offset: limit, line, lineStart }
      }
    }
  }

  const segment = limit === text.length ? text : text.slice(0, limit)
  let line = 1
  let lastNl = -1
  let scan = 0
  while (true) {
    const idx = segment.indexOf("\n", scan)
    if (idx === -1) break
    line++
    lastNl = idx
    scan = idx + 1
  }
  return { text, offset: limit, line, lineStart: lastNl + 1 }
}

export function shiftCursorAnchorOnEdit(
  anchor: CursorAnchor | null,
  prev: string,
  next: string,
  localEdit: LocalEditRange | null,
  removedNewlines: number,
  insertedNewlines: number
): CursorAnchor | null {
  if (!anchor || !localEdit || anchor.text !== prev) {
    return null
  }
  const { editStart, prevEditEnd, nextEditEnd } = localEdit
  const aOff = anchor.offset

  if (aOff === editStart) {
    const line = anchor.line + insertedNewlines
    const lineStart =
      insertedNewlines === 0
        ? anchor.lineStart
        : next.lastIndexOf("\n", nextEditEnd - 1) + 1
    return { text: next, offset: nextEditEnd, line, lineStart }
  }

  if (aOff < editStart) {
    return {
      text: next,
      offset: aOff,
      line: anchor.line,
      lineStart: anchor.lineStart,
    }
  }

  if (aOff >= prevEditEnd) {
    const deltaLen = nextEditEnd - prevEditEnd
    const deltaLines = insertedNewlines - removedNewlines
    const newOffset = aOff + deltaLen
    const newLine = anchor.line + deltaLines
    let newLineStart: number
    if (anchor.lineStart > prevEditEnd) {
      newLineStart = anchor.lineStart + deltaLen
    } else if (
      anchor.lineStart <= editStart &&
      removedNewlines === 0 &&
      insertedNewlines === 0
    ) {
      newLineStart = anchor.lineStart
    } else {
      newLineStart =
        newOffset === 0 ? 0 : next.lastIndexOf("\n", newOffset - 1) + 1
    }
    return {
      text: next,
      offset: newOffset,
      line: newLine,
      lineStart: newLineStart,
    }
  }

  // Anchor was strictly inside [editStart, prevEditEnd): move to nextEditEnd.
  const removedBeforeAnchor = countNewlinesInRange(prev, editStart, aOff)
  const newLine = anchor.line - removedBeforeAnchor + insertedNewlines
  let newLineStart: number
  if (insertedNewlines > 0) {
    newLineStart = next.lastIndexOf("\n", nextEditEnd - 1) + 1
  } else if (removedBeforeAnchor === 0 && anchor.lineStart <= editStart) {
    newLineStart = anchor.lineStart
  } else {
    newLineStart =
      nextEditEnd === 0 ? 0 : next.lastIndexOf("\n", nextEditEnd - 1) + 1
  }
  return {
    text: next,
    offset: nextEditEnd,
    line: newLine,
    lineStart: newLineStart,
  }
}

export function cursorPositionAt(
  text: string,
  pos: number,
  anchor?: CursorAnchor | null
): [number, number] {
  const resolved = resolveCursorAnchor(text, pos, anchor)
  return [resolved.line, resolved.offset - resolved.lineStart + 1]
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
  const lineCountRef = React.useRef(lineCount)
  const containerRef = React.useRef<HTMLDivElement>(null)
  const gutterRef = React.useRef<HTMLDivElement>(null)
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null)
  const draftRef = React.useRef(markdown)
  const lastCommittedRef = React.useRef(markdown)
  const lastEmittedRef = React.useRef<string | null>(null)
  const pendingFlushRef = React.useRef(false)
  const flushTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevDocKeyRef = React.useRef(docKey)
  const prevSelectionRef = React.useRef({ start: 0, end: 0 })
  const cursorAnchorRef = React.useRef<CursorAnchor | null>(null)
  const inputIntentRef = React.useRef<PendingInputIntent>({
    inputType: "",
    isComposing: false,
    selectionStart: 0,
    selectionEnd: 0,
    active: false,
  })
  const isComposingRef = React.useRef(false)
  const compositionJustEndedRef = React.useRef(false)
  const cursorRafRef = React.useRef<number | null>(null)
  const pendingCursorTargetRef = React.useRef<HTMLTextAreaElement | null>(null)
  const onChangeRef = React.useRef(onChange)
  onChangeRef.current = onChange
  const onCursorChangeRef = React.useRef(onCursorChange)
  onCursorChangeRef.current = onCursorChange
  const lastHandledFocusSeqRef = React.useRef<number>(0)
  const latestScrollTopRef = React.useRef(0)
  const viewportHeightRef = React.useRef(FALLBACK_VIEWPORT_HEIGHT)

  const getTextarea = React.useCallback((): HTMLTextAreaElement | null => {
    const cached = textareaRef.current
    if (
      cached &&
      (!containerRef.current || containerRef.current.contains(cached))
    ) {
      return cached
    }
    const found =
      containerRef.current?.querySelector<HTMLTextAreaElement>("textarea") ??
      null
    textareaRef.current = found
    return found
  }, [])

  React.useLayoutEffect(() => {
    const textarea =
      containerRef.current?.querySelector<HTMLTextAreaElement>("textarea") ??
      null
    textareaRef.current = textarea
    if (!textarea) return

    const handleBeforeInput = (e: Event) => {
      const inputEvent = e as InputEvent
      const composing =
        Boolean(inputEvent.isComposing) || isComposingRef.current
      if (!composing) {
        compositionJustEndedRef.current = false
      }
      inputIntentRef.current = {
        inputType: inputEvent.inputType ?? "",
        isComposing: composing,
        selectionStart: textarea.selectionStart ?? 0,
        selectionEnd: textarea.selectionEnd ?? 0,
        active: true,
      }
    }

    const handleCompositionStart = () => {
      isComposingRef.current = true
      compositionJustEndedRef.current = false
      inputIntentRef.current.active = false
      cursorAnchorRef.current = null
    }

    const handleCompositionEnd = () => {
      isComposingRef.current = false
      compositionJustEndedRef.current = true
      inputIntentRef.current.active = false
      cursorAnchorRef.current = null
      const currentText = textarea.value
      if (currentText === draftRef.current) {
        const exactCount = countLines(currentText)
        if (exactCount !== lineCountRef.current) {
          lineCountRef.current = exactCount
          setLineCount(exactCount)
        }
      }
    }

    textarea.addEventListener("beforeinput", handleBeforeInput)
    textarea.addEventListener("compositionstart", handleCompositionStart)
    textarea.addEventListener("compositionend", handleCompositionEnd)

    return () => {
      textarea.removeEventListener("beforeinput", handleBeforeInput)
      textarea.removeEventListener("compositionstart", handleCompositionStart)
      textarea.removeEventListener("compositionend", handleCompositionEnd)
      if (textareaRef.current === textarea) {
        textareaRef.current = null
      }
    }
  }, [])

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
      const textarea = getTextarea()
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
      cursorAnchorRef.current = null
      inputIntentRef.current.active = false
      isComposingRef.current = false
      compositionJustEndedRef.current = false
      setDraft(markdown)
      const nextCount = countLines(markdown)
      lineCountRef.current = nextCount
      setLineCount(nextCount)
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
    cursorAnchorRef.current = null
    inputIntentRef.current.active = false
    isComposingRef.current = false
    compositionJustEndedRef.current = false
    setDraft(markdown)
    const nextCount = countLines(markdown)
    lineCountRef.current = nextCount
    setLineCount(nextCount)
  }, [
    markdown,
    docKey,
    cancelPendingFlush,
    cancelCursorRaf,
    cancelGutterWindow,
    flushGutterWindow,
    getTextarea,
  ])

  React.useEffect(() => {
    return () => {
      flushDraft()
      cancelCursorRaf()
      cancelGutterWindow()
    }
  }, [flushDraft, cancelCursorRaf, cancelGutterWindow])

  React.useLayoutEffect(() => {
    const textarea = getTextarea()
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
  }, [scaledRowHeight, getTextarea])

  React.useEffect(() => {
    if (
      !focusRequest ||
      focusRequest.consumed ||
      focusRequest.seq === lastHandledFocusSeqRef.current
    ) {
      return
    }
    const targetLine = Math.max(1, focusRequest.line ?? 1)
    const run = () => {
      const textarea = getTextarea()
      if (!textarea) return
      lastHandledFocusSeqRef.current = focusRequest.seq
      focusRequest.consumed = true
      const text = textarea.value || draftRef.current
      const anchor = lineStartAnchor(text, targetLine)
      const offset = anchor.offset
      cursorAnchorRef.current = anchor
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
  }, [focusRequest, flushGutterWindow, getTextarea])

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
      if (next === prev) {
        inputIntentRef.current.active = false
        return
      }
      const textarea = getTextarea()
      const nextSelStart = textarea?.selectionStart ?? next.length
      const nextSelEnd = textarea?.selectionEnd ?? nextSelStart
      const rawIntent = inputIntentRef.current
      const forceNonLocal =
        isComposingRef.current || compositionJustEndedRef.current
      compositionJustEndedRef.current = false
      const intent: PendingInputIntent | null = forceNonLocal
        ? {
            inputType: rawIntent.inputType,
            isComposing: true,
            selectionStart: rawIntent.selectionStart,
            selectionEnd: rawIntent.selectionEnd,
            active: true,
          }
        : rawIntent.active
          ? { ...rawIntent }
          : null
      inputIntentRef.current.active = false

      const result = computeNewlineDelta(
        prev,
        next,
        lineCountRef.current,
        prevSelectionRef.current.start,
        prevSelectionRef.current.end,
        nextSelStart,
        intent
      )
      cursorAnchorRef.current = result.localEdit
        ? shiftCursorAnchorOnEdit(
            cursorAnchorRef.current,
            prev,
            next,
            result.localEdit,
            result.removedNewlines,
            result.insertedNewlines
          )
        : null
      prevSelectionRef.current = { start: nextSelStart, end: nextSelEnd }
      draftRef.current = next
      setDraft(next)
      if (result.lineCount !== lineCountRef.current) {
        lineCountRef.current = result.lineCount
        setLineCount(result.lineCount)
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
    [flushDraft, getTextarea]
  )

  const scheduleCursorReport = React.useCallback((el: HTMLTextAreaElement) => {
    prevSelectionRef.current = {
      start: el.selectionStart ?? 0,
      end: el.selectionEnd ?? 0,
    }
    if (!onCursorChangeRef.current) return
    pendingCursorTargetRef.current = el
    if (typeof requestAnimationFrame !== "function") {
      const nextAnchor = resolveCursorAnchor(
        el.value,
        el.selectionStart ?? 0,
        cursorAnchorRef.current
      )
      cursorAnchorRef.current = nextAnchor
      onCursorChangeRef.current(
        nextAnchor.line,
        nextAnchor.offset - nextAnchor.lineStart + 1
      )
      pendingCursorTargetRef.current = null
      return
    }
    if (cursorRafRef.current !== null) return
    cursorRafRef.current = requestAnimationFrame(() => {
      cursorRafRef.current = null
      const target = pendingCursorTargetRef.current
      pendingCursorTargetRef.current = null
      if (!target || !onCursorChangeRef.current) return
      const nextAnchor = resolveCursorAnchor(
        target.value,
        target.selectionStart ?? 0,
        cursorAnchorRef.current
      )
      cursorAnchorRef.current = nextAnchor
      onCursorChangeRef.current(
        nextAnchor.line,
        nextAnchor.offset - nextAnchor.lineStart + 1
      )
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
