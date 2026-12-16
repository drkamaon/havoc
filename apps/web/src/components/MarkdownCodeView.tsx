import { Field, FieldLabel } from "@ui-sdk/react/field"
import { Textarea } from "@ui-sdk/react/textarea"
import * as React from "react"

export function MarkdownCodeView({
  markdown,
  wordWrap,
  onChange,
  onCursorChange,
}: {
  markdown: string
  wordWrap: boolean
  onChange: (next: string) => void
  onCursorChange?: (line: number, col: number) => void
}) {
  const lineCount = React.useMemo(
    () => Math.max(1, markdown.split("\n").length),
    [markdown]
  )
  const gutterRef = React.useRef<HTMLDivElement>(null)

  const handleCursor = (el: HTMLTextAreaElement) => {
    if (!onCursorChange) return
    const pos = el.selectionStart ?? 0
    const before = el.value.slice(0, pos)
    const lines = before.split("\n")
    onCursorChange(lines.length, lines[lines.length - 1].length + 1)
  }

  return (
    <div className="flex h-full min-h-0 bg-[var(--havoc-sheet-bg)] font-mono text-[13px] leading-6">
      <div
        ref={gutterRef}
        aria-hidden="true"
        className="w-12 shrink-0 overflow-hidden border-r border-[var(--ui-border)] bg-[var(--havoc-sheet-bg)] py-3 pr-3 text-right text-xs leading-6 text-[var(--ui-muted-foreground)] select-none"
      >
        {Array.from({ length: lineCount }, (_, idx) => (
          <div key={idx + 1}>{idx + 1}</div>
        ))}
      </div>

      <Field className="flex min-h-0 flex-1 flex-col">
        <FieldLabel className="sr-only">Obsidian Markdown Source</FieldLabel>
        <Textarea
          value={markdown}
          onValueChange={onChange}
          onScroll={(e) => {
            if (gutterRef.current) {
              gutterRef.current.scrollTop = e.currentTarget.scrollTop
            }
          }}
          onKeyUp={(e) => handleCursor(e.currentTarget)}
          onClick={(e) => handleCursor(e.currentTarget)}
          wrap={wordWrap ? "soft" : "off"}
          className="h-full min-h-0 w-full flex-1 resize-none rounded-none border-0 bg-transparent px-4 py-3 font-mono text-[13px] leading-6 text-[var(--ui-foreground)] focus:outline-none"
        />
      </Field>
    </div>
  )
}
