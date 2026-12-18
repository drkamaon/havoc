import { exportToTyperScript } from "@havoc/shared"
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  AccordionTrigger,
} from "@ui-sdk/react/accordion"
import { Button } from "@ui-sdk/react/button"
import { Field, FieldLabel } from "@ui-sdk/react/field"
import { FileInput, FileInputTrigger } from "@ui-sdk/react/file-input"
import {
  Select,
  SelectContent,
} from "@ui-sdk/react/select"
import { ChevronDownIcon, DownloadIcon, SparklesIcon, UploadIcon } from "lucide-react"
import * as React from "react"
import { InlineFormError } from "../components/InlineFormError"
import { LabeledSelectTrigger } from "../components/LabeledSelectTrigger"
import { TypeRPrefixBadge } from "../components/TypeRPrefixBadge"
import { WorkbenchSelectItem } from "../components/WorkbenchSelectItem"
import { useAsyncFormFocus } from "../hooks/useAsyncFormFocus"
import { normalizeBcp47Lang } from "../lib/a11y"
import {
  useActiveBlockId,
  type ActiveBlockStore,
} from "../lib/activeBlockStore"
import type { HavocWebPlugin, PluginInspectorContext } from "./registry"

const TyperActiveBlockBadge = React.memo(function TyperActiveBlockBadge({
  activeBlockStore,
  fallbackBlockId,
}: {
  activeBlockStore?: ActiveBlockStore
  fallbackBlockId?: string | null
}) {
  const activeBlockId = useActiveBlockId(activeBlockStore, fallbackBlockId)
  if (!activeBlockId) {
    return <span>Select a block to apply</span>
  }
  return (
    <span className="font-mono text-[var(--ui-foreground)]">
      Target: {activeBlockId}
    </span>
  )
})

export const TyperStudioInspector = React.memo(function TyperStudioInspector({
  ctx,
}: {
  ctx: PluginInspectorContext
}) {
  const scriptLang =
    normalizeBcp47Lang(ctx.tlLang) ??
    normalizeBcp47Lang(ctx.parsedDoc?.frontmatter.tgt) ??
    normalizeBcp47Lang(ctx.srcLang) ??
    normalizeBcp47Lang(ctx.parsedDoc?.frontmatter.src)
  const profileItems = React.useMemo(
    () => ctx.profiles.map((p) => ({ value: p.id, label: p.name })),
    [ctx.profiles]
  )

  const activeProfile = ctx.activeProfile

  const groupedFolders = React.useMemo(() => {
    if (!activeProfile) return []
    const byFolder = new Map<string, typeof activeProfile.styles>()
    for (const f of activeProfile.folders) {
      byFolder.set(f.id, [])
    }
    const uncategorized: typeof activeProfile.styles = []
    for (const s of activeProfile.styles) {
      if (s.folder && byFolder.has(s.folder)) {
        byFolder.get(s.folder)!.push(s)
      } else {
        uncategorized.push(s)
      }
    }
    const groups = activeProfile.folders.map((f) => ({
      id: f.id,
      name: f.name,
      styles: byFolder.get(f.id) ?? [],
    }))
    if (uncategorized.length > 0) {
      groups.push({ id: "uncategorized", name: "Other Styles", styles: uncategorized })
    }
    return groups
  }, [activeProfile])

  const [importError, setImportError] = React.useState("")
  const importErrorId = React.useId()
  const [importing, setImporting] = React.useState(false)
  const [profileError, setProfileError] = React.useState("")
  const profileErrorId = React.useId()
  const importTriggerRef = React.useRef<HTMLButtonElement | null>(null)
  const importStatusRef = React.useRef<HTMLParagraphElement | null>(null)

  const { beginPendingFocus: beginImportPendingFocus } = useAsyncFormFocus({
    pending: importing,
    hasError: Boolean(importError),
    statusRef: importStatusRef,
    returnFocusRef: importTriggerRef,
    errorFocusRef: importTriggerRef,
  })

  const handleImportFile = async (file: File) => {
    setImportError("")
    beginImportPendingFocus()
    setImporting(true)
    try {
      let text: string
      try {
        text = await file.text()
      } catch {
        setImportError("Could not read the file. Select a readable TypeR JSON export.")
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        setImportError("This file is not valid JSON. Select a TypeR JSON export.")
        return
      }
      await ctx.onImportProfile(file.name.replace(/\.json$/i, ""), parsed)
      ctx.notify("Imported TypeR profile", file.name)
    } catch (err) {
      setImportError(err instanceof Error && err.message
        ? `Could not import the profile: ${err.message}`
        : "Could not import the profile. Check the TypeR export and try again.")
    } finally {
      setImporting(false)
    }
  }

  const handleExportTyper = () => {
    const markdown = ctx.getMarkdown?.() ?? ctx.markdown ?? ""
    const output = exportToTyperScript(markdown)
    const blob = new Blob([output], { type: "text/plain;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${(ctx.docPath || "script").replace(/\.md$/i, "").replace(/\//g, "_")}_typer.txt`
    a.click()
    URL.revokeObjectURL(url)
    ctx.notify("Exported TypeR script", "Ready to paste into Photoshop TypeR")
  }

  return (
    <div className="flex min-w-0 flex-col gap-4 p-3">
      <div className="flex min-w-0 flex-col gap-2">
        <Field className="min-w-0" invalid={Boolean(profileError)}>
          <FieldLabel>TypeR Profile</FieldLabel>
          <Select
            items={profileItems}
            value={activeProfile?.id ?? null}
            onValueChange={async (val, details) => {
              if (typeof val !== "string") return
              details.cancel()
              setProfileError("")
              try {
                await ctx.onSelectProfile(val)
              } catch (err) {
                setProfileError(err instanceof Error && err.message
                  ? err.message : "Could not activate the profile. Try again.")
              }
            }}
          >
            <LabeledSelectTrigger
              label="TypeR Profile"
              items={profileItems}
              value={activeProfile?.id ?? null}
              placeholder="Choose profile"
              className="w-full max-w-full min-w-0"
              aria-invalid={Boolean(profileError)}
              aria-describedby={profileError ? profileErrorId : undefined}
            />
            <SelectContent>
              {profileItems.map((item) => (
                <WorkbenchSelectItem key={item.value} value={item.value}>
                  {item.label}
                </WorkbenchSelectItem>
              ))}
            </SelectContent>
          </Select>
          <InlineFormError id={profileErrorId} message={profileError} />
        </Field>

        <div className="flex flex-wrap items-center gap-2">
          <FileInput
            accept={[".json"]}
            disabled={importing}
            onValueChange={(_, { added }) => {
              if (added[0]) void handleImportFile(added[0])
            }}
            onReject={() => setImportError("Choose a TypeR export with a .json extension.")}
          >
            <FileInputTrigger
              ref={importTriggerRef}
              className="h-auto min-h-8 max-w-full whitespace-normal"
              aria-invalid={Boolean(importError)}
              aria-describedby={importError ? importErrorId : undefined}
            >
              <UploadIcon className="mr-1.5 size-3.5 shrink-0" aria-hidden="true" />
              Import TypeR JSON
            </FileInputTrigger>
          </FileInput>

          <Button
            className="h-auto min-h-8 max-w-full whitespace-normal"
            onClick={handleExportTyper}
          >
            <DownloadIcon className="mr-1.5 size-3.5 shrink-0" aria-hidden="true" />
            Export TypeR .txt
          </Button>
        </div>
        <p
          ref={importStatusRef}
          tabIndex={-1}
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className={
            importing
              ? "text-xs text-[var(--ui-muted-foreground)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--ui-ring)]"
              : "sr-only outline-none"
          }
        >
          {importing ? "Importing TypeR profile…" : ""}
        </p>
        <InlineFormError id={importErrorId} message={importError} />
      </div>

      {activeProfile ? (
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ui-muted-foreground)]">
            <span>
              {activeProfile.styles.length} styles · v{activeProfile.version}
            </span>
            <TyperActiveBlockBadge
              activeBlockStore={ctx.activeBlockStore}
              fallbackBlockId={ctx.activeBlockId}
            />
          </div>

          <Accordion
            multiple
            role="region"
            aria-label="TypeR Style Folders"
            defaultValue={groupedFolders.slice(0, 2).map((g) => g.id)}
            className="flex flex-col gap-1"
          >
            {groupedFolders.map((group) => (
              <AccordionItem
                key={group.id}
                value={group.id}
                className="rounded-md border border-[var(--ui-border)] bg-[var(--ui-background)]"
              >
                <AccordionHeader>
                  <AccordionTrigger className="flex w-full min-w-0 items-center justify-between gap-2 px-2.5 py-2 text-left text-xs font-semibold">
                    <span className="min-w-0 break-words">
                      {group.name} ({group.styles.length})
                    </span>
                    <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" />
                  </AccordionTrigger>
                </AccordionHeader>
                <AccordionPanel className="flex flex-col gap-1.5 border-t border-[var(--ui-border)] p-2">
                  {group.styles.map((style) => {
                    const primaryPrefix = style.prefixes[0] ?? ""
                    return (
                      <div
                        key={style.id}
                        className="flex items-center justify-between gap-2 rounded border border-[var(--ui-border)] bg-[var(--ui-muted)] px-2 py-1.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            {primaryPrefix ? (
                              <TypeRPrefixBadge
                                prefix={primaryPrefix}
                                prefixColor={style.prefixColor}
                                lang={scriptLang}
                                className="text-[0.6875rem]"
                              />
                            ) : null}
                            <span lang={scriptLang} className="truncate text-xs font-medium">
                              {style.name}
                            </span>
                          </div>
                          <div className="mt-0.5 truncate text-[0.6875rem] text-[var(--ui-muted-foreground)]">
                            {style.fontName} · {style.fontSize}px · {style.alignment}
                          </div>
                        </div>
                        {primaryPrefix ? (
                          <Button
                            className="shrink-0"
                            aria-label={`Apply ${primaryPrefix} from ${style.name}`}
                            onClick={() =>
                              ctx.onApplyPrefixToActiveBlock(primaryPrefix)
                            }
                          >
                            <SparklesIcon className="size-3.5" aria-hidden="true" />
                          </Button>
                        ) : null}
                      </div>
                    )
                  })}
                </AccordionPanel>
              </AccordionItem>
            ))}
          </Accordion>
        </div>
      ) : (
        <p className="text-xs text-[var(--ui-muted-foreground)]">
          No TypeR profile loaded yet. Import a TypeR_Export_*.json file to preview styles and prefixes.
        </p>
      )}
    </div>
  )
})

export const typerPlugin: HavocWebPlugin = {
  manifest: {
    id: "typer-studio",
    name: "TypeR Studio",
    version: "3.0.1",
    description:
      "Integrates TypeR style libraries, prefix autocomplete/badges, live typography preview, and TypeR .txt export.",
    builtIn: true,
  },
  defaultEnabled: true,
  inspectorTitle: "TypeR",
  renderInspector: (ctx) => <TyperStudioInspector ctx={ctx} />,
  exporters: [
    {
      id: "typer-txt",
      label: "TypeR Script (.txt)",
      extension: "txt",
      mimeType: "text/plain",
      exportDocument: (markdown) => exportToTyperScript(markdown),
    },
  ],
}
