import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, test } from "vitest"
import { App } from "../App"
import { createHavocAgent } from "../agent"
import { createMemoryApiClient } from "../lib/api"

let approveConfirm = false
const agent = createHavocAgent(() => approveConfirm)

test("VS Code workbench controls are named and agent can operate tabs, themes, palette, extensions, and confirm gates", async () => {
  approveConfirm = false
  const api = createMemoryApiClient()
  render(<App apiClient={api} collabEnabled={false} />)

  expect(screen.queryByLabelText("Primary Side Bar")).toBeNull()
  expect(screen.queryByLabelText("Resize Secondary Side Bar")).toBeNull()
  expect(screen.getByLabelText("Status Bar").contains(screen.getByLabelText("Go Back"))).toBe(true)
  fireEvent.click(screen.getByText("New Comic Script"))
  expect(await screen.findByText("Create New Document")).toBeTruthy()
  fireEvent.click(screen.getByText("Cancel"))
  fireEvent.click(screen.getByLabelText("Toggle Primary Side Bar"))
  const startupExplorer = await agent.act({
    steps: [{ ref: "Activity: Explorer", action: "toggle" }],
  })
  expect(startupExplorer.ok, startupExplorer.error?.message).toBe(true)
  expect(screen.queryByLabelText("Editor Mode")).toBeNull()
  fireEvent.click(await screen.findByText("ch01.md"))

  await waitFor(() => {
    expect(screen.getByDisplayValue("ch01")).toBeTruthy()
  })

  const components = agent
    .snapshot()
    .filter(
      (entry) =>
        !entry.offPage &&
        entry.component !== "more" &&
        entry.component !== "closed"
    )

  for (const entry of components) {
    expect(
      entry.label,
      `${entry.component} ${entry.ref} has no accessible label`
    ).toBeTruthy()
  }

  const labels = components.map((entry) => entry.label)
  for (const expected of [
    "Open Command Palette",
    "Activity: Explorer",
    "Activity: Search",
    "Activity: Version Control",
    "Activity: Extensions",
    "Vault Explorer",
    "Editor Mode",
    "Script Status",
    "Save Snapshot",
    "Delete Document",
    "Open Settings",
  ]) {
    expect(labels, `${expected} missing from snapshot`).toContain(expected)
  }

  const richMode = await agent.act({
    steps: [{ ref: "Editor Mode", action: "setValue", args: ["Rich Text"] }],
  })
  expect(richMode.ok, richMode.error?.message).toBe(true)

  await waitFor(() => {
    const editor = screen.getByLabelText("Rich text editor")
    expect(editor.textContent).toContain("Page 01")
    expect(editor.textContent).toContain("Mày định làm thật đấy à?")
  })

  const modeAndStatus = await agent.act({
    steps: [
      { ref: "Editor Mode", action: "setValue", args: ["Split Script"] },
      { ref: "Script Status", action: "setValue", args: ["done"] },
      { ref: "Editor Mode", action: "setValue", args: ["Markdown"] },
    ],
  })
  expect(modeAndStatus.ok, modeAndStatus.error?.message).toBe(true)

  const markdownBox = screen.getByLabelText<HTMLTextAreaElement>(
    "Obsidian Markdown Source"
  )
  expect(markdownBox.value).toContain("status: done")

  const snapshotResult = await agent.act({
    steps: [
      { ref: "Save Snapshot", action: "press" },
      {
        ref: "Snapshot Message",
        action: "setValue",
        args: ["VS Code snapshot test"],
      },
      { ref: "Commit Snapshot", action: "press" },
    ],
  })
  expect(snapshotResult.ok, snapshotResult.error?.message).toBe(true)

  const revs = await api.listRevisions("chapters/ch01.md")
  expect(revs.some((r) => r.message === "VS Code snapshot test")).toBe(true)

  const extResult = await agent.act({
    steps: [
      { ref: "Activity: Extensions", action: "toggle" },
      { ref: "Legacy Script Importer", action: "toggle" },
    ],
  })
  expect(extResult.ok, extResult.error?.message).toBe(true)

  const settingsResult = await agent.act({
    steps: [
      { ref: "Open Settings", action: "press" },
      { ref: "Color Theme", action: "setValue", args: ["VS Code Dark Modern"] },
      { ref: "Workbench Settings", action: "press", args: ["Close Settings"] },
    ],
  })
  expect(settingsResult.ok, settingsResult.error?.message).toBe(true)
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark")

  const paletteResult = await agent.act({
    steps: [
      { ref: "Open Command Palette", action: "press" },
      {
        ref: "Command Palette Input",
        action: "setValue",
        args: ["Warm Espresso"],
      },
    ],
  })
  expect(paletteResult.ok, paletteResult.error?.message).toBe(true)
  await agent.act({
    steps: [{ ref: "Command Palette", action: "close" }],
  })

  await agent.act({
    steps: [{ ref: "Activity: Explorer", action: "toggle" }],
  })

  const deleteAttempt = {
    steps: [
      { ref: "Delete Document", action: "press", args: ["Confirm Delete"] },
    ],
  }
  const denied = await agent.act(deleteAttempt)
  expect(denied.ok).toBe(false)

  approveConfirm = true
  const confirmed = await agent.act(deleteAttempt)
  expect(confirmed.ok, confirmed.error?.message).toBe(true)

  await waitFor(() => {
    expect(screen.queryByDisplayValue("ch01")).toBeNull()
  })

  const closeTabResult = await agent.act({
    steps: [{ ref: "Close tab notes/welcome.md", action: "press" }],
  })
  expect(closeTabResult.ok, closeTabResult.error?.message).toBe(true)

  await waitFor(() => {
    expect(screen.getByText("Show All Commands")).toBeTruthy()
  })
}, 15_000)
