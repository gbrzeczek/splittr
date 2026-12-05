import { useLiveQuery } from 'dexie-react-hooks'
import { useData } from '../../db/DataProvider'
import type { SplittrDB } from '../../db/database'
import { defaultPrefs } from '../../db/mutations'
import type { Expense, Group, Member, MemberPrefs, Settlement } from '../../db/types'
import { todayISO } from '../../lib/dates'
import { useAuth } from '../auth/AuthProvider'

export const isActiveMember = (m: Member) => m.left_at === null && m.deleted_at === null

export interface GroupSummary {
  group: Group
  members: Member[]
  me: Member
}

type ActivityStamp = { date: string; ts: number }

/**
 * Sorts groups newest first by most recent activity date (expense or payment),
 * trip end/start date when newer or without expenses, or creation date when
 * empty. Ties on the same date break by latest timestamp, then group creation
 * time and UUIDv7 id.
 */
export function sortGroups(
  summaries: GroupSummary[],
  expenses: ReadonlyArray<Pick<Expense, 'group_id' | 'expense_date' | 'created_at' | 'deleted_at'>>,
  settlements: ReadonlyArray<Pick<Settlement, 'group_id' | 'settled_at' | 'created_at' | 'deleted_at'>>,
): GroupSummary[] {
  const activity = new Map<string, ActivityStamp>()
  const note = (groupId: string, date: string, ts: number) => {
    const cur = activity.get(groupId)
    if (!cur || date > cur.date) activity.set(groupId, { date, ts })
    else if (date === cur.date && ts > cur.ts) cur.ts = ts
  }
  for (const x of expenses) {
    if (x.deleted_at === null) note(x.group_id, x.expense_date, x.created_at)
  }
  for (const s of settlements) {
    if (s.deleted_at === null) note(s.group_id, s.settled_at, s.created_at)
  }

  const keyOf = (g: Group): ActivityStamp => {
    let stamp = activity.get(g.id)
    const tripDate = g.kind === 'trip' ? (g.trip_end_date ?? g.trip_start_date) : null
    if (tripDate) {
      if (!stamp || tripDate > stamp.date) stamp = { date: tripDate, ts: g.created_at }
      else if (tripDate === stamp.date && g.created_at > stamp.ts) stamp = { date: stamp.date, ts: g.created_at }
    }
    if (!stamp) stamp = { date: todayISO(new Date(g.created_at)), ts: g.created_at }
    return stamp
  }

  const keyed = summaries.map((s) => ({ s, key: keyOf(s.group) }))
  keyed.sort((a, b) => {
    if (a.key.date !== b.key.date) return a.key.date < b.key.date ? 1 : -1
    if (a.key.ts !== b.key.ts) return b.key.ts - a.key.ts
    if (a.s.group.created_at !== b.s.group.created_at) return b.s.group.created_at - a.s.group.created_at
    return a.s.group.id < b.s.group.id ? 1 : a.s.group.id > b.s.group.id ? -1 : 0
  })
  return keyed.map((k) => k.s)
}

/** Live groups the signed-in account belongs to, newest first. */
export function useMyGroups(): GroupSummary[] | undefined {
  const { db } = useData()
  const { me } = useAuth()
  return useLiveQuery(async () => {
    const [groups, members, expenses, settlements] = await Promise.all([
      db.groups.toArray(),
      db.members.toArray(),
      db.expenses.toArray(),
      db.settlements.toArray(),
    ])
    const byGroup = new Map<string, Member[]>()
    for (const m of members) byGroup.set(m.group_id, [...(byGroup.get(m.group_id) ?? []), m])
    const out: GroupSummary[] = []
    for (const g of groups) {
      if (g.deleted_at !== null) continue
      const ms = byGroup.get(g.id) ?? []
      const mine = ms.find((m) => m.user_id === me?.id && isActiveMember(m))
      if (mine) out.push({ group: g, members: ms, me: mine })
    }
    return sortGroups(out, expenses, settlements)
  }, [db, me?.id])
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
  return useLiveQuery(async () => {
    const group = await db.groups.get(groupId)
    if (!group || group.deleted_at !== null) return null
    const members = (await db.members.where('group_id').equals(groupId).toArray()).sort(
      (a, b) => a.joined_at - b.joined_at || (a.id < b.id ? -1 : 1),
    )
    const mine = members.find((m) => m.user_id === me?.id && isActiveMember(m))
    if (!mine) return null
    const pending = new Set((await db.outbox.where('group_id').equals(groupId).toArray()).map((e) => e.entity_id))
    const prefs = (await db.prefs.get(groupId)) ?? defaultPrefs(groupId)
    return { group, members, me: mine, active: members.filter(isActiveMember), pending, prefs }
  }, [db, groupId, me?.id])
}

/** Whether this device has never finished a pull (first launch). */
export function useFirstSyncPending(): boolean {
  const { db } = useData()
  return useLiveQuery(async () => (await db.meta.get('seq')) === undefined, [db], false)
}

export async function groupMembers(db: SplittrDB, groupId: string): Promise<Member[]> {
  return db.members.where('group_id').equals(groupId).toArray()
}
