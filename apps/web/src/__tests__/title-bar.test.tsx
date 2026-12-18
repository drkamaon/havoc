import { render, screen } from "@testing-library/react"
import * as React from "react"
import { afterEach, expect, test, vi } from "vitest"
import { TitleBar, TitleBarMenus } from "../components/TitleBar"
import { defaultPanelLayout } from "../lib/panelLayout"

function setViewportWidth(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function renderTitleBar(overrides: Partial<React.ComponentProps<typeof TitleBar>> = {}) {
  const props: React.ComponentProps<typeof TitleBar> = {
    theme: "cutting-mat" as const,
    activeDocPath: "chapters/ch01.md",
    mode: "markdown" as const,
    cursorLine: 1,
    cursorCol: 1,
    pageIndex: 0,
    pageCount: 1,
    activeBlockId: null,
    issueCount: 0,
    syncStatus: "offline" as const,
    peers: [],
    notifications: [],
    canGoBack: false,
    canGoForward: false,
    panelLayout: defaultPanelLayout(),
    onMenuAction: () => {},
    onGoBack: () => {},
    onGoForward: () => {},
    onOpenQuickOpen: () => {},
    onClearNotifications: () => {},
    ...overrides,
  }
  return render(<TitleBar {...props} />)
}

test("TitleBar mounts only the desktop menubar tree at wide widths", () => {
  setViewportWidth(false)
  const { container } = renderTitleBar()
  expect(screen.queryByRole("menubar")).toBeTruthy()
  // The compact overflow tree is absent, not merely CSS-hidden.
  expect(screen.queryByLabelText("Application Menus")).toBeNull()
  expect(container.querySelector(".havoc-menubar-compact")).toBeNull()
})

test("TitleBar mounts only the compact menu tree below 640px", () => {
  setViewportWidth(true)
  const { container } = renderTitleBar()
  expect(screen.queryByRole("menubar")).toBeNull()
  expect(screen.getByLabelText("Application Menus")).toBeTruthy()
  expect(container.querySelector(".havoc-menubar-wide")).toBeNull()
})

test("TitleBar updates the cursor readout when cursor props change", () => {
  setViewportWidth(false)
  const { rerender } = renderTitleBar({ cursorLine: 1, cursorCol: 1 })
  const props: React.ComponentProps<typeof TitleBar> = {
    theme: "cutting-mat",
    activeDocPath: "chapters/ch01.md",
    mode: "markdown",
    cursorLine: 1,
    cursorCol: 1,
    pageIndex: 0,
    pageCount: 1,
    activeBlockId: null,
    issueCount: 0,
    syncStatus: "offline",
    peers: [],
    notifications: [],
    canGoBack: false,
    canGoForward: false,
    panelLayout: defaultPanelLayout(),
    onMenuAction: () => {},
    onGoBack: () => {},
    onGoForward: () => {},
    onOpenQuickOpen: () => {},
    onClearNotifications: () => {},
  }
  const readoutBefore = screen.getByTestId("cursor-readout").textContent
  expect(readoutBefore).toContain("Ln 1, Col 1")

  rerender(
    <TitleBar {...props} mode="markdown" cursorLine={42} cursorCol={7} />
  )
  expect(screen.getByTestId("cursor-readout").textContent).toContain(
    "Ln 42, Col 7"
  )
})

test("TitleBarMenus is memoized so identical props do not re-render menu items", () => {
  setViewportWidth(false)
  // Count property reads on the layout prop: a memo bailout means the child
  // body never runs, so it cannot touch its props again.
  let reads = 0
  const layout = defaultPanelLayout()
  const proxied = new Proxy(layout, {
    get(target, prop, receiver) {
      reads += 1
      return Reflect.get(target, prop, receiver)
    },
  })
  const props: React.ComponentProps<typeof TitleBarMenus> = {
    compact: false,
    theme: "cutting-mat",
    mode: "markdown",
    hasActiveDoc: true,
    hasActiveBlock: false,
    panelLayout: proxied,
    onMenuAction: () => {},
  }
  const { rerender } = render(<TitleBarMenus {...props} />)
  const readsAfterMount = reads
  expect(readsAfterMount).toBeGreaterThan(0)

  rerender(<TitleBarMenus {...props} />)
  expect(reads).toBe(readsAfterMount)
  expect(TitleBarMenus.$$typeof).toBe(Symbol.for("react.memo"))
})

test("TitleBar keeps the menubar DOM node stable while the readout updates", () => {
  setViewportWidth(false)
  const { rerender } = renderTitleBar({ cursorLine: 1, cursorCol: 1 })
  const menubar = screen.getByRole("menubar")
  const trigger = screen.getByText("File")

  rerender(
    <TitleBar
      theme="cutting-mat"
      activeDocPath="chapters/ch01.md"
      mode="markdown"
      cursorLine={9}
      cursorCol={3}
      pageIndex={0}
      pageCount={1}
      activeBlockId={null}
      issueCount={0}
      syncStatus="offline"
      peers={[]}
      notifications={[]}
      canGoBack={false}
      canGoForward={false}
      panelLayout={defaultPanelLayout()}
      onMenuAction={() => {}}
      onGoBack={() => {}}
      onGoForward={() => {}}
      onOpenQuickOpen={() => {}}
      onClearNotifications={() => {}}
    />
  )

  expect(screen.getByRole("menubar")).toBe(menubar)
  expect(screen.getByText("File")).toBe(trigger)
  expect(screen.getByTestId("cursor-readout").textContent).toContain(
    "Ln 9, Col 3"
  )
})

test("TitleBar renders cursor readout in a non-live span with sr-only prefix and omits it without an active document", () => {
  setViewportWidth(false)
  const { rerender } = renderTitleBar({
    activeDocPath: null,
    cursorLine: 2,
    cursorCol: 5,
  })
  expect(screen.queryByTestId("cursor-readout")).toBeNull()

  rerender(
    <TitleBar
      theme="cutting-mat"
      activeDocPath="chapters/ch01.md"
      mode="markdown"
      cursorLine={2}
      cursorCol={5}
      pageIndex={0}
      pageCount={1}
      activeBlockId={null}
      issueCount={0}
      syncStatus="offline"
      peers={[]}
      notifications={[]}
      canGoBack={false}
      canGoForward={false}
      panelLayout={defaultPanelLayout()}
      onMenuAction={() => {}}
      onGoBack={() => {}}
      onGoForward={() => {}}
      onOpenQuickOpen={() => {}}
      onClearNotifications={() => {}}
    />
  )

  const readout = screen.getByTestId("cursor-readout")
  expect(readout.tagName).toBe("SPAN")
  expect(readout.getAttribute("role")).toBeNull()
  expect(readout.getAttribute("aria-live")).toBeNull()
  expect(readout.getAttribute("aria-label")).toBeNull()
  expect(readout.querySelector(".sr-only")?.textContent).toBe("Cursor position: ")
  expect(readout.querySelector("span:not(.sr-only)")?.textContent).toBe(
    "Ln 2, Col 5"
  )
})

test("TitleBar exposes a pressed state on the Proof Validator stamp", () => {
  setViewportWidth(false)
  const layout = defaultPanelLayout()
  layout.left.activeId = "validator"
  renderTitleBar({ panelLayout: layout, issueCount: 2 })
  const stamp = screen.getByLabelText(/2 FLAGS/i)
  expect(stamp.getAttribute("aria-pressed")).toBe("true")
})
