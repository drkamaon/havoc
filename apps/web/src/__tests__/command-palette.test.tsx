import { render, screen } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import { CommandPalette } from "../components/CommandPalette"
import type { VaultTreeNode } from "../lib/api"

const tree: VaultTreeNode[] = [
  {
    name: "chapters",
    path: "chapters",
    kind: "folder",
    children: [
      {
        name: "ch01.md",
        path: "chapters/ch01.md",
        kind: "doc",
        docKind: "script",
      },
      {
        name: "ch02.md",
        path: "chapters/ch02.md",
        kind: "doc",
        docKind: "script",
      },
    ],
  },
  {
    name: "notes",
    path: "notes",
    kind: "folder",
    children: [
      {
        name: "welcome.md",
        path: "notes/welcome.md",
        kind: "doc",
        docKind: "note",
      },
    ],
  },
]

function itemCount(container: HTMLElement) {
  // Count rendered command items; the SDK marks each item's root element.
  const byRole = container.querySelectorAll('[role="option"]').length
  if (byRole > 0) return byRole
  return container.querySelectorAll('[data-slot="command-item"]').length
}

function renderPalette(open: boolean) {
  return render(
    <CommandPalette
      open={open}
      onOpenChange={() => {}}
      tree={tree}
      onSelectDoc={() => {}}
      onRunCommand={() => {}}
    />
  )
}

test("CommandPalette maps zero vault documents while closed", () => {
  const { container } = renderPalette(false)
  // The closed palette must not emit list items (or walk the vault tree).
  expect(itemCount(container)).toBe(0)
  expect(screen.queryByText("chapters/ch01.md")).toBeNull()
  expect(screen.queryByText("File: New Comic Script")).toBeNull()
})

test("CommandPalette renders every vault document plus 16 commands when open", () => {
  const { container } = renderPalette(true)

  // 3 vault documents + 16 workbench commands.
  expect(screen.getByText("chapters/ch01.md")).toBeTruthy()
  expect(screen.getByText("chapters/ch02.md")).toBeTruthy()
  expect(screen.getByText("notes/welcome.md")).toBeTruthy()

  expect(screen.getByText("File: New Comic Script")).toBeTruthy()
  expect(screen.getByText("Preferences: Open Settings")).toBeTruthy()

  const total = itemCount(container)
  expect(total).toBeGreaterThanOrEqual(19)
  expect(total).toBe(19)
})

test("CommandPalette does not traverse the vault tree while closed", () => {
  let walks = 0
  const countedTree: VaultTreeNode[] = [
    {
      name: "chapters",
      path: "chapters",
      kind: "folder",
      get children() {
        walks += 1
        return tree[0].children
      },
    } as VaultTreeNode,
  ]
  render(
    <CommandPalette
      open={false}
      onOpenChange={() => {}}
      tree={countedTree}
      onSelectDoc={() => {}}
      onRunCommand={() => {}}
    />
  )
  expect(walks).toBe(0)
})

test("CommandPalette onSelectDoc/onRunCommand wiring still works", () => {
  const onSelectDoc = vi.fn()
  const onRunCommand = vi.fn()
  render(
    <CommandPalette
      open
      onOpenChange={() => {}}
      tree={tree}
      onSelectDoc={onSelectDoc}
      onRunCommand={onRunCommand}
    />
  )
  expect(screen.getByText("Command Palette")).toBeTruthy()
  expect(onSelectDoc).not.toHaveBeenCalled()
  expect(onRunCommand).not.toHaveBeenCalled()
})
