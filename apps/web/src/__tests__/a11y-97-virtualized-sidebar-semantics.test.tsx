import type { ValidationIssue } from "@havoc/shared"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  ExplorerVaultTree,
  OutlinePanel,
  SearchPanel,
  ValidatorPanel,
} from "../components/PrimarySideBar"
import type { OutlineSymbol } from "../components/types"
import type { ApiClient, VaultSearchResult, VaultTreeNode } from "../lib/api"
import {
  getVirtualItemAriaProps,
  getVirtualTreeItemAriaProps,
} from "../lib/useVirtualWindow"
import { PluginProvider } from "../plugins/registry"

async function flushAnimationFrame(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve())
    })
  })
}

function makeNestedTree(): VaultTreeNode[] {
  return [
    {
      name: "chapters",
      path: "chapters",
      kind: "folder",
      children: [
        {
          name: "vol01",
          path: "chapters/vol01",
          kind: "folder",
          children: [
            {
              name: "ch01.md",
              path: "chapters/vol01/ch01.md",
              kind: "doc",
              docKind: "script",
            },
            {
              name: "ch02.md",
              path: "chapters/vol01/ch02.md",
              kind: "doc",
              docKind: "script",
            },
          ],
        },
        {
          name: "empty-sub",
          path: "chapters/empty-sub",
          kind: "folder",
          children: [],
        },
        {
          name: "ch03.md",
          path: "chapters/ch03.md",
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
          name: "glossary.md",
          path: "notes/glossary.md",
          kind: "doc",
          docKind: "note",
        },
      ],
    },
    {
      name: "README.md",
      path: "README.md",
      kind: "doc",
      docKind: "note",
    },
  ]
}

function makeLargeSingleFolderTree(docCount: number): VaultTreeNode[] {
  return [
    {
      name: "chapters",
      path: "chapters",
      kind: "folder",
      children: Array.from({ length: docCount }, (_, i) => {
        const num = String(i + 1).padStart(4, "0")
        return {
          name: `ch${num}.md`,
          path: `chapters/ch${num}.md`,
          kind: "doc" as const,
          docKind: "script" as const,
        }
      }),
    },
  ]
}

function makeSearchResults(
  fileCount: number,
  matchesPerFile: number
): VaultSearchResult[] {
  return Array.from({ length: fileCount }, (_, f) => {
    const ch = String(f + 1).padStart(4, "0")
    return {
      path: `chapters/ch${ch}.md`,
      matches: Array.from({ length: matchesPerFile }, (_, m) => ({
        line: m * 4 + 1,
        text: `Dialogue line ${m + 1} in chapter ${ch}`,
      })),
    }
  })
}

function makeIssues(count: number): ValidationIssue[] {
  return Array.from({ length: count }, (_, i) => ({
    severity: "warning",
    line: i + 1,
    blockId: `p01_${String(i + 1).padStart(3, "0")}`,
    filePath: "chapters/ch0001.md",
    message: `Validation problem #${i + 1}`,
  }))
}

function makeOutline(count: number): OutlineSymbol[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `sym-${i + 1}`,
    blockId: `p01_${String(i + 1).padStart(3, "0")}`,
    label: `Section ${i + 1}`,
    level: 2,
    line: i + 10,
  }))
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("Issue #97: Shared virtualized ARIA helpers", () => {
  test("getVirtualTreeItemAriaProps returns treeitem attributes and only sets aria-expanded when provided", () => {
    const folderExpanded = getVirtualTreeItemAriaProps({
      level: 1,
      setSize: 3,
      posInSet: 1,
      isExpanded: true,
    })
    expect(folderExpanded).toEqual({
      role: "treeitem",
      "aria-level": 1,
      "aria-setsize": 3,
      "aria-posinset": 1,
      "aria-expanded": true,
    })

    const folderCollapsed = getVirtualTreeItemAriaProps({
      level: 2,
      setSize: 5,
      posInSet: 2,
      isExpanded: false,
    })
    expect(folderCollapsed).toEqual({
      role: "treeitem",
      "aria-level": 2,
      "aria-setsize": 5,
      "aria-posinset": 2,
      "aria-expanded": false,
    })

    const fileItem = getVirtualTreeItemAriaProps({
      level: 3,
      setSize: 2,
      posInSet: 2,
    })
    expect(fileItem).toEqual({
      role: "treeitem",
      "aria-level": 3,
      "aria-setsize": 2,
      "aria-posinset": 2,
    })
    expect("aria-expanded" in fileItem).toBe(false)

    // Existing list helper remains intact
    expect(getVirtualItemAriaProps(4, 100)).toEqual({
      "aria-setsize": 100,
      "aria-posinset": 5,
    })
  })
})

describe("Issue #97: ExplorerVaultTree WAI-ARIA tree semantics and keyboard navigation", () => {
  test("exposes role=tree, role=none wrappers, role=treeitem, aria-level, sibling setsize/posinset, and folder-only aria-expanded", () => {
    render(
      <ExplorerVaultTree
        tree={makeNestedTree()}
        activeDocPath="chapters/vol01/ch01.md"
        onSelectDoc={vi.fn()}
      />
    )

    const tree = screen.getByRole("tree", { name: "Vault Explorer" })
    expect(tree).toBeTruthy()

    // Spacer and every row wrapper inside the tree carry role="none"
    const spacer = tree.firstElementChild as HTMLElement
    expect(spacer.getAttribute("role")).toBe("none")
    for (const rowWrapper of Array.from(spacer.children)) {
      expect(rowWrapper.getAttribute("role")).toBe("none")
    }

    // Root siblings: chapters (1/3), notes (2/3), README.md (3/3) at level 1
    const chaptersItem = within(tree).getByRole("treeitem", { name: "chapters" })
    expect(chaptersItem.getAttribute("aria-level")).toBe("1")
    expect(chaptersItem.getAttribute("aria-setsize")).toBe("3")
    expect(chaptersItem.getAttribute("aria-posinset")).toBe("1")
    expect(chaptersItem.getAttribute("aria-expanded")).toBe("true")

    const notesItem = within(tree).getByRole("treeitem", { name: "notes" })
    expect(notesItem.getAttribute("aria-level")).toBe("1")
    expect(notesItem.getAttribute("aria-setsize")).toBe("3")
    expect(notesItem.getAttribute("aria-posinset")).toBe("2")
    expect(notesItem.getAttribute("aria-expanded")).toBe("true")

    const readmeItem = within(tree).getByRole("treeitem", {
      name: "Open README.md",
    })
    expect(readmeItem.getAttribute("aria-level")).toBe("1")
    expect(readmeItem.getAttribute("aria-setsize")).toBe("3")
    expect(readmeItem.getAttribute("aria-posinset")).toBe("3")
    expect(readmeItem.hasAttribute("aria-expanded")).toBe(false)

    // Level 2 siblings under chapters: vol01 (1/3), empty-sub (2/3), ch03.md (3/3)
    const vol01Item = within(tree).getByRole("treeitem", { name: "vol01" })
    expect(vol01Item.getAttribute("aria-level")).toBe("2")
    expect(vol01Item.getAttribute("aria-setsize")).toBe("3")
    expect(vol01Item.getAttribute("aria-posinset")).toBe("1")
    expect(vol01Item.getAttribute("aria-expanded")).toBe("true")

    const emptySubItem = within(tree).getByRole("treeitem", {
      name: "empty-sub",
    })
    expect(emptySubItem.getAttribute("aria-level")).toBe("2")
    expect(emptySubItem.getAttribute("aria-setsize")).toBe("3")
    expect(emptySubItem.getAttribute("aria-posinset")).toBe("2")
    expect(emptySubItem.getAttribute("aria-expanded")).toBe("false")

    const ch03Item = within(tree).getByRole("treeitem", {
      name: "Open chapters/ch03.md",
    })
    expect(ch03Item.getAttribute("aria-level")).toBe("2")
    expect(ch03Item.getAttribute("aria-setsize")).toBe("3")
    expect(ch03Item.getAttribute("aria-posinset")).toBe("3")
    expect(ch03Item.hasAttribute("aria-expanded")).toBe(false)

    // Level 3 siblings under chapters/vol01: ch01.md (1/2), ch02.md (2/2)
    const ch01Item = within(tree).getByRole("treeitem", {
      name: "Open chapters/vol01/ch01.md",
    })
    expect(ch01Item.getAttribute("aria-level")).toBe("3")
    expect(ch01Item.getAttribute("aria-setsize")).toBe("2")
    expect(ch01Item.getAttribute("aria-posinset")).toBe("1")
    expect(ch01Item.hasAttribute("aria-expanded")).toBe(false)
    expect(ch01Item.getAttribute("aria-current")).toBe("page")

    const ch02Item = within(tree).getByRole("treeitem", {
      name: "Open chapters/vol01/ch02.md",
    })
    expect(ch02Item.getAttribute("aria-level")).toBe("3")
    expect(ch02Item.getAttribute("aria-setsize")).toBe("2")
    expect(ch02Item.getAttribute("aria-posinset")).toBe("2")
    expect(ch02Item.hasAttribute("aria-expanded")).toBe(false)
  })

  test("handles ArrowRight/ArrowLeft expand, collapse, child/parent navigation, and no-op edge cases", () => {
    render(
      <ExplorerVaultTree
        tree={makeNestedTree()}
        activeDocPath="chapters/vol01/ch01.md"
        onSelectDoc={vi.fn()}
      />
    )

    const tree = screen.getByRole("tree", { name: "Vault Explorer" })
    const chaptersItem = within(tree).getByRole("treeitem", { name: "chapters" })

    act(() => {
      chaptersItem.focus()
    })
    expect(document.activeElement).toBe(chaptersItem)

    // ArrowLeft on expanded folder -> collapses it and keeps focus on folder
    fireEvent.keyDown(chaptersItem, { key: "ArrowLeft" })
    expect(chaptersItem.getAttribute("aria-expanded")).toBe("false")
    expect(document.activeElement).toBe(chaptersItem)
    expect(within(tree).queryByRole("treeitem", { name: "vol01" })).toBeNull()

    // ArrowLeft on collapsed root folder -> no-op, focus stays on chapters
    const rootLeftEvent = new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      chaptersItem.dispatchEvent(rootLeftEvent)
    })
    expect(rootLeftEvent.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(chaptersItem)

    // ArrowRight on collapsed folder -> expands it and keeps focus on folder
    fireEvent.keyDown(chaptersItem, { key: "ArrowRight" })
    expect(chaptersItem.getAttribute("aria-expanded")).toBe("true")
    expect(document.activeElement).toBe(chaptersItem)
    const vol01Item = within(tree).getByRole("treeitem", { name: "vol01" })
    expect(vol01Item).toBeTruthy()

    // ArrowRight on expanded folder -> focuses first child (vol01)
    fireEvent.keyDown(chaptersItem, { key: "ArrowRight" })
    expect(document.activeElement).toBe(vol01Item)

    // ArrowRight on expanded vol01 -> focuses ch01.md
    fireEvent.keyDown(vol01Item, { key: "ArrowRight" })
    const ch01Item = within(tree).getByRole("treeitem", {
      name: "Open chapters/vol01/ch01.md",
    })
    expect(document.activeElement).toBe(ch01Item)

    // ArrowRight on file -> no-op with preventDefault
    const fileRightEvent = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      ch01Item.dispatchEvent(fileRightEvent)
    })
    expect(fileRightEvent.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(ch01Item)

    // ArrowLeft on file -> focuses parent folder (vol01)
    fireEvent.keyDown(ch01Item, { key: "ArrowLeft" })
    expect(document.activeElement).toBe(vol01Item)

    // ArrowLeft on expanded vol01 -> collapses vol01, keeps focus on vol01
    fireEvent.keyDown(vol01Item, { key: "ArrowLeft" })
    expect(vol01Item.getAttribute("aria-expanded")).toBe("false")
    expect(document.activeElement).toBe(vol01Item)

    // ArrowLeft on collapsed nested folder -> focuses parent folder (chapters)
    fireEvent.keyDown(vol01Item, { key: "ArrowLeft" })
    expect(document.activeElement).toBe(chaptersItem)

    // ArrowRight on expanded empty folder -> no-op (does not jump to sibling)
    const emptySubItem = within(tree).getByRole("treeitem", {
      name: "empty-sub",
    })
    act(() => {
      emptySubItem.focus()
    })
    fireEvent.keyDown(emptySubItem, { key: "ArrowRight" })
    expect(emptySubItem.getAttribute("aria-expanded")).toBe("true")
    expect(document.activeElement).toBe(emptySubItem)

    const emptyRightEvent = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      bubbles: true,
      cancelable: true,
    })
    act(() => {
      emptySubItem.dispatchEvent(emptyRightEvent)
    })
    expect(emptyRightEvent.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(emptySubItem)
  })

  test("ArrowLeft from a deep child jumps to an offscreen parent folder via focusIndex", async () => {
    render(
      <ExplorerVaultTree
        tree={makeLargeSingleFolderTree(120)}
        activeDocPath="chapters/ch0001.md"
        onSelectDoc={vi.fn()}
      />
    )

    const tree = screen.getByRole("tree", { name: "Vault Explorer" })
    const chaptersItem = within(tree).getByRole("treeitem", { name: "chapters" })
    act(() => {
      chaptersItem.focus()
    })

    // Jump to the last file (index 120, ch0120.md) so the parent folder at index 0 scrolls offscreen
    fireEvent.keyDown(chaptersItem, { key: "End" })
    const lastFile = document.activeElement as HTMLElement
    expect(lastFile.getAttribute("aria-label")).toBe("Open chapters/ch0120.md")
    expect(lastFile.getAttribute("aria-level")).toBe("2")
    expect(lastFile.getAttribute("aria-setsize")).toBe("120")
    expect(lastFile.getAttribute("aria-posinset")).toBe("120")
    expect(lastFile.hasAttribute("aria-expanded")).toBe(false)

    // Confirm parent folder is currently unmounted (offscreen)
    expect(within(tree).queryByRole("treeitem", { name: "chapters" })).toBeNull()

    // ArrowLeft from deep offscreen child scrolls back and focuses parent folder
    fireEvent.keyDown(lastFile, { key: "ArrowLeft" })
    const remountedParent = within(tree).getByRole("treeitem", {
      name: "chapters",
    })
    expect(document.activeElement).toBe(remountedParent)
    expect(remountedParent.tabIndex).toBe(0)
    expect(remountedParent.getAttribute("aria-expanded")).toBe("true")
  })

  test("supports Enter and Space keyboard activation on folder and file treeitems", async () => {
    const user = userEvent.setup()
    const onSelectDoc = vi.fn()
    render(
      <ExplorerVaultTree
        tree={makeNestedTree()}
        activeDocPath="chapters/vol01/ch01.md"
        onSelectDoc={onSelectDoc}
      />
    )

    const tree = screen.getByRole("tree", { name: "Vault Explorer" })
    const notesFolder = within(tree).getByRole("treeitem", { name: "notes" })

    act(() => {
      notesFolder.focus()
    })
    expect(notesFolder.getAttribute("aria-expanded")).toBe("true")

    await user.keyboard("{Enter}")
    expect(notesFolder.getAttribute("aria-expanded")).toBe("false")

    await user.keyboard(" ")
    expect(notesFolder.getAttribute("aria-expanded")).toBe("true")

    const glossaryFile = within(tree).getByRole("treeitem", {
      name: "Open notes/glossary.md",
    })
    act(() => {
      glossaryFile.focus()
    })

    await user.keyboard("{Enter}")
    expect(onSelectDoc).toHaveBeenCalledTimes(1)
    expect(onSelectDoc).toHaveBeenLastCalledWith("notes/glossary.md")

    await user.keyboard(" ")
    expect(onSelectDoc).toHaveBeenCalledTimes(2)
    expect(onSelectDoc).toHaveBeenLastCalledWith("notes/glossary.md")
  })

  test("preserves focus on collapsed parent folder instead of dropping to document.body when collapsing a folder containing focus", () => {
    render(
      <ExplorerVaultTree
        tree={makeNestedTree()}
        activeDocPath="chapters/vol01/ch01.md"
        onSelectDoc={vi.fn()}
      />
    )

    const tree = screen.getByRole("tree", { name: "Vault Explorer" })
    const chaptersFolder = within(tree).getByRole("treeitem", {
      name: "chapters",
    })
    const ch01File = within(tree).getByRole("treeitem", {
      name: "Open chapters/vol01/ch01.md",
    })

    // Focus deeply nested descendant
    act(() => {
      ch01File.focus()
    })
    expect(document.activeElement).toBe(ch01File)

    // Collapse ancestor folder while focus is on descendant (fireEvent.click does not move focus first)
    fireEvent.click(chaptersFolder)

    expect(chaptersFolder.getAttribute("aria-expanded")).toBe("false")
    expect(document.activeElement).toBe(chaptersFolder)
    expect(document.activeElement).not.toBe(document.body)
    expect(chaptersFolder.tabIndex).toBe(0)
  })

  test("preserves focus on collapsed parent folder when a pinned deep descendant is focused across scroll", async () => {
    const { container } = render(
      <ExplorerVaultTree
        tree={makeLargeSingleFolderTree(120)}
        activeDocPath="chapters/ch0001.md"
        onSelectDoc={vi.fn()}
      />
    )

    const tree = screen.getByRole("tree", { name: "Vault Explorer" })
    const chaptersFolder = within(tree).getByRole("treeitem", {
      name: "chapters",
    })
    act(() => {
      chaptersFolder.focus()
    })

    // Move focus to last file (index 120)
    fireEvent.keyDown(chaptersFolder, { key: "End" })
    const deepChild = document.activeElement as HTMLElement
    expect(deepChild.getAttribute("aria-label")).toBe("Open chapters/ch0120.md")

    // Scroll back to top: chapters mounts at index 0 while ch0120 stays pinned as document.activeElement
    const scroller = container.querySelector<HTMLElement>(".havoc-tree")!
    fireEvent.scroll(scroller, { target: { scrollTop: 0 } })
    await flushAnimationFrame()

    const mountedChapters = within(tree).getByRole("treeitem", {
      name: "chapters",
    })
    expect(document.activeElement).toBe(deepChild)

    // Collapsing chapters must transfer focus to chapters via focusIndex(0) and never drop to document.body
    fireEvent.click(mountedChapters)
    expect(mountedChapters.getAttribute("aria-expanded")).toBe("false")
    expect(document.activeElement).toBe(mountedChapters)
    expect(document.activeElement).not.toBe(document.body)
    expect(mountedChapters.tabIndex).toBe(0)
  })
})

describe("Issue #97: SearchPanel list semantics and Label in Name path context", () => {
  test("exposes named role=list, role=listitem with full-set aria-setsize/posinset, and path-bound match names after scrolling past file header", async () => {
    // 1 file with 60 matches -> 61 flat rows (index 0 is file header, indices 1..60 are matches)
    const results = makeSearchResults(1, 60)
    const api = {
      searchVault: vi.fn().mockResolvedValue(results),
    } as unknown as ApiClient

    const { container } = render(
      <SearchPanel api={api} onSelectDoc={vi.fn()} />
    )

    const input = screen.getByLabelText("Search Vault")
    fireEvent.input(input, { target: { value: "Dialogue" } })
    fireEvent.keyDown(input, { key: "Enter" })

    await waitFor(() => {
      expect(container.querySelector('[role="status"]')?.textContent).toBe(
        "60 matches in 1 file"
      )
    })

    const list = screen.getByRole("list", { name: "Search results" })
    const initialItems = within(list).getAllByRole("listitem")
    expect(initialItems.length).toBeGreaterThan(0)
    expect(initialItems.length).toBeLessThan(40)

    // File header row (index 0) and match rows carry aria-setsize=61 and true 1-based aria-posinset
    expect(initialItems[0].getAttribute("aria-setsize")).toBe("61")
    expect(initialItems[0].getAttribute("aria-posinset")).toBe("1")
    expect(initialItems[0].textContent).toContain("chapters/ch0001.md")

    const firstMatchBtn = within(initialItems[1]).getByRole("button")
    expect(initialItems[1].getAttribute("aria-setsize")).toBe("61")
    expect(initialItems[1].getAttribute("aria-posinset")).toBe("2")
    expect(
      within(list).getByRole("button", {
        name: "1 Dialogue line 1 in chapter 0001 — in chapters/ch0001.md",
      })
    ).toBe(firstMatchBtn)

    // Scroll deep so the file header row (index 0) unmounts from the virtual window
    const scroller = container.querySelector<HTMLElement>(".overflow-y-auto")!
    fireEvent.scroll(scroller, { target: { scrollTop: 40 * 32 } })
    await flushAnimationFrame()

    // File header at posinset=1 is no longer mounted, yet match rows still expose setsize=61 and parent path in accessible name
    const scrolledItems = within(list).getAllByRole("listitem")
    expect(scrolledItems.length).toBeGreaterThan(0)
    expect(scrolledItems.length).toBeLessThan(40)
    expect(
      scrolledItems.some((item) => item.getAttribute("aria-posinset") === "1")
    ).toBe(false)

    for (const item of scrolledItems) {
      expect(item.getAttribute("aria-setsize")).toBe("61")
      const btn = item.querySelector<HTMLButtonElement>(
        "button[data-virtual-index]"
      )!
      const idx = Number(btn.getAttribute("data-virtual-index"))
      expect(item.getAttribute("aria-posinset")).toBe(String(idx + 1))
    }

    // Match 45 is at flat row index 45 (line = 44 * 4 + 1 = 177)
    const deepMatchBtn = within(list).getByRole("button", {
      name: /^177 Dialogue line 45 in chapter 0001.*chapters\/ch0001\.md$/,
    })
    expect(deepMatchBtn).toBeTruthy()
  })
})

describe("Issue #97: ValidatorPanel named list semantics", () => {
  test("exposes ul[aria-label='Validation problems'] with full-set aria-setsize/posinset under scroll", async () => {
    const issues = makeIssues(120)
    const pluginApi = {
      listPluginConfigs: async () => [],
      savePluginConfig: async () => {},
    } as unknown as ApiClient

    const { container } = render(
      <PluginProvider initialPlugins={[]} api={pluginApi}>
        <ValidatorPanel
          issues={issues}
          inspectorContext={{} as never}
          onSelectDoc={vi.fn()}
        />
      </PluginProvider>
    )

    const list = screen.getByRole("list", { name: "Validation problems" })
    expect(list.tagName).toBe("UL")

    const scroller = container.querySelector<HTMLElement>(".overflow-y-auto")!
    fireEvent.scroll(scroller, { target: { scrollTop: 75 * 40 } })
    await flushAnimationFrame()

    const listItems = within(list).getAllByRole("listitem")
    expect(listItems.length).toBeGreaterThan(0)
    expect(listItems.length).toBeLessThan(40)
    for (const li of listItems) {
      const btn = li.querySelector<HTMLButtonElement>(
        "button[data-virtual-index]"
      )!
      const idx = Number(btn.getAttribute("data-virtual-index"))
      expect(li.getAttribute("aria-setsize")).toBe("120")
      expect(li.getAttribute("aria-posinset")).toBe(String(idx + 1))
    }
  })
})

describe("Issue #97: OutlinePanel list semantics, Label in Name, and aria-current", () => {
  test("exposes named role=list, role=listitem with full-set aria-setsize/posinset under scroll, and preserves Label in Name and aria-current=location", async () => {
    const outline = makeOutline(120)
    const { container } = render(
      <OutlinePanel
        outline={outline}
        activeBlockId="p01_003"
        onJumpToOutline={vi.fn()}
      />
    )

    const list = screen.getByRole("list", { name: "Document outline" })
    const initialItems = within(list).getAllByRole("listitem")
    expect(initialItems.length).toBeGreaterThan(0)
    expect(initialItems.length).toBeLessThan(40)

    for (const item of initialItems) {
      const btn = item.querySelector<HTMLButtonElement>(
        "button[data-virtual-index]"
      )!
      const idx = Number(btn.getAttribute("data-virtual-index"))
      expect(item.getAttribute("aria-setsize")).toBe("120")
      expect(item.getAttribute("aria-posinset")).toBe(String(idx + 1))
    }

    // Active outline row preserves formatLabelInName and aria-current="location"
    const activeBtn = within(list).getByRole("button", {
      name: "Section 3 :12, Jump to outline",
    })
    expect(activeBtn.getAttribute("aria-current")).toBe("location")

    // Scroll deep and verify listitem posinset/setsize track full 120-item outline
    const scroller = container.querySelector<HTMLElement>(".havoc-tree")!
    fireEvent.scroll(scroller, { target: { scrollTop: 80 * 24 } })
    await flushAnimationFrame()

    const scrolledItems = within(list).getAllByRole("listitem")
    expect(scrolledItems.length).toBeGreaterThan(0)
    expect(scrolledItems.length).toBeLessThan(40)
    const posinsets = scrolledItems.map((item) => {
      const btn = item.querySelector<HTMLButtonElement>(
        "button[data-virtual-index]"
      )!
      const idx = Number(btn.getAttribute("data-virtual-index"))
      expect(item.getAttribute("aria-setsize")).toBe("120")
      expect(item.getAttribute("aria-posinset")).toBe(String(idx + 1))
      return idx + 1
    })
    expect(Math.max(...posinsets)).toBeGreaterThan(70)
  })
})
