import { describe, expect, it } from 'vitest'
import { daysBetween, formatTripRange as fmt, groupSubtitle as sub, tripDay } from './dates'

// ICU puts thin spaces around range dashes.
const plain = (s: string) => s.replace(/[\u2009\u202f]/g, ' ')
const formatTripRange = (...a: Parameters<typeof fmt>) => plain(fmt(...a))
const groupSubtitle = (...a: Parameters<typeof sub>) => plain(sub(...a))

describe('trip dates', () => {
  it('counts days across months and leap years', () => {
    expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2)
    expect(daysBetween('2026-06-12', '2026-06-18')).toBe(6)
  })
  it('formats ranges', () => {
    expect(formatTripRange('2026-06-12', '2026-06-18', 'en-US')).toBe('Jun 12 – 18')
    expect(formatTripRange('2026-06-28', '2026-07-03', 'en-US')).toBe('Jun 28 – Jul 3')
    expect(formatTripRange('2026-06-12', null, 'en-US')).toBe('From Jun 12')
    expect(formatTripRange(null, null, 'en-US')).toBe('')
  })
  it('shows the trip day only during the trip', () => {
    expect(tripDay('2026-06-12', '2026-06-18', '2026-06-14')).toBe('Day 3 of 7')
    expect(tripDay('2026-06-12', '2026-06-18', '2026-06-19')).toBeNull()
    expect(tripDay('2026-06-12', null, '2026-06-14')).toBeNull()
  })
  it('builds the group subtitle', () => {
    expect(groupSubtitle({ kind: 'trip', trip_start_date: '2026-06-12', trip_end_date: '2026-06-18' }, 'en-US', '2026-06-14')).toBe('Trip · Jun 12 – 18 · Day 3 of 7')
    expect(groupSubtitle({ kind: 'household', trip_start_date: null, trip_end_date: null }, 'en-US')).toBe('Household')
  })
})
