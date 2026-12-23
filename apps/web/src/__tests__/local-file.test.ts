import { expect, test } from "vitest"
import {
  LocalFileError,
  MAX_LOCAL_FILE_BYTES,
  pickLocalFileVaultPath,
  readLocalTextFile,
} from "../lib/localFile"

test("reads UTF-8 text", async () => {
  const f = new File(["# Xin chào\n"], "a.md")
  await expect(readLocalTextFile(f)).resolves.toBe("# Xin chào\n")
})

test("rejects binary (NUL bytes), invalid UTF-8 and oversized files", async () => {
  const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0])], "x.png")
  await expect(readLocalTextFile(png)).rejects.toBeInstanceOf(LocalFileError)
  const bad = new File([new Uint8Array([0xff, 0xfe, 0x41])], "bad.md")
  await expect(readLocalTextFile(bad)).rejects.toThrow(/UTF-8/)
  const big = new File(["x"], "big.md")
  Object.defineProperty(big, "size", { value: MAX_LOCAL_FILE_BYTES + 1 })
  await expect(readLocalTextFile(big)).rejects.toThrow(/too large/)
})

test("vault path: NFC, no leading dots, de-duplicated", () => {
  const tree = [
    { name: "chapters", path: "chapters", kind: "folder" as const, children: [
      { name: "a.md", path: "chapters/a.md", kind: "doc" as const },
    ] },
  ]
  expect(pickLocalFileVaultPath("a.md", tree)).toBe("chapters/a-2.md")
  expect(pickLocalFileVaultPath(".hidden.md", tree)).toBe("chapters/hidden.md")
  expect(pickLocalFileVaultPath("..", tree)).toBe("chapters/untitled.md")
  expect("chapters/" + "Vi\u0323\u0302".normalize("NFC")).toBe(
    pickLocalFileVaultPath("Vi\u0323\u0302.md", tree).replace(".md", "")
  )
})
