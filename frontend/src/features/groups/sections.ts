import type { Group } from '../../db/types'
import { todayISO } from '../../lib/dates'
import type { GroupSummary } from './queries'

export interface GroupTimeBucket {
  key: string
  label: string
  /** Lower ranks appear higher in the Groups list (0 = Upcoming, 1 = This month, ...). */
  rank: number
}

export interface GroupSection {
  key: string
  label: string
  groups: GroupSummary[]
}

/**
 * Resolves the calendar date (YYYY-MM-DD) used to place a group in a time-based
 * section:
 * 1. Entered trip dates (for `trip` groups): `today` while ongoing, `end` after
 *    it ends, `start` before it starts, or whichever single bound is entered.
 * 2. Fallback: date of the latest live expense (never settlements/payments).
 * 3. Final fallback when a group has neither trip dates nor live expenses:
 *    the group's creation date.
 */
export function groupSectionDate(
  group: Pick<Group, 'kind' | 'trip_start_date' | 'trip_end_date' | 'created_at'>,
  lastExpenseDate: string | null | undefined,
  today = todayISO(),
): string {
  if (group.kind === 'trip') {
    const start = group.trip_start_date
    const end = group.trip_end_date
    if (start && end) {
      if (end < start) return start
      if (today < start) return start
      if (today > end) return end
      return today
    }
    if (end) return end
    if (start) return start
  }
  if (lastExpenseDate) return lastExpenseDate
  return todayISO(new Date(group.created_at))
}

/** Maps a YYYY-MM-DD date to its time-based section bucket relative to `today`. */
export function groupTimeBucket(date: string, today = todayISO()): GroupTimeBucket {
  const curYear = Number(today.slice(0, 4))
  const curMonth = Number(today.slice(5, 7))
  const prevYear = curMonth === 1 ? curYear - 1 : curYear
  const prevMonth = curMonth === 1 ? 12 : curMonth - 1

  const y = Number(date.slice(0, 4))
  const m = Number(date.slice(5, 7))

  if (y > curYear || (y === curYear && m > curMonth)) {
    return { key: 'upcoming', label: 'Upcoming', rank: 0 }
  }
  if (y === curYear && m === curMonth) {
    return { key: 'this-month', label: 'This month', rank: 1 }
  }
  if (y === prevYear && m === prevMonth) {
    return { key: 'last-month', label: 'Last month', rank: 2 }
  }
  if (y === curYear) {
    return { key: 'earlier-this-year', label: 'Earlier this year', rank: 3 }
  }
  if (y === curYear - 1) {
    return { key: 'last-year', label: 'Last year', rank: 4 }
  }
  return { key: `year-${y}`, label: String(y), rank: 5 + (curYear - 2 - y) }
}

/** Divides groups into ordered time-based sections, preserving relative order within each section. */
export function sectionGroups(summaries: readonly GroupSummary[], today = todayISO()): GroupSection[] {
  const byKey = new Map<string, { rank: number; section: GroupSection }>()
  for (const s of summaries) {
    const date = groupSectionDate(s.group, s.last_expense_date, today)
    const bucket = groupTimeBucket(date, today)
    let entry = byKey.get(bucket.key)
    if (!entry) {
      entry = { rank: bucket.rank, section: { key: bucket.key, label: bucket.label, groups: [] } }
      byKey.set(bucket.key, entry)
    }
    entry.section.groups.push(s)
  }
  return [...byKey.values()].sort((a, b) => a.rank - b.rank).map((e) => e.section)
}
