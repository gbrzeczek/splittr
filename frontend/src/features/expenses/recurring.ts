import type { Cadence } from '../../db/types'

// Mirrors groups.Occurrence in Go: occurrence n of a schedule starting on
// `start` (months and years clamp to the month's last day).

export function occurrence(start: string, cadence: Cadence, n: number): string {
  const [y, m, d] = start.split('-').map(Number)
  if (cadence === 'weekly') {
    const t = new Date(Date.UTC(y, m - 1, d + 7 * n))
    return t.toISOString().slice(0, 10)
  }
  const months = cadence === 'yearly' ? 12 * n : n
  const first = new Date(Date.UTC(y, m - 1 + months, 1))
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10)
}

export const cadenceLabel: Record<Cadence, string> = { weekly: 'Every week', monthly: 'Every month', yearly: 'Every year' }
