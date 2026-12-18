import { MenuItemIndicator, MenuRadioItem } from "@ui-sdk/react/menu"
import { CheckIcon } from "lucide-react"
import * as React from "react"

export type WorkbenchMenuRadioItemProps = Omit<
  React.ComponentProps<typeof MenuRadioItem>,
  "children"
> & {
  children?: React.ReactNode
}

export function WorkbenchMenuRadioItem({
  children,
  ...props
}: WorkbenchMenuRadioItemProps) {
  return (
    <MenuRadioItem {...props}>
      <MenuItemIndicator>
        <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" />
      </MenuItemIndicator>
      {children}
    </MenuRadioItem>
  )
}
