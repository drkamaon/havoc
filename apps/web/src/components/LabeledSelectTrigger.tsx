import { SelectTrigger, SelectValue } from "@ui-sdk/react/select"
import * as React from "react"
import {
  formatSelectTriggerName,
  resolveSelectOptionLabel,
  type LabeledSelectOption,
} from "../lib/a11y"

export type LabeledSelectTriggerProps = Omit<
  React.ComponentProps<typeof SelectTrigger>,
  "aria-label" | "children"
> & {
  label: string
  items: ReadonlyArray<LabeledSelectOption>
  value: string | null | undefined
  placeholder?: string
  "data-frontmatter-field"?: string
}

export function LabeledSelectTrigger({
  label,
  items,
  value,
  placeholder,
  ...triggerProps
}: LabeledSelectTriggerProps) {
  const visibleText = resolveSelectOptionLabel(items, value)
  const accessibleName = formatSelectTriggerName(
    visibleText,
    label,
    placeholder
  )
  return (
    <SelectTrigger {...triggerProps} aria-label={accessibleName}>
      <SelectValue placeholder={placeholder} />
    </SelectTrigger>
  )
}
