/**
 * Deterministic "Splittr Quilt" miniature generator for expense groups
 * (DESIGN.md §7.10). Computes a crisp 2×2 Bauhaus geometric tile purely from
 * `group.id` so every group — including existing ones — gets a stable, offline
 * visual identity with zero database storage or network requests.
 */

export interface QuiltPalette {
  readonly name: string
  readonly deep: string
  readonly mid: string
  readonly light: string
  readonly pale: string
}

/** 12 curated palettes avoiding pure green/red balance semantics. */
export const QUILT_PALETTES: readonly QuiltPalette[] = [
  { name: 'Terracotta', deep: '#9A3412', mid: '#EA580C', light: '#FB923C', pale: '#FFEDD5' },
  { name: 'Cobalt', deep: '#1E3A8A', mid: '#2563EB', light: '#60A5FA', pale: '#DBEAFE' },
  { name: 'Lagoon', deep: '#115E59', mid: '#0D9488', light: '#2DD4BF', pale: '#CCFBF1' },
  { name: 'Plum', deep: '#4C1D95', mid: '#7C3AED', light: '#A78BFA', pale: '#EDE9FE' },
  { name: 'Berry', deep: '#831843', mid: '#DB2777', light: '#F472B6', pale: '#FCE7F3' },
  { name: 'Nordic', deep: '#155E75', mid: '#0891B2', light: '#22D3EE', pale: '#CFFAFE' },
  { name: 'Ochre', deep: '#78350F', mid: '#D97706', light: '#FBBF24', pale: '#FEF3C7' },
  { name: 'Indigo', deep: '#312E81', mid: '#4F46E5', light: '#818CF8', pale: '#E0E7FF' },
  { name: 'Coral Dusk', deep: '#3B1D5A', mid: '#E05A47', light: '#FBA889', pale: '#FFE8DF' },
  { name: 'Fjord Sand', deep: '#164E63', mid: '#0284C7', light: '#F5B942', pale: '#E0F2FE' },
  { name: 'Orchid Sun', deep: '#581C87', mid: '#C026D3', light: '#FB923C', pale: '#FAE8FF' },
  { name: 'Slate Gold', deep: '#1E293B', mid: '#475569', light: '#F59E0B', pale: '#F1F5F9' },
]

export type QuiltMotif = 0 | 1 | 2 | 3 | 4 | 5 | 6

export interface QuiltCell {
  col: 0 | 1
  row: 0 | 1
  kind: QuiltMotif
  rot: 0 | 90 | 180 | 270
  bg: string
  fg: string
}

export interface QuiltSpec {
  palette: QuiltPalette
  bg: string
  cells: [QuiltCell, QuiltCell, QuiltCell, QuiltCell]
}

function fnv1a(str: string): number {
  let h = 2166136261 >>> 0
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}

function makeRng(seed: string): () => number {
  let s = fnv1a(seed) || 1
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]
}

function shuffle<T>(rng: () => number, items: readonly T[]): T[] {
  const a = items.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

const MOTIFS: readonly QuiltMotif[] = [0, 1, 2, 3, 4, 5, 6]
const ROTATIONS: readonly (0 | 90 | 180 | 270)[] = [0, 90, 180, 270]

/** Computes the deterministic 2×2 Splittr Quilt recipe for a group id. */
export function quiltSpec(id: string): QuiltSpec {
  const palette = QUILT_PALETTES[fnv1a('pal:' + id) % QUILT_PALETTES.length]
  const rng = makeRng('quilt:' + id)
  const chosenMotifs = shuffle(rng, MOTIFS).slice(0, 4)
  const cellBgs = shuffle(rng, [palette.deep, palette.mid, palette.light, palette.deep])

  const cells = chosenMotifs.map((kind, i): QuiltCell => {
    const col = (i % 2) as 0 | 1
    const row = (i < 2 ? 0 : 1) as 0 | 1
    const rot = pick(rng, ROTATIONS)
    const bg = cellBgs[i]
    const fgChoices =
      bg === palette.deep
        ? [palette.light, palette.pale, palette.mid]
        : bg === palette.mid
          ? [palette.pale, palette.deep]
          : [palette.deep, palette.mid]
    const fg = pick(rng, fgChoices)
    return { col, row, kind, rot, bg, fg }
  }) as [QuiltCell, QuiltCell, QuiltCell, QuiltCell]

  return { palette, bg: palette.deep, cells }
}

/**
 * Draws the Splittr Quilt onto a Canvas 2D context inside the square
 * `(x, y, size, size)`. Matches the SVG renderer in `components/ui/QuiltCells.tsx` 1:1.
 */
export function drawQuilt(ctx: CanvasRenderingContext2D, id: string, x: number, y: number, size: number): void {
  drawQuiltSpec(ctx, quiltSpec(id), x, y, size)
}

/** Draws an already computed quilt (also used for member avatars). */
export function drawQuiltSpec(ctx: CanvasRenderingContext2D, spec: QuiltSpec, x: number, y: number, size: number): void {
  const scale = size / 64

  ctx.save()
  ctx.translate(x, y)
  ctx.scale(scale, scale)
  ctx.fillStyle = spec.bg
  ctx.fillRect(0, 0, 64, 64)

  for (const cell of spec.cells) {
    const ox = cell.col * 32
    const oy = cell.row * 32
    ctx.save()
    ctx.beginPath()
    ctx.rect(ox, oy, 32, 32)
    ctx.clip()

    ctx.translate(ox, oy)
    ctx.fillStyle = cell.bg
    ctx.fillRect(0, 0, 32, 32)

    if (cell.rot !== 0) {
      ctx.translate(16, 16)
      ctx.rotate((cell.rot * Math.PI) / 180)
      ctx.translate(-16, -16)
    }

    ctx.fillStyle = cell.fg
    switch (cell.kind) {
      case 0:
        // Quarter-circle from top-left corner
        ctx.beginPath()
        ctx.moveTo(0, 0)
        ctx.lineTo(32, 0)
        ctx.arc(0, 0, 32, 0, Math.PI / 2, false)
        ctx.closePath()
        ctx.fill()
        break
      case 1:
        // Diagonal half-triangle
        ctx.beginPath()
        ctx.moveTo(0, 0)
        ctx.lineTo(32, 0)
        ctx.lineTo(0, 32)
        ctx.closePath()
        ctx.fill()
        break
      case 2:
        // Semicircle arch resting on bottom edge
        ctx.beginPath()
        ctx.arc(16, 32, 16, Math.PI, 0, false)
        ctx.closePath()
        ctx.fill()
        break
      case 3:
        // Centered disc
        ctx.beginPath()
        ctx.arc(16, 16, 10.5, 0, Math.PI * 2)
        ctx.fill()
        break
      case 4:
        // Concentric ring
        ctx.beginPath()
        ctx.arc(16, 16, 11.5, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = cell.bg
        ctx.beginPath()
        ctx.arc(16, 16, 5.2, 0, Math.PI * 2)
        ctx.fill()
        break
      case 5:
        // Split half bar
        ctx.fillRect(0, 0, 16, 32)
        break
      case 6:
        // Diagonal paired quarter-leaves
        ctx.beginPath()
        ctx.moveTo(0, 0)
        ctx.arc(0, 16, 16, -Math.PI / 2, 0, false)
        ctx.lineTo(0, 16)
        ctx.closePath()
        ctx.fill()
        ctx.beginPath()
        ctx.moveTo(32, 32)
        ctx.arc(32, 16, 16, Math.PI / 2, Math.PI, false)
        ctx.lineTo(32, 16)
        ctx.closePath()
        ctx.fill()
        break
    }

    ctx.restore()
  }

  ctx.restore()
}
