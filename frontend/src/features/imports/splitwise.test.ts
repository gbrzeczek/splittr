import { describe, expect, it } from 'vitest'
import {
  expenseKey,
  mapCategory,
  parseMinorRounded,
  parseSplitwiseJson,
  paymentKey,
  planGroupImport,
  SplitwiseFormatError,
  suggestPeople,
  togglePersonMe,
} from './splitwise'

const SINGLE_GROUP_JSON = JSON.stringify({
  expenses: [
    {
      id: 1,
      description: 'Loty',
      details: 'Booked together',
      date: '2025-12-31T12:00:00Z',
      cost: '6720.00',
      currency_code: 'PLN',
      payment: false,
      creation_method: 'equal',
      category: { id: 18, name: 'Plane' },
      users: [
        { user_id: 10, user: { first_name: 'Piotrek', last_name: 'C' }, paid_share: '0.00', owed_share: '2240.00' },
        { user_id: 20, user: { first_name: 'Grzegorz', last_name: 'B' }, paid_share: '4480.00', owed_share: '2240.00' },
        { user_id: 30, user: { first_name: 'Wspaniały', last_name: '' }, paid_share: '2240.00', owed_share: '2240.00' },
      ],
    },
    {
      id: 2,
      description: 'Hot dogi',
      details: null,
      date: '2026-02-10T12:00:00Z',
      cost: '102.29',
      currency_code: 'PLN',
      payment: false,
      creation_method: 'unequal',
      category: { id: 13, name: 'Dining out' },
      users: [
        { user_id: 20, user: { first_name: 'Grzegorz', last_name: 'B' }, paid_share: '23.66', owed_share: '23.66' },
        { user_id: 30, user: { first_name: 'Wspaniały', last_name: '' }, paid_share: '78.63', owed_share: '78.63' },
      ],
    },
    {
      id: 3,
      description: 'Payment',
      details: 'Bank transfer',
      date: '2026-02-11T12:00:00Z',
      cost: '2240.00',
      currency_code: 'PLN',
      payment: true,
      creation_method: 'payment',
      users: [
        { user_id: 10, user: { first_name: 'Piotrek', last_name: 'C' }, paid_share: '2240.00', owed_share: '0.00' },
        { user_id: 20, user: { first_name: 'Grzegorz', last_name: 'B' }, paid_share: '0.00', owed_share: '2240.00' },
      ],
    },
    {
      id: 4,
      description: 'Deleted expense',
      date: '2026-02-12T12:00:00Z',
      cost: '99.00',
      currency_code: 'PLN',
      payment: false,
      deleted_at: '2026-02-13T00:00:00Z',
      users: [
        { user_id: 10, user: { first_name: 'Piotrek', last_name: 'C' }, paid_share: '99.00', owed_share: '99.00' },
      ],
    },
  ],
})

const MULTI_GROUP_JSON = JSON.stringify({
  format: 'splitwise-export-v1',
  current_user: { id: 20, first_name: 'Grzegorz', last_name: 'B' },
  groups: [
    {
      id: 100,
      name: 'Islandia',
      group_type: 'trip',
      members: [
        { id: 10, first_name: 'Piotrek', last_name: 'C', balance: [{ currency_code: 'ISK', amount: '0.00' }] },
        { id: 20, first_name: 'Grzegorz', last_name: 'B', balance: [{ currency_code: 'ISK', amount: '0.00' }] },
        { id: 30, first_name: 'Wspaniały', last_name: '', balance: [{ currency_code: 'ISK', amount: '0.00' }] },
      ],
      expenses: [
        {
          id: 101,
          description: 'Parking',
          date: '2022-09-22T12:00:00Z',
          cost: '700.0',
          currency_code: 'ISK',
          payment: false,
          category: { id: 1, name: 'Parking' },
          users: [
            { user_id: 20, first_name: 'Grzegorz', last_name: 'B', paid_share: '700.0', owed_share: '233.33' },
            { user_id: 10, first_name: 'Piotrek', last_name: 'C', paid_share: '0.0', owed_share: '233.33' },
            { user_id: 30, first_name: 'Wspaniały', last_name: '', paid_share: '0.0', owed_share: '233.34' },
          ],
        },
        {
          id: 102,
          description: 'Settle all balances',
          date: '2023-11-14T12:00:00Z',
          cost: '233.33',
          currency_code: 'ISK',
          payment: false,
          creation_method: 'debt_consolidation',
          users: [
            { user_id: 10, first_name: 'Piotrek', last_name: 'C', paid_share: '233.33', owed_share: '0.0' },
            { user_id: 20, first_name: 'Grzegorz', last_name: 'B', paid_share: '0.0', owed_share: '233.33' },
          ],
        },
        {
          id: 103,
          description: 'Payment',
          date: '2023-11-14T12:00:00Z',
          cost: '233.34',
          currency_code: 'ISK',
          payment: true,
          creation_method: 'payment',
          users: [
            { user_id: 30, first_name: 'Wspaniały', last_name: '', paid_share: '233.34', owed_share: '0.0' },
            { user_id: 20, first_name: 'Grzegorz', last_name: 'B', paid_share: '0.0', owed_share: '233.34' },
          ],
        },
      ],
    },
    {
      id: 200,
      name: 'Flat',
      group_type: 'home',
      members: [
        { id: 20, first_name: 'Grzegorz', last_name: 'B', balance: [{ currency_code: 'EUR', amount: '50.00' }] },
        { id: 40, first_name: 'Ola', last_name: '', balance: [{ currency_code: 'EUR', amount: '-50.00' }] },
      ],
      expenses: [
        {
          id: 201,
          description: 'Internet',
          date: '2026-05-01T00:00:00Z',
          cost: '100.00',
          currency_code: 'EUR',
          payment: false,
          category: { id: 2, name: 'TV/Phone/Internet' },
          users: [
            { user_id: 20, first_name: 'Grzegorz', last_name: 'B', paid_share: '100.00', owed_share: '50.00' },
            { user_id: 40, first_name: 'Ola', last_name: '', paid_share: '0.00', owed_share: '50.00' },
          ],
        },
      ],
    },
  ],
})

const sum = (xs: Array<{ amount: number }>) => xs.reduce((a, x) => a + x.amount, 0)

describe('splitwise JSON import', () => {
  it('parses money without floats and rounds fractional 0-decimal currencies', () => {
    expect(parseMinorRounded('-12.50', 'EUR')).toEqual({ value: -1250, rounded: false })
    expect(parseMinorRounded('0.10', 'EUR')).toEqual({ value: 10, rounded: false })
    expect(parseMinorRounded('1000.00', 'ISK')).toEqual({ value: 1000, rounded: false })
    expect(parseMinorRounded('492.5', 'ISK')).toEqual({ value: 493, rounded: true })
    expect(parseMinorRounded('233.34', 'ISK')).toEqual({ value: 233, rounded: true })
    expect(parseMinorRounded('abc', 'EUR')).toBeNull()
  })

  it('rejects CSV and non-Splitwise files', () => {
    expect(() => parseSplitwiseJson('Date,Description,Category,Cost,Currency,Ana\n2026-05-02,Dinner,General,10,EUR,0\n')).toThrow(SplitwiseFormatError)
    expect(() => parseSplitwiseJson('{"hello":"world"}')).toThrow(SplitwiseFormatError)
  })

  it('preserves exact multi-payer and zero-net self-paid expenses from raw get_expenses JSON', () => {
    const file = parseSplitwiseJson(SINGLE_GROUP_JSON)
    expect(file.groups).toHaveLength(1)
    const g = file.groups[0]
    // Deleted expense is ignored.
    expect(g.expenses).toHaveLength(3)

    const plan = planGroupImport(g, new Map([['sw:10', 'm1'], ['sw:20', 'm2'], ['sw:30', 'm3']]))
    expect(plan.skipped).toEqual([])
    expect(plan.expenses).toHaveLength(2)
    expect(plan.payments).toHaveLength(1)

    // Loty: exact 2 payers (Grzegorz 4480, Wspaniały 2240) and 3 equal shares (2240 each).
    const loty = plan.expenses[0]
    expect(loty).toMatchObject({
      title: 'Loty',
      notes: 'Booked together',
      category_id: 'transport',
      amount: 672000,
      payers: [
        { personKey: 'sw:20', amount: 448000 },
        { personKey: 'sw:30', amount: 224000 },
      ],
      shares: [
        { personKey: 'sw:10', amount: 224000 },
        { personKey: 'sw:20', amount: 224000 },
        { personKey: 'sw:30', amount: 224000 },
      ],
    })
    expect(sum(loty.payers)).toBe(loty.amount)
    expect(sum(loty.shares)).toBe(loty.amount)

    // Hot dogi: everyone paid their own share (0 net for all) — still imported losslessly!
    const hotdog = plan.expenses[1]
    expect(hotdog).toMatchObject({
      title: 'Hot dogi',
      category_id: 'food',
      amount: 10229,
      payers: [
        { personKey: 'sw:20', amount: 2366 },
        { personKey: 'sw:30', amount: 7863 },
      ],
      shares: [
        { personKey: 'sw:20', amount: 2366 },
        { personKey: 'sw:30', amount: 7863 },
      ],
    })

    expect(plan.payments[0]).toEqual({
      index: 3,
      date: '2026-02-11',
      from: 'sw:10',
      to: 'sw:20',
      amount: 224000,
      currency: 'PLN',
      note: 'Bank transfer',
    })
  })

  it('handles multi-group bundles, debt_consolidation as payments, and ISK Hamilton rounding', () => {
    const file = parseSplitwiseJson(MULTI_GROUP_JSON)
    expect(file.currentUserKey).toBe('sw:20')
    expect(file.groups.map((g) => ({ name: g.name, kind: g.kind, cur: g.defaultCurrency }))).toEqual([
      { name: 'Islandia', kind: 'trip', cur: 'ISK' },
      { name: 'Flat', kind: 'household', cur: 'EUR' },
    ])
    expect(file.people.map((p) => p.key)).toEqual(['sw:10', 'sw:20', 'sw:30', 'sw:40'])

    const iceland = file.groups[0]
    const plan = planGroupImport(iceland, new Map([['sw:10', 'p'], ['sw:20', 'g'], ['sw:30', 'w']]))
    expect(plan.skipped).toEqual([])
    // debt_consolidation ("Settle all balances") becomes a payment, not an expense.
    expect(plan.expenses).toHaveLength(1)
    expect(plan.payments).toHaveLength(2)
    expect(sum(plan.expenses[0].payers)).toBe(700)
    expect(sum(plan.expenses[0].shares)).toBe(700)
    // Shares of 700 ISK across 3 people: 233, 233, 234 (exact integer sum).
    expect(plan.expenses[0].shares.map((s) => s.amount).sort((a, b) => a - b)).toEqual([233, 233, 234])
    expect(plan.check).toEqual([{ currency: 'ISK', matches: true, rounded: true }])

    const flat = file.groups[1]
    const flatPlan = planGroupImport(flat, new Map([['sw:20', 'g'], ['sw:40', 'o']]))
    expect(flatPlan.check).toEqual([{ currency: 'EUR', matches: true, rounded: false }])
    expect(flatPlan.expenses[0].category_id).toBe('utilities')
  })

  it('skips rows already in the group', () => {
    const file = parseSplitwiseJson(SINGLE_GROUP_JSON)
    const plan = planGroupImport(
      file.groups[0],
      new Map([['sw:10', 'm1'], ['sw:20', 'm2'], ['sw:30', 'm3']]),
      {
        expenses: [expenseKey('2025-12-31', 'loty', 672000, 'PLN')],
        payments: [paymentKey('2026-02-11', 'm1', 'm2', 224000, 'PLN')],
      },
    )
    expect(plan.duplicates).toBe(2)
    expect(plan.expenses).toHaveLength(1)
    expect(plan.payments).toHaveLength(0)
  })

  it('maps categories, suggests people using currentUserKey first, and toggles "That\'s me"', () => {
    expect(mapCategory('Groceries')).toBe('groceries')
    expect(mapCategory('Entertainment - Other')).toBe('activities')
    expect(mapCategory('TV/Phone/Internet')).toBe('utilities')
    expect(mapCategory('Something new')).toBe('other')

    const people = [
      { key: 'sw:1', name: 'Greg' },
      { key: 'sw:2', name: 'Zoë' },
      { key: 'sw:3', name: 'Dan' },
    ]
    const candidates = [
      { id: 'me', names: ['Grzegorz'] },
      { id: 'u2', names: ['Zoe'] },
    ]
    // currentUserKey matches sw:1 → 'me' even though 'Greg' ≠ 'Grzegorz'.
    const mapped = suggestPeople(people, candidates, 'sw:1', 'me')
    expect(mapped).toEqual({ 'sw:1': 'me', 'sw:2': 'u2', 'sw:3': null })

    // Toggle moves 'me' cleanly to sw:3 and clears sw:1, then toggles off.
    const moved = togglePersonMe(mapped, 'sw:3', 'me')
    expect(moved).toEqual({ 'sw:1': null, 'sw:2': 'u2', 'sw:3': 'me' })
    expect(togglePersonMe(moved, 'sw:3', 'me')).toEqual({ 'sw:1': null, 'sw:2': 'u2', 'sw:3': null })
  })
})
