import { describe, expect, it } from 'vitest'
import type { Expense, Settlement } from '../../db/types'
import { dayTotals, divRound, outsideTrip, percentOf, summarize, tripDayNumber, tripDaysElapsed } from './summary'

let n = 0
function expense(p: {
  date: string
  base: number
  currency?: string
  cat?: string | null
  payers: Record<string, number>
  shares: Record<string, number>
  deleted?: boolean
}): Expense {
  const cur = p.currency ?? 'EUR'
  const entries = (r: Record<string, number>) => Object.entries(r).map(([member_id, amount_minor]) => ({ member_id, input: 0, amount_minor }))
  return {
    id: `x${++n}`,
    group_id: 'g',
    title: 't',
    notes: '',
    category_id: p.cat === undefined ? 'food' : p.cat,
    expense_date: p.date,
    original_amount_minor: p.base,
    original_currency: cur,
    fx_rate_micros: 1_000_000,
    base_currency: cur,
    base_amount_minor: p.base,
    payer_split_mode: 'even',
    expense_split_mode: 'even',
    payers: entries(p.payers),
    shares: entries(p.shares),
    items: [],
    recurring_rule_id: null,
    created_by: 'a',
    created_at: n,
    version: 1,
    updated_at: n,
    deleted_at: p.deleted ? 1 : null,
  }
}

function settlement(from: string, to: string, amount: number, currency = 'EUR'): Settlement {
  return {
    id: `s${++n}`,
    group_id: 'g',
    from_member_id: from,
    to_member_id: to,
    original_amount_minor: amount,
    original_currency: currency,
    fx_rate_micros: 1_000_000,
    base_currency: currency,
    base_amount_minor: amount,
    note: '',
    settled_at: '2026-06-14',
    created_at: n,
    version: 1,
    updated_at: n,
    deleted_at: null,
  }
}

const trip = { kind: 'trip' as const, trip_start_date: '2026-06-12', trip_end_date: '2026-06-18', default_currency: 'EUR' }

describe('integer helpers', () => {
  it('rounds half away from zero', () => {
    expect(divRound(10, 4)).toBe(3)
    expect(divRound(9, 4)).toBe(2)
    expect(divRound(-10, 4)).toBe(-3)
    expect(divRound(1000, 3)).toBe(333)
    expect(divRound(Number.MAX_SAFE_INTEGER, 1)).toBe(Number.MAX_SAFE_INTEGER)
    expect(() => divRound(1, 0)).toThrow()
  })
  it('floors percentages', () => {
    expect(percentOf(41390, 60000)).toBe(68)
    expect(percentOf(60000, 60000)).toBe(100)
    expect(percentOf(64210, 60000)).toBe(107)
    expect(percentOf(-5, 100)).toBe(0)
  })
})

describe('trip intelligence', () => {
  it('counts days elapsed, the whole trip once over', () => {
    expect(tripDaysElapsed(trip, '2026-06-11')).toBeNull()
    expect(tripDaysElapsed(trip, '2026-06-12')).toBe(1)
    expect(tripDaysElapsed(trip, '2026-06-14')).toBe(3)
    expect(tripDaysElapsed(trip, '2026-07-01')).toBe(7)
    expect(tripDaysElapsed({ ...trip, trip_end_date: null }, '2026-06-20')).toBe(9)
    expect(tripDaysElapsed({ ...trip, kind: 'household' }, '2026-06-14')).toBeNull()
  })
  it('numbers trip days and flags dates outside the window', () => {
    expect(tripDayNumber(trip, '2026-06-12')).toBe(1)
    expect(tripDayNumber(trip, '2026-06-18')).toBe(7)
    expect(tripDayNumber(trip, '2026-06-19')).toBeNull()
    expect(outsideTrip(trip, '2026-06-11')).toBe(true)
    expect(outsideTrip(trip, '2026-06-15')).toBe(false)
    expect(outsideTrip({ ...trip, kind: 'other' }, '2026-01-01')).toBe(false)
  })
})

describe('summarize', () => {
  const xs = [
    expense({ date: '2026-06-12', base: 9000, cat: 'lodging', payers: { a: 9000 }, shares: { a: 3000, b: 3000, c: 3000 } }),
    expense({ date: '2026-06-13', base: 1001, cat: 'food', payers: { b: 1001 }, shares: { a: 334, b: 334, c: 333 } }),
    expense({ date: '2026-06-13', base: 500, cat: 'food', payers: { c: 500 }, shares: { b: 500 } }),
    expense({ date: '2026-06-13', base: 7777, payers: { a: 7777 }, shares: { a: 7777 }, deleted: true }),
    expense({ date: '2026-06-11', base: 4000, currency: 'USD', cat: null, payers: { a: 4000 }, shares: { a: 2000, b: 2000 } }),
  ]
  const ss = [settlement('b', 'a', 2000), settlement('c', 'a', 1000)]
  const [eur, usd] = summarize({ expenses: xs, settlements: ss, memberIds: ['a', 'b', 'c'], me: 'a', group: trip, today: '2026-06-14' })

  it('keeps currencies apart, group currency first', () => {
    expect(eur.currency).toBe('EUR')
    expect(usd.currency).toBe('USD')
    expect(usd.total).toBe(4000)
    expect(usd.spentByMe).toBe(2000)
  })
  it('never counts payments or deleted expenses as spending', () => {
    expect(eur.count).toBe(3)
    expect(eur.total).toBe(10501)
    expect(eur.spentByMe).toBe(3334)
    expect(eur.paidByMe).toBe(9000)
  })
  it('takes the net balance from the ledger, payments included', () => {
    // paid 9000 − share 3334 − received 3000 = 2666
    expect(eur.net).toBe(2666)
    expect(usd.net).toBe(2000)
  })
  it('averages with integer rounding', () => {
    expect(eur.perExpense).toBe(divRound(10501, 3)) // 3500
    expect(eur.participants).toBe(3)
    expect(eur.perMember).toBe(3500)
    expect(eur.days).toBe(3)
    expect(eur.perDay).toBe(3500)
    expect(eur.myPerDay).toBe(1111)
  })
  it('breaks spend down by category and member', () => {
    expect(eur.byCategory).toEqual([
      { id: 'lodging', total: 9000 },
      { id: 'food', total: 1501 },
    ])
    expect(eur.byMember.map((m) => [m.member_id, m.spent, m.paid])).toEqual([
      ['b', 3834, 1001],
      ['a', 3334, 9000],
      ['c', 3333, 500],
    ])
  })
  it('breaks down categories, daily spend, averages and net balance per person', () => {
    const byId = new Map(eur.byMember.map((m) => [m.member_id, m]))
    const a = byId.get('a')!
    const b = byId.get('b')!
    const c = byId.get('c')!

    expect(a.count).toBe(2)
    expect(a.perExpense).toBe(divRound(3334, 2))
    expect(a.perDay).toBe(divRound(3334, 3))
    expect(a.net).toBe(2666)
    expect(a.byCategory).toEqual([
      { id: 'lodging', total: 3000 },
      { id: 'food', total: 334 },
    ])
    expect(a.over).toEqual([
      { key: '2026-06-12', total: 3000 },
      { key: '2026-06-13', total: 334 },
      { key: '2026-06-14', total: 0 },
    ])

    // b took part in all 3 expenses (including the 500 solo food expense)
    expect(b.count).toBe(3)
    expect(b.perExpense).toBe(divRound(3834, 3))
    expect(b.perDay).toBe(divRound(3834, 3))
    // paid 1001 - share 3834 + settlement paid 2000 = -833
    expect(b.net).toBe(-833)
    expect(b.byCategory).toEqual([
      { id: 'lodging', total: 3000 },
      { id: 'food', total: 834 },
    ])
    expect(b.over).toEqual([
      { key: '2026-06-12', total: 3000 },
      { key: '2026-06-13', total: 834 },
      { key: '2026-06-14', total: 0 },
    ])

    // c paid 500 - share 3333 + settlement paid 1000 = -1833
    expect(c.count).toBe(2)
    expect(c.net).toBe(-1833)
    expect(c.byCategory).toEqual([
      { id: 'lodging', total: 3000 },
      { id: 'food', total: 333 },
    ])

    // Invariants: per-member categories and time series sum exactly to the group totals.
    for (const cat of eur.byCategory) {
      const sum = eur.byMember.reduce((acc, m) => acc + (m.byCategory.find((x) => x.id === cat.id)?.total ?? 0), 0)
      expect(sum).toBe(cat.total)
    }
    for (let i = 0; i < eur.over.points.length; i++) {
      const sum = eur.byMember.reduce((acc, m) => acc + m.over[i].total, 0)
      expect(sum).toBe(eur.over.points[i].total)
      expect(a.over[i].total).toBe(eur.over.points[i].mine)
    }
  })
  it('handles a member who only paid for others (zero share)', () => {
    const house = { kind: 'household' as const, trip_start_date: null, trip_end_date: null, default_currency: 'EUR' }
    const [s] = summarize({
      expenses: [expense({ date: '2026-06-12', base: 5000, cat: 'food', payers: { a: 5000 }, shares: { b: 5000 } })],
      settlements: [],
      memberIds: ['a', 'b'],
      me: 'a',
      group: house,
      today: '2026-06-14',
    })
    const a = s.byMember.find((m) => m.member_id === 'a')!
    expect(a).toEqual({
      member_id: 'a',
      spent: 0,
      paid: 5000,
      net: 5000,
      count: 0,
      perExpense: 0,
      perDay: null,
      byCategory: [],
      over: [{ key: '2026-06-12', total: 0 }],
    })
  })
  it('plots daily spend across the trip so far, zeros included', () => {
    expect(eur.over.bucket).toBe('day')
    expect(eur.over.points).toEqual([
      { key: '2026-06-12', total: 9000, mine: 3000 },
      { key: '2026-06-13', total: 1501, mine: 334 },
      { key: '2026-06-14', total: 0, mine: 0 },
    ])
    // The USD expense before the trip extends its range back a day.
    expect(usd.over.points.map((p) => p.key)).toEqual(['2026-06-11', '2026-06-12', '2026-06-13', '2026-06-14'])
  })
  it('buckets long spans by month', () => {
    const house = { kind: 'household' as const, trip_start_date: null, trip_end_date: null, default_currency: 'EUR' }
    const [s] = summarize({
      expenses: [
        expense({ date: '2026-01-05', base: 100, payers: { a: 100 }, shares: { a: 100 } }),
        expense({ date: '2026-04-20', base: 300, payers: { a: 300 }, shares: { a: 100, b: 200 } }),
      ],
      settlements: [],
      memberIds: ['a', 'b'],
      me: 'a',
      group: house,
      today: '2026-06-01',
    })
    expect(s.perDay).toBeNull()
    expect(s.over).toEqual({
      bucket: 'month',
      points: [
        { key: '2026-01', total: 100, mine: 100 },
        { key: '2026-02', total: 0, mine: 0 },
        { key: '2026-03', total: 0, mine: 0 },
        { key: '2026-04', total: 300, mine: 100 },
      ],
    })
    expect(s.byMember.find((m) => m.member_id === 'b')?.over).toEqual([
      { key: '2026-01', total: 0 },
      { key: '2026-02', total: 0 },
      { key: '2026-03', total: 0 },
      { key: '2026-04', total: 200 },
    ])
  })
  it('works without a viewer (guest view)', () => {
    const [g] = summarize({ expenses: xs, settlements: ss, memberIds: ['a', 'b', 'c'], me: null, group: trip, today: '2026-06-14' })
    expect(g.spentByMe).toBe(0)
    expect(g.myPerDay).toBeNull()
    expect(g.total).toBe(10501)
  })
  it('totals a day per currency', () => {
    expect(dayTotals(xs.filter((x) => x.expense_date === '2026-06-13'))).toEqual([{ currency: 'EUR', total: 1501 }])
  })
})
