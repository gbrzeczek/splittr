// Shareable PNG summary card (SPEC §1.4, DESIGN.md §9), drawn with the
// Canvas 2D API on the device: it works offline, needs no headless browser
// on the server, and renders the same in iOS Safari. Always the light
// theme: colors are read from the design tokens under `.theme-light`.

import '@fontsource-variable/inter'
import { formatAmount } from '../../lib/money'
import { avatarQuilt } from '../../lib/avatar'
import { drawQuilt, drawQuiltSpec } from '../../lib/quilt'
import type { CategoryView } from '../expenses/categories'
import type { CurrencySummary } from '../summaries/summary'

export const CARD_W = 1080
export const CARD_H = 1350
const PAD = 48
const FONT = "'Inter Variable', Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"

export interface CardTransfer {
  /** `seed` comes from `avatarSeed()`, as in the app. */
  from: { seed: string; name: string }
  to: { seed: string; name: string }
  amount: number
  currency: string
}

export interface CardInput {
  groupName: string
  /** "Jun 12–18" or "" */
  dates: string
  /** Seed for the deterministic Splittr Quilt fallback when there's no photo. */
  groupId: string
  photo: Blob | null
  /** Per currency, the group's currency first. */
  summaries: CurrencySummary[]
  transfers: CardTransfer[]
  categories: CategoryView[]
  locale: string
  /** Export date, e.g. "Dec 4, 2026". */
  exportedOn: string
}

type Tokens = Record<'bg' | 'surface' | 'surface2' | 'text' | 'muted' | 'accent' | 'onAccent' | 'border', string> & {
  cat: (color: string) => string
}

/** Light-theme token values, resolved from tokens.css. */
function lightTokens(): Tokens {
  const el = document.createElement('div')
  el.className = 'theme-light'
  el.style.display = 'none'
  document.body.appendChild(el)
  const cs = getComputedStyle(el)
  const v = (name: string) => cs.getPropertyValue(name).trim()
  const cats: Record<string, string> = {}
  for (const c of ['food', 'groceries', 'transport', 'lodging', 'activities', 'utilities', 'shopping', 'other']) cats[c] = v(`--cat-${c}`)
  const t: Tokens = {
    bg: v('--bg'),
    surface: v('--surface'),
    surface2: v('--surface-2'),
    text: v('--text'),
    muted: v('--text-muted'),
    accent: v('--accent'),
    onAccent: v('--on-accent'),
    border: v('--border'),
    cat: (c) => cats[c] ?? cats.other,
  }
  el.remove()
  return t
}

/** Makes sure Inter is loaded (precached, so this works offline). */
async function loadFonts() {
  if (!document.fonts) return
  await Promise.all(['500', '600', '700', '800'].map((w) => document.fonts.load(`${w} 32px 'Inter Variable'`).catch(() => [])))
}

const font = (size: number, weight: number) => `${weight} ${size}px ${FONT}`

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
}

/** Draws text with letter spacing (uppercase labels). */
function spaced(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, em: number) {
  const c = ctx as CanvasRenderingContext2D & { letterSpacing?: string }
  const size = parseFloat(ctx.font.split(' ')[1])
  if ('letterSpacing' in c) {
    c.letterSpacing = `${size * em}px`
    ctx.fillText(text, x, y)
    c.letterSpacing = '0px'
  } else ctx.fillText(text, x, y)
}

/** Truncates text with an ellipsis to fit maxWidth. */
function fit(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  let s = text
  while (s.length > 1 && ctx.measureText(s + '…').width > maxWidth) s = s.slice(0, -1)
  return s + '…'
}

/**
 * Draws an amount at uniform size, shrunk to fit maxWidth. Returns the width drawn.
 */
function amount(ctx: CanvasRenderingContext2D, minor: number, currency: string, locale: string, x: number, y: number, size: number, color: string, maxWidth: number, align: 'left' | 'right' = 'left'): number {
  const text = formatAmount(minor, currency, { locale }).text
  const measure = (s: number) => {
    ctx.font = font(s, 800)
    return ctx.measureText(text).width
  }
  let s = size
  while (s > 24 && measure(s) > maxWidth) s -= 2
  const total = measure(s)
  const cx = align === 'right' ? x - total : x
  ctx.fillStyle = color
  ctx.font = font(s, 800)
  ctx.fillText(text, cx, y)
  return total
}

function initials(name: string): string {
  const w = name.trim().split(/\s+/).filter(Boolean)
  if (!w.length) return '?'
  return ((([...w[0]][0] ?? '') + (w.length > 1 ? ([...w[w.length - 1]][0] ?? '') : '')) as string).toUpperCase()
}

/** The app's avatar (DESIGN.md §7.10): the person's quilt in a circle, initials on a pale badge. */
function avatar(ctx: CanvasRenderingContext2D, seed: string, name: string, cx: number, cy: number, r: number) {
  const spec = avatarQuilt(seed)
  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.clip()
  drawQuiltSpec(ctx, spec, cx - r, cy - r, r * 2)
  ctx.restore()
  ctx.beginPath()
  ctx.arc(cx, cy, r * 0.75, 0, Math.PI * 2)
  ctx.fillStyle = spec.palette.pale
  ctx.fill()
  const text = initials(name)
  ctx.fillStyle = spec.palette.deep
  ctx.font = font(Math.round(r * (text.length > 1 ? 0.56 : 0.68)), 700)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, cx, cy + 1)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
}

async function loadImage(blob: Blob): Promise<ImageBitmap | HTMLImageElement | null> {
  try {
    if ('createImageBitmap' in window) return await createImageBitmap(blob)
  } catch {
    // fall through
  }
  return new Promise((resolve) => {
    const img = new Image()
    const url = URL.createObjectURL(blob)
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = url
  })
}

/** Renders the summary card to a canvas. */
export async function drawCard(canvas: HTMLCanvasElement, input: CardInput): Promise<void> {
  await loadFonts()
  const t = lightTokens()
  canvas.width = CARD_W
  canvas.height = CARD_H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is not available.')
  const { locale } = input

  // Background
  ctx.fillStyle = t.bg
  ctx.fillRect(0, 0, CARD_W, CARD_H)

  // 1. Header band
  const bandH = 280
  ctx.fillStyle = t.accent
  ctx.fillRect(0, 0, CARD_W, bandH)
  const pr = 64
  const pcx = PAD + pr + 6
  const pcy = bandH / 2
  ctx.beginPath()
  ctx.arc(pcx, pcy, pr + 6, 0, Math.PI * 2)
  ctx.fillStyle = t.surface
  ctx.fill()
  const img = input.photo ? await loadImage(input.photo) : null
  if (img) {
    ctx.save()
    ctx.beginPath()
    ctx.arc(pcx, pcy, pr, 0, Math.PI * 2)
    ctx.clip()
    const iw = 'naturalWidth' in img ? img.naturalWidth : img.width
    const ih = 'naturalHeight' in img ? img.naturalHeight : img.height
    const sc = Math.max((pr * 2) / iw, (pr * 2) / ih)
    ctx.drawImage(img, pcx - (iw * sc) / 2, pcy - (ih * sc) / 2, iw * sc, ih * sc)
    ctx.restore()
  } else {
    ctx.save()
    ctx.beginPath()
    ctx.arc(pcx, pcy, pr, 0, Math.PI * 2)
    ctx.clip()
    drawQuilt(ctx, input.groupId, pcx - pr, pcy - pr, pr * 2)
    ctx.restore()
  }
  const tx = pcx + pr + 6 + 36
  const tw = CARD_W - tx - PAD
  ctx.fillStyle = t.onAccent
  ctx.font = font(64, 800)
  ctx.fillText(fit(ctx, input.groupName, tw), tx, input.dates ? pcy + 4 : pcy + 22)
  if (input.dates) {
    ctx.globalAlpha = 0.8
    ctx.font = font(28, 500)
    ctx.fillText(fit(ctx, input.dates, tw), tx, pcy + 52)
    ctx.globalAlpha = 1
  }

  // 2. Stat cards
  const main = input.summaries[0]
  const others = input.summaries.slice(1)
  const cardY = bandH + PAD
  const cardH = others.length ? 236 : 200
  const gap = 24
  const cw = (CARD_W - PAD * 2 - gap) / 2
  const stat = (x: number, label: string, pick: (s: CurrencySummary) => number) => {
    ctx.fillStyle = t.surface
    roundRect(ctx, x, cardY, cw, cardH, 36)
    ctx.fill()
    ctx.fillStyle = t.muted
    ctx.font = font(26, 600)
    spaced(ctx, label.toUpperCase(), x + 36, cardY + 64, 0.06)
    if (main) amount(ctx, pick(main), main.currency, locale, x + 36, cardY + 148, 72, t.text, cw - 72)
    let oy = cardY + 196
    for (const o of others.slice(0, 2)) {
      if (pick(o) === 0) continue
      ctx.fillStyle = t.muted
      ctx.font = font(28, 500)
      ctx.fillText(fit(ctx, `+ ${formatAmount(pick(o), o.currency, { locale }).text}`, cw - 72), x + 36, oy)
      oy += 34
    }
  }
  stat(PAD, 'Total spent', (s) => s.total)
  stat(PAD + cw + gap, 'Spent by me', (s) => s.spentByMe)

  // 3. Settle up
  let y = cardY + cardH + 72
  ctx.fillStyle = t.muted
  ctx.font = font(26, 600)
  spaced(ctx, 'SETTLE UP', PAD + 8, y, 0.06)
  y += 28
  const shown = input.transfers.slice(0, 5)
  const rowH = 80
  const listH = Math.max(1, shown.length) * rowH + (input.transfers.length > 5 ? 56 : 0) + 16
  ctx.fillStyle = t.surface
  roundRect(ctx, PAD, y, CARD_W - PAD * 2, listH, 36)
  ctx.fill()
  if (shown.length === 0) {
    ctx.fillStyle = t.muted
    ctx.font = font(32, 500)
    ctx.fillText('Everyone is settled up', PAD + 36, y + 58)
  }
  shown.forEach((tr, i) => {
    const ry = y + 8 + i * rowH
    const cy = ry + rowH / 2
    if (i > 0) {
      ctx.fillStyle = t.border
      ctx.fillRect(PAD + 36, ry, CARD_W - PAD * 2 - 72, 2)
    }
    avatar(ctx, tr.from.seed, tr.from.name, PAD + 36 + 24, cy, 24)
    const right = CARD_W - PAD - 36
    const aw = amount(ctx, tr.amount, tr.currency, locale, right, cy + 12, 32, t.text, 300, 'right')
    ctx.fillStyle = t.text
    ctx.font = font(32, 600)
    const nameW = (right - aw - 24 - (PAD + 96) - 48 - 48) / 2
    let nx = PAD + 96
    const from = fit(ctx, tr.from.name, nameW)
    ctx.fillText(from, nx, cy + 12)
    nx += ctx.measureText(from).width + 14
    ctx.fillStyle = t.muted
    ctx.fillText('→', nx, cy + 12)
    nx += ctx.measureText('→').width + 14
    avatar(ctx, tr.to.seed, tr.to.name, nx + 24, cy, 24)
    nx += 62
    ctx.fillStyle = t.text
    ctx.font = font(32, 600)
    ctx.fillText(fit(ctx, tr.to.name, nameW), nx, cy + 12)
  })
  if (input.transfers.length > 5) {
    ctx.fillStyle = t.muted
    ctx.font = font(28, 500)
    ctx.fillText(`+${input.transfers.length - 5} more in Splittr`, PAD + 36, y + 8 + shown.length * rowH + 36)
  }
  y += listH + 72

  // 4. By category (main currency)
  if (main && main.total > 0) {
    ctx.fillStyle = t.muted
    ctx.font = font(26, 600)
    spaced(ctx, `BY CATEGORY${input.summaries.length > 1 ? ` · ${main.currency}` : ''}`, PAD + 8, y, 0.06)
    y += 28
    const top = main.byCategory.slice(0, 4).map((b) => ({ ...b, cat: input.categories.find((c) => c.id === b.id) ?? input.categories.find((c) => c.id === 'other')! }))
    const rest = main.byCategory.slice(4).reduce((a, b) => a + b.total, 0)
    const segs = [...top.map((b) => ({ name: b.cat.name, color: t.cat(b.cat.color), total: b.total }))]
    if (rest > 0) segs.push({ name: 'Other', color: t.cat('other'), total: rest })
    const bw = CARD_W - PAD * 2
    ctx.save()
    roundRect(ctx, PAD, y, bw, 48, 24)
    ctx.clip()
    ctx.fillStyle = t.surface2
    ctx.fillRect(PAD, y, bw, 48)
    // Integer pixel widths: floor each, give the remainder to the last.
    let x = PAD
    let used = 0
    segs.forEach((sg, i) => {
      const w = i === segs.length - 1 ? bw - used : Number((BigInt(bw) * BigInt(sg.total)) / BigInt(main.total))
      ctx.fillStyle = sg.color
      ctx.fillRect(x, y, w, 48)
      if (i > 0) {
        ctx.fillStyle = t.surface
        ctx.fillRect(x, y, 3, 48)
      }
      x += w
      used += w
    })
    ctx.restore()
    y += 48 + 52
    // Legend, two columns.
    const colW = bw / 2
    segs.forEach((sg, i) => {
      const lx = PAD + (i % 2) * colW
      const ly = y + Math.floor(i / 2) * 48
      ctx.fillStyle = sg.color
      ctx.beginPath()
      ctx.arc(lx + 12, ly - 10, 12, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = t.text
      ctx.font = font(28, 600)
      const pct = `${Number((BigInt(sg.total) * 100n) / BigInt(main.total))}%`
      const label = fit(ctx, sg.name, colW - 40 - 100)
      ctx.fillText(label, lx + 36, ly)
      ctx.fillStyle = t.muted
      ctx.font = font(28, 500)
      ctx.fillText(pct, lx + 36 + ctx.measureText(label).width + 12, ly)
    })
  }

  // 5. Footer
  ctx.fillStyle = t.muted
  ctx.font = font(24, 800)
  ctx.fillText('Splittr', PAD + 8, CARD_H - PAD)
  ctx.font = font(24, 500)
  ctx.textAlign = 'right'
  ctx.fillText(`Exported ${input.exportedOn}`, CARD_W - PAD - 8, CARD_H - PAD)
  ctx.textAlign = 'left'
}

/** Renders the card to a PNG file. */
export async function renderCard(input: CardInput, fileName: string): Promise<File> {
  const canvas = document.createElement('canvas')
  await drawCard(canvas, input)
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make the image.'))), 'image/png'))
  return new File([blob], fileName, { type: 'image/png' })
}
