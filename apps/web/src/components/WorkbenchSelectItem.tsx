import { SelectItem, SelectItemIndicator } from "@ui-sdk/react/select"
import { CheckIcon } from "lucide-react"
import * as React from "react"

export type WorkbenchSelectItemProps = Omit<
  React.ComponentProps<typeof SelectItem>,
  "children"
> & {
  children?: React.ReactNode
}

export function WorkbenchSelectItem({
  children,
  ...props
}: WorkbenchSelectItemProps) {
  return (
    <SelectItem {...props}>
      {children}
      <SelectItemIndicator>
        <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" />
      </SelectItemIndicator>
    </SelectItem>
  )
}
