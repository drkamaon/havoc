export function InlineFormError({
  id,
  message,
  className,
}: {
  id: string
  message?: string | null
  className?: string
}) {
  return (
    <p
      id={id}
      role="alert"
      className={
        message
          ? className
            ? `text-xs text-[var(--havoc-vermilion-ink)] ${className}`
            : "text-xs text-[var(--havoc-vermilion-ink)]"
          : "sr-only"
      }
    >
      {message || ""}
    </p>
  )
}
