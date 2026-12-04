import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../components/ui'
import type { GroupDetail } from '../groups/queries'
import { SplitwiseImportSheet } from './ImportSheet'

const mockDb = {
  expenses: { where: () => ({ equals: () => ({ toArray: async () => [] }) }) },
  settlements: { where: () => ({ equals: () => ({ toArray: async () => [] }) }) },
}

vi.mock('../../db/DataProvider', () => ({
  useData: () => ({ db: mockDb }),
}))

afterEach(cleanup)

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

const CSV = [
  'Date,Description,Category,Cost,Currency,Greg,Ola,Marek',
  '2026-05-02,Dinner,Dining out,90.00,EUR,60.00,-30.00,-30.00',
].join('\n')

describe('SplitwiseImportSheet', () => {
  it('lets the user optionally mark a CSV person as "That\'s me", switch it, or clear it', async () => {
    render(
      <ToastProvider>
        <SplitwiseImportSheet open onClose={() => {}} detail={detail} />
      </ToastProvider>,
    )

    const input = screen.getByLabelText('Splitwise export file')
    const file = new File([CSV], 'lisbon.csv', { type: 'text/csv' })
    Object.defineProperty(file, 'text', { value: async () => CSV })
    fireEvent.change(input, { target: { files: [file] } })

    await waitFor(() => expect(screen.getByText("Who's who")).toBeTruthy())

    const gregSelect = screen.getByLabelText('Greg') as HTMLSelectElement
    const marekSelect = screen.getByLabelText('Marek') as HTMLSelectElement
    const gregMe = screen.getByRole('button', { name: "That's me: Greg" })
    const marekMe = screen.getByRole('button', { name: "That's me: Marek" })

    // Initially Greg didn't auto-match Grzegorz, so neither is marked as me.
    expect(gregSelect.value).toBe('__new__')
    expect(gregMe.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText(/New placeholders: Greg, Marek/)).toBeTruthy()

    // Tap "That's me" on Greg → Greg maps to m-me.
    fireEvent.click(gregMe)
    expect(gregSelect.value).toBe('m-me')
    expect(gregMe.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText(/New placeholders: Marek/)).toBeTruthy()

    // Tap "That's me" on Marek → moves m-me to Marek and returns Greg to placeholder.
    fireEvent.click(marekMe)
    expect(marekSelect.value).toBe('m-me')
    expect(marekMe.getAttribute('aria-pressed')).toBe('true')
    expect(gregSelect.value).toBe('__new__')
    expect(gregMe.getAttribute('aria-pressed')).toBe('false')

    // Tap "That's me" again on Marek → clears it (optional).
    fireEvent.click(marekMe)
    expect(marekSelect.value).toBe('__new__')
    expect(marekMe.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText(/New placeholders: Greg, Marek/)).toBeTruthy()
  })
})
