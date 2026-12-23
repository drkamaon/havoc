import {
  $convertFromMarkdownString,
} from "@lexical/markdown"
import { CodeHighlightNode, CodeNode } from "@lexical/code"
import { AutoLinkNode, LinkNode } from "@lexical/link"
import { ListItemNode, ListNode } from "@lexical/list"
import { HeadingNode, QuoteNode } from "@lexical/rich-text"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { createEditor } from "lexical"
import userEvent from "@testing-library/user-event"
import * as React from "react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { App } from "../App"
import { LexicalObsidianEditor } from "../editor/LexicalObsidianEditor"
import { serializeBlocksIncremental } from "../editor/lexicalBlockSync"
import { ObsidianCommentNode } from "../editor/nodes/ObsidianCommentNode"
import { ObsidianEmbedNode } from "../editor/nodes/ObsidianEmbedNode"
import { ObsidianWikilinkNode } from "../editor/nodes/ObsidianWikilinkNode"
import { getObsidianTransformers } from "../editor/transformers/obsidianTransformers"
import { createMemoryApiClient } from "../lib/api"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const SCRIPT = `---
chapter: ch01
---

## Page 01

### p01_001 \`bubble\`
> こんにちは

[n]Chủ tịch Takanashi ơi~
`

describe("Bug 1: Rich mode must not damage scripts", () => {
  test("serializing script Markdown from Rich keeps _ and ~ unescaped", () => {
    const transformers = getObsidianTransformers(true)
    const editor = createEditor({
      namespace: "rich-escape",
      nodes: [
        HeadingNode,
        QuoteNode,
        ListNode,
        ListItemNode,
        CodeNode,
        CodeHighlightNode,
        LinkNode,
        AutoLinkNode,
        ObsidianWikilinkNode,
        ObsidianEmbedNode,
        ObsidianCommentNode,
      ],
      onError(e) {
        throw e
      },
    })
    let out = ""
    editor.update(
      () => {
        $convertFromMarkdownString(
          "### p01_001 `bubble`\n\n[n]Chủ tịch ơi~",
          transformers
        )
      },
      { discrete: true }
    )
    editor.getEditorState().read(() => {
      out = serializeBlocksIncremental(transformers, new Map(), new Set())
    })
    expect(out).toContain("### p01_001")
    expect(out).toContain("ơi~")
    expect(out).not.toContain("\\")
  })

  test("mounting Rich on an unchanged script emits no change", async () => {
    const onChange = vi.fn()
    render(
      <LexicalObsidianEditor
        docKey="chapters/ch01.md"
        markdown={SCRIPT}
        onChange={onChange}
        onOpenWikilink={vi.fn()}
        resolveAssetUrl={(ref) => `/assets/${ref}`}
      />
    )
    await waitFor(() => {
      expect(document.body.textContent).toContain("Takanashi")
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600))
    })
    expect(onChange).not.toHaveBeenCalled()
  })

  test("StrictMode Rich mount leaves manga chapter punctuation and tight headings untouched", async () => {
    const onChange = vi.fn()
    const chapter = [
      "---",
      "chapter: ch01",
      "---",
      "",
      "## Page 01",
      "### p01_001 `bubble`",
      "> 原文",
      "",
      "Đ*t, ơi~~",
      "### p01_002 `bubble`",
      "> 原文",
      "",
      "Hả~~~!?",
    ].join("\n")
    render(
      <React.StrictMode>
        <LexicalObsidianEditor
          docKey="chapters/ch01.md"
          markdown={chapter}
          onChange={onChange}
          onOpenWikilink={vi.fn()}
          resolveAssetUrl={(ref) => `/assets/${ref}`}
        />
      </React.StrictMode>
    )
    await waitFor(() => expect(document.body.textContent).toContain("p01_002"))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600))
    })
    expect(onChange).toHaveBeenCalledTimes(0)
  })

  test("Rich -> Split round trip leaves the document on disk untouched", async () => {
    window.localStorage.clear()
    const api = createMemoryApiClient()
    const save = vi.spyOn(api, "saveDocument")
    const before = (await api.getDocument("chapters/ch01.md")).content
    render(<App apiClient={api} collabEnabled={false} />)
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    await screen.findByLabelText("Script Status")
    fireEvent.click(screen.getByText("Rich"))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700))
    })
    fireEvent.click(screen.getByText("Split"))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700))
    })
    expect(save).not.toHaveBeenCalled()
    expect((await api.getDocument("chapters/ch01.md")).content).toBe(before)
  })
})

describe("Bug 2: Undo/Redo reverses block mutations outside Rich mode", () => {
  test("skip toggle, block delete are undone and redone via Edit > Undo/Redo", async () => {
    window.localStorage.clear()
    const api = createMemoryApiClient()
    render(<App apiClient={api} collabEnabled={false} />)
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    await screen.findByLabelText("Script Status")
    fireEvent.click(screen.getByText("Code"))
    const getSource = () =>
      screen.getByLabelText<HTMLTextAreaElement>("Obsidian Markdown Source")
        .value
    await screen.findByLabelText("Obsidian Markdown Source")
    const original = getSource()
    fireEvent.click(screen.getByText("Split"))

    const skip = await screen.findByLabelText("Skip p01_001")
    fireEvent.click(skip)
    fireEvent.click(screen.getByText("Code"))
    await waitFor(() => expect(getSource()).toContain("p01_001 `bubble` #skip"))
    const skipped = getSource()
    fireEvent.click(screen.getByText("Split"))

    fireEvent.click(await screen.findByLabelText("Delete block p01_002"))
    fireEvent.click(screen.getByText("Code"))
    await waitFor(() => expect(getSource()).not.toContain("p01_002"))

    fireEvent.click(screen.getByLabelText("Undo"))
    await waitFor(() => expect(getSource()).toContain("p01_002"))
    fireEvent.click(screen.getByLabelText("Undo"))
    await waitFor(() => expect(getSource()).toBe(original))
    fireEvent.click(screen.getByLabelText("Redo"))
    await waitFor(() => expect(getSource()).toBe(skipped))
  })
})

describe("Undo/Redo keyboard shortcuts", () => {
  test("Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y reverse and reapply a #skip toggle", async () => {
    window.localStorage.clear()
    const api = createMemoryApiClient()
    render(<App apiClient={api} collabEnabled={false} />)
    fireEvent.click(screen.getByLabelText("Panel: Explorer"))
    fireEvent.click(await screen.findByText("ch01.md"))
    await screen.findByLabelText("Script Status")
    const skip = await screen.findByLabelText("Skip p01_001")
    const isOn = () => screen.getByLabelText("Skip p01_001").getAttribute("aria-checked") === "true" ||
      screen.getByLabelText("Skip p01_001").getAttribute("data-state") === "checked"
    expect(isOn()).toBe(false)
    fireEvent.click(skip)
    await waitFor(() => expect(isOn()).toBe(true))
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true })
    await waitFor(() => expect(isOn()).toBe(false))
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true, shiftKey: true })
    await waitFor(() => expect(isOn()).toBe(true))
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true })
    await waitFor(() => expect(isOn()).toBe(false))
    fireEvent.keyDown(document.body, { key: "y", ctrlKey: true })
    await waitFor(() => expect(isOn()).toBe(true))
  })
})

describe("Bug 3: File > Open File opens a real file picker", () => {
  test("clicking Open File… triggers the hidden file input and loads the chosen file", async () => {
    window.localStorage.clear()
    const api = createMemoryApiClient()
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, "click")
    render(<App apiClient={api} collabEnabled={false} />)

    await userEvent.click(screen.getByText("File"))
    await userEvent.click(await screen.findByRole("menuitem", { name: "Open File…" }))
    expect(clickSpy).toHaveBeenCalled()
    const input = screen.getByTestId("open-file-input") as HTMLInputElement
    expect(input.type).toBe("file")
    expect(clickSpy.mock.contexts.some((c) => c === input)).toBe(true)

    const file = new File(["# Local note\n\nhello from disk\n"], "my note.md", {
      type: "text/markdown",
    })
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } })
    })
    await waitFor(async () => {
      const doc = await api.getDocument("chapters/my note.md")
      expect(doc.content).toContain("hello from disk")
    })
  })

  test("binary files are rejected with a user-facing error and nothing is created", async () => {
    window.localStorage.clear()
    const api = createMemoryApiClient()
    const create = vi.spyOn(api, "createDocument")
    render(<App apiClient={api} collabEnabled={false} />)
    const input = screen.getByTestId("open-file-input") as HTMLInputElement
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1])], "page.png")
    await act(async () => {
      fireEvent.change(input, { target: { files: [png] } })
    })
    expect(await screen.findByText("Cannot open this file")).toBeTruthy()
    expect(create).not.toHaveBeenCalled()
  })
})
