# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Scanlators, translators, proofreaders, and typesetters working at desktop monitors on multi-page comic/manga chapters (often 20+ pages per chapter), switching rapidly between raw page images, OCR source text, translation dialogue blocks, translator notes, and export checks.

## Product Purpose

Havoc is a web-based comic-script studio and Obsidian-compatible Markdown workbench. It lets teams author, proofread, validate, and collaborate on single-file `.md` comic scripts alongside manga page images without line-number alignment drift, then export directly to TypeR `.txt` scripts and `.jsonl` training datasets.

Success means a translator or typesetter stays focused on the active chapter and manga page with fast keyboard access, zero layout thrash when inspecting reference panels, and immediate access to common file/edit/formatting actions.

## Positioning

Unlike generic Markdown editors or IDE clones, Havoc treats the `.spec/script_format.md` comic script contract as first-class material—pairing page scans with structured `###` dialogue blocks (`bubble`/`free`, `#skip`, `%%` notes), TypeR style prefixes, live Yjs collaboration, and dataset validation inside a utility-first pasteboard-canvas workbench.

## Operating Context

- Desktop-first browser application (`apps/web`) backed by `@havoc/server` (vault API, SQLite revisions, Yjs WebSocket sync) and `@havoc/shared` (parser, serializer, validator, TypeR exporter, dataset extractor).
- Daily workflow spans three editing modes over the same document: Split Script (manga page viewer + structured SRC/TL blocks), Lexical Rich Editor (Obsidian Markdown + wikilinks/embeds/comments), and raw Markdown Code view.
- Long evening/focused editing sessions where fast keyboard shortcuts and low-friction utility controls matter more than decorative chrome.

## Capabilities and Constraints

- **Shell architecture (confirmed):**
  - Full-bleed calm pasteboard canvas with a centered main editor window on top (Split Script, Lexical Rich, and Markdown modes all remain inside this main window).
  - Compact top utility bar (IrfanView-inspired menu bar + dense single-row toolbar) housing common file/edit/navigation actions plus contextual text/script formatting when editing.
  - Configurable left and right side icon rails controlling panels; panels can be moved between left and right sides. Default split: Left = Vault/Project panels (Explorer, Search, VCS/History), Right = Active-Document panels (Validator, TypeR, Outline, Collab, Dataset).
  - Panels support both floating overlay mode (default—opens over canvas margins without shifting the centered editor) and docked-pushing mode (pins into layout and resizes the editor area).
  - Legacy VS Code-style bottom panel (`BottomPanel.tsx`) and bottom status bar (`StatusBar.tsx`) are absorbed into the side panels and top bar.
- **Technical constraints:**
  - Built on React 19, TypeScript, Vite, Tailwind CSS v4, Lexical, Yjs, and `@ui-sdk/react` / `@ui-sdk/core` primitives (must follow `ui-sdk` rules; do not hand-roll widgets `@ui-sdk/react` ships).
  - `.spec/` is read-only reference material; script parsing, serialization, validation, and TypeR export parity must remain intact.
  - No image generation tooling is enabled in this environment; surfaces follow the code-first build path.

## Evidence on Hand

- Live specification: `.spec/script_format.md` and `.spec/demo/` (legacy and v3 TypeR export JSON profiles, demo scripts/images).
- Vault fixtures: `vault/chapters/ch01.md`, `vault/chapters/ch02.md`, `vault/notes/welcome.md`, `vault/assets/p01.jpg`, `vault/assets/p02.png`.
- Existing web implementation and tests under `apps/web/src/` and `packages/shared/src/`.
- No marketing testimonials, external customer metrics, or pricing claims exist; do not fabricate any.

## Product Principles

1. **The chapter stays still.** Opening an inspector or file tree defaults to floating over canvas margins so reading rhythm and page alignment never jump unexpectedly.
2. **Utility over chrome.** Every top-bar control and rail icon earns its pixels with immediate task value—compact, predictable, keyboard-accessible.
3. **Panels are movable tools, not fixed cages.** Vault panels and document inspectors have sensible default sides, but users can throw panels to either rail and dock them when sustained side-by-side work is needed.
4. **One document truth across three views.** Split Script, Lexical Rich, and Markdown Code stay seamless peers over the same `.md` file and live Yjs session.
5. **Preserve the format contract.** Never sacrifice `.spec/script_format.md` fidelity, `#skip`/`%%` preservation, or `@ui-sdk/react` accessibility semantics for visual ornament.
