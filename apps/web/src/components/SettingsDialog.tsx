import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog"
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field"
import { Input } from "@ui-sdk/react/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select"
import { Switch, SwitchThumb } from "@ui-sdk/react/switch"
import * as React from "react"
import type { WorkbenchTheme } from "./types"

const THEME_ITEMS: Array<{ value: WorkbenchTheme; label: string }> = [
  { value: "cutting-mat", label: "Cutting Mat (Default)" },
  { value: "dark", label: "Studio Dark" },
  { value: "light", label: "Drafting Paper" },
]

export const SettingsDialog = React.memo(function SettingsDialog({
  open,
  onOpenChange,
  theme,
  onChangeTheme,
  wordWrap,
  onChangeWordWrap,
  authorName,
  onChangeAuthorName,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  theme: WorkbenchTheme
  onChangeTheme: (theme: WorkbenchTheme) => void
  wordWrap: boolean
  onChangeWordWrap: (wrap: boolean) => void
  authorName: string
  onChangeAuthorName: (name: string) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogBackdrop />
      <DialogContent className="max-w-md">
        <DialogTitle>Workbench Settings</DialogTitle>
        <DialogDescription>
          Customize the Havoc proofing workbench appearance and editor preferences.
        </DialogDescription>

        <div className="mt-4 flex flex-col gap-4">
          <Field>
            <FieldLabel>Color Theme</FieldLabel>
            <Select
              items={THEME_ITEMS}
              value={theme}
              onValueChange={(val) => {
                if (val === "cutting-mat" || val === "dark" || val === "light") {
                  onChangeTheme(val)
                }
              }}
            >
              <SelectTrigger aria-label="Color Theme">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {THEME_ITEMS.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldDescription>
              Cutting Mat is the default Havoc proofing surface.
            </FieldDescription>
          </Field>

          <Field>
            <FieldLabel>Author Display Name</FieldLabel>
            <Input
              aria-label="Author Display Name"
              value={authorName}
              onValueChange={(val) => onChangeAuthorName(val || "Translator")}
            />
            <FieldDescription>
              Shown to collaborators in the Co-Authoring panel.
            </FieldDescription>
          </Field>

          <Field
            data-variant="card"
            className="flex items-center justify-between gap-3 rounded border border-[var(--ui-border)] p-3"
          >
            <div>
              <FieldLabel>Editor Word Wrap</FieldLabel>
              <FieldDescription>
                Wrap long lines in Markdown source mode.
              </FieldDescription>
            </div>
            <Switch checked={wordWrap} onCheckedChange={onChangeWordWrap}>
              <SwitchThumb />
            </Switch>
          </Field>

          <div className="rounded border border-[var(--ui-border)] bg-[var(--ui-muted)] p-3 text-xs">
            <div className="mb-1.5 font-semibold">Keyboard Shortcuts</div>
            <div className="grid grid-cols-2 gap-y-1 text-[11px]">
              <span>Command Palette</span>
              <span className="text-right font-mono">Ctrl+P / Ctrl+Shift+P</span>
              <span>Toggle Explorer Panel</span>
              <span className="text-right font-mono">Ctrl+B</span>
              <span>Toggle Proof Validator Panel</span>
              <span className="text-right font-mono">Ctrl+J</span>
              <span>Save Revision Snapshot</span>
              <span className="text-right font-mono">Ctrl+S</span>
              <span>Open Settings</span>
              <span className="text-right font-mono">Ctrl+,</span>
            </div>
          </div>
        </div>

        <div className="mt-4 flex justify-end">
          <DialogClose data-variant="solid">Close Settings</DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  )
})
