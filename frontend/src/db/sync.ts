import { ApiError, api } from '../lib/api'
import type { SplittrDB } from './database'
import { PENDING_BLOBS_META_KEY, applyMutation, outboxEvents, untrackPendingBlobs, type Entity } from './mutations'
import type { Attachment, AttachmentBlob, Category, EntityType, Expense, FxTable, Group, Member, MemberPrefs, OutboxEntry, RecurringRule, Settlement } from './types'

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
  entity: Entity | null
}

export interface PullResult {
  seq: number
  has_more: boolean
  group_ids: string[]
  groups: Group[]
  members: Member[]
  expenses?: Expense[]
  settlements?: Settlement[]
  categories?: Category[]
  recurring_rules?: RecurringRule[]
  attachments?: Attachment[]
  /** My private settings per group. */
  member_prefs?: MemberPrefs[]
  /** Present when the server's exchange-rate table is newer than ours. */
  fx?: FxTable
}

export interface SyncStatus {
  /** False after a request failed for lack of network (or the browser says so). */
  online: boolean
  syncing: boolean
}

export interface ConflictInfo {
  by: string
  entityType: EntityType
  entityId: string
  groupId: string
}

export interface SyncCallbacks {
  /** A write of ours overwrote someone's newer edit (kept in the audit log). */
  onConflict?: (c: ConflictInfo) => void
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
  const blobIds = (await db.blobs.where('group_id').equals(groupId).primaryKeys()) as string[]
  await db.groups.delete(groupId)
  await db.photos.delete(groupId)
  await db.prefs.delete(groupId)
  for (const t of [db.members, db.outbox, db.expenses, db.settlements, db.categories, db.recurring, db.attachments, db.blobs]) {
    await (t as typeof db.members).where('group_id').equals(groupId).delete()
  }
  await untrackPendingBlobs(db, blobIds)
}

/**
 * Stores the server's copy of an entity (null = gone or not visible), then
 * replays the outbox entries still queued for it on top.
 */
export async function reconcile(db: SplittrDB, type: EntityType, id: string, server: Entity | null) {
  const pending: OutboxEntry[] = await db.outbox.where('entity_id').equals(id).sortBy('seq')
  const table = db.table_(type) as unknown as typeof db.groups
  if (server === null) {
    if (pending.some((e) => e.op === 'create')) return // not pushed yet
    if (type === 'group') await purgeGroup(db, id)
    else {
      await table.delete(id)
      if (type === 'attachment') {
        await db.blobs.delete(id)
        await untrackPendingBlobs(db, [id])
      }
    }
    return
  }
  let v: Entity = server
  for (const e of pending) v = applyMutation(v, e) ?? v
  await table.put(v as never)
}

/** Applies a pull response. Exported for tests. */
export async function applyPull(db: SplittrDB, p: PullResult) {
  await db.transaction('rw', db.syncTables, async () => {
    for (const g of p.groups) await reconcile(db, 'group', g.id, g)
    for (const m of p.members) await reconcile(db, 'group_member', m.id, m)
    for (const x of p.categories ?? []) await reconcile(db, 'category', x.id, x)
    for (const x of p.expenses ?? []) await reconcile(db, 'expense', x.id, x)
    for (const x of p.settlements ?? []) await reconcile(db, 'settlement', x.id, x)
    for (const x of p.recurring_rules ?? []) await reconcile(db, 'recurring_rule', x.id, x)
    for (const x of p.attachments ?? []) await reconcile(db, 'attachment', x.id, x)
    for (const x of p.member_prefs ?? []) await reconcile(db, 'member_prefs', x.group_id, x)
    // Groups we no longer belong to (left, or deleted membership) go away,
    // except ones created here that are still waiting to be pushed.
    const keep = new Set(p.group_ids)
    for (const g of await db.groups.toArray()) {
      if (keep.has(g.id)) continue
      const queuedCreate = await db.outbox.where('entity_id').equals(g.id).filter((e) => e.op === 'create').count()
      if (!queuedCreate) await purgeGroup(db, g.id)
    }
    if (p.fx) await db.meta.put({ key: 'fx', value: p.fx })
    await db.meta.put({ key: 'seq', value: p.seq })
  })
}

/** The cached exchange-rate table, if any. */
export async function fxTable(db: SplittrDB): Promise<FxTable | undefined> {
  return (await db.meta.get('fx'))?.value as FxTable | undefined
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
      if (document.visibilityState !== 'visible') return
      // Also (re)opens the stream if it was never started (launched hidden:
      // rAF doesn't fire in background documents) or was dropped meanwhile.
      this.connectEvents()
      this.syncSoon(0)
    })
    const fallback = setInterval(() => document.visibilityState === 'visible' && this.syncSoon(0), FALLBACK_PULL)
    this.cleanups.push(() => clearInterval(fallback))
    // Defer the initial SSE connection and sync round until after first paint
    // so cold opens don't contend with the initial render and IndexedDB read.
    const kickoff = () => {
      if (this.stopped) return
      this.connectEvents()
      this.syncSoon(50)
    }
    if (typeof requestAnimationFrame === 'function') {
      const raf = requestAnimationFrame(kickoff)
      this.cleanups.push(() => cancelAnimationFrame(raf))
    } else {
      kickoff()
    }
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
      await this.upload()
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
      const groupOf = new Map(batch.map((e) => [e.mutation_id, e.group_id]))
      const conflicts: PushResult[] = []
      const rejected: PushResult[] = []
      await db.transaction('rw', db.syncTables, async () => {
        for (const r of res.results) {
          await db.outbox.where('mutation_id').equals(r.mutation_id).delete()
          await reconcile(db, r.entity_type, r.entity_id, r.entity)
          if (r.conflict) conflicts.push(r)
          if (r.status === 'rejected') rejected.push(r)
        }
      })
      for (const r of conflicts) {
        this.cb.onConflict?.({ by: r.conflict!.by, entityType: r.entity_type, entityId: r.entity_id, groupId: groupOf.get(r.mutation_id) ?? '' })
      }
      for (const r of rejected) this.cb.onRejected?.(r.error?.message ?? 'A change could not be saved.')
    }
  }

  /**
   * Uploads photos attached on this device (SPEC §5.1). Runs after the push,
   * so the expense they belong to exists on the server.
   */
  private async upload() {
    const db = this.db
    // Fast path: avoid acquiring an exclusive rw lock on db.blobs when nothing is pending.
    const fastMeta = await db.meta.get(PENDING_BLOBS_META_KEY)
    if (Array.isArray(fastMeta?.value) && fastMeta.value.length === 0) return

    // Read and repair the index atomically so an id tracked concurrently by
    // addAttachment can't be overwritten by a stale write-back.
    const queued = await db.transaction('rw', db.meta, db.blobs, async (): Promise<AttachmentBlob[]> => {
      const meta = await db.meta.get(PENDING_BLOBS_META_KEY)
      if (Array.isArray(meta?.value)) {
        const ids = meta.value as string[]
        if (ids.length === 0) return []
        const rows = await db.blobs.bulkGet(ids)
        const live = rows.filter((b): b is AttachmentBlob => !!b && b.pending)
        if (live.length !== ids.length) {
          const liveIds = new Set(live.map((b) => b.id))
          await untrackPendingBlobs(db, ids.filter((id) => !liveIds.has(id)))
        }
        return live
      }
      // One-time backfill for databases created before pending_blobs tracking.
      const all = await db.blobs.filter((b) => b.pending).toArray()
      await db.meta.put({ key: PENDING_BLOBS_META_KEY, value: all.map((b) => b.id) })
      return all
    })
    for (const b of queued) {
      // The expense itself hasn't been pushed (e.g. rejected batch): wait.
      if (await db.outbox.where('entity_id').equals(b.expense_id).count()) continue
      let res: Response
      try {
        res = await fetch(`/api/groups/${b.group_id}/expenses/${b.expense_id}/attachments/${b.id}`, {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'Content-Type': b.blob.type || 'image/webp' },
          body: b.blob,
        })
      } catch {
        throw new ApiError(0, 'offline', "You're offline.")
      }
      if (res.status === 401) throw new ApiError(401, 'unauthorized', 'Signed out.')
      if (res.status >= 500) throw new ApiError(res.status, 'server', 'Server error.')
      const data = (await res.json().catch(() => null)) as Attachment | { error?: { message?: string } } | null
      await db.transaction('rw', db.syncTables, async () => {
        if (res.ok && data && 'id' in data) {
          await db.attachments.put(data)
          await db.blobs.update(b.id, { pending: false })
        } else {
          // Refused for good (expense deleted, too many photos…): drop it.
          await db.attachments.delete(b.id)
          await db.blobs.delete(b.id)
        }
        await untrackPendingBlobs(db, [b.id])
      })
      if (!res.ok) {
        const msg = data && 'error' in data ? data.error?.message : undefined
        this.cb.onRejected?.(msg ?? 'A photo could not be uploaded.')
      }
    }
  }

  private async pull() {
    let since = ((await this.db.meta.get('seq'))?.value as number | undefined) ?? 0
    const fx = (await fxTable(this.db))?.fetched_at ?? 0
    for (;;) {
      const p = await api<PullResult>('GET', `/api/sync/pull?since=${since}&fx=${fx}`)
      await applyPull(this.db, p)
      if (!p.has_more) return
      since = p.seq
    }
  }
}
