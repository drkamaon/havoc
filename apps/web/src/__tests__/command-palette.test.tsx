import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, test, vi } from "vitest"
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

describe("Issue #67 (2e7eb82f): CommandStatus sr-only polite live region", () => {
  test("pre-mounts CommandStatus outside CommandList with sr-only polite attributes and empty text on initial open", () => {
    const { container } = renderPalette(true)

    const status = container.querySelector('[data-slot="command-status"]')
    const list = container.querySelector('[data-slot="command-list"]')
    expect(status).toBeTruthy()
    expect(list).toBeTruthy()
    expect(list!.contains(status)).toBe(false)
    expect(status!.getAttribute("role")).toBe("status")
    expect(status!.getAttribute("aria-live")).toBe("polite")
    expect(status!.getAttribute("aria-atomic")).toBe("true")
    expect(status!.className).toContain("sr-only")
    expect(status!.hasAttribute("hidden")).toBe(false)
    expect(status!.textContent).toBe("")
  })

  test("announces plural and singular filtered counts, avoids duplicate zero-match announcements, and resets when cleared", async () => {
    const { container } = renderPalette(true)
    const input = screen.getByRole("combobox", { name: "Command Palette Input" })
    const status = container.querySelector('[data-slot="command-status"]')!
    const empty = container.querySelector('[data-slot="command-empty"]')!

    expect(status.textContent).toBe("")

    fireEvent.input(input, { target: { value: "chapters/ch" } })
    expect(itemCount(container)).toBe(2)
    expect(status.textContent).toBe("2 results")

    fireEvent.input(input, { target: { value: "chapters/ch01" } })
    expect(itemCount(container)).toBe(1)
    expect(status.textContent).toBe("1 result")

    fireEvent.input(input, { target: { value: "zzzz-no-match-99999" } })
    expect(itemCount(container)).toBe(0)
    expect(status.textContent).toBe("")
    expect(empty.getAttribute("role")).toBe("status")
    expect(empty.hasAttribute("hidden")).toBe(false)
    await waitFor(() => {
      expect(empty.textContent).toContain("No matching files or commands.")
    })

    const activeStatusRegions = Array.from(
      container.querySelectorAll('[role="status"]')
    ).filter((el) => !el.hasAttribute("hidden") && (el.textContent?.trim() ?? "") !== "")
    expect(activeStatusRegions).toEqual([empty])

    fireEvent.input(input, { target: { value: "   " } })
    expect(itemCount(container)).toBe(19)
    expect(status.textContent).toBe("")

    fireEvent.input(input, { target: { value: "" } })
    expect(itemCount(container)).toBe(19)
    expect(status.textContent).toBe("")
    await waitFor(() => {
      expect(empty.textContent).toBe("")
    })
  })

  test("resets query and CommandStatus to empty when closed and reopened", () => {
    const { container, rerender } = render(
      <CommandPalette
        open
        onOpenChange={() => {}}
        tree={tree}
        onSelectDoc={() => {}}
        onRunCommand={() => {}}
      />
    )

    const input = screen.getByRole("combobox", { name: "Command Palette Input" })
    fireEvent.input(input, { target: { value: "chapters/ch01" } })
    expect(
      container.querySelector('[data-slot="command-status"]')?.textContent
    ).toBe("1 result")

    rerender(
      <CommandPalette
        open={false}
        onOpenChange={() => {}}
        tree={tree}
        onSelectDoc={() => {}}
        onRunCommand={() => {}}
      />
    )
    expect(container.querySelector('[data-slot="command-status"]')).toBeNull()

    rerender(
      <CommandPalette
        open
        onOpenChange={() => {}}
        tree={tree}
        onSelectDoc={() => {}}
        onRunCommand={() => {}}
      />
    )
    const reopenedInput = screen.getByRole("combobox", {
      name: "Command Palette Input",
    }) as HTMLInputElement
    const reopenedStatus = container.querySelector(
      '[data-slot="command-status"]'
    )
    expect(reopenedInput.value).toBe("")
    expect(reopenedStatus?.textContent).toBe("")
    expect(itemCount(container)).toBe(19)
  })
})
