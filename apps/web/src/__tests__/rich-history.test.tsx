import { act, render, screen, waitFor } from "@testing-library/react"
import { $getRoot, getNearestEditorFromDOMNode, HISTORY_PUSH_TAG, UNDO_COMMAND } from "lexical"
import { expect, test, vi } from "vitest"
import { LexicalObsidianEditor } from "../editor/LexicalObsidianEditor"

test("Rich undo emits the original markdown after the edit has flushed", async () => {
  const onChange = vi.fn()
  render(
    <LexicalObsidianEditor
      docKey="notes.md"
      markdown="Original"
      onChange={onChange}
      onOpenWikilink={vi.fn()}
      resolveAssetUrl={(ref) => ref}
    />
  )
  const root = await screen.findByLabelText("Rich text editor")
  await waitFor(() => expect(root.textContent).toBe("Original"))
  const editor = getNearestEditorFromDOMNode(root)!
  act(() => {
    editor.update(() => {
      $getRoot().getFirstChildOrThrow().selectEnd().insertText(" edit")
    }, { discrete: true, tag: HISTORY_PUSH_TAG })
  })
  await waitFor(() => expect(onChange.mock.lastCall?.[0]?.trim()).toBe("Original edit"))

  act(() => { editor.dispatchCommand(UNDO_COMMAND, undefined) })
  await waitFor(() => expect(root.textContent).toBe("Original"))
  await waitFor(() => expect(onChange.mock.lastCall?.[0]?.trim()).toBe("Original"))
})
