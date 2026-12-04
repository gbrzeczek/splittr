import type { SplittrDB } from './database'
import type { EntityType, Group, GroupKind, Member, Op, OutboxEntry } from './types'
import { uuidv7 } from './uuid'

// Local-first writes (SPEC §5.1): every change is applied to Dexie at once
// and queued in the outbox in the same transaction. The sync engine pushes
// the outbox when online; nothing here waits for the network.

/** Fired after a write is queued, so the sync engine can push soon. */
export const outboxEvents = new EventTarget()

type Entity = Group | Member

/** Applies one queued mutation to the local copy of its entity. */
export function applyMutation(current: Entity | undefined, e: OutboxEntry): Entity | undefined {
  const p = e.payload
  if (e.op === 'create') {
    if (current) return current
    if (e.entity_type === 'group') {
      return {
        id: e.entity_id,
        name: p.name as string,
        kind: p.kind as GroupKind,
        default_currency: p.default_currency as string,
        trip_start_date: (p.trip_start_date as string | null) ?? null,
        trip_end_date: (p.trip_end_date as string | null) ?? null,
        default_split_member_ids: (p.default_split_member_ids as string[]) ?? [],
        photo: null,
        guest_link_active: false,
        created_by: '',
        created_at: e.created_at,
        version: 0,
        updated_at: e.created_at,
        deleted_at: null,
      } satisfies Group
    }
    return {
      id: e.entity_id,
      group_id: p.group_id as string,
      user_id: null,
      display_name: p.display_name as string,
      role: 'member',
      personal_budget_minor: null,
      joined_at: e.created_at,
      left_at: null,
      version: 0,
      updated_at: e.created_at,
      deleted_at: null,
    } satisfies Member
  }
  if (!current) return current
  if (e.op === 'delete') return { ...current, deleted_at: e.created_at }
  if (e.op === 'restore') return { ...current, deleted_at: null }
  if (e.entity_type === 'group') {
    const g = { ...(current as Group) }
    for (const k of ['name', 'kind', 'default_currency', 'trip_start_date', 'trip_end_date', 'default_split_member_ids'] as const) {
      if (k in p) (g as Record<string, unknown>)[k] = p[k]
    }
    if (g.kind !== 'trip') {
      g.trip_start_date = null
      g.trip_end_date = null
    }
    return g
  }
  const m = { ...(current as Member) }
  if ('display_name' in p) m.display_name = p.display_name as string
  if (p.left === true && m.left_at === null) m.left_at = e.created_at
  return m
}

function table(db: SplittrDB, t: EntityType) {
  return t === 'group' ? db.groups : db.members
}

async function queue(db: SplittrDB, entry: Omit<OutboxEntry, 'mutation_id' | 'created_at' | 'base_version'>) {
  const tbl = table(db, entry.entity_type)
  const current = await tbl.get(entry.entity_id)
  const full: OutboxEntry = {
    ...entry,
    mutation_id: uuidv7(),
    created_at: Date.now(),
    base_version: current?.version ?? 0,
  }
  const next = applyMutation(current, full)
  if (next) await (tbl as typeof db.groups | typeof db.members).put(next as never)
  await db.outbox.add(full)
}

function write<T>(db: SplittrDB, fn: () => Promise<T>): Promise<T> {
  return db.transaction('rw', [db.groups, db.members, db.outbox], fn).then((v) => {
    outboxEvents.dispatchEvent(new Event('queued'))
    return v
  })
}

export interface NewGroup {
  name: string
  kind: GroupKind
  default_currency: string
  trip_start_date: string | null
  trip_end_date: string | null
}

/** Creates a group with the creator as its owner member. Returns its id. */
export function createGroup(db: SplittrDB, me: { id: string; name: string }, input: NewGroup): Promise<string> {
  const id = uuidv7()
  const ownerMemberId = uuidv7()
  return write(db, async () => {
    const now = Date.now()
    await db.members.put({
      id: ownerMemberId,
      group_id: id,
      user_id: me.id,
      display_name: me.name,
      role: 'owner',
      personal_budget_minor: null,
      joined_at: now,
      left_at: null,
      version: 0,
      updated_at: now,
      deleted_at: null,
    })
    await queue(db, {
      entity_type: 'group',
      entity_id: id,
      group_id: id,
      op: 'create',
      payload: { ...input, owner_member_id: ownerMemberId, default_split_member_ids: [] },
    })
    // Remember the creator locally until the server copy arrives.
    await db.groups.update(id, { created_by: me.id })
    return id
  })
}

export type GroupPatch = Partial<Pick<Group, 'name' | 'kind' | 'default_currency' | 'trip_start_date' | 'trip_end_date' | 'default_split_member_ids'>>

export function updateGroup(db: SplittrDB, groupId: string, patch: GroupPatch): Promise<void> {
  return write(db, () => queue(db, { entity_type: 'group', entity_id: groupId, group_id: groupId, op: 'update', payload: patch }))
}

export function setGroupDeleted(db: SplittrDB, groupId: string, deleted: boolean): Promise<void> {
  const op: Op = deleted ? 'delete' : 'restore'
  return write(db, () => queue(db, { entity_type: 'group', entity_id: groupId, group_id: groupId, op, payload: {} }))
}

/** Adds a placeholder member. Returns its id. */
export function addGhost(db: SplittrDB, groupId: string, name: string): Promise<string> {
  const id = uuidv7()
  return write(db, async () => {
    await queue(db, { entity_type: 'group_member', entity_id: id, group_id: groupId, op: 'create', payload: { group_id: groupId, display_name: name } })
    return id
  })
}

export function renameMember(db: SplittrDB, member: Member, name: string): Promise<void> {
  return write(db, () =>
    queue(db, { entity_type: 'group_member', entity_id: member.id, group_id: member.group_id, op: 'update', payload: { display_name: name } }),
  )
}

export function removeGhost(db: SplittrDB, member: Member): Promise<void> {
  return write(db, () => queue(db, { entity_type: 'group_member', entity_id: member.id, group_id: member.group_id, op: 'delete', payload: {} }))
}

/** Soft-leave (SPEC §1.1): the member row stays for history. */
export function leaveGroup(db: SplittrDB, member: Member): Promise<void> {
  return write(db, () =>
    queue(db, { entity_type: 'group_member', entity_id: member.id, group_id: member.group_id, op: 'update', payload: { left: true } }),
  )
}
