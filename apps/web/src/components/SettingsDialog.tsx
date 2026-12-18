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
} from "@ui-sdk/react/select"
import { Switch, SwitchThumb } from "@ui-sdk/react/switch"
import * as React from "react"
import { InlineFormError } from "./InlineFormError"
import { LabeledSelectTrigger } from "./LabeledSelectTrigger"
import { WorkbenchSelectItem } from "./WorkbenchSelectItem"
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
  const [authorDraft, setAuthorDraft] = React.useState(authorName)
  const [authorError, setAuthorError] = React.useState("")
  const authorErrorId = React.useId()

  React.useEffect(() => {
    if (!open) {
      setAuthorDraft(authorName)
      setAuthorError("")
      return
    }
    setAuthorDraft((prev) => (prev.trim() === authorName ? prev : authorName))
  }, [open, authorName])

  const commitAuthorName = React.useCallback(
    (raw: string) => {
      const trimmed = raw.trim()
      if (!trimmed) {
        setAuthorError("Enter an author display name.")
        return false
      }
      setAuthorError("")
      onChangeAuthorName(trimmed)
      return true
    },
    [onChangeAuthorName]
  )

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setAuthorDraft(authorName)
          setAuthorError("")
        }
        onOpenChange(next)
      }}
    >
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
              <LabeledSelectTrigger
                label="Color Theme"
                items={THEME_ITEMS}
                value={theme}
              />
              <SelectContent>
                {THEME_ITEMS.map((item) => (
                  <WorkbenchSelectItem key={item.value} value={item.value}>
                    {item.label}
                  </WorkbenchSelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldDescription>
              Cutting Mat is the default Havoc proofing surface.
            </FieldDescription>
          </Field>

          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              commitAuthorName(authorDraft)
            }}
          >
            <Field invalid={Boolean(authorError)}>
              <FieldLabel>Author Display Name</FieldLabel>
              <Input
                aria-label="Author Display Name"
                value={authorDraft}
                required
                aria-invalid={Boolean(authorError)}
                aria-describedby={authorError ? authorErrorId : undefined}
                onValueChange={(val) => {
                  setAuthorDraft(val)
                  commitAuthorName(val)
                }}
                onBlur={() => {
                  if (!authorDraft.trim()) {
                    setAuthorError("Enter an author display name.")
                  }
                }}
              />
              <InlineFormError id={authorErrorId} message={authorError} />
              <FieldDescription>
                Shown to collaborators in the Co-Authoring panel.
              </FieldDescription>
            </Field>
          </form>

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
            <div className="grid grid-cols-2 gap-y-1 text-[0.6875rem]">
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
