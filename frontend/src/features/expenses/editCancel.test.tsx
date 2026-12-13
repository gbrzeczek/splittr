import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from '../../lib/router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../components/ui'
import type { Expense, Member } from '../../db/types'
import type { GroupDetail } from '../groups/queries'
import { BalancesTab } from './BalancesTab'
import { categoryViews } from './categories'
import { ExpenseSheet } from './ExpenseSheet'
import { ExpensesTab } from './ExpensesTab'
import { ExpenseRow, type Person } from './rows'

const updateExpenseMock = vi.fn(async () => {})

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

const sampleExpense: Expense = {
  id: 'exp-1',
  group_id: 'g1',
  title: 'Dinner',
  notes: '',
  category_id: 'food',
  expense_date: '2026-06-12',
  original_amount_minor: 2000,
  original_currency: 'EUR',
  fx_rate_micros: 1_000_000,
  base_currency: 'EUR',
  base_amount_minor: 2000,
  payer_split_mode: 'even',
  expense_split_mode: 'even',
  payers: [{ member_id: 'm-me', input: 0, amount_minor: 2000 }],
  shares: [
    { member_id: 'm-me', input: 0, amount_minor: 1000 },
    { member_id: 'm-bob', input: 0, amount_minor: 1000 },
  ],
  items: [],
  recurring_rule_id: null,
  created_by: 'u1',
  created_at: 1,
  version: 1,
  updated_at: 1,
  deleted_at: null,
}

vi.mock('../../db/mutations', async (orig) => {
  const actual = await orig<typeof import('../../db/mutations')>()
  return {
    ...actual,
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
  useGroupLedger: () => ({ expenses: [sampleExpense], settlements: [], attachments: [] }),
  useAttachmentUrl: () => null,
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
  updateExpenseMock.mockClear()
})

const detail: GroupDetail = {
  group: {
    id: 'g1',
    name: 'Lisbon',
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
  members: [meMember, bobMember],
  active: [meMember, bobMember],
  pending: new Set(),
  prefs: { group_id: 'g1', personal_budget_minor: null, personal_budget_currency: null, push_muted: false, version: 0, updated_at: 0 },
}

function Harness() {
  const [sheet, setSheet] = useState<{ editing: Expense | null; onSaved?: () => void } | null>(null)
  return (
    <MemoryRouter>
      <ToastProvider>
        <ExpensesTab
          detail={detail}
          editorOpen={sheet !== null}
          onEdit={(x, _scan, onSaved) => setSheet({ editing: x, onSaved })}
        />
        <ExpenseSheet
          open={sheet !== null}
          onClose={() => setSheet(null)}
          onSaved={sheet?.onSaved}
          detail={detail}
          editing={sheet?.editing ?? null}
        />
      </ToastProvider>
    </MemoryRouter>
  )
}

describe('ExpenseRow & BalancesTab signs', () => {
  it('omits + and − signs next to you lent / you owe on ExpenseRow', () => {
    const people = new Map<string, Person>([
      ['m-me', { id: 'm-me', seed: 'm-me', name: 'Alice' }],
      ['m-bob', { id: 'm-bob', seed: 'm-bob', name: 'Bob' }],
    ])
    const cats = categoryViews([])

    const { container, rerender } = render(<ExpenseRow x={sampleExpense} people={people} me="m-me" categories={cats} />)
    expect(screen.getByText('you lent')).toBeTruthy()
    expect(container.textContent).not.toContain('+')
    expect(container.textContent).not.toContain('−')

    const owedExpense: Expense = { ...sampleExpense, payers: [{ member_id: 'm-bob', input: 0, amount_minor: 2000 }] }
    rerender(<ExpenseRow x={owedExpense} people={people} me="m-me" categories={cats} />)
    expect(screen.getByText('you owe')).toBeTruthy()
    expect(container.textContent).not.toContain('+')
    expect(container.textContent).not.toContain('−')
  })

  it('omits + and − signs in BalancesTab net balance card and member pills', () => {
    const { container } = render(
      <MemoryRouter>
        <ToastProvider>
          <BalancesTab detail={detail} />
        </ToastProvider>
      </MemoryRouter>,
    )
    expect(container.textContent).toContain('owed to you')
    expect(container.textContent).toContain('owes')
    expect(container.textContent).not.toContain('+')
    expect(container.textContent).not.toContain('−')
  })
})

describe('Editing an expense: Cancel keeps the expense detail open', () => {
  it('returns to the open expense detail sheet when cancelling without edits', () => {
    render(<Harness />)

    // Open expense detail sheet.
    fireEvent.click(screen.getByRole('button', { name: /Dinner/ }))
    expect(screen.getByRole('dialog', { name: 'Dinner' })).toBeTruthy()

    // Tap Edit -> Edit expense opens with Cancel button.
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByRole('dialog', { name: 'Edit expense' })).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Dinner' })).toBeNull()

    // Tap Cancel -> back to Dinner detail sheet without saving.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(updateExpenseMock).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: 'Edit expense' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Dinner' })).toBeTruthy()
  })

  it('asks before discarding unsaved edits and returns to the open expense detail sheet on Discard', () => {
    render(<Harness />)

    fireEvent.click(screen.getByRole('button', { name: /Dinner/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Changed dinner' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.getByText('Discard changes?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))

    expect(updateExpenseMock).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Dinner' })).toBeTruthy()
  })

  it('closes both editor and detail sheets after saving changes', async () => {
    render(<Harness />)

    fireEvent.click(screen.getByRole('button', { name: /Dinner/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Updated dinner' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(updateExpenseMock).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog', { name: 'Edit expense' })).toBeNull()
    expect(screen.queryByRole('dialog', { name: 'Dinner' })).toBeNull()
  })
})

function FocusHarness() {
  const [sheet, setSheet] = useState<{ editing: Expense | null; focus?: 'currency' } | null>(null)
  return (
    <MemoryRouter>
      <ToastProvider>
        <ExpensesTab detail={detail} editorOpen={sheet !== null} onEdit={(x, _scan, _saved, focus) => setSheet({ editing: x, focus })} />
        <ExpenseSheet open={sheet !== null} onClose={() => setSheet(null)} detail={detail} editing={sheet?.editing ?? null} focus={sheet?.focus ?? null} />
      </ToastProvider>
    </MemoryRouter>
  )
}

describe('Change currency from the context menu', () => {
  it('opens the currency picker and saves the new currency with its rate', async () => {
    render(<FocusHarness />)
    fireEvent.contextMenu(screen.getByRole('button', { name: /Dinner/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Change currency' }))

    const sheet = screen.getByRole('dialog', { name: 'Currency' })
    expect(sheet).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: /USD/ }))

    // No cached rate: saving from the picker shows the full editor with the error.
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(updateExpenseMock).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Edit expense' })).toBeTruthy()

    fireEvent.change(screen.getByLabelText(/Exchange rate: 1 USD in EUR/), { target: { value: '0.9' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(updateExpenseMock).toHaveBeenCalledTimes(1))
    const patch = (updateExpenseMock.mock.calls[0] as unknown[])[2] as Record<string, unknown>
    expect(patch.original_currency).toBe('USD')
    expect(patch.fx_rate_micros).toBe(900_000)
  })

  it('saves straight from the picker when the rate is known', async () => {
    render(<FocusHarness />)
    fireEvent.contextMenu(screen.getByRole('button', { name: /Dinner/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Change currency' }))
    fireEvent.click(screen.getByRole('radio', { name: /USD/ }))
    fireEvent.change(screen.getByLabelText(/Exchange rate: 1 USD in EUR/), { target: { value: '0.92' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(updateExpenseMock).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
