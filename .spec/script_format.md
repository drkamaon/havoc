# Data Format Specification: Obsidian Comic Script (`.md`)

This specification defines the single-file, Obsidian-compatible Markdown format used to store OCR output, rough translations, and manual edits without line-number alignment drift.

Do not embed specification metadata or requirement IDs into generated source code declarations or comments.

---

## 1. File Encoding & Naming

- **Extension:** `.md`
- **Encoding:** UTF-8 (no BOM)
- **Line Endings:** LF (`\n`)
- **Naming Convention:** `<chapter_id>.md` (e.g., `ch01.md`)

---

## 2. YAML Frontmatter

Every file MUST begin at line 1 with a standard YAML frontmatter block delimited by `---` and parsed with `PyYAML`.

| Key | Type | Required | Allowed Values / Notes |
| :--- | :--- | :--- | :--- |
| `chapter` | `string` | Yes | Unique chapter identifier (e.g., `ch01`). |
| `src` | `string` | Yes | Source language code (e.g., `ja`, `zh`, `ko`, `en`). |
| `tgt` | `string` | Yes | Target language code (e.g., `vi`, `en`, `es`, `pt`). |
| `status` | `string` | Yes | `draft` or `done`. Only `done` files are eligible for dataset export. |
| `tags` | `list[string]` | No | Optional Obsidian tags (e.g., `comic-tl`). Ignored by the dataset parser. |

---

## 3. Document Structure

### Page Sections (Visual Grouping Only)
- **Heading Regex:** `^##\s+Page\s+\d+.*$`
- **Optional Image Embed:** Directly beneath a page heading, an Obsidian embed (`![[p01.png]]`) may be placed for visual reference.
- Page headings and image embeds are structural/visual aids only and MUST be ignored during pair extraction.

### Dialogue / Text Blocks
Each detected text region is represented as a level-3 heading (`###`) containing a unique block ID, an optional inline-code region type, and an optional `#skip` tag.

- **Block Heading Regex:**
  `^###\s+(?P<id>[A-Za-z0-9_-]+)(?:\s+`(?P<type>bubble|free)`)?(?:\s+(?P<flag>#skip))?\s*$`

- **Source Text (`SRC`):**
  - Contiguous leading blockquote lines directly following the `###` heading (ignoring optional blank lines immediately after the heading).
  - Each line starts with `>` (with or without a single trailing space: `^>\s?`).
  - Strip only the leading `>` and at most one following space per line; preserve all internal newlines.

- **Translation Text (`TL`):**
  - All remaining content after the closing blockquote line up to the next `##` heading, `###` heading, or EOF.
  - Plain body text; multi-line paragraphs are allowed.

---

## 4. Reference Example

```markdown
---
chapter: ch01
src: ja
tgt: vi
status: draft
tags:
  - comic-tl
---

## Page 01
![[p01.png]]

### p01_001 `bubble`
> お前、本当に
> やる気か？

Mày định làm thật đấy à?

### p01_002 `free`
> マジかよ…

Thật luôn á…?
%% TN: keep casual tone here %%

### p01_003 `free` #skip
> ドゴォォン
```

---

## 5. Writer Contract (OCR & Rough Translation)

1. **Initial Generation (OCR stage):**
   - Emit valid YAML frontmatter with `status: draft`.
   - Group blocks under `## Page <zero-padded-index>` and optionally emit `![[<image_filename>]]`.
   - Emit `### <page>_<seq> `<type>`` followed by the OCR text prefixed with `> ` on every line and a trailing blank line for the translation body.
2. **In-Place Translation Fill:**
   - Parse existing blocks by ID and preserve all YAML keys, page headings, image embeds, `#skip` flags, and `%% ... %%` comments.
   - Skip blocks marked `#skip`.
   - By default, only populate blocks whose `TL` body is empty (do not overwrite existing manual edits unless an explicit overwrite flag is passed).

---

## 6. Parser & Sanitization Contract (Dataset Export)

When extracting `(SRC, TL)` pairs for training or evaluation:

1. **Status Gate:** Skip the entire file if frontmatter `status != "done"`.
2. **Block Filtering:** Skip any block that:
   - Contains the `#skip` flag in its `###` heading.
   - Has an empty `SRC` or empty `TL` after sanitization.
3. **Sanitization (applied to `TL`, and comments/embeds to `SRC`):**
   - Strip Obsidian comments: `%%[\s\S]*?%%`
   - Strip Obsidian image/file embeds: `!\[\[.*?\]\]`
   - Unwrap Obsidian wikilinks with aliases: `\[\[[^\]|]+\|([^\]]+)\]\]` -> `\1`
   - Unwrap plain Obsidian wikilinks: `\[\[([^\]]+)\]\]` -> `\1`
   - Strip leading and trailing blank lines while preserving internal newlines.
4. **Strict Validation (Fail Loudly):**
   - Exit non-zero and report file path, line number, and block ID on:
     - Missing or malformed YAML frontmatter.
     - Missing required frontmatter keys (`chapter`, `src`, `tgt`, `status`) or invalid `status` value.
     - Duplicate block IDs within the same file.
     - Malformed `###` block headings.

---

## 7. Edge Cases

- **Merged or Deleted Bubbles:** Users may freely delete a `###` block or merge text from two blocks into one. Alignment depends strictly on the `###` anchor and its paired blockquote/body, never on line counts or sequential ID continuity.
- **Multi-line `SRC` with Blank Lines:** A blank line inside a blockquote MUST be written as `>` to remain part of `SRC`; an unprefixed blank line terminates the `SRC` blockquote and begins `TL`.
- **Literal `>` in `TL`:** Only the *first* contiguous blockquote immediately under `###` is treated as `SRC`. Any subsequent `>` lines after non-empty `TL` text belong to `TL`.