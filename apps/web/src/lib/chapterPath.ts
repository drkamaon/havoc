import type { VaultTreeNode } from "./api"

export function suggestChapterPath(tree: VaultTreeNode[]): string {
  const chapters = tree.find((node) => node.path.toLowerCase() === "chapters")
  const occupied = new Set(chapters?.children?.map((node) => node.path.toLowerCase()))
  for (let number = 1; ; number++) {
    const path = "chapters/ch" + String(number).padStart(2, "0") + ".md"
    if (!occupied.has(path)) return path
  }
}
