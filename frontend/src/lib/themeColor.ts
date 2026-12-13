// The status bar / browser chrome color follows the screen. While a sheet or
// menu dims the page with the scrim, the status bar dims with it (as native
// sheets do) instead of staying a bright strip above a dark screen.

const SCRIM_ALPHA = 0.4
let dimmers = 0

function metas(): HTMLMetaElement[] {
  return typeof document === 'undefined' ? [] : Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'))
}

/** `#rrggbb` mixed toward black by the scrim's alpha. */
export function dimmed(hex: string, alpha = SCRIM_ALPHA): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return hex
  const n = parseInt(m[1], 16)
  const ch = (shift: number) => Math.round(((n >> shift) & 255) * (1 - alpha))
  return `#${[ch(16), ch(8), ch(0)].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

/** Sets a theme-color meta's resting color (keeps it dimmed while a scrim is up). */
export function setThemeColor(meta: HTMLMetaElement, color: string) {
  meta.dataset.base = color
  meta.content = dimmers > 0 ? dimmed(color) : color
}

function refresh() {
  for (const m of metas()) {
    const base = m.dataset.base ?? m.content
    m.dataset.base = base
    m.content = dimmers > 0 ? dimmed(base) : base
  }
}

/** Counted: every `dimChrome(true)` is paired with a `dimChrome(false)`. */
export function dimChrome(on: boolean) {
  const before = dimmers
  dimmers = Math.max(0, dimmers + (on ? 1 : -1))
  if ((before === 0) !== (dimmers === 0)) refresh()
}
