import {
  exportToTyperScript,
  extractDatasetPairs,
  type ComicScriptDocument,
  type ValidationIssue,
  type DatasetExtractionResult,
} from "@havoc/shared"
import { Button } from "@ui-sdk/react/button"
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs"
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CopyIcon,
  DownloadIcon,
  XIcon,
} from "lucide-react"
import * as React from "react"
import type { CollabPeer, SyncStatus } from "../lib/collab"
import type { BottomPanelTab } from "./types"

export function BottomPanel({
  activeTab,
  onTabChange,
  onClose,
  docPath,
  markdown,
  parsedDoc,
  issues,
  isOpen = true,
  peers,
  syncStatus,
  onNotify,
}: {
  activeTab: BottomPanelTab
  onTabChange: (tab: BottomPanelTab) => void
  onClose: () => void
  docPath: string | null
  markdown: string
  parsedDoc: ComicScriptDocument
  issues: ValidationIssue[]
  isOpen?: boolean
  peers: CollabPeer[]
  syncStatus: SyncStatus
  onNotify: (title: string, description?: string) => void
}) {
  const dataset = React.useMemo<DatasetExtractionResult>(
    () => isOpen && activeTab === "dataset" && docPath
      ? extractDatasetPairs(parsedDoc, docPath)
      : { eligible: false, pairs: [], skippedCount: 0, issues: [] },
    [activeTab, docPath, isOpen, parsedDoc]
  )
  const typerOutput = React.useMemo(
    () => isOpen && activeTab === "typer" && docPath
      ? exportToTyperScript(parsedDoc)
      : "",
    [activeTab, docPath, isOpen, parsedDoc]
  )

  const downloadJsonl = () => {
    const lines = dataset.pairs.map((p) => JSON.stringify(p)).join("\n")
    const blob = new Blob([`${lines}\n`], {
      type: "application/x-ndjson;charset=utf-8",
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${(docPath || "dataset").replace(/\.md$/i, "").replace(/\//g, "_")}.jsonl`
    a.click()
    URL.revokeObjectURL(url)
    onNotify("Exported JSONL Dataset", `${dataset.pairs.length} pairs`)
  }

  return (
    <section
      aria-label="Bottom Panel"
      className="flex h-full min-h-0 flex-col bg-[var(--vsc-panel-bg)] text-[var(--ui-foreground)]"
    >
      <Tabs
        value={activeTab}
        onValueChange={(val) => {
          if (
            val === "problems" ||
            val === "dataset" ||
            val === "typer" ||
            val === "collab"
          ) {
            onTabChange(val)
          }
        }}
        className="flex h-full min-h-0 flex-col"
      >
        <div className="vsc-mode-tabs flex h-8 shrink-0 items-center justify-between border-b border-[var(--ui-border)] px-2">
          <TabsList aria-label="Bottom Panel Tabs" className="flex items-center gap-1">
            <TabsTab value="problems">PROBLEMS ({issues.length})</TabsTab>
            <TabsTab value="dataset">DATASET ({dataset.pairs.length})</TabsTab>
            <TabsTab value="typer">TYPER OUTPUT</TabsTab>
            <TabsTab value="collab">CO-AUTHORING ({peers.length})</TabsTab>
          </TabsList>

          <Button
            aria-label="Close Bottom Panel"
            className="vsc-icon-btn"
            onClick={onClose}
          >
            <XIcon className="size-3.5" aria-hidden="true" />
          </Button>
        </div>

        <TabsPanel value="problems" className="min-h-0 flex-1 overflow-y-auto p-3">
          {issues.length === 0 ? (
            <div className="flex items-center gap-2 text-xs text-emerald-400">
              <CheckCircle2Icon className="size-4" aria-hidden="true" />
              <span>No problems have been detected in the active workspace file.</span>
            </div>
          ) : (
            <ul className="space-y-1">
              {issues.map((issue, idx) => (
                <li
                  key={`${issue.line}-${idx}`}
                  className="flex items-center gap-2 rounded px-2 py-1 text-xs hover:bg-[var(--vsc-hover-bg)]"
                >
                  <AlertTriangleIcon className="size-3.5 shrink-0 text-amber-400" aria-hidden="true" />
                  <span className="font-mono text-[var(--ui-primary)]">
                    Ln {issue.line}
                  </span>
                  {issue.blockId ? (
                    <span className="rounded bg-[var(--ui-muted)] px-1 font-mono text-[11px]">
                      {issue.blockId}
                    </span>
                  ) : null}
                  <span>{issue.message}</span>
                </li>
              ))}
            </ul>
          )}
        </TabsPanel>

        <TabsPanel value="dataset" className="min-h-0 flex-1 overflow-y-auto p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs text-[var(--ui-muted-foreground)]">
              {dataset.eligible
                ? `Eligible (status: done) — ${dataset.pairs.length} pairs ready, ${dataset.skippedCount} skipped.`
                : "Gate locked: set frontmatter status to 'done' to enable JSONL export."}
            </span>
            <Button
              disabled={!dataset.eligible || issues.length > 0}
              onClick={downloadJsonl}
            >
              <DownloadIcon className="mr-1.5 size-3.5" aria-hidden="true" />
              Download .jsonl
            </Button>
          </div>
          <pre className="rounded border border-[var(--ui-border)] bg-[var(--ui-background)] p-2 font-mono text-[11px]">
            {dataset.pairs
              .slice(0, 6)
              .map((p) => JSON.stringify(p))
              .join("\n") || "No exportable pairs."}
          </pre>
        </TabsPanel>

        <TabsPanel value="typer" className="min-h-0 flex-1 overflow-y-auto p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs text-[var(--ui-muted-foreground)]">
              TypeR-formatted script preview (`Page N`, prefixes preserved, `#skip` omitted)
            </span>
            <Button
              onClick={async () => {
                await navigator.clipboard?.writeText(typerOutput).catch(() => {})
                onNotify("Copied TypeR script", "Ready to paste in Photoshop")
              }}
            >
              <CopyIcon className="mr-1.5 size-3.5" aria-hidden="true" />
              Copy TypeR Script
            </Button>
          </div>
          <pre className="rounded border border-[var(--ui-border)] bg-[var(--ui-background)] p-2 font-mono text-xs whitespace-pre-wrap">
            {typerOutput}
          </pre>
        </TabsPanel>

        <TabsPanel value="collab" className="min-h-0 flex-1 overflow-y-auto p-3">
          <div className="mb-2 text-xs">
            Room: <code className="font-mono">{docPath || "none"}</code> · Status:{" "}
            <strong className="uppercase">{syncStatus}</strong>
          </div>
          {peers.length === 0 ? (
            <p className="text-xs text-[var(--ui-muted-foreground)]">
              Working locally. Open this same document in another tab or browser when the server is running to see live cursors &amp; awareness.
            </p>
          ) : (
            <ul className="space-y-1 text-xs">
              {peers.map((peer) => (
                <li key={peer.clientId} className="flex items-center gap-2">
                  <span
                    className="size-2.5 rounded-full"
                    style={{ backgroundColor: peer.color }}
                    aria-hidden="true"
                  />
                  <span>
                    {peer.name}
                    {peer.isLocal ? " (you)" : ""}
                  </span>
                  {peer.activeBlockId ? (
                    <span className="rounded bg-[var(--ui-muted)] px-1.5 py-0.5 font-mono text-[10px]">
                      editing {peer.activeBlockId}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </TabsPanel>
      </Tabs>
    </section>
  )
}
