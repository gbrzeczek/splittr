import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from '../../lib/router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TextField, ToastProvider } from '../../components/ui'
import type { Expense, Member } from '../../db/types'
import type { GroupDetail } from '../groups/queries'
import { BalancesTab } from './BalancesTab'
import { categoryViews } from './categories'
import { evenHint } from './draft'
import { ExpenseSheet } from './ExpenseSheet'
import { ExpenseRow, isSoloExpense, type Person } from './rows'

const createExpenseMock = vi.fn(async () => 'exp-1')
const updateExpenseMock = vi.fn(async () => {})

vi.mock('../../db/mutations', async (orig) => {
  const actual = await orig<typeof import('../../db/mutations')>()
  return {
    ...actual,
    createExpense: (...args: unknown[]) => createExpenseMock(...(args as [])),
    updateExpense: (...args: unknown[]) => updateExpenseMock(...(args as [])),
  }
})

vi.mock('../../db/DataProvider', () => ({
  useData: () => ({ db: {} }),
}))

vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({
    me: { id: 'u1', username: 'alice', name: 'Alice', email: null, default_currency: 'EUR', has_password: true, created_at: 0 },
  }),
}))

vi.mock('./queries', () => ({
  useFx: () => undefined,
  useGroupLedger: () => ({ expenses: [], settlements: [], attachments: [] }),
}))

vi.mock('./categories', async (orig) => {
  const actual = await orig<typeof import('./categories')>()
  return {
    ...actual,
    useCategories: () => actual.categoryViews([]),
  }
})

vi.mock('../receipts/scan', async (orig) => {
  const actual = await orig<typeof import('../receipts/scan')>()
  return {
    ...actual,
    useOcrEnabled: () => false,
  }
})

afterEach(() => {
  cleanup()
  createExpenseMock.mockClear()
  updateExpenseMock.mockClear()
})

const meMember: Member = {
  id: 'm-me',
  group_id: 'g1',
  user_id: 'u1',
  display_name: 'Alice',
  role: 'owner',
  version: 1,
  joined_at: 0,
  updated_at: 0,
  left_at: null,
  deleted_at: null,
}

const bobMember: Member = {
  id: 'm-bob',
  group_id: 'g1',
  user_id: 'u2',
  display_name: 'Bob',
  role: 'member',
  version: 1,
  joined_at: 1,
  updated_at: 1,
  left_at: null,
  deleted_at: null,
}

function makeDetail(members: Member[]): GroupDetail {
  return {
    group: {
      id: 'g1',
      name: members.length === 1 ? 'Solo Trip' : 'Shared Trip',
      kind: 'trip',
      default_currency: 'EUR',
      trip_start_date: null,
      trip_end_date: null,
      photo: null,
      default_split_member_ids: [],
      guest_link_active: false,
      created_by: 'u1',
      version: 1,
      created_at: 0,
      updated_at: 0,
      deleted_at: null,
    },
    me: meMember,
    members,
    active: members.filter((m) => m.left_at === null && m.deleted_at === null),
    pending: new Set(),
    prefs: { group_id: 'g1', personal_budget_minor: null, personal_budget_currency: null, push_muted: false, version: 0, updated_at: 0 },
  }
}

function makeExpense(overrides: Partial<Expense> = {}): Expense {
  return {
    id: 'exp-1',
    group_id: 'g1',
    title: 'Coffee',
    notes: '',
    category_id: 'food',
    expense_date: '2026-06-12',
    original_amount_minor: 500,
    original_currency: 'EUR',
    fx_rate_micros: 1_000_000,
    base_currency: 'EUR',
    base_amount_minor: 500,
    payer_split_mode: 'even',
    expense_split_mode: 'even',
    payers: [{ member_id: 'm-me', input: 0, amount_minor: 500 }],
    shares: [{ member_id: 'm-me', input: 0, amount_minor: 500 }],
    items: [],
    recurring_rule_id: null,
    created_by: 'u1',
    created_at: 1,
    version: 1,
    updated_at: 1,
    deleted_at: null,
    ...overrides,
  }
}

describe('1-person groups and 1-person expenses', () => {
  it('hides multi-person split controls in a 1-person group and saves a solo expense', async () => {
    const onClose = vi.fn()
    render(
      <ToastProvider>
        <ExpenseSheet open onClose={onClose} detail={makeDetail([meMember])} />
      </ToastProvider>,
    )

    expect(screen.getByText('Just you')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Paid by me/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Evenly/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '1' }))
    fireEvent.click(screen.getByRole('button', { name: '2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add expense' }))

    await waitFor(() => expect(createExpenseMock).toHaveBeenCalledTimes(1))
    const template = (createExpenseMock.mock.calls[0] as unknown[])[3] as {
      original_amount_minor: number
      payers: Array<{ member_id: string }>
      shares: Array<{ member_id: string }>
    }
    expect(template.original_amount_minor).toBe(1200)
    expect(template.payers).toEqual([{ member_id: 'm-me', input: 0 }])
    expect(template.shares).toEqual([{ member_id: 'm-me', input: 0 }])
    expect(onClose).toHaveBeenCalled()
  })

  it('edits an existing exact-split expense cleanly in a 1-person group without split errors', async () => {
    const onClose = vi.fn()
    const existing = makeExpense({
      payer_split_mode: 'exact',
      payers: [{ member_id: 'm-me', input: 500, amount_minor: 500 }],
      expense_split_mode: 'exact',
      shares: [{ member_id: 'm-me', input: 500, amount_minor: 500 }],
    })
    render(
      <ToastProvider>
        <ExpenseSheet open onClose={onClose} detail={makeDetail([meMember])} editing={existing} />
      </ToastProvider>,
    )

    expect(screen.getByText('Personal expense · just you')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Paid by' })).toBeNull()

    fireEvent.change(screen.getByLabelText('Amount (EUR)'), { target: { value: '9.50' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(updateExpenseMock).toHaveBeenCalledTimes(1))
    const patch = (updateExpenseMock.mock.calls[0] as unknown[])[2] as {
      original_amount_minor: number
      payer_split_mode: string
      expense_split_mode: string
    }
    expect(patch.original_amount_minor).toBe(950)
    expect(patch.payer_split_mode).toBe('even')
    expect(patch.expense_split_mode).toBe('even')
  })

  it('supports 1-tap "Just me" in Quick Add and Full Editor inside a multi-person group', async () => {
    const onClose = vi.fn()
    render(
      <ToastProvider>
        <ExpenseSheet open onClose={onClose} detail={makeDetail([meMember, bobMember])} />
      </ToastProvider>,
    )

    // Quick Add: open Split between and tap Just me.
    fireEvent.click(screen.getByRole('button', { name: /Evenly · 2/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Just me' }))
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))

    expect(screen.getByRole('button', { name: 'Just me' })).toBeTruthy()

    // Full Editor: switch to Exact, then use "Just me" quick action to collapse back to a clean 1-person split.
    fireEvent.click(screen.getByRole('button', { name: 'More options' }))
    const splitSection = screen.getByRole('region', { name: 'Split' })
    fireEvent.click(within(splitSection).getByRole('button', { name: 'Split mode: Evenly' }))
    fireEvent.click(within(splitSection).getByRole('menuitemradio', { name: 'Exact' }))
    fireEvent.click(within(splitSection).getByRole('button', { name: 'Just me' }))

    fireEvent.change(screen.getByLabelText('Amount (EUR)'), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add expense' }))

    await waitFor(() => expect(createExpenseMock).toHaveBeenCalledTimes(1))
    const template = (createExpenseMock.mock.calls[0] as unknown[])[3] as {
      expense_split_mode: string
      shares: Array<{ member_id: string }>
    }
    expect(template.expense_split_mode).toBe('even')
    expect(template.shares).toEqual([{ member_id: 'm-me', input: 0 }])
  })

  it('collapses Paid by to one row in the full editor until it is tapped', () => {
    localStorage.clear()
    render(
      <ToastProvider>
        <ExpenseSheet open onClose={vi.fn()} detail={makeDetail([meMember, bobMember])} />
      </ToastProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'More options' }))
    const paid = screen.getByRole('region', { name: 'Paid by' })
    expect(within(paid).queryByRole('checkbox')).toBeNull()
    fireEvent.click(within(paid).getByRole('button', { name: 'Paid by me, change' }))
    const expanded = screen.getByRole('region', { name: 'Paid by' })
    expect(within(expanded).getAllByRole('checkbox')).toHaveLength(2)
  })

  it('sets notes and repeat from the extras card in the full editor', async () => {
    localStorage.clear()
    render(
      <ToastProvider>
        <ExpenseSheet open onClose={vi.fn()} detail={makeDetail([meMember, bobMember])} />
      </ToastProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'More options' }))
    fireEvent.change(screen.getByLabelText('Amount (EUR)'), { target: { value: '20' } })
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Split the tip too' } })
    fireEvent.click(screen.getByRole('button', { name: 'Repeat: Never' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Monthly' }))
    expect(screen.getByRole('button', { name: 'Repeat: Monthly' })).toBeTruthy()
    expect(screen.getByText(/^Next one on /)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add photo' })).toBeTruthy()
  })

  it('keeps the category when the selected tile is tapped again', () => {
    localStorage.clear()
    render(
      <ToastProvider>
        <ExpenseSheet open onClose={vi.fn()} detail={makeDetail([meMember, bobMember])} />
      </ToastProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Category none' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Food' }))
    fireEvent.click(screen.getByRole('button', { name: 'Category Food' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Food' }))
    expect(screen.getByRole('button', { name: 'Category Food' })).toBeTruthy()
  })

  it('shows the amount cleanly on ExpenseRow for solo groups and solo expenses in shared groups', () => {
    const x = makeExpense({ title: 'Espresso', original_amount_minor: 450, base_amount_minor: 450 })
    const cats = categoryViews([])
    const soloPeople = new Map<string, Person>([['m-me', { id: 'm-me', seed: 'm-me', name: 'Alice' }]])
    const sharedPeople = new Map<string, Person>([
      ['m-me', { id: 'm-me', seed: 'm-me', name: 'Alice' }],
      ['m-bob', { id: 'm-bob', seed: 'm-bob', name: 'Bob' }],
    ])

    expect(isSoloExpense(x, 'm-me')).toBe(true)
    expect(evenHint(450, 1, 'EUR', 'en-US', 'Just me')).toBe('Just me')

    const { rerender } = render(<ExpenseRow x={x} people={soloPeople} me="m-me" categories={cats} solo />)
    expect(screen.getByText('Food')).toBeTruthy()
    expect(screen.queryByText('your share')).toBeNull()
    expect(screen.getByLabelText(/4\.50/)).toBeTruthy()

    rerender(<ExpenseRow x={x} people={sharedPeople} me="m-me" categories={cats} />)
    expect(screen.getByText('just you')).toBeTruthy()
    expect(screen.getByLabelText(/4\.50/)).toBeTruthy()
    expect(screen.queryByText('your share')).toBeNull()
  })

  it('shows a clean solo state in BalancesTab without a broken Record a payment row', () => {
    render(
      <MemoryRouter>
        <ToastProvider>
          <BalancesTab detail={makeDetail([meMember])} />
        </ToastProvider>
      </MemoryRouter>,
    )

    expect(screen.getByText('Just you in this group')).toBeTruthy()
    expect(screen.queryByText('Record a payment')).toBeNull()
    expect(screen.getByRole('link', { name: 'Open More' })).toBeTruthy()
  })

  it('applies vertical centering padding to date inputs in TextField', () => {
    render(<TextField label="Date" type="date" defaultValue="2023-03-13" />)
    const input = screen.getByLabelText('Date')
    expect(input.className).toContain('py-[11px]')
    expect(input.className).toContain('min-h-11')
    expect(input.className).toContain('block')
  })
})
