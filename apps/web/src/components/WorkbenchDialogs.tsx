import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog"
import { Button } from "@ui-sdk/react/button"
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog"
import { Field, FieldLabel } from "@ui-sdk/react/field"
import { Input } from "@ui-sdk/react/input"
import {
  Select,
  SelectContent,
} from "@ui-sdk/react/select"
import * as React from "react"
import { useAsyncFormFocus } from "../hooks/useAsyncFormFocus"
import { InlineFormError } from "./InlineFormError"
import { LabeledSelectTrigger } from "./LabeledSelectTrigger"
import { WorkbenchSelectItem } from "./WorkbenchSelectItem"

const TEMPLATE_ITEMS = [
  { value: "script", label: "Comic Script (.md)" },
  { value: "note", label: "Obsidian Note (.md)" },
]

export interface SnapshotDialogProps {
  open: boolean
  activeDocPath: string | null
  onOpenChange: (open: boolean) => void
  onCommitSnapshot: (message: string) => Promise<void>
}

export function SnapshotDialog({
  open,
  activeDocPath,
  onOpenChange,
  onCommitSnapshot,
}: SnapshotDialogProps) {
  const [message, setMessage] = React.useState("")
  const [error, setError] = React.useState("")
  const [saving, setSaving] = React.useState(false)
  const errorId = React.useId()
  const messageInputRef = React.useRef<HTMLInputElement | null>(null)
  const submitButtonRef = React.useRef<HTMLButtonElement | null>(null)
  const statusRef = React.useRef<HTMLParagraphElement | null>(null)

  const { beginPendingFocus } = useAsyncFormFocus({
    pending: saving,
    hasError: Boolean(error),
    isOpen: open,
    statusRef,
    returnFocusRef: submitButtonRef,
    errorFocusRef: messageInputRef,
    firstInvalidSelector: '[aria-invalid="true"]',
  })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (saving) return
        onOpenChange(next)
        if (!next) setError("")
      }}
    >
      <DialogBackdrop />
      <DialogContent>
        <DialogTitle>Save Revision Snapshot</DialogTitle>
        <DialogDescription>
          Records an immutable checkpoint of {activeDocPath ?? "active file"} in
          version history.
        </DialogDescription>
        <form
          onSubmit={async (event) => {
            event.preventDefault()
            if (saving) return
            setError("")
            beginPendingFocus()
            setSaving(true)
            try {
              await onCommitSnapshot(message.trim() || "Manual checkpoint")
              setMessage("")
              onOpenChange(false)
            } catch (err) {
              setError(
                err instanceof Error
                  ? err.message
                  : "Could not save the snapshot. Try again."
              )
            } finally {
              setSaving(false)
            }
          }}
        >
          <Field className="mt-3" invalid={Boolean(error)}>
            <FieldLabel>Snapshot Message</FieldLabel>
            <Input
              ref={messageInputRef}
              value={message}
              readOnly={saving}
              onValueChange={(value) => {
                setMessage(value)
                setError("")
              }}
              placeholder="Finished Page 01 translation"
              aria-invalid={Boolean(error)}
              aria-describedby={error ? errorId : undefined}
            />
            <InlineFormError id={errorId} message={error} />
          </Field>
          <p
            ref={statusRef}
            tabIndex={-1}
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className={
              saving
                ? "mt-2 text-xs text-[var(--ui-muted-foreground)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--ui-ring)]"
                : "sr-only outline-none"
            }
          >
            {saving ? "Committing snapshot…" : ""}
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <DialogClose disabled={saving}>Cancel</DialogClose>
            <Button
              ref={submitButtonRef}
              type="submit"
              data-variant="solid"
              disabled={saving}
            >
              Commit Snapshot
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export interface NewDocDialogProps {
  open: boolean
  path: string
  template: "script" | "note"
  onPathChange: (path: string) => void
  onTemplateChange: (template: "script" | "note") => void
  onOpenChange: (open: boolean) => void
  onCreateDoc: (path: string, template: "script" | "note") => Promise<void>
  onOpenChangeComplete?: (open: boolean) => void
  /**
   * When true, a successful create suppresses the SDK dialog's finalFocus
   * restoration back to the opening trigger (e.g. the File menu), so the
   * host can hand focus to the editor instead. Cancel / Escape still restore
   * focus to the trigger. Standalone embedders that expect focus to return to
   * their opener leave this unset.
   */
  suppressTriggerFocusOnCreate?: boolean
  /**
   * Returns the already-mounted editor focus target to hand focus to when a
   * successful create closes the dialog. When provided (and
   * `suppressTriggerFocusOnCreate` is true) the SDK focuses this element
   * synchronously as the dialog detaches, so there is no BODY focus gap.
   */
  getCreateFocusTarget?: () => HTMLElement | null
}

export function NewDocDialog({
  open,
  path,
  template,
  onPathChange,
  onTemplateChange,
  onOpenChange,
  onCreateDoc,
  onOpenChangeComplete,
  suppressTriggerFocusOnCreate = false,
  getCreateFocusTarget,
}: NewDocDialogProps) {
  const [error, setError] = React.useState("")
  const [saving, setSaving] = React.useState(false)
  const [created, setCreated] = React.useState(false)
  const errorId = React.useId()
  const pathInputRef = React.useRef<HTMLInputElement | null>(null)
  const submitButtonRef = React.useRef<HTMLButtonElement | null>(null)
  const statusRef = React.useRef<HTMLParagraphElement | null>(null)

  // The App opens this controlled dialog by flipping the `open` prop to true,
  // which does not always run the SDK `onOpenChange(true)` callback for a kept
  // mounted dialog. Reset the creation-success flag on any (re)open so a later
  // Cancel / Escape restores focus to the trigger instead of suppressing it.
  React.useEffect(() => {
    if (open) setCreated(false)
  }, [open])

  const createFinalFocus: string | (() => HTMLElement | null) | undefined =
    created && suppressTriggerFocusOnCreate
      ? getCreateFocusTarget
        ? () => getCreateFocusTarget()
        : "none"
      : undefined

  const { beginPendingFocus } = useAsyncFormFocus({
    pending: saving,
    hasError: Boolean(error),
    isOpen: open,
    statusRef,
    returnFocusRef: submitButtonRef,
    errorFocusRef: pathInputRef,
    firstInvalidSelector: '[aria-invalid="true"]',
  })

  return (
    <Dialog
      open={open}
      onOpenChangeComplete={onOpenChangeComplete}
      onOpenChange={(next) => {
        if (saving) return
        onOpenChange(next)
        if (!next) setError("")
      }}
    >
      <DialogBackdrop />
      <DialogContent
        finalFocus={createFinalFocus}
      >
        <DialogTitle>Create New Document</DialogTitle>
        <DialogDescription>
          Choose a vault path and template for the new Markdown file.
        </DialogDescription>
        <form
          noValidate
          className="mt-3 flex flex-col gap-3"
          onSubmit={async (event) => {
            event.preventDefault()
            if (saving) return
            const trimmed = path.trim()
            const invalidPath =
              /^[\\/]|^[A-Za-z]:/.test(trimmed) ||
              trimmed.includes("\0") ||
              trimmed.split(/[\\/]/).some((part) => part.startsWith("."))
            if (!trimmed || invalidPath || !/\.md$/i.test(trimmed)) {
              setError(
                "Enter a relative vault path such as chapters/ch02.md, without hidden folders or .. segments."
              )
              pathInputRef.current?.focus({ preventScroll: true })
              return
            }
            setError("")
            beginPendingFocus()
            setSaving(true)
            try {
              await onCreateDoc(trimmed, template)
              setCreated(true)
              onOpenChange(false)
            } catch (err) {
              setError(
                err instanceof Error
                  ? err.message
                  : "Could not create the document. Check the path and try again."
              )
            } finally {
              setSaving(false)
            }
          }}
        >
          <Field invalid={Boolean(error)}>
            <FieldLabel>Document Path</FieldLabel>
            <Input
              ref={pathInputRef}
              value={path}
              required
              readOnly={saving}
              onKeyDown={(event) => {
                // Plain Enter submits the form once. During IME composition
                // (compositionend delivers the composed text) a "confirm" Enter
                // must neither create the file early nor be blocked, so it is
                // let through untouched. Every other Enter is preventDefault'ed
                // so the browser's native implicit form submission can never
                // fire (e.g. on Shift+Enter or Ctrl+Alt+N, which are shortcuts).
                const native = event.nativeEvent
                if (event.key !== "Enter") return
                if (native.isComposing || native.keyCode === 229) return
                event.preventDefault()
                if (
                  saving ||
                  event.shiftKey ||
                  event.altKey ||
                  event.ctrlKey ||
                  event.metaKey
                ) {
                  return
                }
                event.currentTarget.form?.requestSubmit()
              }}
              onValueChange={(value) => {
                onPathChange(value)
                setError("")
              }}
              placeholder="chapters/ch02.md"
              aria-invalid={Boolean(error)}
              aria-describedby={error ? errorId : undefined}
            />
            <InlineFormError id={errorId} message={error} />
          </Field>
          <Field>
            <FieldLabel>Document Template</FieldLabel>
            <Select
              items={TEMPLATE_ITEMS}
              value={template}
              onValueChange={(value) => {
                if (value === "script" || value === "note") {
                  onTemplateChange(value)
                }
              }}
            >
              <LabeledSelectTrigger
                label="Document Template"
                items={TEMPLATE_ITEMS}
                value={template}
              />
              <SelectContent>
                {TEMPLATE_ITEMS.map((item) => (
                  <WorkbenchSelectItem key={item.value} value={item.value}>
                    {item.label}
                  </WorkbenchSelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <p
            ref={statusRef}
            tabIndex={-1}
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className={
              saving
                ? "text-xs text-[var(--ui-muted-foreground)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--ui-ring)]"
                : "sr-only outline-none"
            }
          >
            {saving ? "Creating document…" : ""}
          </p>
          <div className="mt-1 flex justify-end gap-2">
            <DialogClose disabled={saving}>Cancel</DialogClose>
            <Button
              ref={submitButtonRef}
              type="submit"
              data-variant="solid"
              disabled={saving}
            >
              Create File
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export interface DeleteDocDialogProps {
  target: string | null
  onCancel: () => void
  onConfirmDelete: (path: string) => void
}

export function DeleteDocDialog({
  target,
  onCancel,
  onConfirmDelete,
}: DeleteDocDialogProps) {
  return (
    <AlertDialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onCancel()
      }}
    >
      <AlertDialogBackdrop />
      <AlertDialogContent>
        <AlertDialogTitle>Delete this document?</AlertDialogTitle>
        <AlertDialogDescription>
          This permanently deletes <strong>{target}</strong> and its revision
          history from the server.
        </AlertDialogDescription>
        <div className="mt-4 flex justify-end gap-2">
          <AlertDialogClose>Cancel</AlertDialogClose>
          <AlertDialogClose
            value="confirm"
            data-variant="solid"
            data-agent-confirm={`Permanently deletes ${target} and its revision history`}
            onClick={() => {
              const current = target
              onCancel()
              if (current) onConfirmDelete(current)
            }}
          >
            Confirm Delete
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}
