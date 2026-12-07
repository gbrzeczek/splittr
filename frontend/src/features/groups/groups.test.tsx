import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from '../../lib/router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Amount, ToastProvider } from '../../components/ui'
import type { Expense, Group, Member } from '../../db/types'
import { NetBalancePill } from './GroupBits'
import { GroupScreen } from './GroupScreen'
import { NewGroupSheet } from './NewGroupSheet'
import { sortGroups, type GroupDetail, type GroupSummary } from './queries'
import { groupSectionDate, groupTimeBucket, sectionGroups } from './sections'

let mockDefaultCurrency = 'PLN'
let mockPhotoUrl: string | null = null
let mockDetail: GroupDetail | null = null
const createGroupMock = vi.fn(async () => 'g-new')

vi.mock('../../db/DataProvider', () => ({
  useData: () => ({ db: {} }),
  useSyncStatus: () => ({ online: true, syncing: false, queued: 0 }),
}))

vi.mock('../../db/mutations', async (orig) => {
  const actual = await orig<typeof import('../../db/mutations')>()
  return {
    ...actual,
    createGroup: (...args: unknown[]) => createGroupMock(...(args as [])),
  }
})

vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({
    me: { id: 'u1', username: 'alice', name: 'Alice', email: null, default_currency: mockDefaultCurrency, has_password: true, created_at: 0 },
  }),
}))

vi.mock('./knownUsers', () => ({
  useKnownUsers: () => [],
  KnownUsersPicker: () => null,
}))

vi.mock('./photo', () => ({
  useGroupPhoto: () => mockPhotoUrl,
}))

vi.mock('./queries', async (orig) => {
  const actual = await orig<typeof import('./queries')>()
  return {
    ...actual,
    useGroup: () => mockDetail,
    useFirstSyncPending: () => false,
  }
})

vi.mock('../expenses/ExpensesTab', () => ({
  ExpensesTab: () => <div data-testid="expenses-tab" />,
}))

vi.mock('../expenses/ExpenseSheet', () => ({
  ExpenseSheet: () => null,
}))

afterEach(() => {
  cleanup()
  mockDefaultCurrency = 'PLN'
  mockPhotoUrl = null
  mockDetail = null
  createGroupMock.mockClear()
})

function makeMember(groupId: string): Member {
  return {
    id: `m-${groupId}`,
    group_id: groupId,
    user_id: 'u1',
    display_name: 'Alice',
    role: 'owner',
    joined_at: 0,
    left_at: null,
    version: 1,
    updated_at: 0,
    deleted_at: null,
  }
}

function makeGroup(id: string, overrides: Partial<Group> = {}): GroupSummary {
  const me = makeMember(id)
  const group: Group = {
    id,
    name: `Group ${id}`,
    kind: 'trip',
    default_currency: 'EUR',
    trip_start_date: null,
    trip_end_date: null,
    default_split_member_ids: [],
    photo: null,
    guest_link_active: false,
    created_by: 'u1',
    created_at: Date.UTC(2026, 0, 1),
    version: 1,
    updated_at: Date.UTC(2026, 0, 1),
    deleted_at: null,
    ...overrides,
  }
  return { group, members: [me], me }
}

function makeDetail(overrides: Partial<Group> = {}): GroupDetail {
  const s = makeGroup('g1', overrides)
  return {
    ...s,
    active: s.members,
    pending: new Set(),
    prefs: { group_id: 'g1', personal_budget_minor: null, personal_budget_currency: null, push_muted: false, version: 0, updated_at: 0 },
  }
}

describe('NewGroupSheet default currency', () => {
  it('uses the signed-in author default currency and updates when reopened after a change', async () => {
    mockDefaultCurrency = 'PLN'
    const { rerender } = render(
      <MemoryRouter>
        <NewGroupSheet open onClose={() => {}} />
      </MemoryRouter>,
    )

    const select = screen.getByLabelText('Default currency') as HTMLSelectElement
    expect(select.value).toBe('PLN')

    fireEvent.change(screen.getByLabelText('Group name'), { target: { value: 'Krakow' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create group' }))
    await waitFor(() => expect(createGroupMock).toHaveBeenCalledTimes(1))
    expect((createGroupMock.mock.calls[0] as unknown[])[2]).toMatchObject({ name: 'Krakow', default_currency: 'PLN' })

    // Reopen after account default currency changes to JPY.
    rerender(
      <MemoryRouter>
        <NewGroupSheet open={false} onClose={() => {}} />
      </MemoryRouter>,
    )
    mockDefaultCurrency = 'JPY'
    rerender(
      <MemoryRouter>
        <NewGroupSheet open onClose={() => {}} />
      </MemoryRouter>,
    )
    expect((screen.getByLabelText('Default currency') as HTMLSelectElement).value).toBe('JPY')
  })
})

describe('GroupScreen header miniature', () => {
  it('shows the custom group photo next to the title when set', () => {
    mockDetail = makeDetail({ name: 'Lisbon', photo: 'abc123' })
    mockPhotoUrl = 'blob:custom-photo'
    const { container } = render(
      <MemoryRouter initialEntries={['/groups/g1/expenses']}>
        <ToastProvider>
          <Routes>
            <Route path="/groups/:groupId/*" element={<GroupScreen />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>,
    )
    const imgs = container.querySelectorAll('img[src="blob:custom-photo"]')
    expect(imgs.length).toBe(2)
    expect(container.querySelectorAll('svg[data-group-quilt]').length).toBe(0)
  })

  it('shows the deterministic Splittr Quilt in the header without a letter overlay when no custom photo is set', () => {
    mockDetail = makeDetail({ name: 'Lisbon', photo: null })
    mockPhotoUrl = null
    const { container } = render(
      <MemoryRouter initialEntries={['/groups/g1/expenses']}>
        <ToastProvider>
          <Routes>
            <Route path="/groups/:groupId/*" element={<GroupScreen />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>,
    )
    expect(container.querySelectorAll('img').length).toBe(0)
    const quilts = container.querySelectorAll('svg[data-group-quilt="g1"]')
    expect(quilts.length).toBe(2)
    for (const q of quilts) {
      expect(q.textContent).toBe('')
    }
  })
})

describe('sortGroups and time-based sections', () => {
  it('sorts groups newest first by latest expense date even when batch-imported at the same millisecond', () => {
    const importedAt = Date.UTC(2026, 11, 6, 12, 0, 0)
    const oldTrip = makeGroup('01930000-0000-7000-8000-000000000003', { name: 'Berlin 2022', created_at: importedAt })
    const midTrip = makeGroup('01930000-0000-7000-8000-000000000002', { name: 'Rome 2024', created_at: importedAt })
    const newTrip = makeGroup('01930000-0000-7000-8000-000000000001', { name: 'Lisbon 2026', created_at: importedAt })

    const expenses: Array<Pick<Expense, 'group_id' | 'expense_date' | 'created_at' | 'deleted_at'>> = [
      { group_id: oldTrip.group.id, expense_date: '2022-05-03', created_at: importedAt, deleted_at: null },
      { group_id: midTrip.group.id, expense_date: '2024-09-10', created_at: importedAt, deleted_at: null },
      { group_id: newTrip.group.id, expense_date: '2026-06-18', created_at: importedAt, deleted_at: null },
      // Soft-deleted future expense must be ignored.
      { group_id: oldTrip.group.id, expense_date: '2029-01-01', created_at: importedAt, deleted_at: importedAt },
    ]
    const sorted = sortGroups([oldTrip, midTrip, newTrip], expenses, '2026-12-07')
    expect(sorted.map((s) => s.group.name)).toEqual(['Lisbon 2026', 'Rome 2024', 'Berlin 2022'])
    expect(sorted.map((s) => s.last_expense_date)).toEqual(['2026-06-18', '2024-09-10', '2022-05-03'])
    expect(sectionGroups(sorted, '2026-12-07').map((sec) => [sec.label, sec.groups.map((g) => g.group.name)])).toEqual([
      ['Earlier this year', ['Lisbon 2026']],
      ['2024', ['Rome 2024']],
      ['2022', ['Berlin 2022']],
    ])
  })

  it('prefers entered trip dates over expenses, falls back to last expense date, and ignores empty/payment-only groups via creation date', () => {
    const today = '2026-12-07'
    const upcomingSoon = makeGroup('g-ski', {
      name: 'Ski Jan 2027',
      kind: 'trip',
      trip_start_date: '2027-01-10',
      trip_end_date: '2027-01-17',
      created_at: Date.UTC(2026, 9, 1),
    })
    const upcomingLater = makeGroup('g-summer', {
      name: 'Summer Jul 2027',
      kind: 'trip',
      trip_start_date: '2027-07-01',
      trip_end_date: '2027-07-10',
      created_at: Date.UTC(2026, 9, 2),
    })
    const emptyToday = makeGroup('g-empty', {
      name: 'Brand new',
      kind: 'household',
      created_at: Date.UTC(2026, 11, 6, 10, 0),
    })
    const flatLastMonth = makeGroup('g-flat', {
      name: 'Flat',
      kind: 'household',
      created_at: Date.UTC(2025, 0, 1),
    })
    const pastTripWithLateExpense = makeGroup('g-past-trip', {
      name: 'Greece 2025',
      kind: 'trip',
      trip_start_date: '2025-07-10',
      trip_end_date: '2025-07-18',
      created_at: Date.UTC(2025, 5, 1),
    })
    const oldEmpty = makeGroup('g-old-empty', {
      name: 'Old flat',
      kind: 'household',
      created_at: Date.UTC(2025, 2, 1),
    })

    const expenses: Array<Pick<Expense, 'group_id' | 'expense_date' | 'created_at' | 'deleted_at'>> = [
      // Pre-booked flight for upcoming trip must not pull it out of Upcoming.
      { group_id: upcomingSoon.group.id, expense_date: '2026-12-06', created_at: Date.UTC(2026, 11, 6), deleted_at: null },
      // Late expense on a 2025 trip must not override the entered 2025 trip dates.
      { group_id: pastTripWithLateExpense.group.id, expense_date: '2026-12-05', created_at: Date.UTC(2026, 11, 5), deleted_at: null },
      // Household falls back to its latest expense date.
      { group_id: flatLastMonth.group.id, expense_date: '2026-11-20', created_at: Date.UTC(2026, 10, 20), deleted_at: null },
    ]

    const sorted = sortGroups(
      [oldEmpty, pastTripWithLateExpense, flatLastMonth, emptyToday, upcomingLater, upcomingSoon],
      expenses,
      today,
    )
    expect(sectionGroups(sorted, today).map((sec) => [sec.label, sec.groups.map((g) => g.group.name)])).toEqual([
      ['Upcoming', ['Ski Jan 2027', 'Summer Jul 2027']],
      ['This month', ['Brand new']],
      ['Last month', ['Flat']],
      ['Last year', ['Greece 2025', 'Old flat']],
    ])
  })

  it('places ongoing trips spanning a month or year boundary into This month and handles open-ended trip dates', () => {
    const newYearTrip = makeGroup('g-ny', {
      kind: 'trip',
      trip_start_date: '2026-12-28',
      trip_end_date: '2027-01-04',
    }).group
    // Before start (Dec 7): starts later this month -> This month.
    expect(groupSectionDate(newYearTrip, null, '2026-12-07')).toBe('2026-12-28')
    expect(groupTimeBucket(groupSectionDate(newYearTrip, null, '2026-12-07'), '2026-12-07').label).toBe('This month')
    // Ongoing in Dec (Dec 30) and in Jan (Jan 2) -> This month (not Upcoming / Last month).
    expect(groupSectionDate(newYearTrip, null, '2026-12-30')).toBe('2026-12-30')
    expect(groupTimeBucket(groupSectionDate(newYearTrip, null, '2026-12-30'), '2026-12-30').label).toBe('This month')
    expect(groupSectionDate(newYearTrip, null, '2027-01-02')).toBe('2027-01-02')
    expect(groupTimeBucket(groupSectionDate(newYearTrip, null, '2027-01-02'), '2027-01-02').label).toBe('This month')
    // After end (Feb 10): uses end date -> Last month.
    expect(groupSectionDate(newYearTrip, null, '2027-02-10')).toBe('2027-01-04')
    expect(groupTimeBucket(groupSectionDate(newYearTrip, null, '2027-02-10'), '2027-02-10').label).toBe('Last month')

    const startOnly = makeGroup('g-start', { kind: 'trip', trip_start_date: '2026-11-10', trip_end_date: null }).group
    const endOnly = makeGroup('g-end', { kind: 'trip', trip_start_date: null, trip_end_date: '2026-08-22' }).group
    expect(groupSectionDate(startOnly, '2026-12-01', '2026-12-07')).toBe('2026-11-10')
    expect(groupSectionDate(endOnly, '2026-12-01', '2026-12-07')).toBe('2026-08-22')
  })

  it('handles January and February year rollovers without empty or overlapping buckets', () => {
    // January 2026: Dec 2025 is Last month, Nov 2025 is Last year, Dec 2024 is 2024.
    expect(groupTimeBucket('2026-02-01', '2026-01-15').label).toBe('Upcoming')
    expect(groupTimeBucket('2026-01-03', '2026-01-15').label).toBe('This month')
    expect(groupTimeBucket('2025-12-28', '2026-01-15').label).toBe('Last month')
    expect(groupTimeBucket('2025-11-30', '2026-01-15').label).toBe('Last year')
    expect(groupTimeBucket('2024-12-31', '2026-01-15').label).toBe('2024')

    // February 2026: Jan 2026 is Last month, Dec 2025 is Last year.
    expect(groupTimeBucket('2026-03-01', '2026-02-10').label).toBe('Upcoming')
    expect(groupTimeBucket('2026-02-01', '2026-02-10').label).toBe('This month')
    expect(groupTimeBucket('2026-01-20', '2026-02-10').label).toBe('Last month')
    expect(groupTimeBucket('2025-12-31', '2026-02-10').label).toBe('Last year')
  })
})

describe('Amount and NetBalancePill formatting', () => {
  it('renders Amount uniformly at full size without shrunk currency or decimal spans', () => {
    const { container } = render(<Amount minor={41280} currency="EUR" locale="en-IE" />)
    expect(container.textContent).toBe('€412.80')
    expect(container.innerHTML).not.toContain('0.6em')
    expect(container.innerHTML).not.toContain('opacity-75')
  })

  it('omits + and − signs in NetBalancePill when paired with owed/owe words', () => {
    const { container, rerender } = render(<NetBalancePill nets={[{ currency: 'EUR', net: 8640 }]} />)
    expect(container.textContent).toContain('owed to you')
    expect(container.textContent).not.toContain('+')
    expect(container.textContent).not.toContain('−')

    rerender(<NetBalancePill nets={[{ currency: 'EUR', net: -2400 }]} />)
    expect(container.textContent).toContain('you owe')
    expect(container.textContent).not.toContain('+')
    expect(container.textContent).not.toContain('−')
  })
})
