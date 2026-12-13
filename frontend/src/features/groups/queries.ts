import { useLiveQuery } from 'dexie-react-hooks'
import { dbCache, readPersistedGroup, readPersistedGroups, writePersistedGroup, writePersistedGroups } from '../../db/cache'
import { useData } from '../../db/DataProvider'
import type { SplittrDB } from '../../db/database'
import { defaultPrefs } from '../../db/mutations'
import type { Expense, Group, Member, MemberPrefs, Settlement } from '../../db/types'
import { todayISO } from '../../lib/dates'
import { useAuth } from '../auth/AuthProvider'
import { computeLedgers, netsOf, type Net } from './balance'
import { groupSectionDate, groupTimeBucket } from './sections'

export const isActiveMember = (m: Member) => m.left_at === null && m.deleted_at === null

export interface GroupSummary {
  group: Group
  members: Member[]
  me: Member
  /** Signed-in member's net balances per currency (precomputed in useMyGroups). */
  net?: Net[] | null
  /** Date (YYYY-MM-DD) of the latest live expense in this group, ignoring settlements. */
  last_expense_date?: string | null
  /** Whether push notifications are muted for this group on this account. */
  muted?: boolean
}

/**
 * Sorts groups into time-based section order using:
 * 1. Entered trip dates (for `trip` groups),
 * 2. Fallback: date of the latest live expense (never payments/settlements),
 * 3. Final fallback: group creation date when empty.
 * Upcoming trips are ordered soonest first; current and past groups are newest
 * first. Ties break by latest timestamp, group creation time, and UUIDv7 id.
 */
export function sortGroups(
  summaries: GroupSummary[],
  expenses: ReadonlyArray<Pick<Expense, 'group_id' | 'expense_date' | 'created_at' | 'deleted_at'>>,
  today = todayISO(),
): GroupSummary[] {
  const lastExpense = new Map<string, { date: string; ts: number }>()
  for (const x of expenses) {
    if (x.deleted_at !== null) continue
    const cur = lastExpense.get(x.group_id)
    if (!cur || x.expense_date > cur.date) lastExpense.set(x.group_id, { date: x.expense_date, ts: x.created_at })
    else if (x.expense_date === cur.date && x.created_at > cur.ts) cur.ts = x.created_at
  }

  const keyed = summaries.map((s) => {
    const exp = lastExpense.get(s.group.id)
    const lastDate = exp?.date ?? null
    const summary: GroupSummary = { ...s, last_expense_date: lastDate }
    const hasTripDate = s.group.kind === 'trip' && Boolean(s.group.trip_start_date || s.group.trip_end_date)
    const date = groupSectionDate(s.group, lastDate, today)
    const bucket = groupTimeBucket(date, today)
    const ts = hasTripDate ? s.group.created_at : (exp?.ts ?? s.group.created_at)
    return { s: summary, rank: bucket.rank, date, ts }
  })

  keyed.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank
    if (a.date !== b.date) {
      if (a.rank === 0) return a.date < b.date ? -1 : 1
      return a.date < b.date ? 1 : -1
    }
    if (a.ts !== b.ts) return b.ts - a.ts
    if (a.s.group.created_at !== b.s.group.created_at) return b.s.group.created_at - a.s.group.created_at
    return a.s.group.id < b.s.group.id ? 1 : a.s.group.id > b.s.group.id ? -1 : 0
  })
  return keyed.map((k) => k.s)
}

const sortMembers = (members: Member[]): Member[] =>
  members.sort((a, b) => a.joined_at - b.joined_at || (a.id < b.id ? -1 : 1))

/** Live groups the signed-in account belongs to, newest first. */
export function useMyGroups(): GroupSummary[] | undefined {
  const { db } = useData()
  const { me } = useAuth()
  const meId = me?.id ?? ''
  const cache = dbCache(db)
  return useLiveQuery(
    async () => {
      const [groups, members, expenses, settlements, outbox, prefs] = await Promise.all([
        db.groups.toArray(),
        db.members.toArray(),
        db.expenses.toArray(),
        db.settlements.toArray(),
        db.outbox.toArray(),
        db.prefs.toArray(),
      ])
      const membersByGroup = new Map<string, Member[]>()
      for (const m of members) {
        let list = membersByGroup.get(m.group_id)
        if (!list) {
          list = []
          membersByGroup.set(m.group_id, list)
        }
        list.push(m)
      }
      const expensesByGroup = new Map<string, Expense[]>()
      for (const x of expenses) {
        let list = expensesByGroup.get(x.group_id)
        if (!list) {
          list = []
          expensesByGroup.set(x.group_id, list)
        }
        list.push(x)
      }
      const settlementsByGroup = new Map<string, Settlement[]>()
      for (const s of settlements) {
        let list = settlementsByGroup.get(s.group_id)
        if (!list) {
          list = []
          settlementsByGroup.set(s.group_id, list)
        }
        list.push(s)
      }
      const pendingByGroup = new Map<string, Set<string>>()
      for (const e of outbox) {
        if (!e.group_id) continue
        let set = pendingByGroup.get(e.group_id)
        if (!set) {
          set = new Set()
          pendingByGroup.set(e.group_id, set)
        }
        set.add(e.entity_id)
      }
      const prefsByGroup = new Map<string, MemberPrefs>()
      for (const p of prefs) prefsByGroup.set(p.group_id, p)

      const out: GroupSummary[] = []
      const liveKeys = new Set<string>()
      for (const g of groups) {
        if (g.deleted_at !== null) continue
        const ms = sortMembers(membersByGroup.get(g.id) ?? [])
        const mine = ms.find((m) => m.user_id === me?.id && isActiveMember(m))
        if (!mine) continue
        const gExpenses = expensesByGroup.get(g.id) ?? []
        const gSettlements = settlementsByGroup.get(g.id) ?? []
        const ledgers = computeLedgers(
          ms.filter((m) => m.deleted_at === null).map((m) => m.id),
          gExpenses,
          gSettlements,
        )
        const net = ledgers ? netsOf(ledgers, mine.id) : null
        const gPrefs = prefsByGroup.get(g.id) ?? defaultPrefs(g.id)
        out.push({ group: g, members: ms, me: mine, net, muted: gPrefs.push_muted })

        // Warm GroupScreen and ExpensesTab caches so tapping a group renders on Frame 1.
        const detailKey = `${meId}:${g.id}`
        liveKeys.add(detailKey)
        cache.groupDetail.set(detailKey, {
          group: g,
          members: ms,
          me: mine,
          active: ms.filter(isActiveMember),
          pending: pendingByGroup.get(g.id) ?? new Set(),
          prefs: gPrefs,
        })
        const prevLedger = cache.groupLedger.get(g.id)
        cache.groupLedger.set(g.id, {
          expenses: gExpenses,
          settlements: gSettlements,
          attachments: prevLedger?.attachments ?? [],
          recurring: prevLedger?.recurring ?? [],
        })
      }

      const prefix = `${meId}:`
      for (const k of cache.groupDetail.keys()) {
        if (k.startsWith(prefix) && !liveKeys.has(k)) cache.groupDetail.delete(k)
      }

      const sorted = sortGroups(out, expenses)
      if (meId) {
        cache.myGroups.set(meId, sorted)
        writePersistedGroups(meId, sorted)
      }
      return sorted
    },
    [db, meId],
    meId ? (cache.myGroups.get(meId) ?? readPersistedGroups(meId)) : undefined,
  )
}

export interface GroupDetail extends GroupSummary {
  /** Members who haven't left or been removed, in join order. */
  active: Member[]
  /** Entity ids with writes waiting in the outbox. */
  pending: Set<string>
  /** My private settings for this group (budget, notification mute). */
  prefs: MemberPrefs
}

/**
 * One group with its members. undefined while loading; null when the group
 * is not (or no longer) available on this device.
 */
export function useGroup(groupId: string): GroupDetail | null | undefined {
  const { db } = useData()
  const { me } = useAuth()
  const meId = me?.id ?? ''
  const cache = dbCache(db)
  const key = `${meId}:${groupId}`
  const persisted = meId && !cache.groupDetail.has(key) ? readPersistedGroup(meId, groupId) : undefined
  const cached = meId
    ? (cache.groupDetail.get(key) ?? (persisted ? { ...persisted.detail, pending: new Set<string>() } : undefined))
    : undefined
  const res = useLiveQuery(
    async () => {
      const [group, rawMembers, outbox, rawPrefs] = await Promise.all([
        db.groups.get(groupId),
        db.members.where('group_id').equals(groupId).toArray(),
        db.outbox.where('group_id').equals(groupId).toArray(),
        db.prefs.get(groupId),
      ])
      if (!group || group.deleted_at !== null) {
        cache.groupDetail.delete(key)
        return { key, value: null as GroupDetail | null }
      }
      const members = sortMembers(rawMembers)
      const mine = members.find((m) => m.user_id === me?.id && isActiveMember(m))
      if (!mine) {
        cache.groupDetail.delete(key)
        return { key, value: null as GroupDetail | null }
      }
      const pending = new Set(outbox.map((e) => e.entity_id))
      const prefs = rawPrefs ?? defaultPrefs(groupId)
      const detail: GroupDetail = { group, members, me: mine, active: members.filter(isActiveMember), pending, prefs }
      if (meId) {
        cache.groupDetail.set(key, detail)
        writePersistedGroup(meId, detail, cache.groupLedger.get(groupId), cache.categories.get(groupId))
      }
      return { key, value: detail }
    },
    [db, groupId, meId],
    cached ? { key, value: cached } : undefined,
  )
  if (!res || res.key !== key) return cached
  return res.value
}

/** Whether this device has never finished a pull (first launch). */
export function useFirstSyncPending(): boolean {
  const { db } = useData()
  const cache = dbCache(db)
  return useLiveQuery(
    async () => {
      const pending = (await db.meta.get('seq')) === undefined
      cache.firstSyncPending = pending
      return pending
    },
    [db],
    cache.firstSyncPending ?? false,
  )
}

export async function groupMembers(db: SplittrDB, groupId: string): Promise<Member[]> {
  return db.members.where('group_id').equals(groupId).toArray()
}
