import { act, render, screen, waitFor } from "@testing-library/react"
import { $getRoot, getNearestEditorFromDOMNode, HISTORY_PUSH_TAG, REDO_COMMAND, UNDO_COMMAND } from "lexical"
import { expect, test, vi } from "vitest"
import { LexicalObsidianEditor } from "../editor/LexicalObsidianEditor"

test.each(["", "**bold** and text", "- a\n  - b", "__bold__ and _it_"])(
  "Rich undo and redo preserve untouched Markdown %j",
  async (untouched) => {
    const suffix = untouched ? "\n\n" + untouched : ""
    const original = "edit me" + suffix + "\n"
    const edited = "edit me X" + suffix + "\n"
    const onChange = vi.fn()
    render(
      <LexicalObsidianEditor
        docKey="notes.md"
        markdown={original}
        onChange={onChange}
        onOpenWikilink={vi.fn()}
        resolveAssetUrl={(ref) => ref}
      />
    )
    const root = await screen.findByLabelText("Rich text editor")
    await waitFor(() => expect(root.firstElementChild?.textContent).toBe("edit me"))
    const editor = getNearestEditorFromDOMNode(root)!
    act(() => {
      editor.update(() => {
        $getRoot().getFirstChildOrThrow().selectEnd().insertText(" X")
      }, { discrete: true, tag: HISTORY_PUSH_TAG })
    })
    await waitFor(() => expect(onChange.mock.lastCall?.[0]).toBe(edited))

    act(() => { editor.dispatchCommand(UNDO_COMMAND, undefined) })
    await waitFor(() => expect(root.firstElementChild?.textContent).toBe("edit me"))
    await waitFor(() => expect(onChange.mock.lastCall?.[0]).toBe(original))

    act(() => { editor.dispatchCommand(REDO_COMMAND, undefined) })
    await waitFor(() => expect(onChange.mock.lastCall?.[0]).toBe(edited))
  }
)
