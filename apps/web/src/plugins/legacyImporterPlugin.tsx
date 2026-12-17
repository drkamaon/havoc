import { importLegacyScript } from "@havoc/shared"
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
import type { HavocWebPlugin, PluginInspectorContext } from "./registry"

function LegacyImporterPanel({ ctx }: { ctx: PluginInspectorContext }) {
  const [open, setOpen] = React.useState(false)
  const [chapter, setChapter] = React.useState("ch02")
  const [srcLang, setSrcLang] = React.useState("ja")
  const [tgtLang, setTgtLang] = React.useState("vi")
  const [srcText, setSrcText] = React.useState("")
  const [tlText, setTlText] = React.useState("")

  const preview = React.useMemo(() => {
    if (!srcText.trim()) return ""
    return importLegacyScript({
      chapter,
      srcLang,
      tgtLang,
      srcText,
      tlText: tlText.trim() ? tlText : undefined,
      imageExt: "jpg",
    })
  }, [chapter, srcLang, tgtLang, srcText, tlText])

  const handleSaveChapter = async () => {
    if (!preview) return
    const targetPath = `chapters/${chapter.replace(/\.md$/i, "")}.md`
    await ctx.onCreateDocumentFromImport(targetPath, preview)
    setOpen(false)
  }

  return (
    <div className="flex flex-col gap-3 p-3">
      <p className="text-xs text-[var(--ui-muted-foreground)]">
        Convert legacy <code>==01</code> paired scripts or{" "}
        <code>{"{ja}/{vi}"}</code> oneshots into Obsidian Comic Script Markdown.
      </p>

      <Dialog open={open} onOpenChange={setOpen}>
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
            <Field>
              <FieldLabel>Import Chapter ID</FieldLabel>
              <Input value={chapter} onValueChange={setChapter} />
            </Field>
            <Field>
              <FieldLabel>Import Source Lang</FieldLabel>
              <Input value={srcLang} onValueChange={setSrcLang} />
            </Field>
            <Field>
              <FieldLabel>Import Target Lang</FieldLabel>
              <Input value={tgtLang} onValueChange={setTgtLang} />
            </Field>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel>Legacy Source Text</FieldLabel>
              <Textarea
                rows={6}
                value={srcText}
                onValueChange={setSrcText}
                placeholder={"==01\nセリフ\n\nOR {ja} ... {vi} ..."}
              />
            </Field>
            <Field>
              <FieldLabel>Legacy Translation Text (optional)</FieldLabel>
              <Textarea
                rows={6}
                value={tlText}
                onValueChange={setTlText}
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
              {preview}
            </pre>
          ) : null}

          <div className="mt-4 flex justify-end gap-2">
            <DialogClose>Cancel</DialogClose>
            <Button
              data-variant="solid"
              disabled={!preview}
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
