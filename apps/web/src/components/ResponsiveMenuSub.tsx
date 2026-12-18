import {
  MenuGroup,
  MenuGroupLabel,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
} from "@ui-sdk/react/menu"
import { ChevronRightIcon } from "lucide-react"
import * as React from "react"

export interface ResponsiveMenuSubProps {
  compact: boolean
  label: string
  showSeparatorBefore?: boolean
  showSeparatorAfter?: boolean
  subContentClassName?: string
  children: React.ReactNode
}

export function ResponsiveMenuSub({
  compact,
  label,
  showSeparatorBefore = false,
  showSeparatorAfter = false,
  subContentClassName,
  children,
}: ResponsiveMenuSubProps) {
  if (compact) {
    return (
      <>
        {showSeparatorBefore ? <MenuSeparator /> : null}
        <MenuGroup>
          <MenuGroupLabel>{label}</MenuGroupLabel>
          {children}
        </MenuGroup>
        {showSeparatorAfter ? <MenuSeparator /> : null}
      </>
    )
  }

  return (
    <MenuSub>
      <MenuSubTrigger>
        {label}
        <ChevronRightIcon
          className="ms-auto size-3.5 shrink-0"
          aria-hidden="true"
        />
      </MenuSubTrigger>
      <MenuSubContent collisionPadding={8} className={subContentClassName}>
        {children}
      </MenuSubContent>
    </MenuSub>
  )
}
