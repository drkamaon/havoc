import { parseTyperExport } from "@havoc/shared"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import * as React from "react"
import { describe, expect, test } from "vitest"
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
