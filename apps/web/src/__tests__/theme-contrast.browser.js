// Run in Chromium on the Vite app: await import('/src/__tests__/theme-contrast.browser.js').then(m => m.checkThemeContrast())
const fixtures = [
  ['editor', 'bg-[var(--vsc-editor-bg)]', '<span>Editor text</span>'],
  ['muted', 'bg-[var(--vsc-selection-bg)]', '<span class="text-[var(--ui-muted-foreground)]">Selected metadata</span>'],
  ['gutter', 'bg-[var(--vsc-editor-bg)]', '<span class="text-[var(--vsc-gutter-fg)]">12</span>'],
  ['status done', 'bg-[var(--ui-muted)]', '<span class="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">Done</span>'],
  ['status draft', 'bg-[var(--ui-muted)]', '<span class="bg-amber-500/15 text-amber-800 dark:text-amber-300">Draft</span>'],
  ['validation success', 'bg-[var(--vsc-sidebar-bg)]', '<div class="bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"><span>Valid script</span></div>'],
  ['validation error', 'bg-[var(--vsc-sidebar-bg)]', '<li class="bg-red-500/10 text-red-800 dark:text-red-200"><span>Invalid line</span></li>'],
  ['problems clear', 'bg-[var(--vsc-panel-bg)]', '<div class="text-emerald-400"><span>No problems</span></div>'],
  ['problem line (hover surface)', 'bg-[var(--vsc-hover-bg)]', '<span class="text-[var(--ui-primary)]">Ln 1</span>'],
  ['diff added', 'bg-[var(--ui-muted)]', '<div class="bg-emerald-500/15 text-emerald-300">+ added</div>'],
  ['diff removed', 'bg-[var(--ui-muted)]', '<div class="bg-red-500/15 text-red-300">- removed</div>'],
  ['diff unchanged', 'bg-[var(--ui-muted)]', '<div class="opacity-75">unchanged</div>'],
  ['skipped label', 'bg-[var(--vsc-sidebar-bg)]', '<div aria-label="Script Split View"><div class="opacity-75 bg-[var(--ui-background)]"><label><button role="switch" aria-label="Skip p01_001" aria-checked="true"></button><span>#skip</span></label></div></div>'],
  ['skipped field label', 'bg-[var(--vsc-sidebar-bg)]', '<div aria-label="Script Split View"><div class="opacity-75 bg-[var(--ui-background)]"><label><button role="switch" aria-label="Skip p01_001" aria-checked="true"></button><span class="text-[var(--ui-muted-foreground)]">SRC for p01_001</span></label></div></div>'],
  ['comment', 'bg-[var(--vsc-editor-bg)]', '<span class="bg-amber-500/10 text-amber-800 dark:text-amber-200"><span>Translator note</span></span>'],
  ['comment delimiter', 'bg-[var(--vsc-editor-bg)]', '<span class="bg-amber-500/10 text-amber-800 dark:text-amber-200"><span class="opacity-65" aria-hidden="true">%%</span></span>'],
  ['wikilink', 'bg-[var(--vsc-editor-bg)]', '<button class="bg-blue-500/10 text-blue-700 dark:text-blue-300"><span>Linked page</span></button>'],
  ['wikilink (hover surface)', 'bg-[var(--vsc-editor-bg)]', '<button class="text-blue-700 dark:text-blue-300" style="background-color:color-mix(in oklab,var(--color-blue-500) 20%,transparent)"><span>Linked page</span></button>'],
  ['remote status (hover opacity)', 'bg-[var(--vsc-statusbar-bg)]', '<button data-slot="button" class="bg-[var(--vsc-remote-bg)] text-[var(--vsc-remote-fg)]" style="opacity:.9"><span>Local</span></button>'],
  ['count badge', 'bg-[var(--vsc-activitybar-bg)]', '<span class="bg-[var(--ui-primary)] text-[var(--ui-primary-foreground)]">2</span>'],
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

export function checkThemeContrast() {
  const root = document.documentElement
  const previous = root.getAttribute('data-theme')
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-10000px;top:0'
  document.body.append(host)
  const results = []
  try {
    for (const theme of ['espresso', 'dark', 'light', null]) {
      if (theme) root.setAttribute('data-theme', theme)
      else root.removeAttribute('data-theme')
      const label = theme ?? 'default'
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
      host.innerHTML = '<span class="text-amber-800 dark:text-amber-200">variant</span><span style="color:var(--color-amber-800)">light</span><span style="color:var(--color-amber-200)">dark</span>'
      const [actual, light, dark] = Array.from(host.children, el => getComputedStyle(el).color)
      results.push({ theme: label, name: 'dark variant', pass: light !== dark && actual === (theme === 'light' ? light : dark) })
    }
  } finally {
    host.remove()
    if (previous === null) root.removeAttribute('data-theme')
    else root.setAttribute('data-theme', previous)
  }
  const failed = results.filter(result => !result.pass)
  if (failed.length) throw Object.assign(new Error(`${failed.length} contrast checks failed`), { results })
  return results
}
