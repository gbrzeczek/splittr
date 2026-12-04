import { ApiError, api } from '../lib/api'
import type { SplittrDB } from './database'
import { applyMutation, outboxEvents } from './mutations'
import type { EntityType, Group, Member, OutboxEntry } from './types'

// Sync engine (SPEC §5.1): pushes the outbox, then pulls deltas by seq.
// Server copies are rebased under still-queued local edits, so the screen
// never jumps back while a write is in flight. Live nudges arrive over SSE.

interface PushResult {
  mutation_id: string
  entity_type: EntityType
  entity_id: string
  status: 'applied' | 'duplicate' | 'rejected'
  error?: { code: string; message: string; field?: string }
  conflict?: { by: string }
  entity: Group | Member | null
}

export interface PullResult {
  seq: number
  has_more: boolean
  group_ids: string[]
  groups: Group[]
  members: Member[]
}

export interface SyncStatus {
  /** False after a request failed for lack of network (or the browser says so). */
  online: boolean
  syncing: boolean
}

export interface SyncCallbacks {
  /** A write of ours overwrote someone's newer edit (kept in the audit log). */
  onConflict?: (by: string, entity: EntityType) => void
  /** The server refused a queued write; local state was reset to the server's. */
  onRejected?: (message: string) => void
  /** The session is gone (401). */
  onSignedOut?: () => void
}

const PUSH_BATCH = 100
const RETRY_MIN = 5_000
const RETRY_MAX = 60_000
const FALLBACK_PULL = 5 * 60_000

function isOffline(e: unknown) {
  return e instanceof ApiError && e.status === 0
}

/** Removes a group and everything local that belongs to it. */
export async function purgeGroup(db: SplittrDB, groupId: string) {
  await db.groups.delete(groupId)
  await db.members.where('group_id').equals(groupId).delete()
  await db.outbox.where('group_id').equals(groupId).delete()
  await db.photos.delete(groupId)
  await db.expenses.where('group_id').equals(groupId).delete()
  await db.settlements.where('group_id').equals(groupId).delete()
}

/**
 * Stores the server's copy of an entity (null = gone or not visible), then
 * replays the outbox entries still queued for it on top.
 */
export async function reconcile(db: SplittrDB, type: EntityType, id: string, server: Group | Member | null) {
  const pending: OutboxEntry[] = await db.outbox.where('entity_id').equals(id).sortBy('seq')
  if (server === null) {
    if (pending.some((e) => e.op === 'create')) return // not pushed yet
    if (type === 'group') await purgeGroup(db, id)
    else await db.members.delete(id)
    return
  }
  let v: Group | Member = server
  for (const e of pending) v = applyMutation(v, e) ?? v
  if (type === 'group') await db.groups.put(v as Group)
  else await db.members.put(v as Member)
}

/** Applies a pull response. Exported for tests. */
export async function applyPull(db: SplittrDB, p: PullResult) {
  await db.transaction('rw', [db.groups, db.members, db.outbox, db.photos, db.expenses, db.settlements, db.meta], async () => {
    for (const g of p.groups) await reconcile(db, 'group', g.id, g)
    for (const m of p.members) await reconcile(db, 'group_member', m.id, m)
    // Groups we no longer belong to (left, or deleted membership) go away,
    // except ones created here that are still waiting to be pushed.
    const keep = new Set(p.group_ids)
    for (const g of await db.groups.toArray()) {
      if (keep.has(g.id)) continue
      const queuedCreate = await db.outbox.where('entity_id').equals(g.id).filter((e) => e.op === 'create').count()
      if (!queuedCreate) await purgeGroup(db, g.id)
    }
    await db.meta.put({ key: 'seq', value: p.seq })
  })
}

export class SyncEngine {
  private status: SyncStatus = { online: typeof navigator === 'undefined' ? true : navigator.onLine, syncing: false }
  private listeners = new Set<() => void>()
  private running: Promise<void> | null = null
  private again = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private retryDelay = RETRY_MIN
  private events: EventSource | null = null
  private stopped = true
  private cleanups: Array<() => void> = []
  readonly db: SplittrDB
  private readonly cb: SyncCallbacks

  constructor(db: SplittrDB, cb: SyncCallbacks = {}) {
    this.db = db
    this.cb = cb
  }

  getStatus = () => this.status
  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => {
      this.listeners.delete(l)
    }
  }
  private set(next: Partial<SyncStatus>) {
    const s = { ...this.status, ...next }
    if (s.online === this.status.online && s.syncing === this.status.syncing) return
    this.status = s
    this.listeners.forEach((l) => l())
  }

  start() {
    if (!this.stopped) return
    this.stopped = false
    const on = (target: EventTarget, type: string, fn: () => void) => {
      target.addEventListener(type, fn)
      this.cleanups.push(() => target.removeEventListener(type, fn))
    }
    on(outboxEvents, 'queued', () => this.syncSoon(150))
    on(window, 'online', () => {
      this.set({ online: true })
      this.retryDelay = RETRY_MIN
      this.connectEvents()
      this.syncSoon(0)
    })
    on(window, 'offline', () => {
      this.set({ online: false })
      this.closeEvents()
    })
    on(document, 'visibilitychange', () => {
      if (document.visibilityState === 'visible') this.syncSoon(0)
    })
    const fallback = setInterval(() => document.visibilityState === 'visible' && this.syncSoon(0), FALLBACK_PULL)
    this.cleanups.push(() => clearInterval(fallback))
    this.connectEvents()
    this.syncSoon(0)
  }

  stop() {
    this.stopped = true
    clearTimeout(this.timer)
    this.closeEvents()
    this.cleanups.forEach((c) => c())
    this.cleanups = []
  }

  private connectEvents() {
    if (this.stopped || this.events || typeof EventSource === 'undefined' || !navigator.onLine) return
    const es = new EventSource('/api/events')
    es.addEventListener('change', () => this.syncSoon(100))
    // After a reconnect we may have missed nudges.
    es.addEventListener('open', () => this.syncSoon(0))
    this.events = es
  }

  private closeEvents() {
    this.events?.close()
    this.events = null
  }

  /** Schedules a sync (coalescing bursts of writes and nudges). */
  syncSoon(delay = 250) {
    if (this.stopped) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.syncNow(), delay)
  }

  /** Pushes and pulls now; resolves when this round (and any queued one) ends. */
  syncNow(): Promise<void> {
    if (this.running) {
      this.again = true
      return this.running
    }
    this.running = (async () => {
      do {
        this.again = false
        await this.round()
      } while (this.again && !this.stopped)
    })().finally(() => {
      this.running = null
    })
    return this.running
  }

  private async round() {
    this.set({ syncing: true })
    try {
      await this.push()
      await this.pull()
      this.retryDelay = RETRY_MIN
      this.set({ online: true })
      this.connectEvents()
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        this.cb.onSignedOut?.()
        return
      }
      if (isOffline(e)) this.set({ online: false })
      // Offline or server trouble: keep the outbox and try again later.
      if (!this.stopped) {
        clearTimeout(this.timer)
        this.timer = setTimeout(() => void this.syncNow(), this.retryDelay)
        this.retryDelay = Math.min(this.retryDelay * 2, RETRY_MAX)
      }
    } finally {
      this.set({ syncing: false })
    }
  }

  private async push() {
    const db = this.db
    for (;;) {
      const batch = await db.outbox.orderBy('seq').limit(PUSH_BATCH).toArray()
      if (batch.length === 0) return
      const res = await api<{ results: PushResult[] }>('POST', '/api/sync/push', {
        mutations: batch.map((e) => ({
          mutation_id: e.mutation_id,
          entity_type: e.entity_type,
          entity_id: e.entity_id,
          op: e.op,
          base_version: e.base_version,
          payload: e.payload,
        })),
      })
      const conflicts: PushResult[] = []
      const rejected: PushResult[] = []
      await db.transaction('rw', [db.groups, db.members, db.outbox, db.photos, db.expenses, db.settlements], async () => {
        for (const r of res.results) {
          await db.outbox.where('mutation_id').equals(r.mutation_id).delete()
          await reconcile(db, r.entity_type, r.entity_id, r.entity)
          if (r.conflict) conflicts.push(r)
          if (r.status === 'rejected') rejected.push(r)
        }
      })
      for (const r of conflicts) this.cb.onConflict?.(r.conflict!.by, r.entity_type)
      for (const r of rejected) this.cb.onRejected?.(r.error?.message ?? 'A change could not be saved.')
    }
  }

  private async pull() {
    let since = ((await this.db.meta.get('seq'))?.value as number | undefined) ?? 0
    for (;;) {
      const p = await api<PullResult>('GET', `/api/sync/pull?since=${since}`)
      await applyPull(this.db, p)
      if (!p.has_more) return
      since = p.seq
    }
  }
}
