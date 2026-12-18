import { parseComicScript, parseTyperExport } from "@havoc/shared"
import { act, fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import * as React from "react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { EditorArea } from "../components/EditorArea"
import { SplitScriptEditor } from "../components/SplitScriptEditor"

const SAMPLE_PROFILE = parseTyperExport({
  profileName: "TestProfile",
  version: "3.0.1",
  folders: [{ id: "f1", name: "Dialogue", parentId: null, order: 0 }],
  styles: [
    {
      id: "s1",
      name: "[n] Normal",
      folder: "f1",
      prefixes: ["[n]"],
      prefixColor: "#FFF3B0",
      textProps: {
        layerText: {
          textStyleRange: [
            { textStyle: { fontName: "CCVictorySpeech", size: 20 } },
          ],
          paragraphStyleRange: [{ paragraphStyle: { alignment: "center" } }],
        },
      },
    },
    {
      id: "s2",
      name: "[hw] Handwriting",
      folder: "f1",
      prefixes: ["[hw]"],
      prefixColor: "#BAE6FD",
      textProps: {
        layerText: {
          textStyleRange: [
            { textStyle: { fontName: "SkippySharp", size: 24 } },
          ],
          paragraphStyleRange: [{ paragraphStyle: { alignment: "center" } }],
        },
      },
    },
  ],
})

const INITIAL_MD = `---
chapter: ch01
src: ja
tgt: vi
status: draft
---

## Page 01
![[p01.jpg]]

### p01_001 \`bubble\`
> テスト

[n]Xin chào
`

describe("SplitScriptEditor", () => {
  test("renders page image, edits TL, toggles #skip, and updates TypeR badge", async () => {
    const user = userEvent.setup()

    function Harness() {
      const [md, setMd] = React.useState(INITIAL_MD)
      const [activeBlock, setActiveBlock] = React.useState<string | null>(null)
      return (
        <div>
          <SplitScriptEditor
            markdown={md}
            onChange={setMd}
            activeProfile={SAMPLE_PROFILE}
            resolveAssetUrl={(ref) => `/api/assets/${ref}`}
            onUploadAsset={async (file) => ({
              path: `assets/${file.name}`,
              name: file.name,
            })}
            activeBlockId={activeBlock}
            onFocusBlock={setActiveBlock}
          />
          <pre data-testid="serialized">{md}</pre>
        </div>
      )
    }

    render(<Harness />)

    expect(screen.getByAltText("Page 01 (p01.jpg)")).toBeTruthy()
    expect(screen.getByText(/CCVictorySpeech \(20px\)/)).toBeTruthy()

    const tlInput = screen.getByLabelText<HTMLTextAreaElement>("TL for p01_001")
    await user.clear(tlInput)
    await user.type(tlInput, "[[hw]Viết tay")

    expect(screen.getByText(/SkippySharp \(24px\)/)).toBeTruthy()

    const skipSwitch = screen.getByRole("switch", { name: "Skip p01_001" })
    await user.click(skipSwitch)

    expect(screen.getByTestId("serialized").textContent).toContain(
      "### p01_001 `bubble` #skip"
    )
  })
})

describe("SplitScriptEditor tight pane height & sheet bounds (Issue #93)", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function installDesktopResizeObserver() {
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }))
    )

    const observers: Array<{
      cb: ResizeObserverCallback
      targets: Set<Element>
    }> = []

    class MockResizeObserver {
      private record: { cb: ResizeObserverCallback; targets: Set<Element> }
      constructor(cb: ResizeObserverCallback) {
        this.record = { cb, targets: new Set() }
        observers.push(this.record)
      }
      observe(target: Element) {
        this.record.targets.add(target)
      }
      unobserve(target: Element) {
        this.record.targets.delete(target)
      }
      disconnect() {
        this.record.targets.clear()
      }
    }

    vi.stubGlobal("ResizeObserver", MockResizeObserver)

    return {
      triggerHeight(target: Element, height: number) {
        act(() => {
          for (const rec of observers) {
            if (!rec.targets.has(target)) continue
            rec.cb(
              [
                {
                  target,
                  contentRect: { height } as DOMRectReadOnly,
                } as unknown as ResizeObserverEntry,
              ],
              {} as ResizeObserver
            )
          }
        })
      },
    }
  }

  const baseProps = {
    markdown: INITIAL_MD,
    onChange: () => {},
    activeProfile: SAMPLE_PROFILE,
    resolveAssetUrl: (ref: string) => `/api/assets/${ref}`,
    onUploadAsset: async (file: File) => ({
      path: `assets/${file.name}`,
      name: file.name,
    }),
    activeBlockId: null,
    onFocusBlock: () => {},
  }

  test("collapses desktop frontmatter into bounded Meta disclosure below 460px height while keeping two-pane split, and auto-expands on validation error or focusRequest", () => {
    const ro = installDesktopResizeObserver()

    const { rerender } = render(<SplitScriptEditor {...baseProps} />)

    const scriptPane = document.querySelector<HTMLElement>("[data-script-pane]")!
    expect(scriptPane).toBeTruthy()

    // Desktop default: expanded inline frontmatter bar, two-pane Resizable split, no mobile tab switcher
    expect(screen.getByLabelText("Chapter ID")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Meta" })).toBeNull()
    expect(screen.getByRole("separator", { name: "Resize image and script panes" })).toBeTruthy()

    // 0px unlaid-out measurement must not falsely collapse desktop frontmatter
    ro.triggerHeight(scriptPane, 0)
    expect(screen.getByLabelText("Chapter ID")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Meta" })).toBeNull()

    // Tight pane height (< 460px): collapses frontmatter into Meta disclosure while preserving desktop split
    ro.triggerHeight(scriptPane, 380)

    const metaBtn = screen.getByRole("button", { name: "Meta" })
    expect(metaBtn.getAttribute("aria-expanded")).toBe("false")
    expect(metaBtn.getAttribute("aria-controls")).toBeNull()
    expect(document.getElementById("compact-script-meta")).toBeNull()
    expect(screen.getByRole("separator", { name: "Resize image and script panes" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Script" })).toBeNull()
    expect(screen.queryByRole("button", { name: /^Scan \(/ })).toBeNull()

    // Toggle #compact-script-meta open and verify scroll bounds preserve the script scroll container
    fireEvent.click(metaBtn)
    expect(metaBtn.getAttribute("aria-expanded")).toBe("true")
    expect(metaBtn.getAttribute("aria-controls")).toBe("compact-script-meta")
    expect(metaBtn.textContent).toBe("Hide Meta")

    const metaPanel = document.getElementById("compact-script-meta")!
    expect(metaPanel).toBeTruthy()
    expect(metaPanel.className).toContain("overflow-y-auto")
    expect(metaPanel.className).toContain("min-h-0")
    expect(metaPanel.parentElement?.className).toContain("max-h-[55%]")
    expect(document.querySelector("[data-script-scroll-container]")).toBeTruthy()

    // Collapse again, then verify focusRequest.frontmatterField auto-opens Meta on tight desktop height
    fireEvent.click(metaBtn)
    expect(metaBtn.getAttribute("aria-expanded")).toBe("false")
    expect(document.getElementById("compact-script-meta")).toBeNull()

    rerender(
      <SplitScriptEditor
        {...baseProps}
        focusRequest={{ seq: 1, frontmatterField: "chapter" }}
      />
    )
    expect(metaBtn.getAttribute("aria-expanded")).toBe("true")
    expect(document.getElementById("compact-script-meta")).toBeTruthy()

    // Collapse again, then trigger a frontmatter validation error: Meta auto-opens to surface the error
    fireEvent.click(metaBtn)
    expect(metaBtn.getAttribute("aria-expanded")).toBe("false")
    expect(document.getElementById("compact-script-meta")).toBeNull()

    const invalidMd = INITIAL_MD.replace("chapter: ch01", 'chapter: ""')
    rerender(<SplitScriptEditor {...baseProps} markdown={invalidMd} />)

    expect(metaBtn.getAttribute("aria-expanded")).toBe("true")
    expect(metaBtn.getAttribute("aria-controls")).toBe("compact-script-meta")
    expect(document.getElementById("compact-script-meta")).toBeTruthy()
    expect(screen.getByText(/Enter a chapter ID/)).toBeTruthy()
  })

  test("keeps expanded inline desktop frontmatter bar at >= 480px height and respects hysteresis", () => {
    const ro = installDesktopResizeObserver()

    render(<SplitScriptEditor {...baseProps} />)

    const scriptPane = document.querySelector<HTMLElement>("[data-script-pane]")!
    expect(scriptPane).toBeTruthy()

    // Above threshold: keeps expanded inline desktop frontmatter bar
    ro.triggerHeight(scriptPane, 520)
    expect(screen.getByLabelText("Chapter ID")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Meta" })).toBeNull()

    // Drop below 460px: enters compact frontmatter
    ro.triggerHeight(scriptPane, 420)
    expect(screen.getByRole("button", { name: "Meta" })).toBeTruthy()

    // Within hysteresis band (460px..479px): stays compact
    ro.triggerHeight(scriptPane, 470)
    expect(screen.getByRole("button", { name: "Meta" })).toBeTruthy()

    // At or above 480px: restores expanded inline desktop frontmatter bar
    ro.triggerHeight(scriptPane, 480)
    expect(screen.getByLabelText("Chapter ID")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Meta" })).toBeNull()
  })

  test("EditorArea bounds .havoc-sheet height inside a flex-col pasteboard wrapper", () => {
    const parsedDoc = parseComicScript(INITIAL_MD)
    const richHandleRef = { current: null }

    const { container } = render(
      <EditorArea
        openDocPaths={["ch01.md"]}
        dirtyPaths={new Set()}
        activeDocPath="ch01.md"
        markdown={INITIAL_MD}
        parsedDoc={parsedDoc}
        mode="split"
        wordWrap={true}
        activeProfile={null}
        enableObsidian={false}
        extraActions={[]}
        splitPageIndex={0}
        splitZoom={100}
        onSplitPageIndexChange={() => {}}
        onSplitZoomChange={() => {}}
        richHandleRef={richHandleRef}
        onRichFormatState={() => {}}
        onSelectDoc={() => {}}
        onCloseDoc={() => {}}
        onChangeMarkdown={() => {}}
        onCursorChange={() => {}}
        onOpenWikilink={() => {}}
        resolveAssetUrl={(ref) => `/api/assets/${ref}`}
        onUploadAsset={async (file) => ({
          path: `assets/${file.name}`,
          name: file.name,
        })}
        onFocusBlock={() => {}}
        onNewScript={() => {}}
        onOpenCommandPalette={() => {}}
        onOpenQuickOpen={() => {}}
        onOpenSettings={() => {}}
      />
    )

    const sheet = container.querySelector<HTMLElement>(".havoc-sheet")!
    expect(sheet).toBeTruthy()
    expect(sheet.className).toContain("h-full")
    expect(sheet.className).toContain("min-h-[min(26rem,100%)]")
    expect(sheet.className).toContain("w-full")
    expect(sheet.className).not.toContain("h-[calc(100dvh-8.5rem)]")
    expect(sheet.parentElement?.className).toContain("flex")
    expect(sheet.parentElement?.className).toContain("flex-col")
  })
})
