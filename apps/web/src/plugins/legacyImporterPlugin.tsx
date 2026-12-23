import { importLegacyScriptWithMetadata } from "@havoc/shared/script-format"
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
import { PagedTextPreview } from "../components/PagedTextPreview"
import { useAsyncFormFocus } from "../hooks/useAsyncFormFocus"
import { normalizeBcp47Lang } from "../lib/a11y"
import { suggestChapterPath } from "../lib/chapterPath"
import type { HavocWebPlugin, PluginInspectorContext } from "./registry"

const PAIRS_PER_PREVIEW_PAGE = 40

export const LegacyImporterPanel = React.memo(
  function LegacyImporterPanel({ ctx }: { ctx: PluginInspectorContext }) {
    const [open, setOpen] = React.useState(false)
    const [chapterOverride, setChapter] = React.useState<string | null>(null)
    const [srcLang, setSrcLang] = React.useState("ja")
    const [tgtLang, setTgtLang] = React.useState("vi")
    const [srcText, setSrcText] = React.useState("")
    const [tlText, setTlText] = React.useState("")
    const [pairPage, setPairPage] = React.useState(0)
    const [chapterError, setChapterError] = React.useState("")
    const [srcLangError, setSrcLangError] = React.useState("")
    const [tgtLangError, setTgtLangError] = React.useState("")
    const [sourceError, setSourceError] = React.useState("")
    const [importError, setImportError] = React.useState("")
    const [saving, setSaving] = React.useState(false)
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
    const suggestedPath = ctx.suggestedChapterPath ?? suggestChapterPath([])
    const chapter = chapterOverride ?? suggestedPath.slice("chapters/".length, -".md".length)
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
    const previewPending =
      deferredChapterId !== chapterId ||
      deferredSrcLang !== srcLang ||
      deferredTgtLang !== tgtLang ||
      deferredSrcText !== srcText ||
      deferredTlText !== tlText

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

    const previewLines = previewResult?.lines ?? []
    const pairs = React.useMemo(
      () => previewResult?.pages.flatMap((page, index) =>
        page.blocks.map((block) => ({ block, key: index + "/" + block.id }))
      ) ?? [],
      [previewResult]
    )
    const pairPageCount = Math.ceil(pairs.length / PAIRS_PER_PREVIEW_PAGE)
    const unusedTags = previewResult?.unusedLanguageTags
      .map((tag) => "{" + tag + "}")
      .join(", ")
    const previewError = previewResult && pairs.length === 0
      ? unusedTags
        ? "No lines match the selected languages. Check the language tags for " + unusedTags + "."
        : "No source or translation lines were found in the pasted script."
      : ""
    const previewErrorId = React.useId()
    const visiblePairPage = Math.min(pairPage, Math.max(0, pairPageCount - 1))
    const firstVisiblePair = visiblePairPage * PAIRS_PER_PREVIEW_PAGE
    const unevenPageCount = pairs.some(({ block }) => block.tl)
      ? previewResult?.pages.filter((page) =>
          page.blocks.some((block) => !block.src || !block.tl)
        ).length ?? 0
      : 0
    const previewRoles = previewResult?.lineRoles ?? []
    const previewSrcLang = normalizeBcp47Lang(deferredSrcLang)
    const previewTgtLang = normalizeBcp47Lang(deferredTgtLang)
    const getPreviewLineLang = React.useCallback(
      (lineIndex: number) => {
        const role = previewRoles[lineIndex]
        return role === "src"
          ? previewSrcLang
          : role === "tl"
            ? previewTgtLang
            : undefined
      },
      [previewRoles, previewSrcLang, previewTgtLang]
    )

    const handleSaveChapter = async () => {
      if (saving || previewPending || previewError) return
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
      if (!previewResult) return
      setChapter(chapter)
      beginPendingFocus()
      setSaving(true)
      try {
        await ctx.onCreateDocumentFromImport(
          `chapters/${chapterId}.md`,
          previewResult.markdown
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
            if (next) {
              setChapter(null)
              setPairPage(0)
              ctx.refreshChapterSuggestions?.()
            } else {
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
                    setPairPage(0)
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
                    setPairPage(0)
                    setImportError("")
                  }}
                  placeholder={"==01\n[n]Translated line"}
                />
              </Field>
            </div>

            {previewError ? <InlineFormError id={previewErrorId} message={previewError} /> : null}
            {unusedTags && !previewError ? (
              <p aria-live="polite" className="mt-2 text-xs text-[var(--havoc-amber)]">
                Unmatched sections {unusedTags} will be omitted. Check the language tags to include them.
              </p>
            ) : null}
            {pairs.length > 0 ? (
              <div className="mt-3 text-xs">
                <p aria-live="polite" className="mb-2 text-[var(--havoc-amber)]">
                  {unevenPageCount > 0
                    ? "Source and translation line counts differ on " + unevenPageCount +
                      (unevenPageCount === 1 ? " page." : " pages.") +
                      " Translations can shift. Review the pairing below."
                    : ""}
                </p>
                <div
                  role="region"
                  aria-label="Review positional pairing"
                  tabIndex={0}
                  className="max-h-48 overflow-auto rounded border border-[var(--ui-border)] focus-visible:outline focus-visible:outline-[var(--ui-ring)]"
                >
                  <table className="w-full table-fixed border-collapse text-left">
                    <caption className="pb-2 text-left font-semibold">
                      Source and translation pairing preview
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col" className="w-24 p-1">Block</th>
                        <th scope="col" className="p-1">Source</th>
                        <th scope="col" className="p-1">Translation</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pairs.slice(firstVisiblePair, firstVisiblePair + PAIRS_PER_PREVIEW_PAGE)
                        .map(({ block, key }) => (
                          <tr key={key} className="border-t border-[var(--ui-border)] align-top">
                            <th scope="row" className="break-words p-1 font-normal">{block.id}</th>
                            <td className="break-words p-1">
                              {block.src ? <span lang={previewSrcLang}>{block.src}</span> : "Missing source"}
                            </td>
                            <td className="break-words p-1">
                              {block.tl ? <span lang={previewTgtLang}>{block.tl}</span> : "Missing translation"}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
                {pairPageCount > 1 ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Button
                      disabled={visiblePairPage === 0}
                      onClick={() => setPairPage(visiblePairPage - 1)}
                    >
                      Previous pairs
                    </Button>
                    <span aria-live="polite">
                      Pairing preview {visiblePairPage + 1} of {pairPageCount}
                    </span>
                    <Button
                      disabled={visiblePairPage + 1 === pairPageCount}
                      onClick={() => setPairPage(visiblePairPage + 1)}
                    >
                      Next pairs
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}

            {previewResult ? (
              <PagedTextPreview
                lines={previewLines}
                ariaLabel="Imported chapter preview"
                getLineLang={getPreviewLineLang}
                lineDataAttr="data-preview-line"
                resetKey={open ? "open" : "closed"}
                className="mt-3 shrink-0"
                preClassName="min-h-24 max-h-40 rounded border border-[var(--ui-border)] bg-[var(--ui-muted)] p-2 font-mono text-xs leading-[1.125rem]"
              />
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
                disabled={saving || previewPending || Boolean(previewError)}
                aria-describedby={previewError ? previewErrorId : importError ? importErrorId : undefined}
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
    prev.ctx.onCreateDocumentFromImport === next.ctx.onCreateDocumentFromImport &&
    prev.ctx.suggestedChapterPath === next.ctx.suggestedChapterPath &&
    prev.ctx.refreshChapterSuggestions === next.ctx.refreshChapterSuggestions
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
