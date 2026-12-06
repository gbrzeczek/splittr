import type { GroupLedger } from '../features/expenses/queries'
import type { GroupDetail, GroupSummary } from '../features/groups/queries'
import type { Category } from './types'

// Lightweight localStorage snapshots so cold PWA opens paint Groups (and the
// last-viewed group on notification deep-links) synchronously on Frame 1 before
// IndexedDB opens. Always cleared on sign-out or session expiry (401).

const GROUPS_KEY = 'splittr.groups.v1'
const LAST_GROUP_KEY = 'splittr.lastGroup.v1'
const MAX_SNAPSHOT_ENTRIES = 250

const WRITE_DELAY_MS = 1000

let lastGroupsJson: string | null = null
let lastGroupJson: string | null = null

// Live queries fire on every change (and several per edit), so writes are
// coalesced: only the latest snapshot of each kind is serialized, once, after
// a quiet period — or right away when the page is hidden or unloaded.
let pendingGroups: { userId: string; groups: GroupSummary[] } | null = null
let pendingGroup: PersistedGroupSnapshot | null = null
let writeTimer: ReturnType<typeof setTimeout> | undefined

// Parsed last-group snapshot, so cold-open renders don't JSON.parse the same
// blob on every render of every hook. Mirrors what is in localStorage.
let groupMemo: { key: string; value: PersistedGroupSnapshot | undefined } | null = null

function scheduleWrite() {
  if (writeTimer !== undefined) return
  writeTimer = setTimeout(flushPersistedSnapshots, WRITE_DELAY_MS)
}

/** Writes any coalesced snapshots to localStorage now. */
export function flushPersistedSnapshots(): void {
  clearTimeout(writeTimer)
  writeTimer = undefined
  const groups = pendingGroups
  const group = pendingGroup
  pendingGroups = null
  pendingGroup = null
  try {
    if (groups) {
      const raw = JSON.stringify(groups)
      if (raw !== lastGroupsJson) {
        localStorage.setItem(GROUPS_KEY, raw)
        lastGroupsJson = raw
      }
    }
    if (group) {
      const raw = JSON.stringify(group)
      if (raw !== lastGroupJson) {
        localStorage.setItem(LAST_GROUP_KEY, raw)
        lastGroupJson = raw
      }
    }
  } catch {
    // storage unavailable or quota exceeded
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushPersistedSnapshots)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPersistedSnapshots()
  })
}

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
  pendingGroups = { userId, groups }
  scheduleWrite()
}

export function readPersistedGroup(userId: string, groupId: string): PersistedGroupSnapshot | undefined {
  if (!userId || !groupId) return undefined
  const key = `${userId}:${groupId}`
  if (groupMemo?.key === key) return groupMemo.value
  let value: PersistedGroupSnapshot | undefined
  try {
    const raw = localStorage.getItem(LAST_GROUP_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedGroupSnapshot>
      if (parsed?.userId === userId && parsed?.groupId === groupId && parsed.detail) value = parsed as PersistedGroupSnapshot
    }
  } catch {
    value = undefined
  }
  groupMemo = { key, value }
  return value
}

export function writePersistedGroup(
  userId: string,
  detail: GroupDetail,
  ledger?: GroupLedger,
  categories?: Category[],
): void {
  if (!userId || !detail?.group?.id) return
  const prev = readPersistedGroup(userId, detail.group.id)
  const resolvedLedger = ledger === undefined ? prev?.ledger : ledger
  const resolvedCategories = categories === undefined ? prev?.categories : categories
  const { pending: _pending, ...serializableDetail } = detail
  const includeLedger =
    resolvedLedger && resolvedLedger.expenses.length + resolvedLedger.settlements.length <= MAX_SNAPSHOT_ENTRIES
  pendingGroup = {
    userId,
    groupId: detail.group.id,
    detail: serializableDetail,
    ...(includeLedger ? { ledger: resolvedLedger } : {}),
    ...(resolvedCategories ? { categories: resolvedCategories } : {}),
  }
  groupMemo = { key: `${userId}:${detail.group.id}`, value: pendingGroup }
  scheduleWrite()
}

export function clearPersistedGroups(): void {
  clearTimeout(writeTimer)
  writeTimer = undefined
  pendingGroups = null
  pendingGroup = null
  groupMemo = null
  lastGroupsJson = null
  lastGroupJson = null
  try {
    localStorage.removeItem(GROUPS_KEY)
    localStorage.removeItem(LAST_GROUP_KEY)
  } catch {
    // storage unavailable
  }
}
