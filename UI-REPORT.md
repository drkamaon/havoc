# Havoc workbench | 12 Dec 2026

Used Impeccable layout guidance and existing UI SDK React controls. No new dependencies.

## Reference decisions
- Start like the empty VS Code screenshot: activity rail, warm editor, Havoc watermark and shortcuts. No automatic chapter selection, open side panels or empty tab strip.
- Follow the sketch for navigation: desktop command field centered; history arrows beside the active path in the footer. Removed duplicate breadcrumbs. Document details appear only when editing.
- Explorer and TypeR remain available on demand. New Comic Script opens its host sidebar and dialog, including via Ctrl+Alt+N. Existing File > New Untitled Tab still creates a vault note, not an unsaved scratch buffer.

## Checks
- `npm --workspace @havoc/web run test`: startup regression failed before correction, passed after. Added coverage for opening the dialog from a collapsed workspace and selecting a chapter via Explorer.
- `npm run test`, `npm run typecheck`, `npm run build`: exit 0 each. SQLite experimental warning and Vite chunk-size warning remain.
- Browser: 390×900 and 1440×900. Header and status bar fit both widths. Desktop command field centered; New Comic Script opened the dialog. Checked rendered DOM and dimensions, not pixel matching. Document editing exercised with the in-memory API, not a live collaborative session.

Changed under `apps/web/src`: `App.tsx`, `components/{TitleBar,EditorArea,StatusBar}.tsx`, `index.css`, `__tests__/app.agent.test.tsx`.
