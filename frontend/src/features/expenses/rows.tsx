import { ArrowLeftRight, Clock, Paperclip, Repeat } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { Amount, cx } from '../../components/ui'
import type { Expense, Settlement } from '../../db/types'
import { todayISO } from '../../lib/dates'
import { formatAmount } from '../../lib/money'
import { userLocale } from '../../lib/locale'
import { CategoryTile, findCategory, type CategoryView } from './categories'

export interface Person {
  id: string
  /** Avatar seed from `avatarSeed()`: stable across groups. */
  seed: string
  name: string
  ghost?: boolean
}

const short = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
const shortYear = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

/** "SAT, JUN 14" section header for a YYYY-MM-DD date; adds the year outside the current one. */
export function dayLabel(date: string, today = todayISO()): string {
  const [y, m, d] = date.split('-').map(Number)
  return (date.slice(0, 4) === today.slice(0, 4) ? short : shortYear).format(Date.UTC(y, m - 1, d))
}

function names(ids: string[], people: Map<string, Person>, me: string | null): string {
  const n = ids.map((id) => (id === me ? 'You' : (people.get(id)?.name ?? 'Someone')))
  if (n.length <= 2) return n.join(' and ')
  return `${n.length} people`
}

/** "Ana paid €12.00" / "You paid $96.00 → €88.42" (DESIGN.md §7.6). */
export function paidLine(x: Expense, people: Map<string, Person>, me: string | null, locale = userLocale()): string {
  const who = names(x.payers.map((p) => p.member_id), people, me)
  const orig = formatAmount(x.original_amount_minor, x.original_currency, { locale }).text
  if (x.original_currency === x.base_currency) return `${who} paid ${orig}`
  return `${who} paid ${orig} → ${formatAmount(x.base_amount_minor, x.base_currency, { locale }).text}`
}

/** True when only `memberId` paid and only `memberId` has a share. */
export function isSoloExpense(x: Pick<Expense, 'payers' | 'shares'>, memberId: string): boolean {
  const payers = x.payers.filter((p) => p.amount_minor > 0)
  const shares = x.shares.filter((s) => s.amount_minor > 0)
  return payers.length === 1 && shares.length === 1 && payers[0].member_id === memberId && shares[0].member_id === memberId
}

/** My effect on an expense: paid − share (base currency); null = not involved. */
export function myEffect(x: Expense, me: string | null): number | null {
  if (!me) return null
  const paid = x.payers.find((p) => p.member_id === me)?.amount_minor
  const share = x.shares.find((s) => s.member_id === me)?.amount_minor
  if (paid === undefined && share === undefined) return null
  return (paid ?? 0) - (share ?? 0)
}

function Effect({ net, currency, soloAmount }: { net: number | null; currency: string; soloAmount?: number }) {
  if (soloAmount !== undefined) {
    return (
      <span className="flex flex-col items-end">
        <span className="text-caption text-muted">just you</span>
        <Amount minor={soloAmount} currency={currency} className="text-body-strong" />
      </span>
    )
  }
  if (net === null) return <span className="text-caption text-muted">not involved</span>
  if (net === 0) return <span className="text-caption text-muted">your share</span>
  const owed = net > 0
  return (
    <span className="flex flex-col items-end">
      <span className="text-caption text-muted">{owed ? 'you lent' : 'you owe'}</span>
      <Amount minor={Math.abs(net)} currency={currency} effect={owed ? 'owed' : 'owe'} className={cx('text-body-strong', owed ? 'text-positive' : 'text-negative')} />
    </span>
  )
}

/**
 * Swipe left to reveal Delete (DESIGN.md §7.6). Keyboard and screen reader
 * users delete from the expense sheet instead.
 */
export function SwipeRow({ children, onDelete, label }: { children: ReactNode; onDelete?: () => void; label: string }) {
  const [dx, setDx] = useState(0)
  const start = useRef<{ x: number; y: number; base: number } | null>(null)
  const swiping = useRef(false)
  if (!onDelete) return <>{children}</>
  const open = dx <= -80
  return (
    <div className="relative overflow-hidden">
      <button
        type="button"
        tabIndex={-1}
        aria-hidden={!open}
        className="absolute inset-y-0 right-0 w-20 bg-negative-soft text-body-strong text-negative"
        onClick={() => {
          setDx(0)
          onDelete()
        }}
        aria-label={`Delete ${label}`}
      >
        Delete
      </button>
      <div
        className="relative bg-surface touch-pan-y"
        style={{ transform: dx ? `translateX(${dx}px)` : undefined, transition: start.current ? 'none' : 'transform 200ms var(--ease-thumb)' }}
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse') return
          start.current = { x: e.clientX, y: e.clientY, base: dx }
          swiping.current = false
        }}
        onPointerMove={(e) => {
          const s = start.current
          if (!s) return
          const mx = e.clientX - s.x
          if (!swiping.current && Math.abs(mx) > 8 && Math.abs(mx) > Math.abs(e.clientY - s.y)) swiping.current = true
          if (swiping.current) setDx(Math.min(0, Math.max(-120, s.base + mx)))
        }}
        onPointerUp={() => {
          start.current = null
          setDx((v) => (v < -50 ? -80 : 0))
        }}
        onPointerCancel={() => {
          start.current = null
          setDx(0)
        }}
        onClickCapture={(e) => {
          if (swiping.current || dx !== 0) {
            e.stopPropagation()
            e.preventDefault()
            swiping.current = false
            setDx(0)
          }
        }}
      >
        {children}
      </div>
    </div>
  )
}

const rowCls =
  'relative flex w-full min-h-14 items-center gap-3 px-4 py-3 text-left active:bg-surface-2 transition-[background-color] duration-150'

/** Expense row (DESIGN.md §7.6). `me` = my member id; null in the guest view. */
export function ExpenseRow({ x, people, me, categories, pending, attachment, onOpen, trip, solo = false }: {
  x: Expense
  people: Map<string, Person>
  me: string | null
  categories: CategoryView[]
  pending?: boolean
  attachment?: boolean
  onOpen?: () => void
  trip?: { start: string | null; end: string | null }
  /** True in a 1-person group where every expense is solely yours. */
  solo?: boolean
}) {
  const cat = findCategory(categories, x.category_id)
  const outside = trip && ((trip.start && x.expense_date < trip.start) || (trip.end && x.expense_date > trip.end))
  const soloMine = me !== null && isSoloExpense(x, me)
  const locale = userLocale()
  const subtitle =
    solo && soloMine
      ? x.original_currency !== x.base_currency
        ? `${formatAmount(x.original_amount_minor, x.original_currency, { locale }).text} → ${formatAmount(x.base_amount_minor, x.base_currency, { locale }).text}`
        : cat.name
      : paidLine(x, people, me, locale)
  const body = (
    <>
      <CategoryTile category={cat} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1">
          <span className="truncate text-body-strong">{x.title}</span>
          {pending && <Clock size={14} strokeWidth={1.75} className="shrink-0 text-muted" aria-label="Waiting to sync" role="img" />}
          {attachment && <Paperclip size={14} strokeWidth={1.75} className="shrink-0 text-muted" aria-label="Has a photo" role="img" />}
          {x.recurring_rule_id && <Repeat size={14} strokeWidth={1.75} className="shrink-0 text-muted" aria-label="Recurring" role="img" />}
        </span>
        <span className="truncate text-subhead text-muted">
          {outside && <span className="mr-1 inline-block size-1.5 rounded-full bg-warning align-middle" aria-hidden />}
          {subtitle}
          {outside && ' · Outside trip dates'}
        </span>
      </span>
      <span className="shrink-0 text-right">
        {me === null || (solo && soloMine) ? (
          <Amount minor={x.base_amount_minor} currency={x.base_currency} className="text-body-strong" />
        ) : (
          <Effect net={myEffect(x, me)} currency={x.base_currency} soloAmount={soloMine ? x.base_amount_minor : undefined} />
        )}
      </span>
    </>
  )
  return onOpen ? (
    <button type="button" className={rowCls} onClick={onOpen}>
      {body}
    </button>
  ) : (
    <div className={rowCls}>{body}</div>
  )
}

/** A settlement in the feed: "Ola paid Marek". Never counts as spending. */
export function SettlementRow({ s, people, me, pending, onOpen }: {
  s: Settlement
  people: Map<string, Person>
  me: string | null
  pending?: boolean
  onOpen?: () => void
}) {
  const who = (id: string, cap: boolean) => (id === me ? (cap ? 'You' : 'you') : (people.get(id)?.name ?? 'Someone'))
  const body = (
    <>
      <span aria-hidden className="inline-flex size-9 shrink-0 items-center justify-center rounded-sm bg-surface-2 text-muted">
        <ArrowLeftRight size={20} strokeWidth={1.75} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1">
          <span className="truncate text-body-strong">
            {who(s.from_member_id, true)} paid {who(s.to_member_id, false)}
          </span>
          {pending && <Clock size={14} strokeWidth={1.75} className="shrink-0 text-muted" aria-label="Waiting to sync" role="img" />}
        </span>
        <span className="truncate text-subhead text-muted">
          {s.note || 'Payment'}
          {s.original_currency !== s.base_currency && ` · settles ${formatAmount(s.base_amount_minor, s.base_currency, { locale: userLocale() }).text}`}
        </span>
      </span>
      <Amount minor={s.original_amount_minor} currency={s.original_currency} className="shrink-0 text-body-strong" />
    </>
  )
  return onOpen ? (
    <button type="button" className={rowCls} onClick={onOpen}>
      {body}
    </button>
  ) : (
    <div className={rowCls}>{body}</div>
  )
}
