import { describe, expect, it, vi } from 'vitest'
import { QUILT_PALETTES, drawQuilt, quiltSpec } from './quilt'

describe('Splittr Quilt generator', () => {
  it('is completely deterministic for a given group id', () => {
    const a = quiltSpec('0194b8c2-1a40-lisbon')
    const b = quiltSpec('0194b8c2-1a40-lisbon')
    expect(a).toEqual(b)
  })

  it('produces 4 distinct geometric motifs with contrasting cell foregrounds', () => {
    for (let i = 0; i < 40; i++) {
      const spec = quiltSpec(`0194b8c2-group-${i}`)
      expect(spec.cells).toHaveLength(4)
      const kinds = new Set(spec.cells.map((c) => c.kind))
      expect(kinds.size).toBe(4)
      for (const cell of spec.cells) {
        expect(cell.fg).not.toBe(cell.bg)
        expect([0, 90, 180, 270]).toContain(cell.rot)
      }
    }
  })

  it('distributes across the curated palettes', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 120; i++) {
      seen.add(quiltSpec(`group-seed-${i}`).palette.name)
    }
    expect(seen.size).toBe(QUILT_PALETTES.length)
  })

  it('draws cleanly onto a Canvas 2D context across all motif kinds', () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      rotate: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      fillRect: vi.fn(),
      fillStyle: '',
    } as unknown as CanvasRenderingContext2D

    for (let i = 0; i < 20; i++) {
      drawQuilt(ctx, `canvas-group-${i}`, 10, 20, 128)
    }
    expect(ctx.save).toHaveBeenCalled()
    expect(ctx.restore).toHaveBeenCalled()
    expect(ctx.fillRect).toHaveBeenCalled()
  })
})
