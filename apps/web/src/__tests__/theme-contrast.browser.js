// Browser-only WCAG AA audit of the shipped Havoc palette.
// Not collected by `vitest run` (its include glob is `src/**/*.test.{ts,tsx}`).
// Run in Chromium against the Vite app:
//   await import('/src/__tests__/theme-contrast.browser.js').then(m => m.checkThemeContrast())

// Mirrors the shipped markup in ObsidianCommentNode.tsx / ObsidianWikilinkNode.tsx:
// delimiters inherit full-opacity semantic-token ink on Surface Inset (no opacity utility).
const commentBadge = (label) =>
  `<span class="mx-0.5 inline-flex items-center gap-1 rounded border border-[var(--havoc-hairline)] bg-[var(--ui-secondary)] px-1.5 py-0.5 font-mono text-xs text-[var(--havoc-amber)]" title="Obsidian comment (excluded from exports)"><span aria-hidden="true">%%</span><span>${label}</span><span aria-hidden="true">%%</span></span>`

const wikilinkBadge = (label) =>
  `<button type="button" class="mx-0.5 inline-flex items-center gap-1 rounded border border-[var(--havoc-teal)] bg-[var(--ui-secondary)] px-1.5 py-0.5 text-sm font-medium text-[var(--havoc-teal)] hover:brightness-110" title="Open [[${label}]]"><span aria-hidden="true">[[</span><span>${label}</span><span aria-hidden="true">]]</span></button>`

const fixtures = [
  ['editor', 'bg-[var(--havoc-sheet-bg)]', '<span>Editor text</span>'],
  ['muted', 'bg-[var(--ui-secondary)]', '<span class="text-[var(--ui-muted-foreground)]">Selected metadata</span>'],
  ['gutter', 'bg-[var(--havoc-sheet-bg)]', '<span class="text-[var(--ui-muted-foreground)]">12</span>'],
  ['menubar stamp', 'bg-[var(--havoc-menubar-bg)]', '<span class="text-[var(--ui-secondary-foreground)]">PG 01/12</span>'],
  ['menubar stamp (pressed, status ok)', 'bg-[var(--havoc-menubar-bg)]', '<button type="button" class="havoc-stamp tabular-nums" aria-pressed="true"><span class="text-[var(--havoc-teal)]">0 FLAGS</span></button>'],
  ['menubar stamp (pressed, status error)', 'bg-[var(--havoc-menubar-bg)]', '<button type="button" class="havoc-stamp tabular-nums" aria-pressed="true"><span class="text-[var(--havoc-vermilion-ink)]">2 FLAGS</span></button>'],
  ['menubar stamp (pressed, collab label)', 'bg-[var(--havoc-menubar-bg)]', '<button type="button" class="havoc-stamp" aria-pressed="true"><span>Local</span></button>'],
  ['toolbar button', 'bg-[var(--havoc-toolbar-bg)]', '<span class="text-[var(--ui-foreground)]">Export</span>'],
  ['rail icon (pressed)', 'bg-[var(--ui-secondary)]', '<span class="text-[var(--ui-foreground)]">Explorer</span>'],
  ['status done', 'bg-[var(--ui-card)]', '<span class="text-[var(--havoc-teal)]">Done</span>'],
  ['status draft', 'bg-[var(--ui-card)]', '<span class="text-[var(--havoc-amber)]">Draft</span>'],
  ['validation success', 'bg-[var(--ui-card)]', '<div class="text-[var(--havoc-teal)]"><span>Valid script</span></div>'],
  ['validation error', 'bg-[var(--ui-card)]', '<li class="text-[var(--havoc-vermilion-ink)]"><span>Invalid line</span></li>'],
  ['problems clear', 'bg-[var(--ui-card)]', '<div class="text-[var(--havoc-teal)]"><span>No problems</span></div>'],
  [
    'validator status pass',
    'bg-[var(--ui-card)]',
    '<span class="inline-flex items-center gap-1 rounded border border-[var(--havoc-hairline)] bg-[var(--ui-secondary)] px-2 py-0.5 text-xs font-medium text-[var(--havoc-teal)]"><span>status: done</span></span>',
  ],
  [
    'validator status draft',
    'bg-[var(--ui-card)]',
    '<span class="inline-flex items-center gap-1 rounded border border-[var(--havoc-hairline)] bg-[var(--ui-secondary)] px-2 py-0.5 text-xs font-medium text-[var(--havoc-amber)]"><span>status: draft</span></span>',
  ],
  [
    'validator issue',
    'bg-[var(--ui-card)]',
    '<li class="rounded-md border border-[var(--havoc-vermilion-ink)] bg-[var(--ui-secondary)] px-2.5 py-2 text-xs text-[var(--havoc-vermilion-ink)]"><span>Line 1 · p01_001</span></li>',
  ],
  ['problem line (hover surface)', 'bg-[var(--ui-secondary)]', '<span class="text-[var(--havoc-vermilion-ink)]">Ln 1</span>'],
  ['diff added', 'bg-[var(--ui-secondary)]', '<div class="text-[var(--havoc-teal)]">+ added</div>'],
  ['diff removed', 'bg-[var(--ui-secondary)]', '<div class="text-[var(--havoc-vermilion-ink)]">- removed</div>'],
  ['diff unchanged', 'bg-[var(--ui-secondary)]', '<div class="text-[var(--ui-muted-foreground)]">unchanged</div>'],
  ['skipped label', 'bg-[var(--ui-card)]', '<div aria-label="Script Split View"><div aria-label="Skip p01_001" data-skipped=""><label><button role="switch" aria-label="Skip p01_001" aria-checked="true"></button><span>#skip</span></label></div></div>'],
  ['skipped field label', 'bg-[var(--ui-card)]', '<div aria-label="Script Split View"><div aria-label="Skip p01_001" data-skipped=""><label><button role="switch" aria-label="Skip p01_001" aria-checked="true"></button><span class="text-[var(--ui-muted-foreground)]">SRC for p01_001</span></label></div></div>'],
  ['comment badge (ObsidianCommentNode)', 'bg-[var(--havoc-sheet-bg)]', commentBadge('Translator note')],
  ['wikilink badge (ObsidianWikilinkNode)', 'bg-[var(--havoc-sheet-bg)]', wikilinkBadge('Linked page')],
  ['wikilink badge (hover surface)', 'bg-[var(--ui-secondary)]', wikilinkBadge('Linked page')],
  ['remote status (hover opacity)', 'bg-[var(--havoc-menubar-bg)]', '<button data-slot="button" class="text-[var(--ui-secondary-foreground)]" style="opacity:1"><span>Local</span></button>'],
  ['count badge', 'bg-[var(--havoc-rail-bg)]', '<span class="havoc-rail-badge">2</span>'],
  // Script block pills (Spec c2e0e3d3): representative production markup — the
  // pill itself carries the solid Surface Inset background and semantic ink,
  // measured over the block-card surface it actually renders on.
  ['pill bubble', 'bg-[var(--ui-card)]', '<span class="havoc-pill-bubble">bubble</span>'],
  ['pill skip', 'bg-[var(--ui-card)]', '<span class="havoc-pill-skip">#skip</span>'],
  ['pill free', 'bg-[var(--ui-card)]', '<span class="havoc-pill-free">free</span>'],
]

// Let Chromium resolve CSS variables, Tailwind's OKLCH and color-mix().
const canvas = document.createElement('canvas')
canvas.width = canvas.height = 1
const ctx = canvas.getContext('2d', { willReadFrequently: true })
function rgba(css) {
  ctx.clearRect(0, 0, 1, 1)
  ctx.fillStyle = css
  ctx.fillRect(0, 0, 1, 1)
  return Array.from(ctx.getImageData(0, 0, 1, 1).data, value => value / 255)
}

function over(top, bottom) {
  const alpha = top[3] + bottom[3] * (1 - top[3])
  if (!alpha) return [0, 0, 0, 0]
  return [...top.slice(0, 3).map((c, i) => (c * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / alpha), alpha]
}

function luminance(rgb) {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const c = rgb[i]
    return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  }, 0)
}

function contrast(text, surface) {
  let fg = rgba(getComputedStyle(text).color)
  let bg = [0, 0, 0, 0]
  for (let node = text; node; node = node.parentElement) {
    const style = getComputedStyle(node)
    const fill = rgba(style.backgroundColor)
    fg = over(fg, fill)
    bg = over(bg, fill)
    fg[3] *= Number(style.opacity)
    bg[3] *= Number(style.opacity)
    if (node === surface) break
  }
  if (bg[3] !== 1) throw new Error('Fixture needs an opaque backing surface')
  const a = luminance(fg)
  const b = luminance(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function contrastRatio(fgCss, bgCss) {
  const bg = rgba(bgCss)
  if (bg[3] !== 1) throw new Error(`Expected opaque surface, got ${bgCss}`)
  const fg = over(rgba(fgCss), bg)
  const a = luminance(fg)
  const b = luminance(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

// Theme activation: every shipped badge ink/surface must come from the active theme tokens.
const badgeCases = [
  ['comment badge tokens', 'amber', commentBadge('Translator note')],
  ['wikilink badge tokens', 'teal', wikilinkBadge('Linked page')],
]

const nonTextChecks = [
  {
    name: 'resizable handle separator',
    markup: '<div class="havoc-workbench"><div data-slot="resizable-handle" data-orientation="horizontal"></div></div>',
    readColor: (rootEl) => getComputedStyle(rootEl.querySelector('[data-slot="resizable-handle"]'), '::after').backgroundColor,
    surfaces: ['--havoc-sheet-bg', '--ui-card', '--havoc-toolbar-bg', '--havoc-menubar-bg', '--ui-background'],
  },
  {
    name: 'header stamp border',
    markup: '<button type="button" class="havoc-stamp">PG 01/12</button>',
    readColor: (rootEl) => getComputedStyle(rootEl.querySelector('.havoc-stamp')).borderTopColor,
    surfaces: ['--havoc-menubar-bg', '--ui-card', '--havoc-toolbar-bg', '--ui-background'],
  },
  {
    name: 'header stamp border (pressed)',
    markup: '<button type="button" class="havoc-stamp" aria-pressed="true"><span>0 FLAGS</span></button>',
    readColor: (rootEl) => getComputedStyle(rootEl.querySelector('.havoc-stamp')).borderTopColor,
    surfaces: ['--havoc-menubar-bg', '--ui-secondary'],
  },
]

export function checkThemeContrast() {
  const root = document.documentElement
  const previous = root.getAttribute('data-theme')
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-10000px;top:0'
  document.body.append(host)
  // Detached nodes do not resolve custom properties, so the probe stays in the tree.
  const probe = document.createElement('span')
  probe.style.cssText = 'position:fixed;left:-10000px;top:0'
  document.body.append(probe)
  const token = (name) => {
    probe.style.color = `var(${name})`
    return getComputedStyle(probe).color
  }
  const results = []
  const themeTokens = {}
  try {
    for (const theme of ['cutting-mat', 'espresso', 'dark', 'light', null]) {
      if (theme) root.setAttribute('data-theme', theme)
      else root.removeAttribute('data-theme')
      const label = theme ?? 'default'
      const tokens = {
        amber: token('--havoc-amber'),
        teal: token('--havoc-teal'),
        secondary: token('--ui-secondary'),
      }
      themeTokens[label] = tokens

      for (const [name, backing, markup] of fixtures) {
        host.innerHTML = `<div style="background-color:${backing.slice(4, -1)}">${markup}</div>`
        const surface = host.firstElementChild
        const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT)
        const text = walker.nextNode().parentElement
        if (getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') {
          throw new Error(`${label}/${name}: missing ${backing}`)
        }
        const ratio = contrast(text, surface)
        results.push({ theme: label, name, ratio: Number(ratio.toFixed(2)), pass: ratio >= 4.5 })
      }

      for (const [name, tokenKey, markup] of badgeCases) {
        host.innerHTML = `<div style="background-color:var(--havoc-sheet-bg)">${markup}</div>`
        const badge = host.firstElementChild.firstElementChild
        const expectedInk = tokens[tokenKey]
        const delimiters = Array.from(badge.querySelectorAll('[aria-hidden="true"]'))
        const badgeStyle = getComputedStyle(badge)
        const checks = {
          ink: badgeStyle.color === expectedInk,
          surface: badgeStyle.backgroundColor === tokens.secondary,
          delimiterCount: delimiters.length === 2,
          // Full-opacity delimiters: no dimming utility may reappear on the syntax markers.
          delimiterOpacity: delimiters.every((node) => getComputedStyle(node).opacity === '1'),
          delimiterInk: delimiters.every((node) => getComputedStyle(node).color === expectedInk),
        }
        results.push({ theme: label, name, pass: Object.values(checks).every(Boolean), checks })
      }

      for (const check of nonTextChecks) {
        host.innerHTML = check.markup
        const fgCss = check.readColor(host)
        for (const surfaceToken of check.surfaces) {
          const ratio = contrastRatio(fgCss, token(surfaceToken))
          results.push({
            theme: label,
            name: `${check.name} vs ${surfaceToken}`,
            ratio: Number(ratio.toFixed(2)),
            pass: ratio >= 3.0,
          })
        }
      }
    }
  } finally {
    host.remove()
    probe.remove()
    if (previous === null) root.removeAttribute('data-theme')
    else root.setAttribute('data-theme', previous)
  }

  // Token ramps must actually swap: every dark theme differs from light, and the two dark
  // ramps (cutting-mat / espresso vs Studio Dark) are not the same palette.
  const labels = Object.keys(themeTokens)
  for (const ramp of ['amber', 'teal']) {
    const darkLabels = labels.filter((label) => label !== 'light')
    results.push({
      theme: 'all',
      name: `${ramp} token swaps per theme`,
      pass:
        Boolean(themeTokens.light) &&
        darkLabels.every((label) => themeTokens[label][ramp] !== themeTokens.light[ramp]) &&
        new Set(darkLabels.map((label) => themeTokens[label][ramp])).size > 1,
    })
  }

  const failed = results.filter(result => !result.pass)
  if (failed.length) throw Object.assign(new Error(`${failed.length} contrast checks failed`), { results })
  return results
}
