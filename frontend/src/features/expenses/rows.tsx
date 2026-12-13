import { ArrowLeftRight, Clock, Paperclip, Repeat, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Amount, cx } from '../../components/ui'
import { isContextMenuOpen } from '../../components/ui/ContextMenu'
import type { Expense, Settlement } from '../../db/types'
import { todayISO } from '../../lib/dates'
import { formatAmount } from '../../lib/money'
import { userLocale } from '../../lib/locale'
import { haptic, prefersReducedMotion } from '../../lib/platform'
import { isSwipeBackActive } from '../../lib/swipeBack'
import { CategoryTile, findCategory, type CategoryView } from './categories'

export interface Person {
  id: string
  /** Avatar seed from `avatarSeed()`: stable across groups. */
  seed: string
  name: string
  ghost?: boolean
}

export interface SwipeAction {
  label: string
  icon: ReactNode
  tone?: 'accent' | 'positive'
  onAction: () => void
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

const REVEAL_W = 88
const OPEN_THRESHOLD = 46
const COLLAPSE_MS = 210
/** Ignore swipes starting this close to either viewport edge so OS/PWA back gestures win. */
const EDGE_GUARD_PX = 40
const OVERPULL_CAP = 40

function isNearViewportEdge(clientX: number): boolean {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 0
  return clientX < EDGE_GUARD_PX || (vw > 0 && clientX > vw - EDGE_GUARD_PX)
}

/** Rubber-band resistance when pulling left past the Delete reveal width. */
function rubberBandDelete(raw: number): number {
  if (raw >= -REVEAL_W) return raw
  const over = -raw - REVEAL_W
  return -(REVEAL_W + (over * OVERPULL_CAP) / (over + OVERPULL_CAP))
}

// Coordinate open swipe rows so only one row stays open at a time.
let activeSwipeClose: (() => void) | null = null

/**
 * Native-feeling two-sided swipe row (DESIGN.md §7.6):
 * - Swipe left to reveal Delete (tap to delete; rubber-bands past the reveal
 *   width with no full-swipe delete so back gestures never delete by accident).
 * - Optional swipe right for a quick leading action (e.g. Duplicate, Record).
 * - Ignores drags starting near the viewport edges or while interactive
 *   swipe-back is active so system and PWA back swipes never collide with rows.
 * - Updates GPU `translate3d` directly on DOM refs (zero React re-renders per
 *   touch frame) so swipes run at full display refresh rate (60–120Hz).
 * - Auto-closes when another row is swiped or the page scrolls.
 * Keyboard and screen reader users access the same actions via sheets/buttons.
 */
export function SwipeRow({
  children,
  onDelete,
  leadingAction,
  label,
}: {
  children: ReactNode
  onDelete?: () => void
  leadingAction?: SwipeAction
  label: string
}) {
  const [openSide, setOpenSide] = useState<'delete' | 'lead' | null>(null)
  const outerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const deleteBgRef = useRef<HTMLButtonElement>(null)
  const leadBgRef = useRef<HTMLButtonElement>(null)
  const leadContentRef = useRef<HTMLSpanElement>(null)

  const dxRef = useRef(0)
  const armedRef = useRef<'lead' | null>(null)
  const committedRef = useRef(false)
  const suppressClickRef = useRef(false)
  const collapseTimerRef = useRef<number | null>(null)
  const gestureRef = useRef<{
    id: number
    startX: number
    startY: number
    base: number
    width: number
    lock: 'pending' | 'horizontal' | 'vertical'
  } | null>(null)

  const onDeleteRef = useRef(onDelete)
  onDeleteRef.current = onDelete
  const leadingRef = useRef(leadingAction)
  leadingRef.current = leadingAction

  const paintOffset = useCallback((x: number, armed: 'lead' | null, animate: boolean) => {
    dxRef.current = x
    const el = contentRef.current
    if (el) {
      el.style.transition = animate ? 'transform 240ms var(--ease-sheet)' : 'none'
      el.style.willChange = animate ? '' : 'transform'
      el.style.transform = x === 0 ? '' : `translate3d(${x}px, 0, 0)`
    }
    const delBg = deleteBgRef.current
    if (delBg) {
      const show = x < -0.5
      delBg.style.opacity = show ? '1' : '0'
      delBg.style.pointerEvents = show ? 'auto' : 'none'
      delBg.dataset.armed = 'false'
    }
    const leadBg = leadBgRef.current
    if (leadBg) {
      const show = x > 0.5
      leadBg.style.opacity = show ? '1' : '0'
      leadBg.style.pointerEvents = show ? 'auto' : 'none'
      leadBg.dataset.armed = armed === 'lead' ? 'true' : 'false'
    }
    const leadInner = leadContentRef.current
    if (leadInner) {
      leadInner.style.transform = armed === 'lead' ? 'scale(1.08)' : ''
    }
  }, [])

  const snapClosed = useCallback(() => {
    armedRef.current = null
    paintOffset(0, null, true)
    setOpenSide(null)
    if (activeSwipeClose === snapClosed) activeSwipeClose = null
  }, [paintOffset])

  useEffect(() => {
    return () => {
      if (activeSwipeClose === snapClosed) activeSwipeClose = null
      if (collapseTimerRef.current !== null) window.clearTimeout(collapseTimerRef.current)
    }
  }, [snapClosed])

  // Close an open swipe row as soon as the user scrolls.
  useEffect(() => {
    if (!openSide) return
    const onScroll = () => snapClosed()
    window.addEventListener('scroll', onScroll, { passive: true, capture: true })
    return () => window.removeEventListener('scroll', onScroll, { capture: true })
  }, [openSide, snapClosed])

  if (!onDelete && !leadingAction) return <>{children}</>

  const commitDelete = () => {
    const fn = onDeleteRef.current
    if (!fn || committedRef.current) return
    committedRef.current = true
    haptic.warning()
    if (activeSwipeClose === snapClosed) activeSwipeClose = null
    setOpenSide(null)

    const outer = outerRef.current
    const content = contentRef.current
    if (prefersReducedMotion() || !outer || !content) {
      fn()
      return
    }

    const h = outer.offsetHeight
    content.style.transition = `transform ${COLLAPSE_MS}ms var(--ease-sheet)`
    content.style.transform = 'translate3d(-100%, 0, 0)'
    if (deleteBgRef.current) {
      deleteBgRef.current.dataset.armed = 'true'
      deleteBgRef.current.style.opacity = '1'
    }
    outer.style.height = `${h}px`
    outer.style.pointerEvents = 'none'
    // Force height start frame so CSS transitions smoothly to 0.
    void outer.offsetHeight
    outer.style.transition = `height ${COLLAPSE_MS}ms var(--ease-sheet), opacity ${COLLAPSE_MS}ms ease-out`
    outer.style.height = '0px'
    outer.style.opacity = '0'

    collapseTimerRef.current = window.setTimeout(() => {
      collapseTimerRef.current = null
      fn()
    }, COLLAPSE_MS)
  }

  const commitLead = () => {
    const action = leadingRef.current
    if (!action) return
    snapClosed()
    action.onAction()
  }

  const leadTone = leadingAction?.tone ?? 'accent'
  const leadClasses =
    leadTone === 'positive'
      ? 'bg-positive-soft text-positive data-[armed=true]:bg-positive data-[armed=true]:text-on-accent'
      : 'bg-accent-soft text-on-accent-soft data-[armed=true]:bg-accent data-[armed=true]:text-on-accent'

  return (
    <div ref={outerRef} className="relative overflow-hidden">
      {leadingAction && (
        <button
          ref={leadBgRef}
          type="button"
          tabIndex={-1}
          aria-hidden={openSide !== 'lead'}
          aria-label={`${leadingAction.label} ${label}`}
          data-armed="false"
          style={{ opacity: 0, pointerEvents: 'none' }}
          className={cx(
            'absolute inset-0 flex items-center justify-start transition-colors duration-150',
            leadClasses,
          )}
          onClick={commitLead}
        >
          <span
            ref={leadContentRef}
            className="flex w-[88px] flex-col items-center justify-center gap-0.5 text-caption font-semibold transition-transform duration-150 ease-spring"
          >
            {leadingAction.icon}
            <span>{leadingAction.label}</span>
          </span>
        </button>
      )}
      {onDelete && (
        <button
          ref={deleteBgRef}
          type="button"
          tabIndex={-1}
          aria-hidden={openSide !== 'delete'}
          aria-label={`Delete ${label}`}
          data-armed="false"
          style={{ opacity: 0, pointerEvents: 'none' }}
          className="absolute inset-0 flex items-center justify-end bg-negative-soft text-negative transition-colors duration-150 data-[armed=true]:bg-negative data-[armed=true]:text-on-accent"
          onClick={commitDelete}
        >
          <span className="flex w-[88px] flex-col items-center justify-center gap-0.5 text-caption font-semibold">
            <Trash2 size={18} strokeWidth={1.75} aria-hidden />
            <span>Delete</span>
          </span>
        </button>
      )}
      <div
        ref={contentRef}
        className="relative bg-surface touch-pan-y"
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse' || committedRef.current) return
          if (isSwipeBackActive() || isNearViewportEdge(e.clientX)) return
          gestureRef.current = {
            id: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            base: dxRef.current,
            width: Math.max(240, outerRef.current?.offsetWidth || 360),
            lock: 'pending',
          }
          suppressClickRef.current = false
        }}
        onPointerMove={(e) => {
          const g = gestureRef.current
          if (!g || g.id !== e.pointerId || g.lock === 'vertical') return
          if (isContextMenuOpen() || isSwipeBackActive()) {
            if (g.lock === 'horizontal') snapClosed()
            gestureRef.current = null
            return
          }
          const mx = e.clientX - g.startX
          const my = e.clientY - g.startY

          if (g.lock === 'pending') {
            if (Math.abs(my) > 8 && Math.abs(my) > Math.abs(mx)) {
              g.lock = 'vertical'
              return
            }
            if (Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my) * 1.4) {
              g.lock = 'horizontal'
              suppressClickRef.current = true
              if (activeSwipeClose && activeSwipeClose !== snapClosed) activeSwipeClose()
              e.currentTarget.setPointerCapture?.(e.pointerId)
            } else {
              return
            }
          }

          let raw = g.base + mx
          if (!onDelete && raw < 0) raw = 0
          if (!leadingAction && raw > 0) raw = 0
          const offset = raw < 0 ? rubberBandDelete(raw) : Math.min(g.width, raw)

          const leadFull = Math.max(135, Math.min(200, g.width * 0.42))
          const nextArmed: 'lead' | null = leadingAction && offset >= leadFull ? 'lead' : null

          if (nextArmed !== armedRef.current) {
            if (nextArmed !== null) haptic.snap()
            else haptic.tick()
            armedRef.current = nextArmed
          }
          paintOffset(offset, nextArmed, false)
        }}
        onPointerUp={(e) => {
          const g = gestureRef.current
          if (!g || g.id !== e.pointerId) return
          gestureRef.current = null
          if (g.lock !== 'horizontal') return

          const x = dxRef.current
          const armed = armedRef.current
          if (armed === 'lead') {
            commitLead()
            return
          }
          if (onDelete && x <= -OPEN_THRESHOLD) {
            paintOffset(-REVEAL_W, null, true)
            setOpenSide('delete')
            activeSwipeClose = snapClosed
            return
          }
          if (leadingAction && x >= OPEN_THRESHOLD) {
            paintOffset(REVEAL_W, null, true)
            setOpenSide('lead')
            activeSwipeClose = snapClosed
            return
          }
          snapClosed()
        }}
        onPointerCancel={(e) => {
          if (gestureRef.current?.id !== e.pointerId) return
          gestureRef.current = null
          snapClosed()
        }}
        onClickCapture={(e) => {
          if (suppressClickRef.current || dxRef.current !== 0) {
            e.stopPropagation()
            e.preventDefault()
            suppressClickRef.current = false
            snapClosed()
          }
        }}
      >
        {children}
      </div>
    </div>
  )
}

const rowCls =
  'relative flex w-full min-h-14 items-center gap-3 px-4 py-3 text-left pressed:bg-surface-2 transition-[background-color] duration-150'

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
