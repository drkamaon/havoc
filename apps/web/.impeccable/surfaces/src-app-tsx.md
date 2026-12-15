---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: ["src/components/TitleBar.tsx","src/components/ActivityBar.tsx","src/components/PrimarySideBar.tsx","src/components/EditorArea.tsx","src/index.css"]
---

# Surface Brief — Havoc Workbench Shell (`apps/web`)

- **Mode:** Operate (code-led)
- **Approved composition sketch:** `.impeccable/mocks/decision/model-pick.html`
- **Primary target:** `src/App.tsx`
- **Related targets:** `src/components/TitleBar.tsx`, `src/components/ActivityBar.tsx`, `src/components/PrimarySideBar.tsx`, `src/components/EditorArea.tsx`, `src/index.css`

## Direction contract

THESIS: A calm cutting-mat pasteboard studio where the active chapter stays physically anchored center-stage and panels float over the margins on demand, refusing the cramped VS Code IDE frame and bottom-chrome stack.

OWN-WORLD: Matte olive-slate cutting-mat pasteboard (`#1c2220`) with subtle dot/coordinate gutter ticks, elevated studio-board sheet (`#252c29`), warm bone ink (`#ebe8df`), vermilion proof-marks (`#e05a3a`) reserved for active focus, drafts, and flags, and teal-sage (`#5aa897`) for sync and bubble cues.

STORY: Scanlators immediately see their active chapter (`ch01.md`) and manga scan unobstructed, fire file/edit/formatting actions from one compact IrfanView-grade top bar, and summon vault or document panels without losing reading rhythm.

FIRST VIEWPORT: Top 26px menu bar with tabular proof-stamp telemetry (`ch01.md · PG 01/05`, proof flags, sync); 34px single-row action + contextual formatting toolbar below; 42px configurable left/right icon rails; full-bleed cutting-mat canvas with top 14px coordinate tick strip, a centered elevated Split/Rich/Code sheet, and floating Explorer/Inspector drawers (pinnable to docked-pushing).

FORM: Cutting-Mat & Proof-Table (position 1 of 7, `seed:a7cfa5083823d4b8`). Signature move: hairline pasteboard coordinate gutter + proof-stamp status pills (`draft`, `#skip`, proof flags) on top bar and active page blocks; smooth 180ms floating-to-docked panel transitions respecting reduced motion.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Shell & Interaction Contract

- **Top chrome (two compact rows, ~60px total):**
  1. Menu bar (`@ui-sdk/react/menubar` + `menu`): `File`, `Edit`, `Script`, `Panels`, `View`, `Export` on left; fixed-width `tabular-nums` proof-stamps on right (active file path, page index, issue/flag trigger, Yjs sync + peer indicator, notifications trigger — absorbing `StatusBar.tsx`).
  2. Utility + contextual formatting toolbar (`@ui-sdk/react/toolbar`, `button`, `toggle`, `select`): File/Edit actions (`Open`, `Snapshot`, `Export`, `Undo`, `Redo`, `Copy`, `Paste`), mode switcher (`Split`, `Rich`, `Code`), contextual text/script formatting (`B`, `I`, `H3`, `bubble`/`free`, `#skip`, TypeR prefix), and page nav (`← Prev`, `Next →`, zoom).
- **Side rails & movable panels:**
  - Two configurable 42px edge rails (`@ui-sdk/react/toolbar` vertical):
    - **Left default:** Vault/Project panels — Explorer, Search, VCS/History.
    - **Right default:** Active-Document panels — Validator/Problems, TypeR Studio/Output, Outline, Collab, Dataset Export (absorbing `BottomPanel.tsx`).
  - Every panel header provides **Float / Pin (Dock)** toggle (default: **Floating overlay** over canvas margin without shifting the centered sheet; **Pinned/Docked** pushes and resizes the canvas via `@ui-sdk/react/resizable`) and **Move to Left / Right rail** action (`←L` / `→R`).
  - Rail icon order, side assignment, and pin state persist in `localStorage`.
- **Center pasteboard & editor window:**
  - Full-bleed cutting-mat canvas with subtle 14px top coordinate tick bar.
  - Centered elevated editor window housing open document tabs + active mode (`SplitScriptEditor`, `LexicalObsidianEditor`, `MarkdownCodeView`).
  - Empty cold-start state: calm pasteboard with centered Havoc proof-card (New Comic Script `Ctrl+Alt+N`, Quick Open `Ctrl+P`, Command Palette `Ctrl+Shift+P`, Settings `Ctrl+,`) — no auto-opened chapter or empty tab bar.
- **Responsive & accessibility:**
  - Narrow/mobile viewports (`< 900px`): toolbar collapses secondary groups cleanly into overflow menu; panels open exclusively as dismissible drawers/sheets; no horizontal document overflow.
  - All controls built on `@ui-sdk/react` primitives with visible labels or `aria-label`, keyboard shortcuts preserved, 4.5:1 text / 3:1 control contrast verified in browser.
  - Legacy `BottomPanel.tsx` and `StatusBar.tsx` removed from active workbench chrome (their data/actions live inside side panels + top menu-bar proof-stamps).
