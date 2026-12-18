import { act, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import * as React from "react"
import { afterEach, expect, test, vi } from "vitest"
import { TitleBar, TitleBarMenus } from "../components/TitleBar"
import type { NotificationEntry } from "../components/types"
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

const SAMPLE_NOTIFICATIONS: NotificationEntry[] = [
  {
    id: "notif-1",
    title: "Export completed",
    description: "TypeR script exported.",
    timestamp: 1_700_000_000_000,
  },
  {
    id: "notif-2",
    title: "Snapshot saved",
    timestamp: 1_700_000_005_000,
  },
]

function StatefulNotificationsTitleBar({
  initialNotifications,
  onClearSpy,
  externalPushRef,
  externalClearRef,
}: {
  initialNotifications: NotificationEntry[]
  onClearSpy?: () => void
  externalPushRef?: React.MutableRefObject<((entry: NotificationEntry) => void) | null>
  externalClearRef?: React.MutableRefObject<(() => void) | null>
}) {
  const [notifications, setNotifications] =
    React.useState<NotificationEntry[]>(initialNotifications)

  React.useEffect(() => {
    if (externalPushRef) {
      externalPushRef.current = (entry) =>
        setNotifications((prev) => [entry, ...prev])
    }
    if (externalClearRef) {
      externalClearRef.current = () => setNotifications([])
    }
    return () => {
      if (externalPushRef) externalPushRef.current = null
      if (externalClearRef) externalClearRef.current = null
    }
  }, [externalPushRef, externalClearRef])

  return (
    <TitleBar
      theme="cutting-mat"
      activeDocPath="chapters/ch01.md"
      mode="markdown"
      cursorLine={1}
      cursorCol={1}
      pageIndex={0}
      pageCount={1}
      activeBlockId={null}
      issueCount={0}
      syncStatus="offline"
      peers={[]}
      notifications={notifications}
      canGoBack={false}
      canGoForward={false}
      panelLayout={defaultPanelLayout()}
      onMenuAction={() => {}}
      onGoBack={() => {}}
      onGoForward={() => {}}
      onOpenQuickOpen={() => {}}
      onClearNotifications={() => {
        onClearSpy?.()
        setNotifications([])
      }}
    />
  )
}

test("Notifications popover pre-mounts an empty polite status live region for both populated and empty states", async () => {
  setViewportWidth(false)
  const user = userEvent.setup()

  const { unmount } = renderTitleBar({ notifications: SAMPLE_NOTIFICATIONS })
  await user.click(screen.getByRole("button", { name: /2.*Notifications/i }))

  const populatedDialog = screen.getByRole("dialog", { name: "Notifications" })
  const populatedStatus = within(populatedDialog).getByRole("status")
  expect(populatedStatus.getAttribute("aria-live")).toBe("polite")
  expect(populatedStatus.getAttribute("aria-atomic")).toBe("true")
  expect(populatedStatus.className).toContain("sr-only")
  expect(populatedStatus.hasAttribute("hidden")).toBe(false)
  expect(populatedStatus.textContent).toBe("")
  unmount()

  renderTitleBar({ notifications: [] })
  await user.click(screen.getByRole("button", { name: "Notifications (0)" }))

  const emptyDialog = screen.getByRole("dialog", { name: "Notifications" })
  const emptyStatus = within(emptyDialog).getByRole("status")
  expect(emptyStatus.getAttribute("aria-live")).toBe("polite")
  expect(emptyStatus.getAttribute("aria-atomic")).toBe("true")
  expect(emptyStatus.className).toContain("sr-only")
  expect(emptyStatus.hasAttribute("hidden")).toBe(false)
  expect(emptyStatus.textContent).toBe("")
})

test("Activating Clear All keeps focus on Close Notifications and announces cleared status in the pre-mounted live region", async () => {
  setViewportWidth(false)
  const user = userEvent.setup()
  const onClearSpy = vi.fn()

  render(
    <StatefulNotificationsTitleBar
      initialNotifications={SAMPLE_NOTIFICATIONS}
      onClearSpy={onClearSpy}
    />
  )

  await user.click(screen.getByRole("button", { name: /2.*Notifications/i }))
  const dialog = screen.getByRole("dialog", { name: "Notifications" })
  const statusNode = within(dialog).getByRole("status")
  expect(statusNode.textContent).toBe("")

  const clearButton = within(dialog).getByRole("button", { name: "Clear All" })
  const closeButton = within(dialog).getByRole("button", {
    name: "Close Notifications",
  })

  await user.click(clearButton)

  expect(onClearSpy).toHaveBeenCalledTimes(1)
  expect(within(dialog).queryByRole("button", { name: "Clear All" })).toBeNull()
  expect(screen.getByRole("dialog", { name: "Notifications" })).toBe(dialog)
  expect(document.activeElement).toBe(closeButton)
  expect(document.activeElement).not.toBe(document.body)
  expect(within(dialog).getByRole("status")).toBe(statusNode)
  expect(statusNode.textContent).toBe(
    "Notifications cleared. No new notifications."
  )
})

test("Keyboard activation of Clear All transfers focus to Close Notifications and closing/reopening resets the status announcement", async () => {
  setViewportWidth(false)
  const user = userEvent.setup()

  render(
    <StatefulNotificationsTitleBar initialNotifications={SAMPLE_NOTIFICATIONS} />
  )

  await user.click(screen.getByRole("button", { name: /2.*Notifications/i }))
  const dialog = screen.getByRole("dialog", { name: "Notifications" })
  const statusNode = within(dialog).getByRole("status")
  const clearButton = within(dialog).getByRole("button", { name: "Clear All" })
  const closeButton = within(dialog).getByRole("button", {
    name: "Close Notifications",
  })

  act(() => {
    clearButton.focus()
  })
  await user.keyboard("{Enter}")

  expect(document.activeElement).toBe(closeButton)
  expect(statusNode.textContent).toBe(
    "Notifications cleared. No new notifications."
  )

  // Closing and re-opening an empty popover must not replay stale clear text.
  await user.click(closeButton)
  expect(screen.queryByRole("dialog", { name: "Notifications" })).toBeNull()

  await user.click(screen.getByRole("button", { name: "Notifications (0)" }))
  const reopenedDialog = screen.getByRole("dialog", { name: "Notifications" })
  const reopenedStatus = within(reopenedDialog).getByRole("status")
  expect(reopenedStatus.textContent).toBe("")
})

test("Receiving new notifications resets the cleared status announcement and external clear while closed does not move focus", async () => {
  setViewportWidth(false)
  const user = userEvent.setup()
  const pushRef: React.MutableRefObject<((entry: NotificationEntry) => void) | null> =
    { current: null }
  const clearRef: React.MutableRefObject<(() => void) | null> = { current: null }

  render(
    <StatefulNotificationsTitleBar
      initialNotifications={SAMPLE_NOTIFICATIONS}
      externalPushRef={pushRef}
      externalClearRef={clearRef}
    />
  )

  await user.click(screen.getByRole("button", { name: /2.*Notifications/i }))
  const dialog = screen.getByRole("dialog", { name: "Notifications" })
  const statusNode = within(dialog).getByRole("status")

  await user.click(within(dialog).getByRole("button", { name: "Clear All" }))
  expect(statusNode.textContent).toBe(
    "Notifications cleared. No new notifications."
  )

  act(() => {
    pushRef.current?.({
      id: "notif-3",
      title: "New validation notice",
      timestamp: 1_700_000_010_000,
    })
  })

  expect(within(dialog).getByRole("status")).toBe(statusNode)
  expect(statusNode.textContent).toBe("")
  expect(within(dialog).getByRole("button", { name: "Clear All" })).toBeTruthy()

  // Close popover, focus an outside control, then clear notifications externally.
  await user.keyboard("{Escape}")
  expect(screen.queryByRole("dialog", { name: "Notifications" })).toBeNull()

  const searchButton = screen.getByRole("button", {
    name: "Open Command Palette",
  })
  act(() => {
    searchButton.focus()
  })
  expect(document.activeElement).toBe(searchButton)

  act(() => {
    clearRef.current?.()
  })

  expect(document.activeElement).toBe(searchButton)
  expect(screen.queryByRole("dialog", { name: "Notifications" })).toBeNull()
})
