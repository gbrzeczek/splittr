import { describe, expect, it } from 'vitest'
import type { Expense, Settlement } from '../../db/types'
import { BUILTIN_CATEGORIES } from '../expenses/categories'
import { buildCsv, cell } from './csv'

const x = (o: Partial<Expense>): Expense => ({
  id: 'x1', group_id: 'g', title: 'Dinner', notes: '', category_id: 'food', expense_date: '2026-06-13',
  original_amount_minor: 4810, original_currency: 'EUR', fx_rate_micros: 1_000_000, base_currency: 'EUR', base_amount_minor: 4810,
  payer_split_mode: 'even', expense_split_mode: 'even',
  payers: [{ member_id: 'a', input: 0, amount_minor: 4810 }],
  shares: [{ member_id: 'a', input: 0, amount_minor: 1604 }, { member_id: 'b', input: 0, amount_minor: 1603 }, { member_id: 'c', input: 0, amount_minor: 1603 }],
  items: [], recurring_rule_id: null, created_by: 'u', created_at: 1, version: 1, updated_at: 1, deleted_at: null, ...o,
})

const members = [
  { id: 'a', display_name: 'Ana', deleted_at: null },
  { id: 'b', display_name: 'Ola', deleted_at: null },
  { id: 'c', display_name: 'Ola', deleted_at: null },
]

describe('csv', () => {
  it('quotes and defuses formulas', () => {
    expect(cell('a,b')).toBe('"a,b"')
    expect(cell('say "hi"')).toBe('"say ""hi"""')
    expect(cell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
    expect(cell('-5', false)).toBe('-5')
    expect(cell('line\nbreak')).toBe('"line\nbreak"')
  })

  it('exports expenses with splits and a payments table, per currency', () => {
    const settlement: Settlement = {
      id: 's1', group_id: 'g', from_member_id: 'b', to_member_id: 'a', original_amount_minor: 600, original_currency: 'USD',
      fx_rate_micros: 500_000, base_currency: 'EUR', base_amount_minor: 300, note: 'cash, thanks', settled_at: '2026-06-14',
      created_at: 3, version: 1, updated_at: 3, deleted_at: null,
    }
    const csv = buildCsv({
      members,
      categories: BUILTIN_CATEGORIES,
      expenses: [
        x({}),
        x({ id: 'x2', title: 'Sushi', original_amount_minor: 2000, original_currency: 'JPY', fx_rate_micros: 6_150, base_amount_minor: 12, expense_date: '2026-06-12',
          payers: [{ member_id: 'b', input: 0, amount_minor: 12 }], shares: [{ member_id: 'b', input: 0, amount_minor: 12 }] }),
        x({ id: 'x3', title: 'Gone', deleted_at: 5 }),
      ],
      settlements: [settlement],
    })
    expect(csv.startsWith('﻿')).toBe(true)
    const lines = csv.slice(1).split('\r\n')
    expect(lines[0]).toBe('Date,Title,Category,Amount,Currency,Exchange rate,Counted amount,Counted currency,Paid by,Split,Notes,Ana paid,Ana share,Ola paid,Ola share,Ola (2) paid,Ola (2) share')
    expect(lines[1]).toBe('2026-06-12,Sushi,Food,2000,JPY,0.006150,0.12,EUR,Ola,even,,,,0.12,0.12,,')
    expect(lines[2]).toBe('2026-06-13,Dinner,Food,48.10,EUR,1.000000,48.10,EUR,Ana,even,,48.10,16.04,,16.03,,16.03')
    expect(csv).not.toContain('Gone')
    expect(lines[3]).toBe('')
    expect(lines[4]).toBe('Payments')
    expect(lines[6]).toBe('2026-06-14,Ola,Ana,6.00,USD,0.500000,3.00,EUR,"cash, thanks"')
  })

  it('exports subcategories as "Parent / Subcategory"', () => {
    const csv = buildCsv({
      members,
      categories: BUILTIN_CATEGORIES,
      expenses: [x({ title: 'LOT', category_id: 'transport:flights' })],
      settlements: [],
    })
    const lines = csv.slice(1).split('\r\n')
    expect(lines[1]).toContain(',LOT,Transport / Flights,')
  })
})
