import { useLiveQuery } from 'dexie-react-hooks'
import { ChevronLeft, History, RotateCcw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Button, EmptyState, ListGroup, cx, useToast } from '../../components/ui'
import { useData, useSyncStatus } from '../../db/DataProvider'
import { templateOf } from '../../db/expense'
import { restoreAttachment, setCategoryDeleted, setExpenseDeleted, setRecurringDeleted, setSettlementDeleted, updateExpense, updateSettlement } from '../../db/mutations'
import type { Attachment, Category, EntityType, Expense, RecurringRule, Settlement } from '../../db/types'
import { ApiError, api } from '../../lib/api'
import { userLocale } from '../../lib/locale'
import { formatAmount, rateInput } from '../../lib/money'
import type { GroupDetail } from '../groups/queries'
import { BUILTIN_CATEGORIES } from './categories'
import { cadenceLabel } from './recurring'

export interface ActivityEntry {
  seq: number
  entity_type: EntityType | 'group_invite'
  entity_id: string
  action: 'create' | 'update' | 'delete' | 'restore'
  actor_name: string | null
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  created_at: number
}

interface Page {
  entries: ActivityEntry[]
  next: number
}

const timeFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

const money = (minor: unknown, currency: unknown) =>
  typeof minor === 'number' && typeof currency === 'string' ? formatAmount(minor, currency, { locale: userLocale() }).text : ''

/** Human description of one audit event, with before → after details. */
export function describeEntry(e: ActivityEntry, nameOf: (memberId: string) => string, categoryName: (id: string | null) => string): { text: string; details: string[] } {
  const a = (e.after ?? e.before ?? {}) as Record<string, unknown>
  const b = (e.before ?? {}) as Record<string, unknown>
  const verb = { create: 'added', update: 'edited', delete: 'deleted', restore: 'restored' }[e.action]
  const details: string[] = []
  const diff = (label: string, f: (v: Record<string, unknown>) => string) => {
    if (e.action !== 'update' || !e.before || !e.after) return
    const x = f(b)
    const y = f(a)
    if (x !== y) details.push(`${label}: ${x || '—'} → ${y || '—'}`)
  }
  switch (e.entity_type) {
    case 'expense': {
      const t = `“${String(a.title)}”`
      diff('Title', (v) => String(v.title ?? ''))
      diff('Amount', (v) => money(v.original_amount_minor, v.original_currency))
      diff('Rate', (v) => (v.original_currency === v.base_currency ? '' : rateInput(Number(v.fx_rate_micros))))
      diff('Date', (v) => String(v.expense_date ?? ''))
      diff('Category', (v) => categoryName((v.category_id as string | null) ?? null))
      diff('Notes', (v) => String(v.notes ?? ''))
      const split = (v: Record<string, unknown>) =>
        `${v.payer_split_mode}/${v.expense_split_mode} ` +
        ((v.shares as Array<{ member_id: string; amount_minor: number }> | undefined) ?? []).map((s) => `${nameOf(s.member_id)} ${money(s.amount_minor, v.base_currency)}`).join(', ')
      if (e.action === 'update' && split(b) !== split(a)) details.push(`Split: ${split(a)}`)
      const recurring = e.action === 'create' && a.recurring_rule_id ? ' (recurring)' : ''
      return { text: `${verb} ${t} · ${money(a.base_amount_minor, a.base_currency)}${recurring}`, details }
    }
    case 'settlement': {
      diff('Amount', (v) => money(v.original_amount_minor, v.original_currency))
      diff('Settles', (v) => money(v.base_amount_minor, v.base_currency))
      diff('Date', (v) => String(v.settled_at ?? ''))
      diff('Note', (v) => String(v.note ?? ''))
      const what = `a payment: ${nameOf(String(a.from_member_id))} → ${nameOf(String(a.to_member_id))} ${money(a.original_amount_minor, a.original_currency)}`
      return { text: `${e.action === 'create' ? 'recorded' : verb} ${what}`, details }
    }
    case 'category':
      diff('Name', (v) => String(v.name ?? ''))
      return { text: `${verb} the category ${String(a.name)}`, details }
    case 'recurring_rule': {
      const t = (a.template as { title?: string } | undefined)?.title ?? 'expense'
      if (e.action === 'update' && b.active && !a.active) return { text: `paused the recurring “${t}”`, details }
      const c = cadenceLabel[a.cadence as keyof typeof cadenceLabel]?.toLowerCase() ?? ''
      return { text: `${e.action === 'create' ? 'set up' : e.action === 'delete' ? 'stopped' : verb} the recurring “${t}” ${c}`, details }
    }
    case 'attachment':
      return { text: `${e.action === 'create' ? 'attached' : e.action === 'delete' ? 'removed' : verb} a receipt photo`, details }
    case 'group_member': {
      if (e.action === 'create') return { text: `added ${String(a.display_name)}`, details }
      if (e.action === 'delete') return { text: `removed ${String(a.display_name)}`, details }
      if (e.before && !b.left_at && a.left_at) return { text: `${String(a.display_name)} left the group`, details }
      if (e.before && b.user_id == null && a.user_id) return { text: `${String(a.display_name)} joined`, details }
      diff('Name', (v) => String(v.display_name ?? ''))
      diff('Role', (v) => String(v.role ?? ''))
      return { text: `updated ${String(a.display_name)}`, details }
    }
    case 'group':
      diff('Name', (v) => String(v.name ?? ''))
      diff('Currency', (v) => String(v.default_currency ?? ''))
      diff('Dates', (v) => [v.trip_start_date, v.trip_end_date].filter(Boolean).join('–'))
      if (e.action === 'create') return { text: 'created the group', details }
      return { text: e.action === 'update' ? 'changed the group' : `${verb} the group`, details }
    case 'group_invite':
      return { text: e.action === 'create' ? 'created an invite link' : 'updated an invite link', details }
  }
  return { text: verb, details }
}

/** Activity / audit log entries (SPEC §1.5): online, with the last page kept for offline. */
export function ActivityFeed({ detail, entity = null, inSheet = false }: {
  detail: GroupDetail
  entity?: string | null
  /** True when embedded inside a Sheet (surface background, no outer page gutter). */
  inSheet?: boolean
}) {
  const { db } = useData()
  const { online, queued } = useSyncStatus()
  const toast = useToast()
  const { group, members } = detail
  const cacheKey = `activity:${group.id}`
  const cached = useLiveQuery(() => db.meta.get(cacheKey), [db, cacheKey])
  const [entries, setEntries] = useState<ActivityEntry[] | null>(null)
  const [next, setNext] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const custom = useLiveQuery(() => db.categories.where('group_id').equals(group.id).toArray(), [db, group.id], [])

  const load = useCallback(
    async (before = 0) => {
      setLoading(true)
      try {
        const p = await api<Page>('GET', `/api/groups/${group.id}/activity?limit=50${before ? `&before=${before}` : ''}`)
        setEntries((cur) => (before && cur ? [...cur, ...p.entries] : p.entries))
        setNext(p.next)
        setError(null)
        if (!before) await db.meta.put({ key: cacheKey, value: p })
      } catch (e) {
        setError(e instanceof ApiError && e.status === 0 ? "You're offline. Showing the activity saved on this device." : 'Could not load the activity.')
      } finally {
        setLoading(false)
      }
    },
    [group.id, db, cacheKey],
  )
  useEffect(() => {
    if (online && group.version > 0) void load()
  }, [online, load, group.version, queued === 0]) // reload after our writes land

  const list = entries ?? ((cached?.value as Page | undefined)?.entries ?? null)
  const byId = new Map(members.map((m) => [m.id, m.display_name]))
  const nameOf = (id: string) => byId.get(id) ?? 'someone'
  const categoryName = (id: string | null) => (id ? ([...BUILTIN_CATEGORIES, ...custom].find((c) => c.id === id)?.name ?? 'Deleted category') : 'None')

  const restore = async (e: ActivityEntry) => {
    const id = e.entity_id
    const gone = <T extends { deleted_at: number | null }>(x: T | undefined) => x && x.deleted_at !== null
    switch (e.entity_type) {
      case 'expense': {
        const x = await db.expenses.get(id)
        if (gone(x)) await setExpenseDeleted(db, x as Expense, false)
        break
      }
      case 'settlement': {
        const s = await db.settlements.get(id)
        if (gone(s)) await setSettlementDeleted(db, s as Settlement, false)
        break
      }
      case 'category': {
        const c = await db.categories.get(id)
        if (gone(c)) await setCategoryDeleted(db, c as Category, false)
        break
      }
      case 'recurring_rule': {
        const r = await db.recurring.get(id)
        if (gone(r)) await setRecurringDeleted(db, r as RecurringRule, false)
        break
      }
      case 'attachment': {
        const a = await db.attachments.get(id)
        if (gone(a)) await restoreAttachment(db, a as Attachment)
        break
      }
    }
    toast({ message: 'Restored' })
  }

  /** Puts an overwritten version back (as a new edit, so nothing is lost). */
  const restoreVersion = async (e: ActivityEntry) => {
    if (!e.before) return
    if (e.entity_type === 'expense') {
      const cur = await db.expenses.get(e.entity_id)
      if (!cur || cur.deleted_at !== null) return
      await updateExpense(db, cur, templateOf(e.before as unknown as Expense))
    } else if (e.entity_type === 'settlement') {
      const cur = await db.settlements.get(e.entity_id)
      if (!cur || cur.deleted_at !== null) return
      const b = e.before as unknown as Settlement
      await updateSettlement(db, cur, {
        from_member_id: b.from_member_id,
        to_member_id: b.to_member_id,
        original_amount_minor: b.original_amount_minor,
        original_currency: b.original_currency,
        fx_rate_micros: b.fx_rate_micros,
        base_currency: b.base_currency,
        note: b.note,
        settled_at: b.settled_at,
      })
    }
    toast({ message: 'Earlier version restored' })
  }

  const shown = (list ?? []).filter((e) => !entity || e.entity_id === entity)
  const live = useLiveQuery(async () => {
    const ids = new Set(shown.map((e) => e.entity_id))
    const out = new Set<string>()
    for (const t of [db.expenses, db.settlements, db.categories, db.recurring, db.attachments] as const) {
      for (const x of await (t as typeof db.expenses).bulkGet([...ids])) if (x && x.deleted_at !== null) out.add(x.id)
    }
    return out
  }, [db, shown.map((e) => e.entity_id).join()], new Set<string>())

  const gutter = inSheet ? undefined : 'mx-gutter'
  const items = shown.map((e) => {
    const d = describeEntry(e, nameOf, categoryName)
    const canRestore = e.action === 'delete' && live.has(e.entity_id)
    const canRevert = e.action === 'update' && (e.entity_type === 'expense' || e.entity_type === 'settlement') && !live.has(e.entity_id)
    return (
      <article
        key={e.seq}
        id={`activity-${e.seq}`}
        className={cx(
          "relative flex flex-col gap-1 px-4 py-3 not-first:before:absolute not-first:before:top-0 not-first:before:right-0 not-first:before:left-4 not-first:before:h-px not-first:before:bg-border not-first:before:content-['']",
          !inSheet && entity === e.entity_id && 'bg-accent-soft/40',
        )}
      >
        <p className="text-body">
          <span className="font-semibold">{e.actor_name ?? 'Splittr'}</span> {d.text}
        </p>
        {d.details.map((line) => (
          <p key={line} className="text-subhead text-muted">
            {line}
          </p>
        ))}
        <div className="flex items-center justify-between gap-2">
          <span className="text-caption text-muted">{timeFmt.format(e.created_at)}</span>
          {canRestore && (
            <Button size="sm" variant="secondary" icon={<RotateCcw size={16} strokeWidth={1.75} aria-hidden />} onClick={() => void restore(e)}>
              Restore
            </Button>
          )}
          {canRevert && (
            <Button size="sm" variant="ghost" onClick={() => void restoreVersion(e)}>
              Restore this version
            </Button>
          )}
        </div>
      </article>
    )
  })

  return (
    <div className="flex flex-col gap-4">
      {queued > 0 && <p className={cx(gutter, 'text-caption text-muted')}>{queued} change{queued > 1 ? 's' : ''} from this device will appear once synced.</p>}
      {error && <p className={cx(gutter, 'text-caption text-muted')}>{error}</p>}
      {list === null ? (
        loading ? null : <EmptyState icon={History} title="No activity saved" subtitle="Connect to the internet to see who changed what." />
      ) : shown.length === 0 ? (
        <EmptyState icon={History} title="Nothing here yet" subtitle={entity ? 'No recorded changes for this item yet.' : 'Changes to this group show up here.'} />
      ) : inSheet ? (
        <div className="overflow-hidden rounded-lg bg-surface-2">{items}</div>
      ) : (
        <ListGroup>{items}</ListGroup>
      )}
      {next > 0 && entries && (
        <Button variant="ghost" className={gutter} loading={loading} onClick={() => void load(next)}>
          Show older
        </Button>
      )}
    </div>
  )
}

/** Activity / audit log tab (SPEC §1.5). */
export function ActivityTab({ detail }: { detail: GroupDetail }) {
  const { db } = useData()
  const [params, setParams] = useSearchParams()
  const entity = params.get('entity')
  const { group } = detail
  const entityExpense = useLiveQuery(() => (entity ? db.expenses.get(entity) : undefined), [db, entity])
  const backToExpense = Boolean(entity && entityExpense && entityExpense.deleted_at === null)

  return (
    <div className="flex flex-col gap-4">
      <div className="mx-gutter flex items-center justify-between">
        <Link
          to={backToExpense ? `/groups/${group.id}/expenses?expense=${encodeURIComponent(entity!)}` : `/groups/${group.id}/more`}
          className="-ml-2 flex min-h-11 items-center pr-2 text-body text-accent"
        >
          <ChevronLeft size={24} strokeWidth={1.75} aria-hidden />
          {backToExpense ? 'Back to expense' : 'More'}
        </Link>
        {entity && (
          <Button variant="ghost" size="sm" onClick={() => setParams({})}>
            Show all activity
          </Button>
        )}
      </div>
      <h2 className="mx-gutter text-title">{entity ? 'History' : 'Activity'}</h2>
      <ActivityFeed detail={detail} entity={entity} />
    </div>
  )
}
