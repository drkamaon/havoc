import { extractDatasetPairs, validateComicScript } from "@havoc/shared"
import { Button } from "@ui-sdk/react/button"
import { AlertTriangleIcon, CheckCircle2Icon, DownloadIcon } from "lucide-react"
import * as React from "react"
import type { HavocWebPlugin, PluginInspectorContext } from "./registry"

function ValidatorInspector({ ctx }: { ctx: PluginInspectorContext }) {
  const issues = React.useMemo(
    () => validateComicScript(ctx.markdown, ctx.docPath ?? undefined),
    [ctx.markdown, ctx.docPath]
  )
  const dataset = React.useMemo(
    () => extractDatasetPairs(ctx.markdown, ctx.docPath ?? undefined),
    [ctx.markdown, ctx.docPath]
  )

  const downloadJsonl = () => {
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
    <div className="flex flex-col gap-4 p-3">
      <div className="rounded-md border border-[var(--ui-border)] bg-[var(--ui-muted)] p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-[var(--ui-muted-foreground)]">
            Dataset Export Gate
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium ${
              dataset.eligible
                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                : "bg-amber-500/15 text-amber-800 dark:text-amber-300"
            }`}
          >
            {dataset.eligible ? (
              <>
                <CheckCircle2Icon className="size-3.5" aria-hidden="true" />
                status: done
              </>
            ) : (
              <>
                <AlertTriangleIcon className="size-3.5" aria-hidden="true" />
                status: draft
              </>
            )}
          </span>
        </div>
        <p className="mt-2 text-xs text-[var(--ui-muted-foreground)]">
          {dataset.eligible
            ? `${dataset.pairs.length} valid pairs ready (${dataset.skippedCount} skipped).`
            : "Set frontmatter status to 'done' to unlock dataset export."}
        </p>
        <Button
          className="mt-2.5 w-full"
          disabled={!dataset.eligible || issues.length > 0}
          onClick={downloadJsonl}
        >
          <DownloadIcon className="mr-1.5 size-3.5" aria-hidden="true" />
          Export Dataset (.jsonl)
        </Button>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold">
            Validation ({issues.length} {issues.length === 1 ? "issue" : "issues"})
          </span>
        </div>
        {issues.length === 0 ? (
          <div className="flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
            <CheckCircle2Icon className="size-4 shrink-0" aria-hidden="true" />
            <span>Valid Obsidian Comic Script format.</span>
          </div>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {issues.map((issue, idx) => (
              <li
                key={`${issue.line}-${issue.blockId ?? idx}`}
                className="rounded-md border border-red-500/35 bg-red-500/10 px-2.5 py-2 text-xs text-red-800 dark:text-red-200"
              >
                <div className="font-mono font-semibold">
                  Line {issue.line}
                  {issue.blockId ? ` · ${issue.blockId}` : ""}
                </div>
                <div className="mt-0.5">{issue.message}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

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
