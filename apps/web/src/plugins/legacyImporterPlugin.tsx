import {
  importLegacyScript,
  importLegacyScriptWithMetadata,
} from "@havoc/shared/script-format"
import { Button } from "@ui-sdk/react/button"
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@ui-sdk/react/dialog"
import { Field, FieldLabel } from "@ui-sdk/react/field"
import { Input } from "@ui-sdk/react/input"
import { Textarea } from "@ui-sdk/react/textarea"
import { FileUpIcon } from "lucide-react"
import * as React from "react"
import { InlineFormError } from "../components/InlineFormError"
import { useAsyncFormFocus } from "../hooks/useAsyncFormFocus"
import { normalizeBcp47Lang } from "../lib/a11y"
import { useScaledRowHeight } from "../lib/scaledRowHeight"
import type { HavocWebPlugin, PluginInspectorContext } from "./registry"

const PREVIEW_ROW_HEIGHT_REM = 1.125
const PREVIEW_FALLBACK_ROW_HEIGHT = 18
const PREVIEW_DEFAULT_VIEWPORT_HEIGHT = 160
const PREVIEW_OVERSCAN = 6

export const LegacyImporterPanel = React.memo(
  function LegacyImporterPanel({ ctx }: { ctx: PluginInspectorContext }) {
    const [open, setOpen] = React.useState(false)
    const [chapter, setChapter] = React.useState("ch02")
    const [srcLang, setSrcLang] = React.useState("ja")
    const [tgtLang, setTgtLang] = React.useState("vi")
    const [srcText, setSrcText] = React.useState("")
    const [tlText, setTlText] = React.useState("")
    const [chapterError, setChapterError] = React.useState("")
    const [srcLangError, setSrcLangError] = React.useState("")
    const [tgtLangError, setTgtLangError] = React.useState("")
    const [sourceError, setSourceError] = React.useState("")
    const [importError, setImportError] = React.useState("")
    const [saving, setSaving] = React.useState(false)
    const [scrollTop, setScrollTop] = React.useState(0)
    const [viewportHeight, setViewportHeight] = React.useState(
      PREVIEW_DEFAULT_VIEWPORT_HEIGHT
    )
    const previewRef = React.useRef<HTMLPreElement | null>(null)
    const chapterInputRef = React.useRef<HTMLInputElement | null>(null)
    const srcLangInputRef = React.useRef<HTMLInputElement | null>(null)
    const tgtLangInputRef = React.useRef<HTMLInputElement | null>(null)
    const srcTextRef = React.useRef<HTMLTextAreaElement | null>(null)
    const submitButtonRef = React.useRef<HTMLButtonElement | null>(null)
    const statusRef = React.useRef<HTMLParagraphElement | null>(null)
    const chapterErrorId = React.useId()
    const srcLangErrorId = React.useId()
    const tgtLangErrorId = React.useId()
    const sourceErrorId = React.useId()
    const importErrorId = React.useId()
    const chapterId = chapter.trim().replace(/\.md$/i, "")

    const hasError = Boolean(
      chapterError || srcLangError || tgtLangError || sourceError || importError
    )
    const { beginPendingFocus } = useAsyncFormFocus({
      pending: saving,
      hasError,
      isOpen: open,
      statusRef,
      returnFocusRef: submitButtonRef,
      errorFocusRef: chapterInputRef,
      firstInvalidSelector: '[aria-invalid="true"]',
    })

    const deferredChapterId = React.useDeferredValue(chapterId)
    const deferredSrcLang = React.useDeferredValue(srcLang)
    const deferredTgtLang = React.useDeferredValue(tgtLang)
    const deferredSrcText = React.useDeferredValue(srcText)
    const deferredTlText = React.useDeferredValue(tlText)

    const previewResult = React.useMemo(() => {
      if (!deferredChapterId || !deferredSrcText.trim()) return null
      return importLegacyScriptWithMetadata({
        chapter: deferredChapterId,
        srcLang: deferredSrcLang,
        tgtLang: deferredTgtLang,
        srcText: deferredSrcText,
        tlText: deferredTlText.trim() ? deferredTlText : undefined,
        imageExt: "jpg",
      })
    }, [
      deferredChapterId,
      deferredSrcLang,
      deferredTgtLang,
      deferredSrcText,
      deferredTlText,
    ])

    const hasPreview = Boolean(previewResult)
    React.useEffect(() => {
      const el = previewRef.current
      if (!el) return
      const updateHeight = () => {
        const measured = el.clientHeight
        if (measured > 0) setViewportHeight(measured)
      }
      updateHeight()
      if (typeof ResizeObserver === "undefined") return
      const observer = new ResizeObserver(updateHeight)
      observer.observe(el)
      return () => observer.disconnect()
    }, [hasPreview])

    const previewRowHeight = useScaledRowHeight(
      PREVIEW_ROW_HEIGHT_REM,
      PREVIEW_FALLBACK_ROW_HEIGHT
    )
    const previewLines = previewResult?.lines ?? []
    const previewRoles = previewResult?.lineRoles ?? []
    const totalHeight = previewLines.length * previewRowHeight
    const maxScrollTop = Math.max(0, totalHeight - viewportHeight)
    const effectiveScrollTop = Math.min(scrollTop, maxScrollTop)
    const startIndex = Math.max(
      0,
      Math.floor(effectiveScrollTop / previewRowHeight) - PREVIEW_OVERSCAN
    )
    const visibleCount =
      Math.ceil(viewportHeight / previewRowHeight) + PREVIEW_OVERSCAN * 2
    const endIndex = Math.min(previewLines.length, startIndex + visibleCount)
    const offsetY = startIndex * previewRowHeight
    const previewSrcLang = normalizeBcp47Lang(deferredSrcLang)
    const previewTgtLang = normalizeBcp47Lang(deferredTgtLang)

    const handleSaveChapter = async () => {
      if (saving) return
      const nextChapterError = chapterId
        ? ""
        : "Enter a chapter ID such as ch02."
      const nextSrcLangError = !srcLang.trim()
        ? "Enter a source language tag (e.g. ja)."
        : !normalizeBcp47Lang(srcLang)
          ? "Enter a valid BCP-47 language tag (e.g. ja)."
          : ""
      const nextTgtLangError = !tgtLang.trim()
        ? "Enter a target language tag (e.g. vi)."
        : !normalizeBcp47Lang(tgtLang)
          ? "Enter a valid BCP-47 language tag (e.g. vi)."
          : ""
      const nextSourceError = srcText.trim()
        ? ""
        : "Paste the legacy source text before importing."
      setChapterError(nextChapterError)
      setSrcLangError(nextSrcLangError)
      setTgtLangError(nextTgtLangError)
      setSourceError(nextSourceError)
      setImportError("")
      if (
        nextChapterError ||
        nextSrcLangError ||
        nextTgtLangError ||
        nextSourceError
      ) {
        const firstInvalidTarget = nextChapterError
          ? chapterInputRef.current
          : nextSrcLangError
            ? srcLangInputRef.current
            : nextTgtLangError
              ? tgtLangInputRef.current
              : srcTextRef.current
        firstInvalidTarget?.focus({ preventScroll: true })
        return
      }
      const liveMarkdown = importLegacyScript({
        chapter: chapterId,
        srcLang,
        tgtLang,
        srcText,
        tlText: tlText.trim() ? tlText : undefined,
        imageExt: "jpg",
      })
      if (!liveMarkdown) return
      beginPendingFocus()
      setSaving(true)
      try {
        await ctx.onCreateDocumentFromImport(
          `chapters/${chapterId}.md`,
          liveMarkdown
        )
        setOpen(false)
      } catch (err) {
        setImportError(
          err instanceof Error
            ? err.message
            : "Could not create the chapter. Try again."
        )
      } finally {
        setSaving(false)
      }
    }

    return (
      <div className="flex flex-col gap-3 p-3">
        <p className="text-xs text-[var(--ui-muted-foreground)]">
          Convert legacy <code>==01</code> paired scripts or{" "}
          <code>{"{ja}/{vi}"}</code> oneshots into Obsidian Comic Script
          Markdown.
        </p>

        <Dialog
          open={open}
          onOpenChange={(next) => {
            if (saving) return
            setOpen(next)
            if (!next) {
              setScrollTop(0)
              setChapterError("")
              setSrcLangError("")
              setTgtLangError("")
              setSourceError("")
              setImportError("")
            }
          }}
        >
          <DialogTrigger className="h-auto min-h-8 max-w-full whitespace-normal">
            <FileUpIcon className="mr-1.5 size-3.5 shrink-0" aria-hidden="true" />
            Open Legacy Importer
          </DialogTrigger>
          <DialogBackdrop />
          <DialogContent className="w-[min(42rem,calc(100vw-1rem))] max-w-[calc(100vw-1rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto">
            <DialogTitle>Import Legacy Script</DialogTitle>
            <DialogDescription>
              Paste source and optional translation text to generate a chapter
              file.
            </DialogDescription>

            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
              <Field invalid={Boolean(chapterError)}>
                <FieldLabel>Import Chapter ID</FieldLabel>
                <Input
                  ref={chapterInputRef}
                  value={chapter}
                  required
                  readOnly={saving}
                  onValueChange={(value) => {
                    setChapter(value)
                    setChapterError("")
                    setImportError("")
                  }}
                  aria-invalid={Boolean(chapterError)}
                  aria-describedby={chapterError ? chapterErrorId : undefined}
                />
                <InlineFormError id={chapterErrorId} message={chapterError} />
              </Field>
              <Field invalid={Boolean(srcLangError)}>
                <FieldLabel>Import Source Lang</FieldLabel>
                <Input
                  ref={srcLangInputRef}
                  value={srcLang}
                  required
                  readOnly={saving}
                  onValueChange={(value) => {
                    setSrcLang(value)
                    setSrcLangError("")
                    setImportError("")
                  }}
                  aria-invalid={Boolean(srcLangError)}
                  aria-describedby={srcLangError ? srcLangErrorId : undefined}
                />
                <InlineFormError id={srcLangErrorId} message={srcLangError} />
              </Field>
              <Field invalid={Boolean(tgtLangError)}>
                <FieldLabel>Import Target Lang</FieldLabel>
                <Input
                  ref={tgtLangInputRef}
                  value={tgtLang}
                  required
                  readOnly={saving}
                  onValueChange={(value) => {
                    setTgtLang(value)
                    setTgtLangError("")
                    setImportError("")
                  }}
                  aria-invalid={Boolean(tgtLangError)}
                  aria-describedby={tgtLangError ? tgtLangErrorId : undefined}
                />
                <InlineFormError id={tgtLangErrorId} message={tgtLangError} />
              </Field>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field invalid={Boolean(sourceError)}>
                <FieldLabel>Legacy Source Text</FieldLabel>
                <Textarea
                  ref={srcTextRef}
                  rows={6}
                  value={srcText}
                  required
                  readOnly={saving}
                  lang={normalizeBcp47Lang(srcLang)}
                  onValueChange={(value) => {
                    setSrcText(value)
                    setSourceError("")
                    setImportError("")
                  }}
                  aria-invalid={Boolean(sourceError)}
                  aria-describedby={sourceError ? sourceErrorId : undefined}
                  placeholder={"==01\nセリフ\n\nOR {ja} ... {vi} ..."}
                />
                <InlineFormError id={sourceErrorId} message={sourceError} />
              </Field>
              <Field>
                <FieldLabel>Legacy Translation Text (optional)</FieldLabel>
                <Textarea
                  rows={6}
                  value={tlText}
                  readOnly={saving}
                  lang={normalizeBcp47Lang(tgtLang)}
                  onValueChange={(value) => {
                    setTlText(value)
                    setImportError("")
                  }}
                  placeholder={"==01\n[n]Translated line"}
                />
              </Field>
            </div>

            {previewResult ? (
              <pre
                ref={previewRef}
                tabIndex={0}
                role="region"
                aria-label="Imported chapter preview"
                onScroll={(event) => {
                  setScrollTop(event.currentTarget.scrollTop)
                }}
                className="mt-3 max-h-40 overflow-auto rounded border border-[var(--ui-border)] bg-[var(--ui-muted)] p-2 font-mono text-xs leading-[1.125rem]"
              >
                <div
                  className="relative"
                  style={{ height: `${totalHeight}px` }}
                >
                  <div
                    style={{
                      transform: `translateY(${offsetY}px)`,
                      willChange: "transform",
                    }}
                  >
                    {previewLines.slice(startIndex, endIndex).map((line, idx) => {
                      const lineIndex = startIndex + idx
                      const role = previewRoles[lineIndex]
                      const lang =
                        role === "src"
                          ? previewSrcLang
                          : role === "tl"
                            ? previewTgtLang
                            : undefined
                      return (
                        <div
                          key={lineIndex}
                          data-preview-line={lineIndex}
                          className="h-[1.125rem] whitespace-pre leading-[1.125rem]"
                        >
                          {lang ? <span lang={lang}>{line}</span> : line}
                        </div>
                      )
                    })}
                  </div>
                </div>
              </pre>
            ) : null}

            <InlineFormError id={importErrorId} message={importError} />
            <p
              ref={statusRef}
              tabIndex={-1}
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className={
                saving
                  ? "mt-2 text-xs text-[var(--ui-muted-foreground)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--ui-ring)]"
                  : "sr-only outline-none"
              }
            >
              {saving ? "Creating chapter file…" : ""}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <DialogClose disabled={saving}>Cancel</DialogClose>
              <Button
                ref={submitButtonRef}
                data-variant="solid"
                disabled={saving}
                aria-describedby={importError ? importErrorId : undefined}
                onClick={() => void handleSaveChapter()}
              >
                Create Chapter File
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    )
  },
  (prev, next) =>
    prev.ctx.onCreateDocumentFromImport === next.ctx.onCreateDocumentFromImport
)

export const legacyImporterPlugin: HavocWebPlugin = {
  manifest: {
    id: "legacy-importer",
    name: "Legacy Script Importer",
    version: "1.0.0",
    description:
      "Converts ==01 multi-chapter and {ja}/{vi} oneshot scripts into Obsidian Comic Script format.",
    builtIn: true,
  },
  defaultEnabled: true,
  inspectorTitle: "Import",
  renderInspector: (ctx) => <LegacyImporterPanel ctx={ctx} />,
}
