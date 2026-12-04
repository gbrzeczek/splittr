import { describe, expect, it } from 'vitest'
import { expenseKey, mapCategory, parseCsv, parseMinor, parseSplitwise, paymentKey, planImport, suggestColumns, toggleColumnMe, SplitwiseFormatError } from './splitwise'

const EXPORT = [
  '﻿Date,Description,Category,Cost,Currency,Ana Lopez,Ben,Cleo',
  '',
  '2026-05-02,Dinner,Dining out,90.00,EUR,60.00,-30.00,-30.00',
  '2026-05-02,"Taxi, airport",Taxi,10.00,EUR,-5.00,5.00,0.00',
  '2026-05-03,Ben paid Ana,Payment,30.00,EUR,-30.00,30.00,0.00',
  '2026-05-04,Hotel,Hotel,301.01,EUR,100.00,100.00,-200.00',
  '2026-05-05,Sushi,Dining out,3000,JPY,-1000,2000,-1000',
  '2026-05-06,Lunch for me,General,12.00,EUR,0.00,0.00,0.00',
  '',
  '2026-05-07,Total balance, , ,EUR,125.00,105.00,-230.00',
  '2026-05-07,Total balance, , ,JPY,-1000,2000,-1000',
].join('\r\n')

const sum = (xs: Array<{ amount: number }>) => xs.reduce((a, x) => a + x.amount, 0)

describe('splitwise import', () => {
  it('reads CSV quoting', () => {
    expect(parseCsv('a,"b, c","d ""e"""\nx')).toEqual([['a', 'b, c', 'd "e"'], ['x']])
  })

  it('parses money without floats', () => {
    expect(parseMinor('-12.50', 'EUR')).toBe(-1250)
    expect(parseMinor('0.10', 'EUR')).toBe(10)
    expect(parseMinor('1000.00', 'JPY')).toBe(1000)
    expect(parseMinor('1000.50', 'JPY')).toBeNull()
    expect(parseMinor('1.2345', 'KWD')).toBeNull()
    expect(parseMinor('abc', 'EUR')).toBeNull()
  })

  it('rejects other files', () => {
    expect(() => parseSplitwise('Date,Title,Amount\n')).toThrow(SplitwiseFormatError)
  })

  it('reads rows and totals', () => {
    const f = parseSplitwise(EXPORT)
    expect(f.columns).toEqual(['Ana Lopez', 'Ben', 'Cleo'])
    expect(f.rows).toHaveLength(6)
    expect(f.rows[1]).toMatchObject({ line: 4, title: 'Taxi, airport', cost: 1000, nets: [-500, 500, 0] })
    expect(f.rows[2].payment).toBe(true)
    expect(f.totals.get('EUR')).toEqual([12500, 10500, -23000])
  })

  it('rebuilds splits that keep every balance', () => {
    const f = parseSplitwise(EXPORT)
    const plan = planImport(f, ['a', 'b', 'c'])
    expect(plan.expenses.map((x) => x.title)).toEqual(['Dinner', 'Taxi, airport', 'Hotel', 'Sushi'])
    expect(plan.skipped).toEqual([{ line: 8, reason: 'Nobody owes anybody anything on this row.' }])
    for (const x of plan.expenses) {
      expect(sum(x.payers)).toBe(x.amount)
      expect(sum(x.shares)).toBe(x.amount)
    }
    // Dinner: Ana paid 90, everyone 30.
    expect(plan.expenses[0]).toMatchObject({ category_id: 'food', payers: [{ column: 0, amount: 9000 }], shares: [{ column: 0, amount: 3000 }, { column: 1, amount: 3000 }, { column: 2, amount: 3000 }] })
    // Taxi: Ben paid 10 and had no share of his own beyond 5.
    expect(plan.expenses[1]).toMatchObject({ category_id: 'transport', payers: [{ column: 1, amount: 1000 }], shares: [{ column: 1, amount: 500 }, { column: 0, amount: 500 }] })
    // Hotel: two payers split their own 101.01 evenly, the odd cent first.
    expect(plan.expenses[2]).toMatchObject({ category_id: 'lodging', payers: [{ column: 0, amount: 15051 }, { column: 1, amount: 15050 }] })
    expect(plan.expenses[3]).toMatchObject({ currency: 'JPY', amount: 3000 })
    expect(plan.payments).toEqual([{ line: 5, date: '2026-05-03', from: 1, to: 0, amount: 3000, currency: 'EUR', note: 'Ben paid Ana' }])
    expect(plan.check).toEqual([{ currency: 'EUR', matches: true }, { currency: 'JPY', matches: true }])
  })

  it('skips rows already in the group', () => {
    const f = parseSplitwise(EXPORT)
    const plan = planImport(f, ['a', 'b', 'c'], {
      expenses: [expenseKey('2026-05-02', 'dinner', 9000, 'EUR')],
      payments: [paymentKey('2026-05-03', 'b', 'a', 3000, 'EUR')],
    })
    expect(plan.duplicates).toBe(2)
    expect(plan.expenses).toHaveLength(3)
    expect(plan.payments).toHaveLength(0)
    expect(plan.check[0].matches).toBe(true)
  })

  it('flags skipped rows in the balance check', () => {
    const bad = EXPORT.replace('2026-05-02,Dinner,Dining out,90.00,EUR,60.00,-30.00,-30.00', '2026-05-02,Dinner,Dining out,90.00,EUR,60.00,-30.00,-20.00')
    const plan = planImport(parseSplitwise(bad), ['a', 'b', 'c'])
    expect(plan.skipped.some((s) => s.line === 3)).toBe(true)
    expect(plan.check.find((c) => c.currency === 'EUR')?.matches).toBe(false)
  })

  it('maps categories and suggests members', () => {
    expect(mapCategory('Groceries')).toBe('groceries')
    expect(mapCategory('TV/Phone/Internet')).toBe('utilities')
    expect(mapCategory('Something new')).toBe('other')
    const members = [
      { id: 'm1', display_name: 'Ana' },
      { id: 'm2', display_name: 'ben' },
      { id: 'm3', display_name: 'Zoë' },
    ]
    expect(suggestColumns(['Ana Lopez', 'Ben', 'Zoe', 'Dan'], members)).toEqual(['m1', 'm2', 'm3', null])
  })

  it('toggles "That\'s me" on a column, moving or unsetting cleanly', () => {
    // Claim an unmatched column as me.
    expect(toggleColumnMe([null, 'm2', null], 0, 'me')).toEqual(['me', 'm2', null])
    // Switching "That's me" to another column clears the previous claim while keeping other members.
    expect(toggleColumnMe(['me', 'm2', null], 2, 'me')).toEqual([null, 'm2', 'me'])
    // Tapping "That's me" again unclaims it (optional).
    expect(toggleColumnMe([null, 'm2', 'me'], 2, 'me')).toEqual([null, 'm2', null])
    // Out-of-range indices leave the mapping unchanged.
    expect(toggleColumnMe(['me', null], 5, 'me')).toEqual(['me', null])
  })
})
