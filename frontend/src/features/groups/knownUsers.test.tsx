import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { applyMutation } from '../../db/mutations'
import type { Group, Member, OutboxEntry } from '../../db/types'
import { collectKnownUsers, filterKnownUsers, KnownUsersPicker, type KnownUser } from './knownUsers'

afterEach(cleanup)

const makeGroup = (id: string, name: string, deleted_at: number | null = null): Group => ({
  id,
  name,
  kind: 'trip',
  default_currency: 'EUR',
  trip_start_date: null,
  trip_end_date: null,
  default_split_member_ids: [],
  photo: null,
  guest_link_active: false,
  created_by: 'u-me',
  created_at: 0,
  version: 1,
  updated_at: 0,
  deleted_at,
})

const makeMember = (
  id: string,
  group_id: string,
  user_id: string | null,
  display_name: string,
  opts: Partial<Pick<Member, 'left_at' | 'deleted_at'>> = {},
): Member => ({
  id,
  group_id,
  user_id,
  display_name,
  role: 'member',
  joined_at: 0,
  left_at: opts.left_at ?? null,
  version: 1,
  updated_at: 0,
  deleted_at: opts.deleted_at ?? null,
})

describe('knownUsers', () => {
  it('collects active registered co-members from live shared groups only', () => {
    const groups = [
      makeGroup('01900000-0000-7000-8000-000000000001', 'Flat'),
      makeGroup('01900000-0000-7000-8000-000000000002', 'Lisbon'),
      makeGroup('01900000-0000-7000-8000-000000000003', 'Deleted trip', 123),
      makeGroup('01900000-0000-7000-8000-000000000004', 'Left trip'),
    ]
    const members = [
      // Flat (older)
      makeMember('m1', groups[0].id, 'u-me', 'Me'),
      makeMember('m2', groups[0].id, 'u-ola', 'Ola K.'),
      makeMember('m3', groups[0].id, 'u-left', 'Ex', { left_at: 100 }),
      makeMember('m4', groups[0].id, null, 'Ghost'),
      // Lisbon (newer)
      makeMember('m5', groups[1].id, 'u-me', 'Me'),
      makeMember('m6', groups[1].id, 'u-ola', 'Ola'),
      makeMember('m7', groups[1].id, 'u-marek', 'Marek'),
      // Deleted group
      makeMember('m8', groups[2].id, 'u-me', 'Me'),
      makeMember('m9', groups[2].id, 'u-del', 'OnlyDeleted'),
      // Group caller left
      makeMember('m10', groups[3].id, 'u-me', 'Me', { left_at: 200 }),
      makeMember('m11', groups[3].id, 'u-stranger', 'Stranger'),
    ]

    const list = collectKnownUsers(groups, members, 'u-me')
    expect(list).toEqual([
      { user_id: 'u-marek', display_name: 'Marek', groups: ['Lisbon'], aliases: ['Marek'] },
      { user_id: 'u-ola', display_name: 'Ola', groups: ['Lisbon', 'Flat'], aliases: ['Ola', 'Ola K.'] },
    ])

    // Excluding a user already in the target group filters them out.
    expect(collectKnownUsers(groups, members, 'u-me', ['u-ola']).map((u) => u.user_id)).toEqual(['u-marek'])
  })

  it('filters by name, alias, and shared group (accent-insensitive) and floats preferred matches', () => {
    const users: KnownUser[] = [
      { user_id: 'u-1', display_name: 'Ana', groups: ['Flat'], aliases: ['Ana'] },
      { user_id: 'u-2', display_name: 'Marek', groups: ['Lisbon'], aliases: ['Marek', 'Marek N.'] },
      { user_id: 'u-3', display_name: 'Zoë', groups: ['Ski'], aliases: ['Zoë'] },
    ]
    expect(filterKnownUsers(users, 'zoe').map((u) => u.user_id)).toEqual(['u-3'])
    expect(filterKnownUsers(users, 'lisbon').map((u) => u.user_id)).toEqual(['u-2'])
    expect(filterKnownUsers(users, 'marek n').map((u) => u.user_id)).toEqual(['u-2'])
    expect(filterKnownUsers(users, '', 'Marek Nowak').map((u) => u.user_id)).toEqual(['u-2', 'u-1', 'u-3'])
  })

  it('supports searching and multi-selecting known users', () => {
    const users: KnownUser[] = [
      { user_id: 'u-ola', display_name: 'Ola', groups: ['Lisbon'], aliases: ['Ola'] },
      { user_id: 'u-marek', display_name: 'Marek', groups: ['Flat'], aliases: ['Marek'] },
    ]
    function Harness() {
      const [selected, setSelected] = useState<string[]>([])
      return (
        <KnownUsersPicker
          mode="multi"
          title="Add people"
          users={users}
          selected={selected}
          onToggle={(u) => setSelected((cur) => (cur.includes(u.user_id) ? cur.filter((id) => id !== u.user_id) : [...cur, u.user_id]))}
        />
      )
    }
    render(<Harness />)

    const search = screen.getByLabelText('Add people')
    fireEvent.change(search, { target: { value: 'flat' } })
    expect(screen.queryByRole('button', { name: /Ola/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Marek/ }))

    // Selected chip stays visible even when searching for someone else.
    fireEvent.change(search, { target: { value: 'ola' } })
    expect(screen.getByRole('button', { name: 'Remove Marek' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Ola/ }))
    expect(screen.getByRole('button', { name: 'Remove Ola' })).toBeTruthy()

    // Removing via chip deselects the user.
    fireEvent.click(screen.getByRole('button', { name: 'Remove Marek' }))
    expect(screen.queryByRole('button', { name: 'Remove Marek' })).toBeNull()
  })

  it('applies offline create and link member mutations with user_id', () => {
    const createEntry: OutboxEntry = {
      mutation_id: 'mut-1',
      entity_type: 'group_member',
      entity_id: 'mem-1',
      group_id: 'g-1',
      op: 'create',
      base_version: 0,
      created_at: 1000,
      payload: { group_id: 'g-1', user_id: 'u-bob', display_name: 'Bob' },
    }
    const created = applyMutation(undefined, createEntry) as Member
    expect(created.user_id).toBe('u-bob')
    expect(created.display_name).toBe('Bob')

    const ghost = makeMember('mem-2', 'g-1', null, 'Bobby')
    const linkEntry: OutboxEntry = {
      mutation_id: 'mut-2',
      entity_type: 'group_member',
      entity_id: 'mem-2',
      group_id: 'g-1',
      op: 'update',
      base_version: 1,
      created_at: 2000,
      payload: { user_id: 'u-bob', display_name: 'Bob' },
    }
    const linked = applyMutation(ghost, linkEntry) as Member
    expect(linked.user_id).toBe('u-bob')
    expect(linked.display_name).toBe('Bob')
  })
})
