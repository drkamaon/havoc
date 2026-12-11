import type { HavocWebPlugin } from "./registry"

export const obsidianPlugin: HavocWebPlugin = {
  manifest: {
    id: "obsidian-markdown",
    name: "Obsidian Markdown",
    version: "1.0.0",
    description:
      "Enables [[wikilinks]], ![[embeds]], and %% comments %% in the Lexical rich-text editor.",
    builtIn: true,
  },
  defaultEnabled: true,
}
