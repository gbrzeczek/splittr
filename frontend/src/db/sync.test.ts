import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { groupLedgers, netsOf } from '../features/groups/balance'
import { inviteTokenFrom } from '../features/groups/JoinLinkSheet'
import { SplittrDB } from './database'
import { computeExpense } from '../ledger'
import { addAttachment, addGhost, createExpense, createGroup, createSettlement, leaveGroup, renameMember, setBudget, setExpenseDeleted, setGroupMuted, updateExpense, updateGroup } from './mutations'
import { SyncEngine, applyPull, purgeGroup, reconcile, type PullResult } from './sync'
import type { EntityType, Expense, ExpenseTemplate, Group, Member } from './types'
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
    expect(onConflict).toHaveBeenCalledWith({ by: 'Ola', entityType: 'group_member', entityId: owner.id, groupId: id })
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
  it('are kept per currency and follow local expenses and settlements', async () => {
    const id = await createGroup(db, me, { name: 'Flat', kind: 'household', default_currency: 'EUR', trip_start_date: null, trip_end_date: null })
    const mine = (await db.members.where('group_id').equals(id).first())!
    const ola = await addGhost(db, id, 'Ola')
    const nets = async () => netsOf((await groupLedgers(db, id))!, mine.id)
    expect(await nets()).toEqual([])
    const e1 = await createExpense(db, id, 'EUR', tmpl({ payers: [{ member_id: mine.id, input: 0 }], shares: [{ member_id: mine.id, input: 0 }, { member_id: ola, input: 0 }] }), me.id)
    expect(await nets()).toEqual([{ currency: 'EUR', net: 500 }])
    // Ola pays 20 PLN towards the EUR balance at 0.25: settles 5.00 EUR.
    await createSettlement(db, id, { from_member_id: ola, to_member_id: mine.id, original_amount_minor: 2000, original_currency: 'PLN', fx_rate_micros: 250_000, base_currency: 'EUR', note: '', settled_at: '2026-06-13' })
    expect(await nets()).toEqual([])
    // An expense in another currency opens a second balance.
    await createExpense(db, id, 'PLN', tmpl({ original_currency: 'PLN', payers: [{ member_id: ola, input: 0 }], shares: [{ member_id: mine.id, input: 0 }, { member_id: ola, input: 0 }] }), me.id)
    expect(await nets()).toEqual([{ currency: 'PLN', net: -500 }])
    // Deleted expenses don't count.
    await setExpenseDeleted(db, { id: e1, group_id: id }, true)
    expect(await nets()).toEqual([{ currency: 'EUR', net: -500 }, { currency: 'PLN', net: -500 }])
  })
})

function tmpl(over: Partial<ExpenseTemplate> = {}): ExpenseTemplate {
  return {
    title: 'Dinner', notes: '', category_id: 'food', expense_date: '2026-06-13',
    original_amount_minor: 1000, original_currency: 'EUR', fx_rate_micros: 1_000_000,
    payer_split_mode: 'even', payers: [], expense_split_mode: 'even', shares: [], items: [], ...over,
  }
}

describe('expenses', () => {
  it('compute amounts locally exactly like the ledger, in the base currency', async () => {
    const gid = await createGroup(db, me, { name: 'Lisbon', kind: 'trip', default_currency: 'EUR', trip_start_date: null, trip_end_date: null })
    const a = (await db.members.where('group_id').equals(gid).first())!.id
    const ola = await addGhost(db, gid, 'Ola')
    const id = await createExpense(db, gid, 'EUR', tmpl({
      original_amount_minor: 9601, original_currency: 'USD', fx_rate_micros: 921042,
      payer_split_mode: 'exact', payers: [{ member_id: a, input: 6001 }, { member_id: ola, input: 3600 }],
      expense_split_mode: 'shares', shares: [{ member_id: a, input: 2 }, { member_id: ola, input: 1 }],
    }), me.id)
    const x = (await db.expenses.get(id))!
    const want = computeExpense({
      id, original_amount: 9601, original_currency: 'USD', base_currency: 'EUR', fx_rate_micros: 921042,
      payer_mode: 'exact', payers: [{ member_id: a, input: 6001 }, { member_id: ola, input: 3600 }],
      share_mode: 'shares', shares: [{ member_id: a, input: 2 }, { member_id: ola, input: 1 }],
    })
    expect(x.base_amount_minor).toBe(8843)
    expect(x.payers.map((p) => p.amount_minor)).toEqual(want.payers.map((p) => p.amount))
    expect(x.shares.map((p) => p.amount_minor)).toEqual(want.shares.map((p) => p.amount))
    expect(x.created_by).toBe(me.id)
    const out = await db.outbox.orderBy('seq').last()
    expect(out?.payload).toMatchObject({ group_id: gid, base_currency: 'EUR', original_currency: 'USD', fx_rate_micros: 921042 })
    expect(out?.payload).not.toHaveProperty('base_amount_minor')

    // An edit recomputes; the queued patch only carries what changed.
    await updateExpense(db, { id, group_id: gid }, { fx_rate_micros: 1_000_000 })
    expect((await db.expenses.get(id))!.base_amount_minor).toBe(9601)
    expect((await db.outbox.orderBy('seq').last())?.payload).toEqual({ fx_rate_micros: 1_000_000 })
  })

  it('replays queued edits over a server copy and reports conflicts with their entity', async () => {
    const gid = await createGroup(db, me, { name: 'Flat', kind: 'household', default_currency: 'EUR', trip_start_date: null, trip_end_date: null })
    const a = (await db.members.where('group_id').equals(gid).first())!.id
    const id = await createExpense(db, gid, 'EUR', tmpl({ payers: [{ member_id: a, input: 0 }], shares: [{ member_id: a, input: 0 }] }), me.id)
    const local = (await db.expenses.get(id))!
    const server: Expense = { ...local, version: 2, title: 'Server title' }
    await updateExpense(db, local, { notes: 'mine' })
    await reconcile(db, 'expense', id, server)
    expect(await db.expenses.get(id)).toMatchObject({ title: 'Server title', notes: 'mine', version: 2 })

    const conflicts: unknown[] = []
    mockServer(
      (muts) => muts.map((m) => ({ mutation_id: m.mutation_id, entity_type: m.entity_type, entity_id: m.entity_id, status: 'applied', entity: m.entity_type === 'expense' ? { ...server, notes: 'mine', version: 3 } : null, ...(m.op === 'update' ? { conflict: { by: 'Bob' } } : {}) })),
      () => ({ seq: 1, has_more: false, group_ids: [gid], groups: [], members: [] }),
    )
    await new SyncEngine(db, { onConflict: (c) => conflicts.push(c) }).syncNow()
    expect(conflicts).toEqual([{ by: 'Bob', entityType: 'expense', entityId: id, groupId: gid }])
  })
})

describe('attachments', () => {
  it('stay queued offline and upload after the expense is pushed', async () => {
    const gid = await createGroup(db, me, { name: 'Trip', kind: 'trip', default_currency: 'EUR', trip_start_date: null, trip_end_date: null })
    const a = (await db.members.where('group_id').equals(gid).first())!.id
    const id = await createExpense(db, gid, 'EUR', tmpl({ payers: [{ member_id: a, input: 0 }], shares: [{ member_id: a, input: 0 }] }), me.id)
    const att = await addAttachment(db, { id, group_id: gid }, new Blob(['x'], { type: 'image/webp' }))
    expect((await db.blobs.get(att))?.pending).toBe(true)

    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
    await new SyncEngine(db).syncNow()
    expect((await db.blobs.get(att))?.pending).toBe(true)
    vi.restoreAllMocks()

    const order: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = String(input)
      order.push(`${init?.method ?? 'GET'} ${path.split('?')[0]}`)
      if (path === '/api/sync/push') {
        const muts = JSON.parse(String(init!.body)).mutations as Array<{ mutation_id: string; entity_type: EntityType; entity_id: string }>
        const results = []
        for (const m of muts) {
          const local = (await db.table_(m.entity_type).get(m.entity_id)) as { version: number } | undefined
          results.push({ ...m, status: 'applied', entity: local ? { ...local, version: 1 } : null })
        }
        return json({ results })
      }
      if (path.includes('/attachments/')) {
        expect(init?.headers).toMatchObject({ 'Content-Type': 'image/webp' })
        return json({ id: att, group_id: gid, expense_id: id, mime_type: 'image/webp', size_bytes: 1, created_at: 1, version: 1, updated_at: 1, deleted_at: null })
      }
      return json({ seq: 1, has_more: false, group_ids: [gid], groups: [], members: [] })
    })
    await new SyncEngine(db).syncNow()
    expect(order).toEqual(['POST /api/sync/push', `PUT /api/groups/${gid}/expenses/${id}/attachments/${att}`, 'GET /api/sync/pull'])
    expect((await db.blobs.get(att))?.pending).toBe(false)
    expect((await db.attachments.get(att))?.version).toBe(1)

    // Subsequent sync rounds skip scanning db.blobs when nothing is pending.
    const filterSpy = vi.spyOn(db.blobs, 'filter')
    await new SyncEngine(db).syncNow()
    expect(filterSpy).not.toHaveBeenCalled()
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

describe('private member prefs', () => {
  it('are created offline, queued for the server, and kept under a server copy until pushed', async () => {
    const gid = await createGroup(db, me, { name: 'Lisbon', kind: 'trip', default_currency: 'EUR', trip_start_date: null, trip_end_date: null })
    await setBudget(db, gid, { amount_minor: 60000, currency: 'EUR' })
    await setGroupMuted(db, gid, true)
    expect(await db.prefs.get(gid)).toMatchObject({ personal_budget_minor: 60000, personal_budget_currency: 'EUR', push_muted: true, version: 0 })
    const queued = (await db.outbox.toArray()).filter((e) => e.entity_type === 'member_prefs')
    expect(queued.map((e) => [e.entity_id, e.op, e.payload])).toEqual([
      [gid, 'update', { personal_budget: { amount_minor: 60000, currency: 'EUR' } }],
      [gid, 'update', { push_muted: true }],
    ])
    // A server copy without the mute yet: the queued edit stays on top.
    await db.transaction('rw', db.syncTables, () =>
      reconcile(db, 'member_prefs', gid, { group_id: gid, personal_budget_minor: 60000, personal_budget_currency: 'EUR', push_muted: false, version: 1, updated_at: 1 }),
    )
    expect(await db.prefs.get(gid)).toMatchObject({ push_muted: true, version: 1 })
    await db.transaction('rw', db.syncTables, () => purgeGroup(db, gid))
    expect(await db.prefs.get(gid)).toBeUndefined()
  })
})
