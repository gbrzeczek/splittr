import { dbCache } from './cache'
import type { SplittrDB } from './database'
import { recomputeExpense, recomputeSettlement } from './expense'
import type {
  Attachment,
  Cadence,
  Category,
  Expense,
  ExpenseTemplate,
  Group,
  GroupKind,
  Member,
  MemberPrefs,
  Op,
  OutboxEntry,
  RecurringRule,
  Settlement,
} from './types'
import { uuidv7 } from './uuid'

// Local-first writes (SPEC §5.1): every change is applied to Dexie at once
// and queued in the outbox in the same transaction. The sync engine pushes
// the outbox when online; nothing here waits for the network.

/** Fired after a write is queued, so the sync engine can push soon. */
export const outboxEvents = new EventTarget()

export type Entity = Group | Member | Expense | Settlement | Category | RecurringRule | Attachment | MemberPrefs

const splitEntries = (v: unknown) =>
  ((v as Array<{ member_id: string; input: number }>) ?? []).map((x) => ({ member_id: x.member_id, input: x.input, amount_minor: 0 }))

/** Builds the local copy of a newly created entity from its create payload. */
function created(e: OutboxEntry): Entity | undefined {
  const p = e.payload
  const meta = { version: 0, updated_at: e.created_at, deleted_at: null }
  switch (e.entity_type) {
    case 'expense':
      return recomputeExpense({
        id: e.entity_id,
        group_id: p.group_id as string,
        title: p.title as string,
        notes: (p.notes as string) ?? '',
        category_id: (p.category_id as string | null) ?? null,
        expense_date: p.expense_date as string,
        original_amount_minor: p.original_amount_minor as number,
        original_currency: p.original_currency as string,
        fx_rate_micros: p.fx_rate_micros as number,
        base_currency: p.base_currency as string,
        base_amount_minor: 0,
        payer_split_mode: p.payer_split_mode as Expense['payer_split_mode'],
        expense_split_mode: p.expense_split_mode as Expense['expense_split_mode'],
        payers: splitEntries(p.payers),
        shares: splitEntries(p.shares),
        items: (p.items as Expense['items']) ?? [],
        recurring_rule_id: null,
        created_by: (p.created_by as string | undefined) ?? null,
        created_at: e.created_at,
        ...meta,
      })
    case 'settlement':
      return recomputeSettlement({
        id: e.entity_id,
        group_id: p.group_id as string,
        from_member_id: p.from_member_id as string,
        to_member_id: p.to_member_id as string,
        original_amount_minor: p.original_amount_minor as number,
        original_currency: p.original_currency as string,
        fx_rate_micros: p.fx_rate_micros as number,
        base_currency: p.base_currency as string,
        base_amount_minor: 0,
        note: (p.note as string) ?? '',
        settled_at: p.settled_at as string,
        created_at: e.created_at,
        ...meta,
      } satisfies Settlement)
    case 'category':
      return {
        id: e.entity_id,
        group_id: p.group_id as string,
        parent_id: (p.parent_id as string | null | undefined) ?? null,
        name: p.name as string,
        icon: p.icon as string,
        color: p.color as string,
        ...meta,
      } satisfies Category
    case 'recurring_rule':
      return {
        id: e.entity_id,
        group_id: p.group_id as string,
        template: p.template as ExpenseTemplate,
        cadence: p.cadence as Cadence,
        start_date: p.start_date as string,
        occurrences: 0,
        next_run_date: p.start_date as string,
        active: true,
        created_at: e.created_at,
        ...meta,
      } satisfies RecurringRule
  }
  return undefined
}

/** Applies one queued mutation to the local copy of its entity. */
export function applyMutation(current: Entity | undefined, e: OutboxEntry): Entity | undefined {
  const p = e.payload
  if (e.op === 'create') {
    if (current) return current
    const made = created(e)
    if (made) return made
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
      user_id: (p.user_id as string | undefined) ?? null,
      display_name: p.display_name as string,
      role: 'member',
      joined_at: e.created_at,
      left_at: null,
      version: 0,
      updated_at: e.created_at,
      deleted_at: null,
    } satisfies Member
  }
  if (e.entity_type === 'member_prefs') {
    // Settings exist implicitly (defaults) until first changed.
    const prefs: MemberPrefs = { ...((current as MemberPrefs | undefined) ?? defaultPrefs(e.entity_id)) }
    if ('personal_budget' in p) {
      const bud = p.personal_budget as { amount_minor: number; currency: string } | null
      prefs.personal_budget_minor = bud ? bud.amount_minor : null
      prefs.personal_budget_currency = bud ? bud.currency : null
    }
    if ('push_muted' in p) prefs.push_muted = p.push_muted as boolean
    return prefs
  }
  if (!current) return current
  if (e.op === 'delete') return { ...current, deleted_at: e.created_at }
  if (e.op === 'restore') return { ...current, deleted_at: null }
  switch (e.entity_type) {
    case 'expense': {
      const x = { ...(current as Expense) } as Record<string, unknown>
      for (const [k, v] of Object.entries(p)) x[k] = k === 'payers' || k === 'shares' ? splitEntries(v) : v
      return recomputeExpense(x as unknown as Expense)
    }
    case 'settlement':
      return recomputeSettlement({ ...(current as Settlement), ...p } as Settlement)
    case 'category':
    case 'recurring_rule':
      return { ...current, ...p } as Entity
  }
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
  if ('user_id' in p && typeof p.user_id === 'string' && p.user_id) m.user_id = p.user_id
  if (p.left === true && m.left_at === null) m.left_at = e.created_at
  return m
}

async function queue(db: SplittrDB, entry: Omit<OutboxEntry, 'mutation_id' | 'created_at' | 'base_version'>) {
  const tbl = db.table_(entry.entity_type) as unknown as typeof db.groups
  const current = (await tbl.get(entry.entity_id)) as Entity | undefined
  const full: OutboxEntry = {
    ...entry,
    mutation_id: uuidv7(),
    created_at: Date.now(),
    base_version: current?.version ?? 0,
  }
  const next = applyMutation(current, full)
  if (next) await tbl.put(next as never)
  await db.outbox.add(full)
}

function write<T>(db: SplittrDB, fn: () => Promise<T>): Promise<T> {
  return db.transaction('rw', db.syncTables, fn).then((v) => {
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

export interface KnownMemberInput {
  user_id: string
  display_name: string
}

/**
 * Creates a group with the creator as its owner member, optionally adding
 * known co-members from other shared groups in the same local transaction.
 */
export function createGroup(
  db: SplittrDB,
  me: { id: string; name: string },
  input: NewGroup,
  initialMembers: KnownMemberInput[] = [],
): Promise<string> {
  const id = uuidv7()
  const ownerMemberId = uuidv7()
  return write(db, async () => {
    const now = Date.now()
    const ownerMember: Member = {
      id: ownerMemberId,
      group_id: id,
      user_id: me.id,
      display_name: me.name,
      role: 'owner',
      joined_at: now,
      left_at: null,
      version: 0,
      updated_at: now,
      deleted_at: null,
    }
    await db.members.put(ownerMember)
    await queue(db, {
      entity_type: 'group',
      entity_id: id,
      group_id: id,
      op: 'create',
      payload: { ...input, owner_member_id: ownerMemberId, default_split_member_ids: [] },
    })
    // Remember the creator locally until the server copy arrives.
    await db.groups.update(id, { created_by: me.id })
    const seen = new Set<string>([me.id])
    const pending = new Set<string>([id])
    for (const u of initialMembers) {
      if (!u.user_id || seen.has(u.user_id)) continue
      seen.add(u.user_id)
      const memberId = uuidv7()
      pending.add(memberId)
      await queue(db, {
        entity_type: 'group_member',
        entity_id: memberId,
        group_id: id,
        op: 'create',
        payload: { group_id: id, user_id: u.user_id, display_name: u.display_name },
      })
    }
    const createdGroup = await db.groups.get(id)
    const createdMembers = (await db.members.where('group_id').equals(id).toArray()).sort(
      (a, b) => a.joined_at - b.joined_at || (a.id < b.id ? -1 : 1),
    )
    if (createdGroup) {
      const cache = dbCache(db)
      cache.groupDetail.set(`${me.id}:${id}`, {
        group: createdGroup,
        members: createdMembers,
        me: ownerMember,
        active: createdMembers,
        pending,
        prefs: defaultPrefs(id),
      })
      cache.groupLedger.set(id, { expenses: [], settlements: [], attachments: [], recurring: [] })
      cache.categories.set(id, [])
    }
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

/** Links a placeholder member to a known user from another shared group. */
export function linkPlaceholder(db: SplittrDB, member: Member, target: KnownMemberInput): Promise<void> {
  return write(db, () =>
    queue(db, {
      entity_type: 'group_member',
      entity_id: member.id,
      group_id: member.group_id,
      op: 'update',
      payload: { user_id: target.user_id, display_name: target.display_name },
    }),
  )
}

export function removeGhost(db: SplittrDB, member: Member): Promise<void> {
  return write(db, () => queue(db, { entity_type: 'group_member', entity_id: member.id, group_id: member.group_id, op: 'delete', payload: {} }))
}

/** My settings for a group before I change any. */
export function defaultPrefs(groupId: string): MemberPrefs {
  return { group_id: groupId, personal_budget_minor: null, personal_budget_currency: null, push_muted: false, version: 0, updated_at: 0 }
}

/**
 * Sets (or clears, with null) my private budget for a group (SPEC §1.4).
 * Only my own devices ever see it.
 */
export function setBudget(db: SplittrDB, groupId: string, budget: { amount_minor: number; currency: string } | null): Promise<void> {
  return write(db, () => queue(db, { entity_type: 'member_prefs', entity_id: groupId, group_id: groupId, op: 'update', payload: { personal_budget: budget } }))
}

/** Mutes or unmutes a group's notifications for my account (SPEC §1.5). */
export function setGroupMuted(db: SplittrDB, groupId: string, muted: boolean): Promise<void> {
  return write(db, () => queue(db, { entity_type: 'member_prefs', entity_id: groupId, group_id: groupId, op: 'update', payload: { push_muted: muted } }))
}

/** Soft-leave (SPEC §1.1): the member row stays for history. */
export function leaveGroup(db: SplittrDB, member: Member): Promise<void> {
  return write(db, () =>
    queue(db, { entity_type: 'group_member', entity_id: member.id, group_id: member.group_id, op: 'update', payload: { left: true } }),
  )
}

// --- Expenses -----------------------------------------------------------------

/** Adds an expense. `template` holds inputs; amounts are computed locally. */
export function createExpense(db: SplittrDB, groupId: string, baseCurrency: string, template: ExpenseTemplate, createdBy: string, id = uuidv7()): Promise<string> {
  return write(db, async () => {
    await queue(db, {
      entity_type: 'expense',
      entity_id: id,
      group_id: groupId,
      op: 'create',
      payload: { ...template, group_id: groupId, base_currency: baseCurrency },
    })
    await db.expenses.update(id, { created_by: createdBy })
    return id
  })
}

/** Partial update: send only the fields that changed. */
export function updateExpense(db: SplittrDB, x: Pick<Expense, 'id' | 'group_id'>, patch: Partial<ExpenseTemplate>): Promise<void> {
  return write(db, () => queue(db, { entity_type: 'expense', entity_id: x.id, group_id: x.group_id, op: 'update', payload: patch as Record<string, unknown> }))
}

/** Soft-deletes (or restores) an expense; deletions are undone with a restore. */
export function setExpenseDeleted(db: SplittrDB, x: Pick<Expense, 'id' | 'group_id'>, deleted: boolean): Promise<void> {
  return write(db, () => queue(db, { entity_type: 'expense', entity_id: x.id, group_id: x.group_id, op: deleted ? 'delete' : 'restore', payload: {} }))
}

// --- Settlements --------------------------------------------------------------

export interface SettlementInput {
  from_member_id: string
  to_member_id: string
  original_amount_minor: number
  original_currency: string
  fx_rate_micros: number
  base_currency: string
  note: string
  settled_at: string
}

export function createSettlement(db: SplittrDB, groupId: string, input: SettlementInput): Promise<string> {
  const id = uuidv7()
  return write(db, async () => {
    await queue(db, { entity_type: 'settlement', entity_id: id, group_id: groupId, op: 'create', payload: { ...input, group_id: groupId } })
    return id
  })
}

export function updateSettlement(db: SplittrDB, s: Pick<Settlement, 'id' | 'group_id'>, patch: Partial<SettlementInput>): Promise<void> {
  return write(db, () => queue(db, { entity_type: 'settlement', entity_id: s.id, group_id: s.group_id, op: 'update', payload: patch }))
}

export function setSettlementDeleted(db: SplittrDB, s: Pick<Settlement, 'id' | 'group_id'>, deleted: boolean): Promise<void> {
  return write(db, () => queue(db, { entity_type: 'settlement', entity_id: s.id, group_id: s.group_id, op: deleted ? 'delete' : 'restore', payload: {} }))
}

// --- Categories ---------------------------------------------------------------

export function createCategory(db: SplittrDB, groupId: string, input: { name: string; icon: string; color: string; parent_id?: string | null }): Promise<string> {
  const id = uuidv7()
  const payload: Record<string, unknown> = { name: input.name, icon: input.icon, color: input.color, group_id: groupId }
  if (input.parent_id) payload.parent_id = input.parent_id
  return write(db, async () => {
    await queue(db, { entity_type: 'category', entity_id: id, group_id: groupId, op: 'create', payload })
    return id
  })
}

export function updateCategory(db: SplittrDB, c: Category, patch: Partial<Pick<Category, 'name' | 'icon' | 'color' | 'parent_id'>>): Promise<void> {
  return write(db, () => queue(db, { entity_type: 'category', entity_id: c.id, group_id: c.group_id, op: 'update', payload: patch }))
}

export function setCategoryDeleted(db: SplittrDB, c: Category, deleted: boolean): Promise<void> {
  return write(db, () => queue(db, { entity_type: 'category', entity_id: c.id, group_id: c.group_id, op: deleted ? 'delete' : 'restore', payload: {} }))
}

// --- Recurring rules ----------------------------------------------------------

export function createRecurring(db: SplittrDB, groupId: string, baseCurrency: string, input: { cadence: Cadence; start_date: string; template: ExpenseTemplate }): Promise<string> {
  const id = uuidv7()
  const { expense_date: _date, ...template } = input.template
  return write(db, async () => {
    await queue(db, { entity_type: 'recurring_rule', entity_id: id, group_id: groupId, op: 'create', payload: { ...input, template, group_id: groupId, base_currency: baseCurrency } })
    return id
  })
}

export function updateRecurring(db: SplittrDB, r: RecurringRule, patch: Partial<Pick<RecurringRule, 'cadence' | 'start_date' | 'template' | 'active'>>): Promise<void> {
  return write(db, () => queue(db, { entity_type: 'recurring_rule', entity_id: r.id, group_id: r.group_id, op: 'update', payload: patch }))
}

export function setRecurringDeleted(db: SplittrDB, r: RecurringRule, deleted: boolean): Promise<void> {
  return write(db, () => queue(db, { entity_type: 'recurring_rule', entity_id: r.id, group_id: r.group_id, op: deleted ? 'delete' : 'restore', payload: {} }))
}

// --- Attachments --------------------------------------------------------------

export const PENDING_BLOBS_META_KEY = 'pending_blobs'

/** Adds a blob id to the pending-upload meta index (if initialized). */
export async function trackPendingBlob(db: SplittrDB, id: string): Promise<void> {
  const row = await db.meta.get(PENDING_BLOBS_META_KEY)
  if (!Array.isArray(row?.value)) return
  const list = row.value as string[]
  if (!list.includes(id)) await db.meta.put({ key: PENDING_BLOBS_META_KEY, value: [...list, id] })
}

/** Removes one or more blob ids from the pending-upload meta index (if initialized). */
export async function untrackPendingBlobs(db: SplittrDB, ids: ReadonlyArray<string>): Promise<void> {
  if (ids.length === 0) return
  const row = await db.meta.get(PENDING_BLOBS_META_KEY)
  if (!Array.isArray(row?.value)) return
  const drop = new Set(ids)
  const next = (row.value as string[]).filter((id) => !drop.has(id))
  if (next.length !== (row.value as string[]).length) {
    await db.meta.put({ key: PENDING_BLOBS_META_KEY, value: next })
  }
}

/**
 * Attaches a (compressed) photo to an expense. It's stored on the device at
 * once and uploaded by the sync engine when online (after the expense
 * itself has been pushed).
 */
export async function addAttachment(db: SplittrDB, x: Pick<Expense, 'id' | 'group_id'>, blob: Blob): Promise<string> {
  const id = uuidv7()
  const now = Date.now()
  await db.transaction('rw', db.syncTables, async () => {
    await db.attachments.put({
      id,
      group_id: x.group_id,
      expense_id: x.id,
      mime_type: blob.type,
      size_bytes: blob.size,
      created_at: now,
      version: 0,
      updated_at: now,
      deleted_at: null,
    })
    await db.blobs.put({ id, group_id: x.group_id, expense_id: x.id, blob, pending: true })
    await trackPendingBlob(db, id)
  })
  outboxEvents.dispatchEvent(new Event('queued'))
  return id
}

export async function deleteAttachment(db: SplittrDB, a: Attachment): Promise<void> {
  if (a.version === 0) {
    // Never uploaded: just forget it.
    await db.transaction('rw', db.syncTables, async () => {
      await db.attachments.delete(a.id)
      await db.blobs.delete(a.id)
      await untrackPendingBlobs(db, [a.id])
    })
    return
  }
  return write(db, () => queue(db, { entity_type: 'attachment', entity_id: a.id, group_id: a.group_id, op: 'delete', payload: {} }))
}

export function restoreAttachment(db: SplittrDB, a: Attachment): Promise<void> {
  return write(db, () => queue(db, { entity_type: 'attachment', entity_id: a.id, group_id: a.group_id, op: 'restore', payload: {} }))
}




// --- Imports ------------------------------------------------------------------

export interface ImportBatch {
  /** Placeholders to create first (they're named in the rows below). */
  ghosts: Array<{ id: string; name: string }>
  expenses: Array<{ base_currency: string; template: ExpenseTemplate }>
  settlements: SettlementInput[]
}

/**
 * Queues a whole import (SPEC §1.4) in one local transaction, so it shows
 * up all at once and syncs like any other edits. Rows are marked quiet:
 * the server sends no Web Push alert for each.
 */
export function importBatch(db: SplittrDB, groupId: string, createdBy: string, batch: ImportBatch): Promise<void> {
  return write(db, async () => {
    for (const g of batch.ghosts) {
      await queue(db, { entity_type: 'group_member', entity_id: g.id, group_id: groupId, op: 'create', payload: { group_id: groupId, display_name: g.name } })
    }
    for (const x of batch.expenses) {
      const id = uuidv7()
      await queue(db, { entity_type: 'expense', entity_id: id, group_id: groupId, op: 'create', payload: { ...x.template, group_id: groupId, base_currency: x.base_currency, quiet: true } })
      await db.expenses.update(id, { created_by: createdBy })
    }
    for (const s of batch.settlements) {
      await queue(db, { entity_type: 'settlement', entity_id: uuidv7(), group_id: groupId, op: 'create', payload: { ...s, group_id: groupId, quiet: true } })
    }
  })
}

export interface ImportedGroupBatch {
  group: NewGroup
  ownerMemberId: string
  /** Extra members to create (known users with user_id, or placeholders without). */
  members: Array<{ id: string; display_name: string; user_id?: string }>
  expenses: Array<{ base_currency: string; template: ExpenseTemplate }>
  settlements: SettlementInput[]
}

/**
 * Creates one or more groups together with their members, expenses and
 * settlements in a single offline transaction (account-level Splitwise import).
 */
export function importGroupsBatch(
  db: SplittrDB,
  me: { id: string; name: string },
  groups: ImportedGroupBatch[],
): Promise<string[]> {
  return write(db, async () => {
    const ids: string[] = []
    for (const item of groups) {
      const groupId = uuidv7()
      ids.push(groupId)
      const now = Date.now()
      await db.members.put({
        id: item.ownerMemberId,
        group_id: groupId,
        user_id: me.id,
        display_name: me.name,
        role: 'owner',
        joined_at: now,
        left_at: null,
        version: 0,
        updated_at: now,
        deleted_at: null,
      })
      await queue(db, {
        entity_type: 'group',
        entity_id: groupId,
        group_id: groupId,
        op: 'create',
        payload: { ...item.group, owner_member_id: item.ownerMemberId, default_split_member_ids: [] },
      })
      await db.groups.update(groupId, { created_by: me.id })
      for (const m of item.members) {
        const payload: Record<string, unknown> = { group_id: groupId, display_name: m.display_name }
        if (m.user_id) payload.user_id = m.user_id
        await queue(db, { entity_type: 'group_member', entity_id: m.id, group_id: groupId, op: 'create', payload })
      }
      for (const x of item.expenses) {
        const id = uuidv7()
        await queue(db, {
          entity_type: 'expense',
          entity_id: id,
          group_id: groupId,
          op: 'create',
          payload: { ...x.template, group_id: groupId, base_currency: x.base_currency, quiet: true },
        })
        await db.expenses.update(id, { created_by: me.id })
      }
      for (const s of item.settlements) {
        await queue(db, {
          entity_type: 'settlement',
          entity_id: uuidv7(),
          group_id: groupId,
          op: 'create',
          payload: { ...s, group_id: groupId, quiet: true },
        })
      }
    }
    return ids
  })
}
