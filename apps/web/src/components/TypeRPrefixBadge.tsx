import * as React from "react"

export interface TypeRPrefixBadgeProps {
  prefix: string
  prefixColor?: string
  detail?: string
  lang?: string
  title?: string
  className?: string
}

export function TypeRPrefixBadge({
  prefix,
  prefixColor,
  detail,
  lang,
  title,
  className,
}: TypeRPrefixBadgeProps) {
  return (
    <span
      data-slot="typer-prefix-badge"
      lang={lang}
      title={title}
      className={
        className
          ? `inline-flex items-center gap-1.5 rounded border border-[var(--havoc-control-border)] bg-[var(--ui-secondary)] px-1.5 py-0.5 text-xs font-medium text-[var(--ui-foreground)] ${className}`
          : "inline-flex items-center gap-1.5 rounded border border-[var(--havoc-control-border)] bg-[var(--ui-secondary)] px-1.5 py-0.5 text-xs font-medium text-[var(--ui-foreground)]"
      }
    >
      {prefixColor ? (
        <span
          aria-hidden="true"
          data-slot="typer-prefix-swatch"
          className="inline-block size-2 shrink-0 rounded-full border border-black/20"
          style={{ backgroundColor: prefixColor }}
        />
      ) : null}
      <span lang={lang} className="shrink-0 font-mono font-semibold">
        {prefix}
      </span>
      {detail ? <span className="truncate">{detail}</span> : null}
    </span>
  )
}
