import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Expense, Settlement } from '../../db/types'
import { categoryViews } from '../expenses/categories'
import type { Person } from '../expenses/rows'
import { summarize } from '../summaries/summary'
import { ChartsTab } from './ChartsTab'

vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>()
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactNode }) => <div style={{ width: 320, height: 240 }}>{children}</div>,
  }
})

beforeAll(() => {
  window.scrollTo = vi.fn()
})

afterEach(() => {
  cleanup()
})

let seq = 0
function expense(p: {
  date: string
  base: number
  currency?: string
  cat?: string | null
  payers: Record<string, number>
  shares: Record<string, number>
}): Expense {
  const cur = p.currency ?? 'EUR'
  const entries = (r: Record<string, number>) => Object.entries(r).map(([member_id, amount_minor]) => ({ member_id, input: 0, amount_minor }))
  return {
    id: `x${++seq}`,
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
    created_by: 'me',
    created_at: seq,
    version: 1,
    updated_at: seq,
    deleted_at: null,
  }
}

const trip = { kind: 'trip' as const, trip_start_date: '2026-06-12', trip_end_date: '2026-06-18', default_currency: 'EUR' }
const categories = categoryViews([])
const people = new Map<string, Person>([
  ['a', { id: 'a', seed: 'a', name: 'Alex', ghost: false }],
  ['b', { id: 'b', seed: 'b', name: 'Ola', ghost: false }],
  ['c', { id: 'c', seed: 'c', name: 'Marek', ghost: true }],
])

function buildSummaries(me: string | null = 'a', extra: Expense[] = [], settlements: Settlement[] = []) {
  const xs = [
    expense({ date: '2026-06-12', base: 9000, cat: 'lodging', payers: { a: 9000 }, shares: { a: 3000, b: 3000, c: 3000 } }),
    expense({ date: '2026-06-13', base: 1000, cat: 'food', payers: { b: 1000 }, shares: { a: 500, b: 500 } }),
    expense({ date: '2026-06-13', base: 2000, cat: 'transport', payers: { b: 2000 }, shares: { b: 2000 } }),
    ...extra,
  ]
  return summarize({ expenses: xs, settlements, memberIds: ['a', 'b', 'c'], me, group: trip, today: '2026-06-14' })
}

describe('ChartsTab per-person breakdown', () => {
  it('filters Summary, Averages, By category and Spend per day by person via the sticky pill bar', () => {
    const summaries = buildSummaries('a')
    render(<ChartsTab summaries={summaries} categories={categories} people={people} me="a" tripNote="Day 3 of 7" />)

    const filter = screen.getByRole('radiogroup', { name: 'Filter charts by person' })
    const pills = within(filter).getAllByRole('radio')
    expect(pills.map((el) => el.lastElementChild?.textContent)).toEqual(['Everyone', 'You', 'Ola', 'Marek'])
    expect(pills[0].getAttribute('aria-checked')).toBe('true')

    // Default Everyone view shows all 3 categories (Lodging, Transport, Food).
    const catEveryone = screen.getByRole('region', { name: 'By category' })
    expect(within(catEveryone).getByText('Lodging')).toBeTruthy()
    expect(within(catEveryone).getByText('Transport')).toBeTruthy()
    expect(within(catEveryone).getByText('Food')).toBeTruthy()

    // Switch to You: Transport (Ola's solo expense) disappears from By category.
    fireEvent.click(within(filter).getByRole('radio', { name: 'You' }))
    expect(within(filter).getByRole('radio', { name: 'You' }).getAttribute('aria-checked')).toBe('true')

    const catYou = screen.getByRole('region', { name: 'By category · You' })
    expect(within(catYou).getByText('Lodging')).toBeTruthy()
    expect(within(catYou).getByText('Food')).toBeTruthy()
    expect(within(catYou).queryByText('Transport')).toBeNull()

    // Spend per day switches to You and its table shows personal daily spend with group context.
    const dayYou = screen.getByRole('region', { name: 'Spend per day · You' })
    fireEvent.click(within(dayYou).getByRole('button', { name: 'Show as table' }))
    expect(within(dayYou).getAllByText(/of .* group/).length).toBe(2)

    // Switch to another member (Ola): third-person labels and Ola's 3 categories.
    fireEvent.click(within(filter).getByRole('radio', { name: 'Ola' }))
    expect(screen.getByText('Spent by Ola')).toBeTruthy()
    expect(screen.getByText('Paid by Ola')).toBeTruthy()
    expect(screen.getByText(/owes/)).toBeTruthy()
    const catOla = screen.getByRole('region', { name: 'By category · Ola' })
    expect(within(catOla).getByText('Transport')).toBeTruthy()
  })

  it('supports keyboard arrow navigation across the person filter radiogroup', () => {
    const summaries = buildSummaries('a')
    render(<ChartsTab summaries={summaries} categories={categories} people={people} me="a" />)

    const filter = screen.getByRole('radiogroup', { name: 'Filter charts by person' })
    const everyone = within(filter).getByRole('radio', { name: 'Everyone' })
    everyone.focus()
    fireEvent.keyDown(filter, { key: 'ArrowRight' })
    expect(within(filter).getByRole('radio', { name: 'You' }).getAttribute('aria-checked')).toBe('true')

    fireEvent.keyDown(filter, { key: 'ArrowRight' })
    expect(within(filter).getByRole('radio', { name: 'Ola' }).getAttribute('aria-checked')).toBe('true')

    fireEvent.keyDown(filter, { key: 'ArrowLeft' })
    expect(within(filter).getByRole('radio', { name: 'You' }).getAttribute('aria-checked')).toBe('true')
  })

  it('lets tapping a person in By person select them and tap again to reset to Everyone', () => {
    const summaries = buildSummaries('a')
    render(<ChartsTab summaries={summaries} categories={categories} people={people} me="a" />)

    const byPerson = screen.getByRole('region', { name: 'By person' })
    const marekBtn = within(byPerson).getByRole('button', { name: /Marek/ })
    fireEvent.click(marekBtn)
    expect(screen.getByRole('region', { name: 'By category · Marek' })).toBeTruthy()
    expect(marekBtn.getAttribute('aria-pressed')).toBe('true')

    // Tap again to return to Everyone.
    fireEvent.click(marekBtn)
    expect(screen.getByRole('region', { name: 'By category' })).toBeTruthy()
    expect(marekBtn.getAttribute('aria-pressed')).toBe('false')
  })

  it('shows clean empty states for a member who paid for others with zero share', () => {
    const summaries = summarize({
      expenses: [expense({ date: '2026-06-12', base: 5000, cat: 'food', payers: { a: 5000 }, shares: { b: 5000 } })],
      settlements: [],
      memberIds: ['a', 'b'],
      me: 'a',
      group: trip,
      today: '2026-06-14',
    })
    render(<ChartsTab summaries={summaries} categories={categories} people={people} me="a" />)

    const filter = screen.getByRole('radiogroup', { name: 'Filter charts by person' })
    fireEvent.click(within(filter).getByRole('radio', { name: 'You' }))

    const catYou = screen.getByRole('region', { name: 'By category · You' })
    expect(within(catYou).getByText("You don't have a share in any expenses here.")).toBeTruthy()
    expect(within(catYou).queryByRole('button', { name: 'Show as table' })).toBeNull()

    const dayYou = screen.getByRole('region', { name: 'Spend per day · You' })
    expect(within(dayYou).getByText('No daily spending to plot.')).toBeTruthy()
  })

  it('works in guest view (me = null) using real names and third-person copy', () => {
    const summaries = buildSummaries(null)
    render(<ChartsTab summaries={summaries} categories={categories} people={people} me={null} />)

    const filter = screen.getByRole('radiogroup', { name: 'Filter charts by person' })
    const pills = within(filter).getAllByRole('radio')
    expect(pills.map((el) => el.lastElementChild?.textContent)).toEqual(['Everyone', 'Ola', 'Alex', 'Marek'])

    fireEvent.click(within(filter).getByRole('radio', { name: 'Alex' }))
    expect(screen.getByText('Spent by Alex')).toBeTruthy()
    expect(screen.getByText(/is owed/)).toBeTruthy()
    expect(screen.getByRole('region', { name: 'By category · Alex' })).toBeTruthy()
  })

  it('hides the person filter when only one person has activity', () => {
    const summaries = summarize({
      expenses: [expense({ date: '2026-06-12', base: 1000, cat: 'food', payers: { a: 1000 }, shares: { a: 1000 } })],
      settlements: [],
      memberIds: ['a'],
      me: 'a',
      group: trip,
      today: '2026-06-14',
    })
    render(<ChartsTab summaries={summaries} categories={categories} people={people} me="a" />)
    expect(screen.queryByRole('radiogroup', { name: 'Filter charts by person' })).toBeNull()
  })

  it('simplifies summary, averages and hides By person in a 1-person group', () => {
    const soloPeople = new Map<string, Person>([['a', { id: 'a', seed: 'a', name: 'Alex', ghost: false }]])
    const summaries = summarize({
      expenses: [expense({ date: '2026-06-12', base: 1000, cat: 'food', payers: { a: 1000 }, shares: { a: 1000 } })],
      settlements: [],
      memberIds: ['a'],
      me: 'a',
      group: trip,
      today: '2026-06-14',
    })
    render(<ChartsTab summaries={summaries} categories={categories} people={soloPeople} me="a" tripNote="Day 3 of 7" />)
    expect(screen.getByText('Total spent')).toBeTruthy()
    expect(screen.queryByText('Net balance')).toBeNull()
    expect(screen.queryByText('Per person')).toBeNull()
    expect(screen.queryByRole('region', { name: 'By person' })).toBeNull()
  })

  it('resets gracefully to Everyone when switching to a currency where the selected person has no activity', () => {
    const summaries = buildSummaries('a', [
      expense({ date: '2026-06-12', base: 4000, currency: 'USD', cat: 'food', payers: { a: 4000 }, shares: { a: 2000, b: 2000 } }),
    ])
    render(<ChartsTab summaries={summaries} categories={categories} people={people} me="a" />)

    // Select Marek in EUR (Marek has EUR spend, but no USD spend).
    const filter = screen.getByRole('radiogroup', { name: 'Filter charts by person' })
    fireEvent.click(within(filter).getByRole('radio', { name: 'Marek' }))
    expect(screen.getByRole('region', { name: 'By category · Marek' })).toBeTruthy()

    // Switch currency to USD -> falls back cleanly to Everyone.
    const currencyGroup = screen.getByRole('radiogroup', { name: 'Currency' })
    fireEvent.click(within(currencyGroup).getByRole('radio', { name: 'USD' }))
    expect(screen.getByRole('region', { name: 'By category' })).toBeTruthy()
  })

  it('switches rapidly across people without scheduling blocking chart rAF animations', () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame')
    try {
      const summaries = buildSummaries('a')
      render(<ChartsTab summaries={summaries} categories={categories} people={people} me="a" />)

      const filter = screen.getByRole('radiogroup', { name: 'Filter charts by person' })
      fireEvent.click(within(filter).getByRole('radio', { name: 'You' }))
      fireEvent.click(within(filter).getByRole('radio', { name: 'Ola' }))
      fireEvent.click(within(filter).getByRole('radio', { name: 'Marek' }))
      fireEvent.click(within(filter).getByRole('radio', { name: 'Ola' }))

      expect(within(filter).getByRole('radio', { name: 'Ola' }).getAttribute('aria-checked')).toBe('true')
      expect(screen.getByText('Spent by Ola')).toBeTruthy()
      expect(screen.getByRole('region', { name: 'By category · Ola' })).toBeTruthy()
      expect(screen.getByRole('region', { name: 'Spend per day · Ola' })).toBeTruthy()
      // Recharts JS animations stay disabled so iOS taps are never starved by rAF loops.
      expect(rafSpy).not.toHaveBeenCalled()
    } finally {
      rafSpy.mockRestore()
    }
  })

  it('scrolls the person filter strip horizontally only when the selected pill is clipped', () => {
    const summaries = buildSummaries('a')
    render(<ChartsTab summaries={summaries} categories={categories} people={people} me="a" />)

    const filter = screen.getByRole('radiogroup', { name: 'Filter charts by person' })
    const scrollTo = vi.fn()
    filter.scrollTo = scrollTo
    filter.getBoundingClientRect = () => ({ left: 0, right: 300, top: 0, bottom: 48, width: 300, height: 48, x: 0, y: 0, toJSON: () => ({}) })

    const you = within(filter).getByRole('radio', { name: 'You' })
    you.getBoundingClientRect = () => ({ left: 80, right: 160, top: 6, bottom: 42, width: 80, height: 36, x: 80, y: 6, toJSON: () => ({}) })

    const marek = within(filter).getByRole('radio', { name: 'Marek' })
    marek.getBoundingClientRect = () => ({ left: 260, right: 360, top: 6, bottom: 42, width: 100, height: 36, x: 260, y: 6, toJSON: () => ({}) })

    // Selecting an already-visible pill does not start any scroll animation.
    fireEvent.click(you)
    expect(scrollTo).not.toHaveBeenCalled()

    // Selecting a clipped pill scrolls only the horizontal filter strip.
    fireEvent.click(marek)
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith({ left: 76, behavior: 'smooth' })
  })

  it('rolls subcategories up into their parent and opens a subcategory drilldown on tap', () => {
    const xs = [
      expense({ date: '2026-06-12', base: 5000, cat: 'transport:flights', payers: { a: 5000 }, shares: { a: 5000 } }),
      expense({ date: '2026-06-13', base: 2000, cat: 'transport:train', payers: { a: 2000 }, shares: { a: 2000 } }),
      expense({ date: '2026-06-14', base: 1000, cat: 'transport', payers: { a: 1000 }, shares: { a: 1000 } }),
      expense({ date: '2026-06-14', base: 2000, cat: 'food', payers: { a: 2000 }, shares: { a: 2000 } }),
    ]
    const summaries = summarize({
      expenses: xs,
      settlements: [],
      memberIds: ['a'],
      me: 'a',
      group: { kind: 'trip', trip_start_date: '2026-06-12', trip_end_date: '2026-06-14', default_currency: 'EUR' },
      today: '2026-06-14',
    })
    render(<ChartsTab summaries={summaries} categories={categories} people={new Map([['a', people.get('a')!]])} me="a" />)

    const byCat = screen.getByRole('region', { name: 'By category' })
    // Transport has subcategory spend -> clickable drilldown button.
    const transportBtn = within(byCat).getByRole('button', { name: /Transport.*80%.*2 subcategories/i })
    // Food has no subcategory spend -> plain non-clickable row (no button / arrow).
    expect(within(byCat).queryByRole('button', { name: /Food/i })).toBeNull()
    expect(within(byCat).getByText('Food')).toBeTruthy()
    expect(within(byCat).queryByText('Flights')).toBeNull()

    // Tap Transport -> switches the card into the Transport subcategory drilldown.
    fireEvent.click(transportBtn)
    expect(within(byCat).getByRole('button', { name: /All categories/i })).toBeTruthy()
    expect(within(byCat).getByText('Flights')).toBeTruthy()
    expect(within(byCat).getByText('Train')).toBeTruthy()
    expect(within(byCat).getByText('General Transport')).toBeTruthy()
    expect(within(byCat).queryByText('Food')).toBeNull()

    // Tap "All categories" -> returns to the top-level category breakdown.
    fireEvent.click(within(byCat).getByRole('button', { name: /All categories/i }))
    expect(within(byCat).getByText('Food')).toBeTruthy()
    expect(within(byCat).queryByText('Flights')).toBeNull()
  })
})
