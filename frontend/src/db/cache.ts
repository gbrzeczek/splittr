import type { GroupLedger } from '../features/expenses/queries'
import type { GroupDetail, GroupSummary } from '../features/groups/queries'
import type { SplittrDB } from './database'
import type { Category, FxTable, PhotoBlob } from './types'

export {
  clearPersistedGroups,
  readPersistedGroup,
  readPersistedGroups,
  writePersistedGroup,
  writePersistedGroups,
  type PersistedGroupSnapshot,
} from './snapshots'

export interface CachedPhoto {
  photo: string
  url: string
}

export interface DbCache {
  myGroups: Map<string, GroupSummary[]>
  groupDetail: Map<string, GroupDetail>
  groupLedger: Map<string, GroupLedger>
  categories: Map<string, Category[]>
  photos: Map<string, CachedPhoto>
  fx?: FxTable
  firstSyncPending?: boolean
  outboxCount?: number
}

const caches = new WeakMap<object, DbCache>()
const inflightPrefetch = new WeakMap<object, Set<string>>()

/** Per-database warm snapshot cache used as synchronous initial state for live queries. */
export function dbCache(db: SplittrDB): DbCache {
  let c = caches.get(db)
  if (!c) {
    c = {
      myGroups: new Map(),
      groupDetail: new Map(),
      groupLedger: new Map(),
      categories: new Map(),
      photos: new Map(),
    }
    caches.set(db, c)
  }
  return c
}

/** Revokes any cached blob URLs and drops all in-memory snapshots for `db`. */
export function clearDbCache(db: SplittrDB): void {
  const c = caches.get(db)
  if (!c) return
  for (const entry of c.photos.values()) {
    try {
      URL.revokeObjectURL(entry.url)
    } catch {
      // ignore in environments without revokeObjectURL
    }
  }
  c.photos.clear()
  caches.delete(db)
  inflightPrefetch.delete(db)
}

/** Returns the cached object URL for a group's current photo, or null if not warm. */
export function getCachedPhotoUrl(db: SplittrDB, groupId: string, photo: string | null): string | null {
  if (!photo) return null
  const entry = dbCache(db).photos.get(groupId)
  return entry && entry.photo === photo ? entry.url : null
}

/**
 * Keeps the cached object URL for `groupId` in sync with the IndexedDB photo
 * row, reusing the existing URL when unchanged and revoking replaced/removed ones.
 */
export function syncPhotoUrl(
  db: SplittrDB,
  groupId: string,
  expectedPhoto: string | null,
  row: PhotoBlob | undefined,
): string | null {
  const photos = dbCache(db).photos
  const existing = photos.get(groupId)
  if (!expectedPhoto) {
    if (existing) {
      URL.revokeObjectURL(existing.url)
      photos.delete(groupId)
    }
    return null
  }
  if (!row || row.photo !== expectedPhoto) {
    if (existing && existing.photo !== expectedPhoto) {
      URL.revokeObjectURL(existing.url)
      photos.delete(groupId)
    }
    return null
  }
  if (existing && existing.photo === row.photo) return existing.url
  if (existing) URL.revokeObjectURL(existing.url)
  const url = URL.createObjectURL(row.blob)
  photos.set(groupId, { photo: row.photo, url })
  return url
}

/**
 * Warms a group's ledger and custom categories in memory ahead of navigation
 * (e.g. on row pointer-down/hover or during a cold reload on GroupScreen).
 */
export function prefetchGroup(db: SplittrDB, groupId: string): void {
  if (!groupId || !db || typeof db.attachments?.where !== 'function') return
  let active = inflightPrefetch.get(db)
  if (!active) {
    active = new Set()
    inflightPrefetch.set(db, active)
  }
  if (active.has(groupId)) return
  active.add(groupId)

  const cache = dbCache(db)
  const needsCore = !cache.groupLedger.has(groupId)

  void (async () => {
    try {
      if (needsCore) {
        const [expenses, settlements, attachments, recurring, categories] = await Promise.all([
          db.expenses.where('group_id').equals(groupId).toArray(),
          db.settlements.where('group_id').equals(groupId).toArray(),
          db.attachments.where('group_id').equals(groupId).toArray(),
          db.recurring.where('group_id').equals(groupId).toArray(),
          db.categories.where('group_id').equals(groupId).toArray(),
        ])
        cache.groupLedger.set(groupId, { expenses, settlements, attachments, recurring })
        cache.categories.set(groupId, categories)
      } else {
        const [attachments, recurring, categories] = await Promise.all([
          db.attachments.where('group_id').equals(groupId).toArray(),
          db.recurring.where('group_id').equals(groupId).toArray(),
          db.categories.where('group_id').equals(groupId).toArray(),
        ])
        const prev = cache.groupLedger.get(groupId)
        if (prev) {
          cache.groupLedger.set(groupId, { ...prev, attachments, recurring })
        }
        cache.categories.set(groupId, categories)
      }
    } catch {
      // Best-effort warmup; live queries still read IndexedDB directly.
    } finally {
      active.delete(groupId)
    }
  })()
}
