import type { GroupLedger } from '../features/expenses/queries'
import type { GroupDetail, GroupSummary } from '../features/groups/queries'
import type { Category } from './types'

// Lightweight localStorage snapshots so cold PWA opens paint Groups (and the
// last-viewed group on notification deep-links) synchronously on Frame 1 before
// IndexedDB opens. Always cleared on sign-out or session expiry (401).

const GROUPS_KEY = 'splittr.groups.v1'
const LAST_GROUP_KEY = 'splittr.lastGroup.v1'
const MAX_SNAPSHOT_ENTRIES = 250

let lastGroupsJson: string | null = null
let lastGroupJson: string | null = null

export interface PersistedGroupSnapshot {
  userId: string
  groupId: string
  detail: Omit<GroupDetail, 'pending'>
  ledger?: GroupLedger
  categories?: Category[]
}

export function readPersistedGroups(userId: string): GroupSummary[] | undefined {
  if (!userId) return undefined
  try {
    const raw = localStorage.getItem(GROUPS_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as { userId?: unknown; groups?: unknown }
    if (parsed?.userId !== userId || !Array.isArray(parsed.groups)) return undefined
    return parsed.groups as GroupSummary[]
  } catch {
    return undefined
  }
}

export function writePersistedGroups(userId: string, groups: GroupSummary[]): void {
  if (!userId) return
  try {
    const raw = JSON.stringify({ userId, groups })
    if (raw === lastGroupsJson) return
    localStorage.setItem(GROUPS_KEY, raw)
    lastGroupsJson = raw
  } catch {
    // storage unavailable or quota exceeded
  }
}

export function readPersistedGroup(userId: string, groupId: string): PersistedGroupSnapshot | undefined {
  if (!userId || !groupId) return undefined
  try {
    const raw = localStorage.getItem(LAST_GROUP_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as Partial<PersistedGroupSnapshot>
    if (parsed?.userId !== userId || parsed?.groupId !== groupId || !parsed.detail) return undefined
    return parsed as PersistedGroupSnapshot
  } catch {
    return undefined
  }
}

export function writePersistedGroup(
  userId: string,
  detail: GroupDetail,
  ledger?: GroupLedger,
  categories?: Category[],
): void {
  if (!userId || !detail?.group?.id) return
  try {
    const { pending: _pending, ...serializableDetail } = detail
    const includeLedger =
      ledger &&
      ledger.expenses.length + ledger.settlements.length <= MAX_SNAPSHOT_ENTRIES
    const payload: PersistedGroupSnapshot = {
      userId,
      groupId: detail.group.id,
      detail: serializableDetail,
      ...(includeLedger ? { ledger } : {}),
      ...(categories ? { categories } : {}),
    }
    const raw = JSON.stringify(payload)
    if (raw === lastGroupJson) return
    localStorage.setItem(LAST_GROUP_KEY, raw)
    lastGroupJson = raw
  } catch {
    // storage unavailable or quota exceeded
  }
}

export function clearPersistedGroups(): void {
  lastGroupsJson = null
  lastGroupJson = null
  try {
    localStorage.removeItem(GROUPS_KEY)
    localStorage.removeItem(LAST_GROUP_KEY)
  } catch {
    // storage unavailable
  }
}
