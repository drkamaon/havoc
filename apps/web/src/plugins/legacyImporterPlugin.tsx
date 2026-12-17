import { importLegacyScript, parseComicScript } from "@havoc/shared"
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
import { normalizeBcp47Lang } from "../lib/a11y"
import type { HavocWebPlugin, PluginInspectorContext } from "./registry"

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
  const chapterErrorId = React.useId()
  const srcLangErrorId = React.useId()
  const tgtLangErrorId = React.useId()
  const sourceErrorId = React.useId()
  const importErrorId = React.useId()
  const chapterId = chapter.trim().replace(/\.md$/i, "")

  const preview = React.useMemo(() => {
    if (!chapterId || !srcText.trim()) return ""
    return importLegacyScript({
      chapter: chapterId,
      srcLang,
      tgtLang,
      srcText,
      tlText: tlText.trim() ? tlText : undefined,
      imageExt: "jpg",
    })
  }, [chapterId, srcLang, tgtLang, srcText, tlText])

  const previewLanguages = React.useMemo(() => {
    const languages = new Map<number, string>()
    if (!preview) return languages
    const doc = parseComicScript(preview)
    const source = normalizeBcp47Lang(doc.frontmatter.src)
    const target = normalizeBcp47Lang(doc.frontmatter.tgt)
    for (const page of doc.pages) {
      for (const block of page.blocks) {
        const sourceLines = block.src.split("\n").length
        if (source) {
          for (let i = 0; i < sourceLines; i++) languages.set(block.line + i, source)
        }
        if (target && block.tl) {
          const start = block.line + sourceLines + 1
          for (let i = 0; i < block.tl.split("\n").length; i++) {
            languages.set(start + i, target)
          }
        }
      }
    }
    return languages
  }, [preview])

  const handleSaveChapter = async () => {
    if (saving) return
    const nextChapterError = chapterId ? "" : "Enter a chapter ID such as ch02."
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
    if (!preview || nextChapterError || nextSrcLangError || nextTgtLangError || nextSourceError) {
      return
    }
    setSaving(true)
    try {
      await ctx.onCreateDocumentFromImport(`chapters/${chapterId}.md`, preview)
      setOpen(false)
    } catch (err) {
      setImportError(err instanceof Error ? err.message : "Could not create the chapter. Try again.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 p-3">
      <p className="text-xs text-[var(--ui-muted-foreground)]">
        Convert legacy <code>==01</code> paired scripts or{" "}
        <code>{"{ja}/{vi}"}</code> oneshots into Obsidian Comic Script Markdown.
      </p>

      <Dialog open={open} onOpenChange={(next) => {
        if (saving) return
        setOpen(next)
        if (!next) {
          setChapterError("")
          setSrcLangError("")
          setTgtLangError("")
          setSourceError("")
          setImportError("")
        }
      }}>
        <DialogTrigger>
          <FileUpIcon className="mr-1.5 size-3.5" aria-hidden="true" />
          Open Legacy Importer
        </DialogTrigger>
        <DialogBackdrop />
        <DialogContent className="max-w-2xl">
          <DialogTitle>Import Legacy Script</DialogTitle>
          <DialogDescription>
            Paste source and optional translation text to generate a chapter file.
          </DialogDescription>

          <div className="mt-3 grid grid-cols-3 gap-2">
            <Field invalid={Boolean(chapterError)}>
              <FieldLabel>Import Chapter ID</FieldLabel>
              <Input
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

          <div className="mt-3 grid grid-cols-2 gap-3">
            <Field invalid={Boolean(sourceError)}>
              <FieldLabel>Legacy Source Text</FieldLabel>
              <Textarea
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

          {preview ? (
            <pre
              tabIndex={0}
              role="region"
              aria-label="Imported chapter preview"
              className="mt-3 max-h-40 overflow-auto rounded border border-[var(--ui-border)] bg-[var(--ui-muted)] p-2 font-mono text-xs"
            >
              {preview.split("\n").map((line, index) => (
                <React.Fragment key={index}>
                  {index > 0 ? "\n" : ""}
                  {previewLanguages.has(index) ? (
                    <span lang={previewLanguages.get(index)}>{line}</span>
                  ) : line}
                </React.Fragment>
              ))}
            </pre>
          ) : null}

          <InlineFormError id={importErrorId} message={importError} />
          <div className="mt-4 flex justify-end gap-2">
            <DialogClose disabled={saving}>Cancel</DialogClose>
            <Button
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
}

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
