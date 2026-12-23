import { extractDatasetPairs, validateComicScript } from "@havoc/shared"
import { Button } from "@ui-sdk/react/button"
import { AlertTriangleIcon, CheckCircle2Icon, DownloadIcon } from "lucide-react"
import * as React from "react"
import type { HavocWebPlugin, PluginInspectorContext } from "./registry"

export const ValidatorInspector = React.memo(function ValidatorInspector({
  ctx,
}: {
  ctx: PluginInspectorContext
}) {
  const fallbackIssues = React.useMemo(() => {
    if (ctx.issues !== undefined) return null
    const doc = ctx.parsedDoc ?? ctx.getParsedDoc?.()
    return doc ? validateComicScript(doc, ctx.docPath ?? undefined) : []
  }, [ctx.issues, ctx.parsedDoc, ctx.getParsedDoc, ctx.docPath])
  const issues = ctx.issues ?? fallbackIssues ?? []
  const status = String(
    ctx.scriptStatus ?? ctx.parsedDoc?.frontmatter.status ?? "draft"
  )
  const eligible = status === "done"

  const downloadJsonl = () => {
    const doc = ctx.getParsedDoc?.() ?? ctx.parsedDoc
    if (!doc || !eligible || issues.length > 0) return
    const dataset = extractDatasetPairs(doc, ctx.docPath ?? undefined)
    if (!dataset.eligible || dataset.issues.length > 0) return
    const lines = dataset.pairs.map((p) => JSON.stringify(p)).join("\n")
    const blob = new Blob([`${lines}\n`], {
      type: "application/x-ndjson;charset=utf-8",
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${(ctx.docPath || "dataset").replace(/\.md$/i, "").replace(/\//g, "_")}.jsonl`
    a.click()
    URL.revokeObjectURL(url)
    ctx.notify("Exported JSONL dataset", `${dataset.pairs.length} pairs`)
  }

  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="rounded-md border border-[var(--ui-border)] bg-[var(--ui-muted)] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 text-xs font-semibold uppercase tracking-wide text-[var(--ui-muted-foreground)]">
            Dataset Export Gate
          </span>
          <span
            className={`inline-flex shrink-0 items-center gap-1 rounded border border-[var(--havoc-hairline)] bg-[var(--ui-secondary)] px-2 py-0.5 text-xs font-medium ${
              eligible
                ? "text-[var(--havoc-teal)]"
                : "text-[var(--havoc-amber)]"
            }`}
          >
            {eligible ? (
              <>
                <CheckCircle2Icon className="size-3.5" aria-hidden="true" />
                status: done
              </>
            ) : (
              <>
                <AlertTriangleIcon className="size-3.5" aria-hidden="true" />
                status: {status}
              </>
            )}
          </span>
        </div>
        <p className="mt-2 break-words text-xs text-[var(--ui-muted-foreground)]">
          {issues.length > 0
            ? "Resolve Proof Validator flags before exporting."
            : eligible
              ? "Ready to export sanitized JSONL pairs."
              : "Set frontmatter status to 'done' to unlock dataset export."}
        </p>
        <Button
          className="mt-2.5 h-auto min-h-8 w-full max-w-full whitespace-normal"
          disabled={!eligible || issues.length > 0}
          onClick={downloadJsonl}
        >
          <DownloadIcon className="mr-1.5 size-3.5" aria-hidden="true" />
          Export Dataset (.jsonl)
        </Button>
      </div>
    </div>
  )
})

export const validatorPlugin: HavocWebPlugin = {
  manifest: {
    id: "script-validator",
    name: "Script Validator & Dataset",
    version: "1.0.0",
    description:
      "Validates Obsidian Comic Script syntax, duplicate block IDs, and exports sanitized JSONL pairs.",
    builtIn: true,
  },
  defaultEnabled: true,
  inspectorTitle: "Validator",
  renderInspector: (ctx) => <ValidatorInspector ctx={ctx} />,
}
