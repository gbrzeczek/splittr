import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { groupBalances } from '../features/groups/balance'
import { inviteTokenFrom } from '../features/groups/JoinLinkSheet'
import { SplittrDB } from './database'
import { addGhost, createGroup, leaveGroup, renameMember, updateGroup } from './mutations'
import { SyncEngine, applyPull, type PullResult } from './sync'
import type { Group, Member } from './types'
import { uuidv7 } from './uuid'

const me = { id: 'u-me', name: 'Ana' }
let db: SplittrDB

beforeEach(async () => {
  db = new SplittrDB(`test-${uuidv7()}`)
  await db.open()
})
afterEach(async () => {
  vi.restoreAllMocks()
  await db.delete()
})

function serverGroup(local: Group, over: Partial<Group> = {}): Group {
  return { ...local, created_by: me.id, version: 1, ...over }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

/** Fake server: answers push with `onPush`, pull with `onPull`. */
function mockServer(onPush: (muts: Array<Record<string, unknown>>) => unknown[], onPull: () => PullResult) {
  const calls: Array<{ path: string; body?: unknown }> = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = String(input)
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ path, body })
    if (path === '/api/sync/push') return json({ results: onPush(body.mutations) })
    if (path.startsWith('/api/sync/pull')) return json(onPull())
    return json({}, 404)
  })
  return calls
}

describe('uuidv7', () => {
  it('is a sortable version-7 UUID', () => {
    const a = uuidv7(1_700_000_000_000)
    const b = uuidv7(1_700_000_000_001)
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(a < b).toBe(true)
  })
})

describe('local writes', () => {
  it('apply at once and queue one mutation each', async () => {
    const id = await createGroup(db, me, { name: 'Lisbon', kind: 'trip', default_currency: 'EUR', trip_start_date: '2026-06-12', trip_end_date: null })
    const g = await db.groups.get(id)
    expect(g).toMatchObject({ name: 'Lisbon', version: 0, created_by: me.id })
    const members = await db.members.where('group_id').equals(id).toArray()
    expect(members).toHaveLength(1)
    expect(members[0]).toMatchObject({ user_id: me.id, role: 'owner', display_name: 'Ana' })

    const ghost = await addGhost(db, id, 'Ola')
    await updateGroup(db, id, { kind: 'household' })
    const out = await db.outbox.orderBy('seq').toArray()
    expect(out.map((e) => `${e.entity_type}/${e.op}`)).toEqual(['group/create', 'group_member/create', 'group/update'])
    expect(out[0].payload).toMatchObject({ owner_member_id: members[0].id, name: 'Lisbon' })
    expect(new Set(out.map((e) => e.mutation_id)).size).toBe(3)
    // Non-trips drop trip dates locally, like the server does.
    expect((await db.groups.get(id))?.trip_start_date).toBeNull()
    expect((await db.members.get(ghost))?.display_name).toBe('Ola')
  })
})

describe('sync engine', () => {
  it('keeps the outbox when offline and pushes the same mutation ids later', async () => {
    const id = await createGroup(db, me, { name: 'Flat', kind: 'household', default_currency: 'PLN', trip_start_date: null, trip_end_date: null })
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
    const engine = new SyncEngine(db)
    await engine.syncNow()
    expect(engine.getStatus().online).toBe(false)
    const queued = await db.outbox.toArray()
    expect(queued).toHaveLength(1)
    vi.restoreAllMocks()

    const local = (await db.groups.get(id))!
    const owner = (await db.members.where('group_id').equals(id).first())!
    const calls = mockServer(
      (muts) => muts.map((m) => ({ ...m, status: 'applied', seq: 2, entity: serverGroup(local) })),
      () => ({ seq: 2, has_more: false, group_ids: [id], groups: [serverGroup(local)], members: [{ ...owner, version: 1 }] }),
    )
    await engine.syncNow()
    const pushed = calls.find((c) => c.path === '/api/sync/push')!.body as { mutations: Array<{ mutation_id: string }> }
    expect(pushed.mutations[0].mutation_id).toBe(queued[0].mutation_id)
    expect(await db.outbox.count()).toBe(0)
    expect((await db.groups.get(id))?.version).toBe(1)
    expect((await db.meta.get('seq'))?.value).toBe(2)
    engine.stop()
  })

  it('rebases server copies under still-queued edits', async () => {
    const id = await createGroup(db, me, { name: 'Old', kind: 'other', default_currency: 'EUR', trip_start_date: null, trip_end_date: null })
    await db.outbox.clear()
    const g = (await db.groups.get(id))!
    await db.groups.put(serverGroup(g, { name: 'Old' }))
    await updateGroup(db, id, { name: 'Mine (queued)' })
    // A pull brings someone else's change to another field.
    await applyPull(db, { seq: 5, has_more: false, group_ids: [id], groups: [serverGroup(g, { name: 'Theirs', default_currency: 'PLN', version: 2 })], members: [] })
    const after = (await db.groups.get(id))!
    expect(after.name).toBe('Mine (queued)')
    expect(after.default_currency).toBe('PLN')
    expect(after.version).toBe(2)
  })

  it('resets local state to the server copy when a write is rejected, and reports conflicts', async () => {
    const id = await createGroup(db, me, { name: 'Trip', kind: 'trip', default_currency: 'EUR', trip_start_date: null, trip_end_date: null })
    await db.outbox.clear()
    const g = serverGroup((await db.groups.get(id))!)
    await db.groups.put(g)
    const owner = (await db.members.where('group_id').equals(id).first())!
    await db.members.put({ ...owner, version: 1 })
    await updateGroup(db, id, { name: 'Bad' })
    await renameMember(db, owner, 'Ana B')

    mockServer(
      (muts) =>
        muts.map((m) =>
          m.entity_type === 'group'
            ? { ...m, status: 'rejected', error: { code: 'invalid', message: 'Nope.' }, entity: g }
            : { ...m, status: 'applied', conflict: { by: 'Ola' }, entity: { ...owner, display_name: 'Ana B', version: 3 } },
        ),
      () => ({ seq: 9, has_more: false, group_ids: [id], groups: [], members: [] }),
    )
    const onConflict = vi.fn()
    const onRejected = vi.fn()
    const engine = new SyncEngine(db, { onConflict, onRejected })
    await engine.syncNow()
    expect((await db.groups.get(id))?.name).toBe('Trip')
    expect(onRejected).toHaveBeenCalledWith('Nope.')
    expect(onConflict).toHaveBeenCalledWith('Ola', 'group_member')
    expect((await db.members.get(owner.id))?.display_name).toBe('Ana B')
    expect(await db.outbox.count()).toBe(0)
    engine.stop()
  })

  it('drops groups the account no longer belongs to, but not unsynced new ones', async () => {
    const left = await createGroup(db, me, { name: 'Left', kind: 'other', default_currency: 'EUR', trip_start_date: null, trip_end_date: null })
    await db.outbox.clear()
    const fresh = await createGroup(db, me, { name: 'Fresh', kind: 'other', default_currency: 'EUR', trip_start_date: null, trip_end_date: null })
    await applyPull(db, { seq: 3, has_more: false, group_ids: [], groups: [], members: [] })
    expect(await db.groups.get(left)).toBeUndefined()
    expect(await db.members.where('group_id').equals(left).count()).toBe(0)
    expect(await db.groups.get(fresh)).toBeDefined()
  })

  it('a rejected create removes the local group', async () => {
    const id = await createGroup(db, me, { name: 'X', kind: 'other', default_currency: 'EUR', trip_start_date: null, trip_end_date: null })
    mockServer(
      (muts) => muts.map((m) => ({ ...m, status: 'rejected', error: { code: 'invalid', message: 'Bad' }, entity: null })),
      () => ({ seq: 1, has_more: false, group_ids: [], groups: [], members: [] }),
    )
    const engine = new SyncEngine(db, { onRejected: () => {} })
    await engine.syncNow()
    expect(await db.groups.get(id)).toBeUndefined()
    expect(await db.members.where('group_id').equals(id).count()).toBe(0)
    engine.stop()
  })

  it('leaving hides the group locally right away', async () => {
    const id = await createGroup(db, me, { name: 'Flat', kind: 'household', default_currency: 'EUR', trip_start_date: null, trip_end_date: null })
    const mine = (await db.members.where('group_id').equals(id).first()) as Member
    await leaveGroup(db, mine)
    expect((await db.members.get(mine.id))?.left_at).not.toBeNull()
    const last = await db.outbox.orderBy('seq').last()
    expect(last).toMatchObject({ entity_type: 'group_member', op: 'update', payload: { left: true } })
  })
})

describe('balances for the leave warning', () => {
  it('are zero without expenses and follow local expenses and settlements', async () => {
    const id = await createGroup(db, me, { name: 'Flat', kind: 'household', default_currency: 'EUR', trip_start_date: null, trip_end_date: null })
    const mine = (await db.members.where('group_id').equals(id).first())!
    const ola = await addGhost(db, id, 'Ola')
    expect((await groupBalances(db, id))?.get(mine.id)).toBe(0)
    await db.expenses.put({
      id: 'e1', group_id: id, deleted_at: null,
      payers: [{ member_id: mine.id, amount: 1000 }],
      shares: [{ member_id: mine.id, amount: 500 }, { member_id: ola, amount: 500 }],
    })
    let b = await groupBalances(db, id)
    expect(b?.get(mine.id)).toBe(500)
    expect(b?.get(ola)).toBe(-500)
    await db.settlements.put({ id: 's1', group_id: id, deleted_at: null, from_member_id: ola, to_member_id: mine.id, amount_minor: 500 })
    b = await groupBalances(db, id)
    expect(b?.get(mine.id)).toBe(0)
    // Deleted expenses don't count.
    await db.expenses.update('e1', { deleted_at: 1 })
    expect((await groupBalances(db, id))?.get(mine.id)).toBe(-500)
  })
})

describe('invite links', () => {
  it('extracts the token from a pasted link', () => {
    const t = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde'
    expect(inviteTokenFrom(`https://splittr.example.com/invite/${t}`)).toBe(t)
    expect(inviteTokenFrom(`  ${t} `)).toBe(t)
    expect(inviteTokenFrom('https://example.com/g/whatever')).toBeNull()
    expect(inviteTokenFrom('hello')).toBeNull()
  })
})
