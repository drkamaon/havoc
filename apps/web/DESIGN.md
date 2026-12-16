---
name: Havoc — Cutting-Mat & Proof-Table Workbench
description: Matte olive-slate cutting-mat studio with an elevated centered comic-script sheet, hairline coordinate ruler, compact 60px top chrome, and floating-first edge panels.
colors:
  vermilion-proof: "#e05a3a"
  vermilion-ink: "#f28568"
  vermilion-ring: "#f07d5e"
  destructive-crimson: "#d9483b"
  teal-sage: "#5aa897"
  proofing-amber: "#e5b567"
  mat-ink-dark: "#121715"
  menubar-slate: "#151a18"
  rail-slate: "#161b19"
  ruler-slate: "#191f1d"
  pasteboard-mat: "#1c2220"
  toolbar-slate: "#1f2623"
  card-slate: "#212825"
  sheet-board: "#252c29"
  surface-inset: "#2b3330"
  hairline-rule: "#343f3b"
  drafting-border: "#6d7a74"
  input-stroke: "#74827c"
  graphite-muted: "#99a49e"
  muted-bone: "#c4cbc5"
  warm-bone: "#ebe8df"
typography:
  headline:
    fontFamily: '"Be Vietnam Pro", "Inter", "Noto Sans", "Noto Sans JP", "Noto Sans KR", "Segoe UI", system-ui, sans-serif'
    fontSize: "1.125rem"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "0em"
  prose-h1:
    fontFamily: '"Be Vietnam Pro", "Noto Sans", "Hiragino Sans", "Noto Sans JP", "Malgun Gothic", sans-serif'
    fontSize: "1.6rem"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "0em"
  title:
    fontFamily: '"Be Vietnam Pro", "Inter", "Noto Sans", "Noto Sans JP", "Noto Sans KR", "Segoe UI", system-ui, sans-serif'
    fontSize: "0.875rem"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "0em"
  body:
    fontFamily: '"Be Vietnam Pro", "Inter", "Noto Sans", "Noto Sans JP", "Noto Sans KR", "Segoe UI", system-ui, sans-serif'
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "0em"
  prose:
    fontFamily: '"Be Vietnam Pro", "Noto Sans", "Hiragino Sans", "Noto Sans JP", "Malgun Gothic", sans-serif'
    fontSize: "0.96rem"
    fontWeight: 400
    lineHeight: 1.65
    letterSpacing: "0em"
  code:
    fontFamily: '"JetBrains Mono", "Cascadia Mono", "Noto Sans Mono CJK JP", ui-monospace, monospace'
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.85
    letterSpacing: "0em"
  label:
    fontFamily: '"Be Vietnam Pro", "Inter", "Noto Sans", "Noto Sans JP", "Noto Sans KR", "Segoe UI", system-ui, sans-serif'
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.33
    letterSpacing: "0em"
  stamp:
    fontFamily: '"JetBrains Mono", "Cascadia Mono", "Noto Sans Mono CJK JP", ui-monospace, monospace'
    fontSize: "0.6875rem"
    fontWeight: 500
    lineHeight: 1
    letterSpacing: "0em"
    fontFeature: '"tnum" 1'
  ruler-mark:
    fontFamily: '"JetBrains Mono", "Cascadia Mono", "Noto Sans Mono CJK JP", ui-monospace, monospace'
    fontSize: "8.5px"
    fontWeight: 400
    lineHeight: 1
    letterSpacing: "0em"
    fontFeature: '"tnum" 1'
rounded:
  xs: "3px"
  sm: "4px"
  md: "6px"
  full: "999px"
spacing:
  unit: "4px"
  panel-gap: "8px"
  card-pad: "12px"
  sheet-pad: "16px"
  pasteboard-grid: "24px"
  ruler-h: "16px"
  menubar-h: "26px"
  toolbar-h: "34px"
  rail-w: "42px"
components:
  button-primary:
    backgroundColor: "{colors.vermilion-proof}"
    textColor: "{colors.mat-ink-dark}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    height: "32px"
    padding: "0 12px"
  button-secondary:
    backgroundColor: "{colors.pasteboard-mat}"
    textColor: "{colors.warm-bone}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    height: "32px"
    padding: "0 12px"
  button-secondary-hover:
    backgroundColor: "{colors.surface-inset}"
    textColor: "{colors.warm-bone}"
  button-toolbar:
    backgroundColor: "transparent"
    textColor: "{colors.warm-bone}"
    typography: "{typography.label}"
    rounded: "{rounded.xs}"
    height: "24px"
    padding: "0 6px"
  button-toolbar-active:
    backgroundColor: "{colors.surface-inset}"
    textColor: "{colors.warm-bone}"
    rounded: "{rounded.xs}"
  rail-button:
    backgroundColor: "transparent"
    textColor: "{colors.graphite-muted}"
    rounded: "{rounded.sm}"
    width: "34px"
    height: "34px"
  rail-button-active:
    backgroundColor: "{colors.surface-inset}"
    textColor: "{colors.warm-bone}"
    rounded: "{rounded.sm}"
  stamp-pill:
    backgroundColor: "{colors.card-slate}"
    textColor: "{colors.muted-bone}"
    typography: "{typography.stamp}"
    rounded: "{rounded.xs}"
    height: "20px"
    padding: "0 6px"
  pill-bubble:
    backgroundColor: "{colors.card-slate}"
    textColor: "{colors.teal-sage}"
    typography: "{typography.stamp}"
    rounded: "{rounded.xs}"
    padding: "2px 6px"
  pill-skip:
    backgroundColor: "{colors.card-slate}"
    textColor: "{colors.vermilion-ink}"
    typography: "{typography.stamp}"
    rounded: "{rounded.xs}"
    padding: "2px 6px"
  input-field:
    backgroundColor: "{colors.pasteboard-mat}"
    textColor: "{colors.warm-bone}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    height: "32px"
    padding: "0 10px"
  sheet-container:
    backgroundColor: "{colors.sheet-board}"
    textColor: "{colors.warm-bone}"
    rounded: "{rounded.md}"
  panel-floating:
    backgroundColor: "{colors.card-slate}"
    textColor: "{colors.warm-bone}"
    rounded: "{rounded.md}"
    width: "248px"
  script-block-card:
    backgroundColor: "{colors.card-slate}"
    textColor: "{colors.warm-bone}"
    rounded: "{rounded.md}"
    padding: "12px"
---

# Design System: Havoc — Cutting-Mat & Proof-Table Workbench

## Overview

**Creative North Star: "The Cutting-Mat Proof Table"**

Havoc is a utility-first comic-script studio and Obsidian-compatible Markdown workbench built around a single spatial metaphor: a matte olive-slate cutting mat where the active chapter sheet stays physically centered and still while reference tools float over the margins on demand. It refuses the cramped VS Code IDE frame, bottom-docked terminal/status chrome stacks, and generic indigo SaaS polish in favor of compact, IrfanView-grade top utility strips and calm peripheral restraint.

Visual energy is deliberately conserved for the work itself—manga scans, OCR source text, translated dialogue blocks, and inline proof marks. Recessed olive-slate chrome recedes into the mat so the elevated studio-board sheet carries maximum legibility during long evening scanlation sessions. Vermilion proof-marks appear strictly for active focus, drafts, `#skip` flags, and error counts, while teal-sage cues mark live Yjs sync, `bubble` regions, and passing checks.

Three shipped themes share the same spatial skeleton and semantic tokens: Cutting Mat (default, `#1c2220` olive-slate mat), Studio Dark (`#161618` neutral charcoal), and Drafting Paper (`#e8e4da` warm light paper). All interactive primitives are built on `@ui-sdk/react` and `@ui-sdk/core` so keyboard navigation, ARIA states, and focus visibility remain durable across every mode.

**Key Characteristics:**
- Full-bleed 24px dot-grid cutting-mat pasteboard topped by a 16px hairline coordinate ruler (60px major / 12px minor ticks, 120px tabular marks).
- Compact 60px two-row top chrome (26px menubar with right-aligned `tabular-nums` proof stamps + 34px single-row contextual action toolbar); zero bottom status bar or bottom panel.
- Dual 42px configurable edge rails (Left default: Explorer, Search, Source Control, Extensions; Right default: Proof Validator, TypeR Export, Outline, Co-Authoring, Dataset Pairs) driving floating drawers by default or pinnable docked-pushing splits.
- Centered elevated sheet (`1040px` max in Split mode, `780px` max in Rich/Code modes) that stays stationary when floating overlays open.
- Split Vermilion fill (`#e05a3a`) vs high-contrast Vermilion ink (`#f28568`) paired with Teal-Sage (`#5aa897`) and Proofing Amber (`#e5b567`) to hold >= 4.5:1 text contrast across all shipped themes.

## Colors

A low-glare olive-slate neutral ramp anchors the cutting mat and proof sheet while three restrained proofing accents—Vermilion, Teal-Sage, and Proofing Amber—communicate focus, sync, and editorial state without competing with manga page artwork.

### Primary
- **Vermilion Proof-Mark** (`#e05a3a`, `--ui-primary`): Solid primary commit buttons (`Commit Snapshot`, `Create File`, `New Comic Script`), active 2px edge bars on open document tabs, active mode toggles, left/right rail active indicators, unsaved dirty dots, rail notification badges, and `#skip` borders. Always paired with **Mat Ink Dark** (`#121715`) for solid button labels (4.91:1 contrast).
- **Vermilion Ink** (`#f28568`, `--havoc-vermilion-ink` / `--ui-destructive-foreground`): High-contrast vermilion text on dark card and secondary surfaces—used for non-zero proof flag counts (`N FLAGS`), search match line numbers, validation error line markers, `#SKIP` pill text, and removed lines in revision diffs (5.97:1 on Card Slate, 5.15:1 on Surface Inset).
- **Vermilion Ring** (`#f07d5e`, `--ui-ring` / `--ui-ring-border`): Keyboard `:focus-visible` outlines, active `ScriptBlockCard` border highlight, selected revision border, active resizable-handle drag highlight, and rich-text links.
- **Destructive Crimson** (`#d9483b`, `--ui-destructive`): Invalid input borders and destructive action accents.

### Secondary
- **Teal-Sage** (`#5aa897`, `--havoc-teal`): Calm editorial confirmation cue—used for `bubble` region pills (with 14% tint over Card Slate via `color-mix`), synced Yjs status dots, `0 FLAGS` passing readout, validation pass messages, added diff lines, Outline symbols, Obsidian `[[wikilink]]` pills, and text selection highlight (`rgba(90, 168, 151, 0.34)`). Paired with **Mat Ink Dark** (`#121715`, `--havoc-teal-foreground`) when used as a solid fill.

### Tertiary
- **Proofing Amber** (`#e5b567`, `--havoc-amber`): Editorial attention cue—used for `Connected` (pre-sync) status dots, validation warning icons, and inline Obsidian `%%` translator-note comment badges.

### Neutral
- **Mat Ink Dark** (`#121715`, `--ui-primary-foreground` / `--havoc-teal-foreground`): Dark ink printed onto solid Vermilion and Teal-Sage controls.
- **Menubar Slate** (`#151a18`, `--havoc-menubar-bg`): Deepest recessed surface for the 26px top application menu bar.
- **Rail Slate** (`#161b19`, `--havoc-rail-bg`): Recessed 42px left and right vertical icon rails.
- **Ruler Slate** (`#191f1d`, `--havoc-ruler-bg`): Track backing for the 16px pasteboard coordinate ruler.
- **Pasteboard Mat** (`#1c2220`, `--havoc-pasteboard-bg` / `--ui-background`): Full-bleed cutting-mat canvas, input field interiors, and default outline button fill.
- **Toolbar Slate** (`#1f2623`, `--havoc-toolbar-bg`): 34px single-row action and contextual formatting toolbar strip.
- **Card Slate** (`#212825`, `--ui-card` / `--ui-popover`): Floating panel drawers, docked panel interiors, `ProofTableCard`, `ScriptBlockCard`, image-pane backing, and menubar proof-stamp chips.
- **Sheet Board** (`#252c29`, `--havoc-sheet-bg`): Elevated center editor window housing Split Script, Lexical Rich, and Markdown Code views.
- **Surface Inset** (`#2b3330`, `--ui-secondary` / `--ui-muted`): Hover/pressed chrome controls, active document tab fill, section subheaders, diff/preview code blocks, and Obsidian inline pills.
- **Hairline Rule** (`#343f3b`, `--havoc-hairline`): 1px pasteboard dot-grid points, minor ruler ticks, chrome borders, tab dividers, and passive block card borders.
- **Drafting Border** (`#6d7a74`, `--ui-border`): Crisp 1px boundary for the elevated sheet, floating panels, dialogs, toggle-group frames, and scrollbar thumbs.
- **Input Stroke** (`#74827c`, `--ui-input`): Default 1px border for text inputs, textareas, selects, and outline buttons.
- **Graphite Muted** (`#99a49e`, `--ui-muted-foreground`): Secondary labels, ruler numbers, cursor readouts, major ruler ticks, placeholder text, and inactive rail icons (5.55:1 on Sheet Board, 5.04:1 on Surface Inset).
- **Muted Bone** (`#c4cbc5`, `--ui-secondary-foreground`): Top menubar triggers, proof-stamp labels, explorer folder names, and icon button icons (10.64:1 on Menubar Slate).
- **Warm Bone** (`#ebe8df`, `--ui-foreground` / `--ui-card-foreground` / `--ui-popover-foreground`): Primary editorial and UI ink across all dark surfaces (11.65:1 on Sheet Board, 13.19:1 on Pasteboard Mat).

### Shipped Theme Variants
Havoc ships two alternate root `data-theme` presets sharing the exact same token contract (`src/index.css`):
- **Studio Dark** (`data-theme="dark"`): Neutral charcoal ramp (`#161618` pasteboard, `#222226` sheet, `#f0efe9` ink) with blue focus/primary (`#60a5fa`), bright teal (`#5eead4`), coral-red ink (`#f87171`), and amber (`#fbbf24`).
- **Drafting Paper** (`data-theme="light"`): Warm paper ramp (`#e8e4da` pasteboard, `#fbf9f4` sheet, `#1c201e` ink) with terracotta-vermilion primary (`#c23e21`), deep vermilion ink (`#b53217`), deep teal (`#1f6e5f`), and ochre amber (`#8a5300`).

### Named Rules
- **The Proof-Mark Rarity Rule.** Reserve Vermilion Proof-Mark (`#e05a3a`) and Vermilion Ink (`#f28568`) strictly for active focus indicators, primary commits, dirty-file dots, `#skip` pills, and validation error counts—never as decorative chrome fills. Its scarcity is what makes proof flags scannable at a glance.
- **The Split Fill-vs-Ink Rule.** Use `#e05a3a` (`--ui-primary`) only for solid fills with dark ink (`#121715`), 2px edge bars, dots, and borders; always use `#f28568` (`--havoc-vermilion-ink`) for vermilion text on dark card and secondary surfaces so copy stays >= 5.1:1.
- **The Semantic Token Rule.** Express every status, diff, and proof state through CSS custom properties (`--havoc-teal`, `--havoc-amber`, `--havoc-vermilion-ink`, `--ui-*`) rather than raw Tailwind palette hues so Cutting Mat, Studio Dark, and Drafting Paper switch cleanly.

## Typography

**UI Font:** `"Be Vietnam Pro", "Inter", "Noto Sans", "Noto Sans JP", "Noto Sans KR", "Segoe UI", system-ui, sans-serif` (`--havoc-font-ui`)
**Prose Font:** `"Be Vietnam Pro", "Noto Sans", "Hiragino Sans", "Noto Sans JP", "Malgun Gothic", sans-serif` (`--havoc-font-prose`)
**Label / Mono Font:** `"JetBrains Mono", "Cascadia Mono", "Noto Sans Mono CJK JP", ui-monospace, monospace` (`--havoc-font-mono`)

**Character:** Compact, multilingual-first utility typography tuned for Vietnamese diacritics alongside Japanese/Korean source text and crisp monospaced script IDs. Fonts resolve locally from the host OS with zero external font network fetches (`index.html` ships no third-party font stylesheets).

### Hierarchy
- **Prose H1** (`700`, `1.6rem`, `line-height: 1.3`): Top-level document headings inside the Lexical Rich editor (`.havoc-lexical-root h1`; `h2` steps to `1.25rem` / `650` with a bottom rule, `h3` to `1.05rem` / `600`).
- **Headline** (`600`, `18px` / `1.125rem`, `line-height: 1.25`): Cold-start `ProofTableCard` title ("Proof Table Ready") and modal dialog headings.
- **Title** (`600`, `14px` / `0.875rem`, `line-height: 1.4`): Split-view page headers (`Page 01`), orphan-block section headers, and dialog titles.
- **Prose Body** (`400`, `0.96rem`, `line-height: 1.65`): Long-form reading and editing inside `.havoc-lexical-root`, constrained to `max-w-3xl` inside the `780px` Rich sheet for comfortable reading measure.
- **UI Body** (`400`, `13px` / `0.8125rem`, `line-height: 1.45`): Global workbench baseline (`html, body, #root`), inputs, and default `@ui-sdk/react` controls.
- **Code / Source** (`400`, `13px` / `0.8125rem`, `line-height: 24px` / `1.85`, mono): Raw Markdown editing (`MarkdownCodeView`) paired with a `12px` right-aligned line-number gutter; OCR `SRC` textareas use `14px` mono (`text-sm`).
- **Label / Chrome** (`400–600`, `11.5px–12.5px`, `line-height: 1.33`): `12px` menubar triggers, document tabs, and panel headers (`font-semibold`); `11.5px` toolbar buttons; `12.5px` tree rows.
- **Stamp / Pill** (`500–700`, `10px–11px`, `line-height: 1`, mono + `tabular-nums`): `11px` menubar proof stamps and brand wordmark (`HAVOC` at `tracking-[0.06em]`), `10px` uppercase `bubble`/`free`/`#SKIP` pills (`tracking-wide`), and `9px` bold rail badges.
- **Ruler Mark** (`400`, `8.5px`, `line-height: 1`, mono + `tabular-nums`): Non-selectable coordinate ticks along `.havoc-ruler` every `120px`.

### Named Rules
- **The Tabular Telemetry Rule.** Apply `tabular-nums` (`font-variant-numeric: tabular-nums`) to every changing numeric readout—page indices (`PG 01/05`), cursor coordinates, flag counters, zoom percentages, rail badges, and coordinate ruler marks—so top chrome never jitters as you work.
- **The Script-vs-Prose Pairing Rule.** Keep UI chrome and dialogue translations in the CJK-capable sans stack (`--havoc-font-ui` / `--havoc-font-prose`) and render block IDs, OCR source text, diffs, paths, shortcuts, and raw Markdown in `--havoc-font-mono` so structural metadata separates visually from dialogue.

## Layout

Havoc occupies `100dvh` (`h-dvh w-full flex flex-col overflow-hidden`, `.havoc-shell` with `overflow-x: clip`) and arranges four fixed structural zones around a central pasteboard:

- **Top Chrome (`60px` total):** `26px` `.havoc-menubar` (`TitleBar`) stacked directly above the `34px` `.havoc-toolbar` (`EditorToolbar`). No bottom status bar or bottom panel exists.
- **Edge Rails (`42px` each):** Left and right vertical `.havoc-rail` toolbars (`ActivityBar.tsx`) flank the workbench body. Left default order is `explorer`, `search`, `scm`, `extensions` (plus Collaborator Account avatar and Settings button anchored at the bottom); right default order is `validator`, `typer`, `outline`, `collab`, `dataset`. Users can move any panel between rails; rail order, side assignment, and pin state persist under `localStorage` key `havoc:panels:v1` (transient floating panels intentionally do not reopen on reload).
- **Center Pasteboard & Sheet:** Full-bleed `.havoc-pasteboard` with a `24px × 24px` radial dot grid (`1px` Hairline Rule dots) and a pinned `16px` `.havoc-ruler` along the top edge (`60px` major ticks, `12px` minor ticks, `120px` numeric labels). Below the ruler, the centered `.havoc-sheet` spans `h-[calc(100dvh-8.5rem)]` (`min-h-[26rem]`) with `max-width` set via `--havoc-sheet-max`: `1040px` in Split mode (`44%` scan pane min `25%` / `56%` script pane min `30%`) and `780px` in Rich and Code modes (`1120px` CSS fallback). Cold start renders a centered `520px` `ProofTableCard` instead of an empty tab bar or auto-opened chapter.
- **Floating vs Docked Panels:** Unpinned panels render inside the center canvas at `z-30`, inset `20px` from the top, `8px` from the bottom, and `8px` from their rail edge at `width: min(clamp(228px, 18vw, 248px), calc(100% - 16px))`, dismissing on outside pointerdown or `Escape`. Pinning on wide viewports (`>= 900px`) mounts the panel inside `@ui-sdk/react/resizable` (`defaultSize: 22%`, `minSize: 16%`, `maxSize: 38%`; center `minSize: 36%`) with `5px` hit-target handles (`1px` visual hairline widening to `2px` Vermilion Ring on hover/focus/drag).
- **Spacing Rhythm:** Built on a `4px` base unit (`--ui-spacing: 0.25rem`): `4px` toolbar/chip gaps, `8px` floating panel insets and control spacing, `12px` block card padding and compact pasteboard padding (`p-3`), `16px` desktop pasteboard padding (`sm:p-4`) and dialog/card rhythm, `24px` cold-start card padding (`p-6`) and pasteboard grid pitch.
- **Responsive Breakpoints:**
  - **`< 900px` (`width < 900px` / `useIsWide(900)`):** Both `42px` edge rails and secondary `.havoc-tb-wide` toolbar groups hide; `.havoc-tb-overflow` exposes Vault Drawer, Proof Drawer, and a full overflow menu; docked panels collapse to floating drawers; `SplitScriptEditor` switches from side-by-side resizable panes to a single-pane `Script` / `Scan` switcher with a collapsible compact metadata bar.
  - **`< 640px` (`width < 640px`):** Menubar links collapse into a compact hamburger submenu (`.havoc-menubar-compact`); `.havoc-ruler`, active file path stamp, and cursor readout hide to preserve horizontal room; `.havoc-sheet` radius tightens from `6px` to `4px`.

*Shipped vs brief notes:* The coordinate ruler shipped at `16px` (vs `14px` in the initial brief) for legible `8.5px` marks; `extensions` joined the left rail alongside Explorer, Search, and Source Control; sheet max-widths tightened to `1040px` (Split) and `780px` (Rich/Code) for optimal reading measure.

### Named Rules
- **The Chapter-Stays-Still Rule.** Panels open floating over the pasteboard margins by default (`clamp(228px, 18vw, 248px)`) and never shift the centered chapter sheet unless the user explicitly pins them into docked resizable layout (`>= 900px`).
- **The Zero-Bottom-Chrome Rule.** Never add a bottom status bar or bottom drawer; document telemetry belongs in the 26px top menubar proof stamps and document inspectors belong on the configurable 42px edge rails.

## Elevation & Depth

Havoc uses a **hybrid tonal-layering and two-shadow model**. Surrounding chrome steps down in luminance from the `#1c2220` pasteboard into recessed `#151a18`–`#191f1d` bands and stays completely flat, separated solely by `1px` Hairline Rules. Only two physical surfaces lift off the cutting mat: the active chapter sheet (`#252c29`) and floating tool drawers (`#212825`). Docked panels drop their shadow and sit flush at Card Slate (`#212825`) behind a `1px` resizable seam. Modal dialogs dim the workbench behind `--ui-overlay` (`rgba(9, 12, 11, 0.66)` dark / `rgba(28, 32, 30, 0.32)` light).

### Shadow Vocabulary
- **Sheet Elevation** (`--havoc-sheet-shadow`: `0 12px 32px rgba(0, 0, 0, 0.28)` in Cutting Mat; `0 12px 32px rgba(0, 0, 0, 0.36)` in Studio Dark; `0 8px 24px rgba(28, 32, 30, 0.08)` in Drafting Paper): Anchors `.havoc-sheet` and the cold-start `ProofTableCard` subtly above the cutting mat.
- **Floating Panel Elevation** (`--havoc-panel-shadow`: `0 16px 40px rgba(0, 0, 0, 0.38)` in Cutting Mat; `0 16px 40px rgba(0, 0, 0, 0.46)` in Studio Dark; `0 16px 40px rgba(28, 32, 30, 0.16)` in Drafting Paper): Lifts floating `PanelFrame` drawers (`z-30`) clearly above both pasteboard and active sheet edges.

### Named Rules
- **The Two-Shadow Ceiling Rule.** Recessed chrome, rails, docked panels, and nested block cards remain completely flat using tonal stepping and 1px rules; only the centered chapter sheet (`--havoc-sheet-shadow`) and floating overlays (`--havoc-panel-shadow`) cast drop shadows.

## Shapes

Geometry follows drafting-table discipline—crisp, tight radii with zero soft consumer pill bloat except on numeric counters and presence dots:

- **Micro Controls (`3px`):** Menubar triggers, toolbar buttons, proof stamps, region pills (`bubble`/`free`/`#skip`), explorer tree rows, and `22px` utility icon buttons.
- **Standard Controls (`4px`, `--ui-radius: 0.25rem`):** `@ui-sdk/react` buttons, text inputs, textareas, selects, toggle-group frames, `34px` rail buttons, scrollbar thumbs, and mobile sheets (`< 640px`).
- **Elevated Surfaces (`6px`):** `.havoc-sheet`, floating `PanelFrame`, `ProofTableCard`, `ScriptBlockCard`, and `@ui-sdk/react` dialog containers (`calc(var(--ui-radius) * 1.5)`).
- **Circular (`999px`):** `14px` rail count badges, `6px` (`size-1.5`) brand/dirty/sync status dots, and `24px` collaborator avatars.
- **Active Edge Bars (`2px` inset):** Active document tabs carry a `2px` top Vermilion bar (`inset 0 2px 0 var(--ui-primary)`); active toolbar mode toggles carry a `2px` bottom Vermilion bar (`inset 0 -2px 0 var(--ui-primary)`); active rail buttons carry a `2px` vertical outer Vermilion bar (`top: 5px; bottom: 5px; left/right: -4px`).

### Named Rules
- **The Hairline-vs-Rule Border Rule.** Use Hairline Rule (`#343f3b`) for passive structural dividers (chrome seams, coordinate ticks, card headers, inactive block outlines) and Drafting Border (`#6d7a74`) for elevated boundaries, active buttons, and interactive input enclosures.
- **The Inset-Edge Focus Rule.** Global `:focus-visible` uses a 2px Vermilion Ring (`#f07d5e`) offset outward by `2px`, while edge-clipped chrome (`.havoc-menubar`, `.havoc-toolbar`, `.havoc-rail`) uses `outline-offset: -2px` so keyboard focus is never clipped by viewport edges.

## Components

Every interactive surface is compact, crisp-edged, and backed by `@ui-sdk/react` primitives with explicit hover, pressed, disabled, and `:focus-visible` states.

### Buttons
Utilitarian, tight-radius controls that avoid heavy gradients or vertical lift animations.
- **Shape:** Tight drafting corners (`4px` standard via `--ui-radius`; `3px` inside toolbar and compact icon rows).
- **Primary (`data-variant="solid"`):** Vermilion Proof-Mark (`#e05a3a`) background with Mat Ink Dark (`#121715`) text, `1px` Vermilion border, `32px` height (`calc(var(--ui-spacing) * 8)`), `0 12px` horizontal padding, `500` weight. Used sparingly for primary commits (`Commit Snapshot`, `Create File`, `New Comic Script`, `Confirm Delete`).
- **Default / Secondary:** Pasteboard Mat (`#1c2220`) background, Warm Bone (`#ebe8df`) ink, `1px` Input Stroke (`#74827c`) border; hovers to Surface Inset (`#2b3330`).
- **Toolbar & Icon Ghost (`.havoc-toolbar`, `.havoc-icon-btn`):** Transparent at rest (`24px` height in toolbar, `22px` height in panel/tab headers), `3px` radius, hovering to Surface Inset (`#2b3330`). Pressed toolbar toggles acquire a `1px` Drafting Border and Surface Inset fill; active mode toggles inside `ToggleGroup` add a `1px` Vermilion border and `2px` bottom inset Vermilion bar.
- **Hover / Focus:** Solid hover mixes `85%` Vermilion with `15%` background in `oklab`; keyboard focus renders a `2px` Vermilion Ring (`#f07d5e`, `-2px` inset inside chrome bars).

### Chips & Proof Stamps
Scannable monospaced telemetry pills that replace legacy bottom status bars.
- **Menubar Proof Stamps (`.havoc-stamp`):** `20px` height, `3px` radius, `0 6px` padding, `11px` mono/tabular text, Card Slate (`#212825`) fill with `1px` Hairline Rule border; hovers to Surface Inset (`#2b3330`). Hosts active file path (`max-w-[26ch]`), `PG 01/05 · p01_001` or `Ln X, Col Y` readout, `N FLAGS` (Vermilion Ink when `> 0`, Teal-Sage when `0`), Yjs sync dot + label, and notifications trigger.
- **Region & Skip Pills (`.havoc-pill-bubble`, `.havoc-pill-free`, `.havoc-pill-skip`):** `10px` bold uppercase mono (`3px` radius, `2px 6px` padding). `bubble` uses `1px` Teal-Sage border over `color-mix(in srgb, var(--havoc-teal) 14%, var(--ui-card))`; `free` uses Hairline Rule over Surface Inset with Muted Bone ink; `#SKIP` uses `1px` Vermilion Proof-Mark border over `16%` Vermilion mix with Vermilion Ink text.
- **Rail Badges (`.havoc-rail-badge`):** `14px` min-width pill (`999px` radius), Vermilion Proof-Mark fill, `9px` bold Mat Ink Dark tabular count positioned at bottom-end (`3px` inset) of Validator and Source Control rail icons.
- **TypeR Style Chips:** Inline badge displaying matched prefix + font size using the active TypeR profile's `prefixColor` with dark text (`text-neutral-950`).

### Cards / Containers
Flat tonal containers internally, with elevation reserved strictly for the chapter sheet and floating drawers.
- **Active Chapter Sheet (`.havoc-sheet`):** `6px` radius (`4px` at `< 640px`), Sheet Board (`#252c29`) fill, `1px` Drafting Border, `--havoc-sheet-shadow`, `max-width` transitioning over `180ms cubic-bezier(0.16, 1, 0.3, 1)` between `1040px` (Split) and `780px` (Rich/Code).
- **Panel Frame (`PanelFrame.tsx`):** `36px` (`h-9`) header with `12px` semibold title and three `22px` controls (Move Left/Right, Pin/Unpin toggle, Close) over a `1px` Hairline Rule divider. Floating mode adds `6px` radius, `1px` Drafting Border, Card Slate (`--ui-popover`) fill, `--havoc-panel-shadow`, and `havoc-panel-in` entrance (`180ms cubic-bezier(0.16, 1, 0.3, 1)`, `opacity 0 -> 1`, `translateY 4px -> 0`). Docked mode is flat at `--ui-card` with zero radius or shadow.
- **Script Block Card (`ScriptBlockCard`):** `6px` radius, Card Slate (`#212825`) fill, `12px` (`p-3`) internal padding, `1px` Hairline Rule border shifting to `1px` Vermilion Ring (`--ui-ring-border`) when active. Houses block ID badge, region pills/select, `#skip` switch, TypeR prefix picker, and a two-column (`md:grid-cols-2`) `SRC` / `TL` textarea grid.
- **Cold-Start Proof Table Card (`ProofTableCard`):** Centered `max-w-[520px]` Card Slate surface (`6px` radius, `1px` Drafting Border, `24px` padding, `--havoc-sheet-shadow`) listing four `40px` (`h-10`) action rows with right-aligned monospaced `<kbd>` shortcut hints.

### Inputs / Fields
Crisp drafting fields with vermilion carets and high-contrast borders.
- **Style:** `32px` height (`calc(var(--ui-spacing) * 8)`), `0 10px` horizontal padding, `4px` radius (`--ui-radius`), `1px` Input Stroke (`#74827c`) border, Pasteboard Mat (`#1c2220`) fill, Warm Bone (`#ebe8df`) text, Graphite Muted (`#99a49e`) placeholder, and Vermilion Proof-Mark (`#e05a3a`) caret.
- **Textareas (`SRC` / `TL` / Markdown):** Auto-resizing in Split mode (`min-height: 80px`, `8px` vertical padding); full-height borderless transparent canvas (`px-4 py-3`, `13px/24px` mono) in `MarkdownCodeView`.
- **Focus / Error / Disabled:** Focus shifts border to Vermilion Ring (`#f07d5e`) plus global `2px` focus-visible outline; `[data-invalid]` shifts border to Destructive Crimson (`#d9483b`); disabled drops to `opacity: 0.5` with `cursor: not-allowed`.

### Navigation
Dense, keyboard-first horizontal chrome and vertical icon rails.
- **Menubar (`26px`):** Menubar Slate (`#151a18`), left-anchored `HAVOC` wordmark + `6px` Vermilion dot, six `@ui-sdk/react/menubar` menus (`File`, `Edit`, `Script`, `Panels`, `View`, `Export` at `12px` Muted Bone), quick search trigger, and right-aligned proof stamps. Collapses to a single submenu trigger below `640px`.
- **Utility Toolbar (`34px`):** Toolbar Slate (`#1f2623`) with `1px` bottom Hairline Rule. Houses File/Edit actions, persistent `Split | Rich | Code` mode `ToggleGroup`, mode-contextual formatting controls, and right-aligned Split page nav + zoom controls (`40%–220%`). Below `900px`, wide groups fold into `.havoc-tb-overflow`.
- **Edge Rails (`42px`):** Rail Slate (`#161b19`) with inner `1px` Hairline Rule, vertical `@ui-sdk/react/toolbar` of `34px × 34px` `.havoc-rail-btn` toggles showing a `2px` outer Vermilion edge bar when pressed. Hidden below `900px`.
- **Document Tabs (`32px` bar, `31px` tabs):** Sit at the top of `.havoc-sheet` over a `1px` Hairline Rule; tabs cap at `200px` with `1px` vertical Hairline separators, a `2px` top Vermilion bar on `[data-selected]`, optional `6px` Vermilion dirty dot, and `20px` close trigger.

### Coordinate Pasteboard & Ruler
The signature spatial anchor of Havoc (`EditorArea.tsx`, `src/index.css`).
- **Pasteboard (`.havoc-pasteboard`):** Matte olive-slate canvas (`#1c2220`) patterned with `1px` Hairline Rule dots on a `24px × 24px` grid (`background-position: -1px -1px`) so margins feel calibrated rather than empty.
- **Coordinate Ruler (`.havoc-ruler`):** `16px` non-interactive strip (`aria-hidden="true"`) on Ruler Slate (`#191f1d`) with `1px` bottom Hairline Rule, layered `repeating-linear-gradient` ticks (`6px` tall major ticks every `60px` in Graphite Muted, `3px` tall minor ticks every `12px` in Hairline Rule), and `8.5px` monospaced tabular marks every `120px` (`00` through `1200`). Hidden below `640px`.
- **Motion:** `.havoc-sheet` width changes and `.havoc-panel-float` entrances share a single `180ms cubic-bezier(0.16, 1, 0.3, 1)` deceleration curve, fully disabled under `@media (prefers-reduced-motion: reduce)`.

### Named Rules
- **The Primitive-First Rule.** Build every interactive control on `@ui-sdk/react` (`menubar`, `toolbar`, `toggle`, `tabs`, `resizable`, `dialog`, `alert-dialog`, `popover`, `select`, `switch`, `command`, `toast`) rather than hand-rolling custom ARIA widgets.

## Do's and Don'ts

### Do:
- **Do** keep the centered chapter sheet visually dominant on the `#1c2220` 24px dot-grid pasteboard, capping Split mode at `1040px` and Rich/Code modes at `780px`.
- **Do** use `tabular-nums` and `--havoc-font-mono` for page counters, block IDs (`p01_001`), line numbers, zoom percentages, and ruler marks.
- **Do** pair `--ui-primary` (`#e05a3a`) solid buttons with `--ui-primary-foreground` (`#121715`) dark ink, and use `--havoc-vermilion-ink` (`#f28568`) for vermilion text on dark cards.
- **Do** default every side panel to floating overlay mode over the pasteboard margins, and preserve Pin/Dock and Move-to-Left/Right controls in `PanelFrame`.
- **Do** verify every new text/surface pair clears >= 4.5:1 contrast (and UI controls >= 3:1) across Cutting Mat, Studio Dark, and Drafting Paper, without dimming text via low opacity.
- **Do** respect `@media (prefers-reduced-motion: reduce)` by disabling panel entrance animations and sheet width transitions.

### Don't:
- **Don't** reintroduce VS Code-style bottom status bars, bottom panels, or multi-row chrome stacks—top chrome stays strictly two rows (`26px` menubar + `34px` toolbar).
- **Don't** hardcode raw Tailwind palette classes (such as `emerald-500/15`, `amber-500/15`, or `red-500/10`) where `--havoc-teal`, `--havoc-amber`, and `--havoc-vermilion-ink` govern theme parity.
- **Don't** lower text or inline syntax delimiter opacity (e.g. `opacity-65`) when doing so drops contrast below the 4.5:1 floor.
- **Don't** apply drop shadows to rails, menubars, docked sidebars, or inner script block cards; reserve shadows for the centered sheet and floating overlays.
- **Don't** auto-open a chapter on cold start or shift the centered sheet when a floating drawer opens.
- **Don't** hand-roll menus, dialogs, popovers, selects, tabs, or resizable panes that `@ui-sdk/react` already provides.
