import { useLiveQuery } from 'dexie-react-hooks'
import { useData } from '../../db/DataProvider'
import type { SplittrDB } from '../../db/database'
import { defaultPrefs } from '../../db/mutations'
import type { Group, Member, MemberPrefs } from '../../db/types'
import { useAuth } from '../auth/AuthProvider'

export const isActiveMember = (m: Member) => m.left_at === null && m.deleted_at === null

export interface GroupSummary {
  group: Group
  members: Member[]
  me: Member
}

/** Live groups the signed-in account belongs to, newest first. */
export function useMyGroups(): GroupSummary[] | undefined {
  const { db } = useData()
  const { me } = useAuth()
  return useLiveQuery(async () => {
    const [groups, members] = await Promise.all([db.groups.toArray(), db.members.toArray()])
    const byGroup = new Map<string, Member[]>()
    for (const m of members) byGroup.set(m.group_id, [...(byGroup.get(m.group_id) ?? []), m])
    const out: GroupSummary[] = []
    for (const g of groups) {
      if (g.deleted_at !== null) continue
      const ms = byGroup.get(g.id) ?? []
      const mine = ms.find((m) => m.user_id === me?.id && isActiveMember(m))
      if (mine) out.push({ group: g, members: ms, me: mine })
    }
    // UUIDv7 ids sort by creation time.
    return out.sort((a, b) => (a.group.id < b.group.id ? 1 : -1))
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
