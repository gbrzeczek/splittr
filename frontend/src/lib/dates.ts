// Calendar-date helpers for trip dates (YYYY-MM-DD, no time zone).

/** Today's local date as YYYY-MM-DD. */
export function todayISO(now = new Date()): string {
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${m}-${d}`
}

function utc(d: string): number {
  const [y, m, day] = d.split('-').map(Number)
  return Date.UTC(y, m - 1, day)
}

const DAY = 86_400_000

/** Whole days from a to b (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((utc(b) - utc(a)) / DAY)
}

/** "Jun 12–18", "Jun 28 – Jul 3", "Dec 30, 2026 – Jan 2, 2027"; open ends allowed. */
export function formatTripRange(start: string | null, end: string | null, locale?: string): string {
  const fmt = (d: string, opts: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...opts }).format(utc(d))
  if (start && end) {
    const f = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'short', day: 'numeric', ...(start.slice(0, 4) !== end.slice(0, 4) ? { year: 'numeric' } : {}) })
    return f.formatRange(utc(start), utc(end))
  }
  if (start) return `From ${fmt(start, { month: 'short', day: 'numeric' })}`
  if (end) return `Until ${fmt(end, { month: 'short', day: 'numeric' })}`
  return ''
}

/** "Day 3 of 7" while a trip is under way, else null. */
export function tripDay(start: string | null, end: string | null, today = todayISO()): string | null {
  if (!start || !end || today < start || today > end) return null
  return `Day ${daysBetween(start, today) + 1} of ${daysBetween(start, end) + 1}`
}

const kindLabel = { trip: 'Trip', household: 'Household', other: 'Group' } as const

/** Subtitle under a group title: "Trip · Jun 12–18 · Day 3 of 7". */
export function groupSubtitle(g: { kind: 'trip' | 'household' | 'other'; trip_start_date: string | null; trip_end_date: string | null }, locale?: string, today = todayISO()): string {
  const parts: string[] = [kindLabel[g.kind]]
  if (g.kind === 'trip') {
    const range = formatTripRange(g.trip_start_date, g.trip_end_date, locale)
    if (range) parts.push(range)
    const day = tripDay(g.trip_start_date, g.trip_end_date, today)
    if (day) parts.push(day)
  }
  return parts.join(' · ')
}
