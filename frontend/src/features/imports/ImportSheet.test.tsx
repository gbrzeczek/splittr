import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../components/ui'
import type { GroupDetail } from '../groups/queries'
import { AccountImportSheet, SplitwiseImportSheet } from './ImportSheet'

const importGroupsMock = vi.fn(async () => ['g-new-1'])

vi.mock('../../db/mutations', async (orig) => {
  const actual = await orig<typeof import('../../db/mutations')>()
  return {
    ...actual,
    importGroupsBatch: (...args: unknown[]) => importGroupsMock(...(args as [])),
  }
})

const mockDb = {
  expenses: { where: () => ({ equals: () => ({ toArray: async () => [] }) }) },
  settlements: { where: () => ({ equals: () => ({ toArray: async () => [] }) }) },
}

vi.mock('../../db/DataProvider', () => ({
  useData: () => ({ db: mockDb }),
}))

vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({
    me: { id: 'u1', username: 'greg', name: 'Grzegorz', email: null, default_currency: 'PLN', has_password: true, created_at: 0 },
  }),
}))

vi.mock('../groups/knownUsers', () => ({
  useKnownUsers: () => [{ user_id: 'u2', display_name: 'Ola', groups: ['Old trip'], aliases: ['Ola'] }],
}))

vi.mock('../groups/queries', async (orig) => {
  const actual = await orig<typeof import('../groups/queries')>()
  return {
    ...actual,
    useMyGroups: () => [],
  }
})

afterEach(() => {
  cleanup()
  importGroupsMock.mockClear()
})

const meMember = {
  id: 'm-me',
  group_id: 'g1',
  user_id: 'u1',
  display_name: 'Grzegorz',
  role: 'owner' as const,
  version: 1,
  joined_at: 0,
  updated_at: 0,
  left_at: null,
  deleted_at: null,
}
const olaMember = {
  id: 'm-ola',
  group_id: 'g1',
  user_id: null,
  display_name: 'Ola',
  role: 'member' as const,
  version: 1,
  joined_at: 0,
  updated_at: 0,
  left_at: null,
  deleted_at: null,
}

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
  members: [meMember, olaMember],
  active: [meMember, olaMember],
  prefs: { group_id: 'g1', personal_budget_minor: null, personal_budget_currency: null, push_muted: false, version: 0, updated_at: 0 },
  pending: new Set<string>(),
}

const SINGLE_JSON = JSON.stringify({
  expenses: [
    {
      id: 1,
      description: 'Dinner',
      date: '2026-05-02T12:00:00Z',
      cost: '90.00',
      currency_code: 'EUR',
      payment: false,
      category: { name: 'Dining out' },
      users: [
        { user_id: 1, first_name: 'Greg', last_name: '', paid_share: '90.00', owed_share: '30.00' },
        { user_id: 2, first_name: 'Ola', last_name: '', paid_share: '0.00', owed_share: '30.00' },
        { user_id: 3, first_name: 'Marek', last_name: '', paid_share: '0.00', owed_share: '30.00' },
      ],
    },
  ],
})

const MULTI_JSON = JSON.stringify({
  format: 'splitwise-export-v1',
  current_user: { id: 1, first_name: 'Greg', last_name: '' },
  groups: [
    {
      id: 10,
      name: 'Guatemala',
      group_type: 'trip',
      members: [
        { id: 1, first_name: 'Greg', last_name: '', balance: [{ currency_code: 'PLN', amount: '50.00' }] },
        { id: 2, first_name: 'Ola', last_name: '', balance: [{ currency_code: 'PLN', amount: '-50.00' }] },
      ],
      expenses: [
        {
          id: 100,
          description: 'Loty',
          date: '2026-02-01T00:00:00Z',
          cost: '100.00',
          currency_code: 'PLN',
          payment: false,
          users: [
            { user_id: 1, first_name: 'Greg', last_name: '', paid_share: '100.00', owed_share: '50.00' },
            { user_id: 2, first_name: 'Ola', last_name: '', paid_share: '0.00', owed_share: '50.00' },
          ],
        },
      ],
    },
    {
      id: 20,
      name: 'Islandia',
      group_type: 'trip',
      members: [
        { id: 1, first_name: 'Greg', last_name: '', balance: [{ currency_code: 'ISK', amount: '500.00' }] },
        { id: 3, first_name: 'Marek', last_name: '', balance: [{ currency_code: 'ISK', amount: '-500.00' }] },
      ],
      expenses: [
        {
          id: 200,
          description: 'Parking',
          date: '2022-09-22T00:00:00Z',
          cost: '1000.0',
          currency_code: 'ISK',
          payment: false,
          users: [
            { user_id: 1, first_name: 'Greg', last_name: '', paid_share: '1000.0', owed_share: '500.0' },
            { user_id: 3, first_name: 'Marek', last_name: '', paid_share: '0.0', owed_share: '500.0' },
          ],
        },
      ],
    },
  ],
})

function uploadText(input: HTMLElement, name: string, content: string) {
  const file = new File([content], name, { type: 'application/json' })
  Object.defineProperty(file, 'text', { value: async () => content })
  fireEvent.change(input, { target: { files: [file] } })
}

describe('SplitwiseImportSheet', () => {
  it('lets the user optionally mark a person as "That\'s me", switch it, or clear it, and rejects CSV', async () => {
    render(
      <ToastProvider>
        <SplitwiseImportSheet open onClose={() => {}} detail={detail} />
      </ToastProvider>,
    )

    const input = screen.getByLabelText('Splitwise export file')
    uploadText(input, 'bad.csv', 'Date,Description,Category,Cost,Currency,Greg\n2026-05-02,Dinner,General,10,EUR,0')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/JSON/i))

    uploadText(input, 'lisbon.json', SINGLE_JSON)
    await waitFor(() => expect(screen.getByText("Who's who")).toBeTruthy())

    const gregSelect = screen.getByLabelText('Greg') as HTMLSelectElement
    const marekSelect = screen.getByLabelText('Marek') as HTMLSelectElement
    const gregMe = screen.getByRole('button', { name: "That's me: Greg" })
    const marekMe = screen.getByRole('button', { name: "That's me: Marek" })

    expect(gregSelect.value).toBe('__new__')
    expect(gregMe.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText(/New placeholders: Greg, Marek/)).toBeTruthy()

    fireEvent.click(gregMe)
    expect(gregSelect.value).toBe('m-me')
    expect(gregMe.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText(/New placeholders: Marek/)).toBeTruthy()

    fireEvent.click(marekMe)
    expect(marekSelect.value).toBe('m-me')
    expect(gregSelect.value).toBe('__new__')

    fireEvent.click(marekMe)
    expect(marekSelect.value).toBe('__new__')
    expect(screen.getByText(/New placeholders: Greg, Marek/)).toBeTruthy()
  })
})

describe('AccountImportSheet', () => {
  it('selects groups, maps current_user and known users once across groups, and imports', async () => {
    const onImported = vi.fn()
    render(
      <ToastProvider>
        <AccountImportSheet open onClose={() => {}} onImported={onImported} />
      </ToastProvider>,
    )

    uploadText(screen.getByLabelText('Splitwise export file'), 'export.json', MULTI_JSON)
    await waitFor(() => expect(screen.getByText('Groups (2 of 2)')).toBeTruthy())

    // current_user (Greg) auto-maps to __me__, Ola auto-maps to known user u2, Marek is new placeholder.
    expect((screen.getByLabelText('Greg') as HTMLSelectElement).value).toBe('__me__')
    expect((screen.getByLabelText('Ola') as HTMLSelectElement).value).toBe('user:u2')
    expect((screen.getByLabelText('Marek') as HTMLSelectElement).value).toBe('__new__')

    // Unchecking Islandia hides Marek from "Who's who" and updates count to 1 group.
    fireEvent.click(screen.getByLabelText(/Islandia/))
    expect(screen.getByText('Groups (1 of 2)')).toBeTruthy()
    expect(screen.queryByLabelText('Marek')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Import 1 group' }))
    await waitFor(() => expect(importGroupsMock).toHaveBeenCalledTimes(1))
    expect(onImported).toHaveBeenCalledWith(['g-new-1'])
  })
})
