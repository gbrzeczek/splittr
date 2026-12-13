import { ChartColumn, Check, ChevronLeft, ChevronRight, Users } from 'lucide-react'
import { memo, startTransition, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { Amount, Avatar, Button, EmptyState, ListGroup, ListRow, SegmentedControl, cx } from '../../components/ui'
import { avatarChartColor } from '../../lib/avatar'
import { useIsDark } from '../../lib/theme'
import { userLocale } from '../../lib/locale'
import { formatAmount, toDecimalString } from '../../lib/money'
import { CategoryTile, rollupCategories, type CategoryView } from '../expenses/categories'
import type { Person } from '../expenses/rows'
import { percentOf, type CurrencySummary, type MemberSpend } from '../summaries/summary'

export interface ChartsProps {
  summaries: CurrencySummary[]
  categories: CategoryView[]
  people: Map<string, Person>
  /** My member id; null in the guest view. */
  me: string | null
  /** e.g. "Day 3 of 7" for trips under way. */
  tripNote?: string | null
}

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

const compactCurrencyCache = new Map<string, Intl.NumberFormat>()
function compactCurrencyFormat(locale: string, currency: string): Intl.NumberFormat {
  const key = `${locale}|${currency}`
  let f = compactCurrencyCache.get(key)
  if (!f) {
    f = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
      notation: 'compact',
      maximumFractionDigits: 1,
    })
    compactCurrencyCache.set(key, f)
  }
  return f
}

/** Compact axis label from minor units ("€1.2K"), built from an exact decimal string. */
function axisAmount(minor: number, currency: string): string {
  const major = toDecimalString(Math.round(minor), currency).split('.')[0]
  try {
    return compactCurrencyFormat(userLocale(), currency).format(major as Intl.StringNumericLiteral)
  } catch {
    return major
  }
}

const shortDateCache = new Map<string, Intl.DateTimeFormat>()
function shortDateFormat(locale: string, bucket: 'day' | 'month'): Intl.DateTimeFormat {
  const key = `${locale}|${bucket}`
  let f = shortDateCache.get(key)
  if (!f) {
    f = new Intl.DateTimeFormat(
      locale,
      bucket === 'day'
        ? { month: 'short', day: 'numeric', timeZone: 'UTC' }
        : { month: 'short', year: '2-digit', timeZone: 'UTC' },
    )
    shortDateCache.set(key, f)
  }
  return f
}

const shortDate = (key: string, bucket: 'day' | 'month') => {
  const [y, m, d] = key.split('-').map(Number)
  return shortDateFormat(userLocale(), bucket).format(Date.UTC(y, m - 1, d || 1))
}

const AXIS_TICK = { fill: 'var(--text-muted)', fontSize: 12, fontWeight: 500 } as const
const LINE_CHART_MARGIN = { top: 8, right: 12, bottom: 0, left: 0 } as const
const BAR_CHART_MARGIN = { top: 0, right: 16, bottom: 0, left: 0 } as const
const TOOLTIP_CURSOR = { stroke: 'var(--border)' } as const

function emptyMemberSpend(s: CurrencySummary, memberId: string, me: string | null): MemberSpend {
  return {
    member_id: memberId,
    spent: 0,
    paid: 0,
    net: memberId === me ? s.net : 0,
    count: 0,
    perExpense: 0,
    perDay: s.days !== null ? 0 : null,
    byCategory: [],
    over: s.over.points.map((p) => ({ key: p.key, total: 0 })),
  }
}

/**
 * Summaries and charts (SPEC §1.4, DESIGN.md §8). Everything is per
 * currency; with several, a switch picks one. A sticky person filter breaks
 * Summary, Averages, By category and Spend per day down by any member.
 * Payments are never plotted.
 */
export function ChartsTab({ summaries, categories, people, me, tripNote }: ChartsProps) {
  const [picked, setPicked] = useState<string | null>(null)
  const [selectedPerson, setSelectedPerson] = useState<string | null>(null)
  const [plotsReady, setPlotsReady] = useState(false)

  useEffect(() => {
    // Mount the heavy Recharts SVGs in an interruptible transition so the
    // filter bar, summary, averages and legends become interactive on frame 1.
    startTransition(() => setPlotsReady(true))
  }, [])

  const hasData = summaries.length > 0 && summaries.some((x) => x.count > 0)
  const s = hasData ? (summaries.find((x) => x.currency === picked) ?? summaries[0]) : null
  const name = useCallback((id: string) => (id === me ? 'You' : (people.get(id)?.name ?? 'Someone')), [me, people])

  const memberOptions = useMemo(() => {
    if (!s) return []
    return me !== null
      ? [me, ...s.byMember.map((m) => m.member_id).filter((id) => id !== me)]
      : s.byMember.map((m) => m.member_id)
  }, [s, me])

  const canFilter = memberOptions.length > 1
  const soloGroup = s !== null && !canFilter && people.size <= 1 && me !== null && s.net === 0 && s.spentByMe === s.total && s.paidByMe === s.total
  const activeMemberId = canFilter && selectedPerson !== null && memberOptions.includes(selectedPerson) ? selectedPerson : null
  const activeMember = useMemo(
    () =>
      s && activeMemberId !== null
        ? (s.byMember.find((m) => m.member_id === activeMemberId) ?? emptyMemberSpend(s, activeMemberId, me))
        : null,
    [s, activeMemberId, me],
  )

  // Defer chart card updates via React concurrent rendering so rapid person or
  // currency taps update the filter bar and summary immediately and cancel any
  // in-flight chart render.
  const deferredS = useDeferredValue(s)
  const deferredMemberId = useDeferredValue(activeMemberId)
  const chartS = deferredS ?? s
  const deferredCanFilter = useMemo(() => {
    if (!chartS) return false
    const count = me !== null
      ? 1 + chartS.byMember.filter((m) => m.member_id !== me).length
      : chartS.byMember.length
    return count > 1
  }, [chartS, me])
  const deferredValidMemberId = useMemo(() => {
    if (!chartS || !deferredCanFilter || deferredMemberId === null) return null
    if (deferredMemberId === me) return me
    return chartS.byMember.some((m) => m.member_id === deferredMemberId) ? deferredMemberId : null
  }, [chartS, deferredCanFilter, deferredMemberId, me])
  const deferredMember = useMemo(
    () =>
      chartS && deferredValidMemberId !== null
        ? (chartS.byMember.find((m) => m.member_id === deferredValidMemberId) ?? emptyMemberSpend(chartS, deferredValidMemberId, me))
        : null,
    [chartS, deferredValidMemberId, me],
  )
  const deferredSoloGroup =
    chartS !== null && !deferredCanFilter && people.size <= 1 && me !== null && chartS.net === 0 && chartS.spentByMe === chartS.total && chartS.paidByMe === chartS.total
  const deferredName = deferredMember ? name(deferredMember.member_id) : null
  const deferredIsMe = deferredMember !== null && deferredMember.member_id === me

  const selectFromMemberChart = useCallback((id: string | null) => {
    setSelectedPerson(id)
    if (id !== null && typeof window !== 'undefined') {
      window.scrollTo?.({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' })
    }
  }, [])

  if (!s || !chartS) {
    return <EmptyState icon={ChartColumn} title="No spending yet" subtitle="Charts appear once the group has expenses." />
  }
  const c = s.currency
  const locale = userLocale()
  const activeName = activeMember ? name(activeMember.member_id) : null
  const isMe = activeMember !== null && activeMember.member_id === me

  return (
    <div className="flex flex-col gap-6">
      {summaries.length > 1 && (
        <div className="mx-gutter flex flex-col gap-2">
          <SegmentedControl label="Currency" value={c} onChange={setPicked} options={summaries.map((x) => ({ value: x.currency, label: x.currency }))} />
          <p className="px-4 text-caption text-muted">Expenses count in the currency the group had when they were added. Currencies are never added together.</p>
        </div>
      )}

      {canFilter && (
        <PersonFilterBar
          memberIds={memberOptions}
          selectedId={activeMemberId}
          onSelect={setSelectedPerson}
          name={name}
          people={people}
        />
      )}

      {activeMember === null ? (
        <>
          <ListGroup header="Summary">
            <ListRow title="Total spent" subtitle={`${s.count} ${s.count === 1 ? 'expense' : 'expenses'}`} trailing={<Amount minor={s.total} currency={c} className="text-body-strong" />} />
            {me !== null && !soloGroup && (
              <>
                <ListRow title="Spent by me" subtitle="My share of expenses" trailing={<Amount minor={s.spentByMe} currency={c} className="text-body-strong" />} />
                <ListRow title="Paid by me" subtitle="Out of my pocket" trailing={<Amount minor={s.paidByMe} currency={c} className="text-body-strong" />} />
                <ListRow
                  title="Net balance"
                  subtitle="Payments included"
                  trailing={<NetText net={s.net} currency={c} self />}
                />
              </>
            )}
          </ListGroup>

          <ListGroup header="Averages" footer={soloGroup ? undefined : 'Payments between members never count as spending.'}>
            <ListRow title="Per expense" trailing={<Amount minor={s.perExpense} currency={c} className="text-body-strong" />} />
            {!soloGroup && (
              <ListRow title="Per person" subtitle={`Among ${s.participants} ${s.participants === 1 ? 'person' : 'people'} in the splits`} trailing={<Amount minor={s.perMember} currency={c} className="text-body-strong" />} />
            )}
            {s.perDay !== null && (
              <ListRow
                title="Per day"
                subtitle={[tripNote ?? `${s.days} ${s.days === 1 ? 'day' : 'days'} of the trip`, !soloGroup && s.myPerDay !== null ? `you ${formatAmount(s.myPerDay, c, { locale }).text} / day` : null].filter(Boolean).join(' · ')}
                trailing={<Amount minor={s.perDay} currency={c} className="text-body-strong" />}
              />
            )}
          </ListGroup>
        </>
      ) : (
        <>
          <ListGroup header={`Summary · ${activeName}`}>
            <ListRow
              title={isMe ? 'Spent by me' : `Spent by ${activeName}`}
              subtitle={
                activeMember.count === 0
                  ? 'No expenses in split'
                  : `${activeMember.count} ${activeMember.count === 1 ? 'expense' : 'expenses'} · ${percentOf(activeMember.spent, s.total)}% of group`
              }
              trailing={<Amount minor={activeMember.spent} currency={c} className="text-body-strong" />}
            />
            <ListRow
              title={isMe ? 'Paid by me' : `Paid by ${activeName}`}
              subtitle={isMe ? 'Out of my pocket' : 'Out of pocket'}
              trailing={<Amount minor={activeMember.paid} currency={c} className="text-body-strong" />}
            />
            <ListRow
              title="Net balance"
              subtitle="Payments included"
              trailing={<NetText net={activeMember.net} currency={c} self={isMe} />}
            />
          </ListGroup>

          <ListGroup header={`Averages · ${activeName}`} footer="Payments between members never count as spending.">
            <ListRow
              title="Per expense"
              subtitle={activeMember.count > 0 ? `Across ${activeMember.count} ${activeMember.count === 1 ? 'expense' : 'expenses'}` : 'No expenses in split'}
              trailing={<Amount minor={activeMember.perExpense} currency={c} className="text-body-strong" />}
            />
            {activeMember.perDay !== null && (
              <ListRow
                title="Per day"
                subtitle={[tripNote ?? `${s.days} ${s.days === 1 ? 'day' : 'days'} of the trip`, s.perDay !== null ? `group ${formatAmount(s.perDay, c, { locale }).text} / day` : null].filter(Boolean).join(' · ')}
                trailing={<Amount minor={activeMember.perDay} currency={c} className="text-body-strong" />}
              />
            )}
          </ListGroup>
        </>
      )}

      <CategoryChart s={chartS} categories={categories} person={deferredMember} personName={deferredName} isMe={deferredIsMe} plotsReady={plotsReady} />
      <OverTimeChart s={chartS} me={me} person={deferredMember} personName={deferredName} personSeed={deferredMember ? (people.get(deferredMember.member_id)?.seed ?? deferredMember.member_id) : null} solo={deferredSoloGroup} plotsReady={plotsReady} />
      {!deferredSoloGroup && (
        <MemberChart s={chartS} name={name} people={people} selectedId={deferredValidMemberId} onSelect={selectFromMemberChart} canFilter={deferredCanFilter} plotsReady={plotsReady} />
      )}
    </div>
  )
}

function NetText({ net, currency, self }: { net: number; currency: string; self: boolean }) {
  if (net === 0) return <span className="text-body text-muted">Settled up</span>
  return (
    <span className={net > 0 ? 'text-body-strong text-positive' : 'text-body-strong text-negative'}>
      <Amount minor={Math.abs(net)} currency={currency} effect={net > 0 ? 'owed' : 'owe'} />{' '}
      {net > 0 ? (self ? 'owed to you' : 'is owed') : self ? 'you owe' : 'owes'}
    </span>
  )
}

/**
 * Sticky horizontal avatar-pill bar for scoping charts to Everyone or one member.
 * Sticks directly under the collapsed NavBar so you can compare people while
 * viewing any chart without scrolling back up.
 */
function PersonFilterBar({
  memberIds,
  selectedId,
  onSelect,
  name,
  people,
}: {
  memberIds: string[]
  selectedId: string | null
  onSelect: (id: string | null) => void
  name: (id: string) => string
  people: Map<string, Person>
}) {
  const sentinelRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const [stuck, setStuck] = useState(false)

  const values: Array<string | null> = [null, ...memberIds]
  const activeIdx = Math.max(0, values.indexOf(selectedId))
  const prevActiveIdx = useRef(activeIdx)

  useEffect(() => {
    const check = () => {
      const s = sentinelRef.current
      const b = barRef.current
      if (!s || !b) return
      setStuck(s.getBoundingClientRect().top < b.getBoundingClientRect().top - 1)
    }
    check()
    window.addEventListener('scroll', check, { passive: true })
    window.addEventListener('resize', check, { passive: true })
    return () => {
      window.removeEventListener('scroll', check)
      window.removeEventListener('resize', check)
    }
  }, [])

  useEffect(() => {
    if (prevActiveIdx.current === activeIdx) return
    prevActiveIdx.current = activeIdx
    const scroller = scrollerRef.current
    const item = itemRefs.current[activeIdx]
    if (!scroller || !item) return
    // Only scroll the horizontal strip when the selected pill is clipped:
    // calling scrollIntoView on iOS Safari can also trigger vertical scroll
    // animations that swallow subsequent taps.
    const sRect = scroller.getBoundingClientRect()
    const iRect = item.getBoundingClientRect()
    if (sRect.width === 0 || iRect.width === 0) return
    const pad = 16
    let nextLeft: number | null = null
    if (iRect.left < sRect.left + pad) {
      nextLeft = Math.max(0, scroller.scrollLeft - (sRect.left + pad - iRect.left))
    } else if (iRect.right > sRect.right - pad) {
      nextLeft = scroller.scrollLeft + (iRect.right - (sRect.right - pad))
    }
    if (nextLeft === null) return
    if (typeof scroller.scrollTo === 'function') {
      scroller.scrollTo({ left: nextLeft, behavior: reducedMotion() ? 'auto' : 'smooth' })
    } else {
      scroller.scrollLeft = nextLeft
    }
  }, [activeIdx])

  const onKey = (e: KeyboardEvent) => {
    const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!delta) return
    e.preventDefault()
    const next = (activeIdx + delta + values.length) % values.length
    onSelect(values[next])
    itemRefs.current[next]?.focus()
  }

  return (
    <>
      <div ref={sentinelRef} className="-mb-6 h-0" aria-hidden />
      <div
        ref={barRef}
        className={cx(
          'sticky top-[calc(var(--navbar-top)+var(--navbar-h))] z-20 -mb-2 transition-[background-color,box-shadow] duration-200',
          stuck ? 'glass-bar' : 'bg-bg',
        )}
      >
        <div
          ref={scrollerRef}
          role="radiogroup"
          aria-label="Filter charts by person"
          onKeyDown={onKey}
          className="flex gap-2 overflow-x-auto px-gutter py-2 [scrollbar-width:none]"
        >
          {values.map((id, i) => {
            const active = id === selectedId
            const person = id ? people.get(id) : undefined
            const label = id === null ? 'Everyone' : name(id)
            return (
              <button
                key={id ?? '__all__'}
                ref={(el) => {
                  itemRefs.current[i] = el
                }}
                type="button"
                role="radio"
                aria-checked={active}
                tabIndex={active ? 0 : -1}
                onClick={() => onSelect(id)}
                className={cx(
                  "press touch-manipulation relative inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-full pl-1.5 pr-3.5 text-chip transition-colors duration-200 after:absolute after:inset-x-0 after:-inset-y-1 after:content-['']",
                  active
                    ? 'border-[1.5px] border-accent bg-accent-soft font-semibold text-on-accent-soft'
                    : 'border border-border bg-surface text-muted',
                )}
              >
                {id === null ? (
                  <span
                    aria-hidden
                    className={cx(
                      'inline-flex size-6 shrink-0 items-center justify-center rounded-full',
                      active ? 'bg-accent text-on-accent' : 'bg-surface-2 text-muted',
                    )}
                  >
                    <Users size={14} strokeWidth={2} />
                  </span>
                ) : (
                  <Avatar seed={person?.seed ?? id} name={person?.name ?? '?'} ghost={person?.ghost} size={24} />
                )}
                <span className="max-w-36 truncate">{label}</span>
              </button>
            )
          })}
        </div>
      </div>
    </>
  )
}

/** A chart card with a "Show as table" toggle, so color is never the only key. */
function ChartCard({ title, chart, table }: { title: string; chart: ReactNode; table?: ReactNode }) {
  const [asTable, setAsTable] = useState(false)
  const showingTable = asTable && table !== undefined
  return (
    <section className="mx-gutter" aria-label={title}>
      <div className="mb-2 flex items-center justify-between px-4">
        <h2 className="text-label text-muted">{title}</h2>
        {table !== undefined && (
          <Button variant="ghost" size="sm" className="-mr-3.5" onClick={() => setAsTable((v) => !v)} aria-pressed={showingTable}>
            {showingTable ? 'Show chart' : 'Show as table'}
          </Button>
        )}
      </div>
      <div className="overflow-hidden rounded-lg bg-surface">{showingTable ? table : chart}</div>
    </section>
  )
}

function TooltipBox({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-0.5 rounded-md border border-border bg-surface px-3 py-2 text-caption text-fg shadow-popover tabular-nums">{children}</div>
}

interface ValueRow {
  key: string
  leading: ReactNode
  label: string
  sub?: string
  value: ReactNode
  active?: boolean
  /** Trailing iOS disclosure chevron for drilldown rows (only when clickable). */
  chevron?: boolean
  /** Optional swatch dot color matching a donut slice in subcategory drilldown. */
  swatch?: string
  onClick?: () => void
}

/** Legend/table rows: name and value, always as text. */
function ValueRows({ rows }: { rows: ValueRow[] }) {
  return (
    <ul>
      {rows.map((r) => {
        const inner = (
          <>
            {r.leading}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex items-center gap-1.5">
                {r.swatch && (
                  <span
                    aria-hidden
                    className="size-2 shrink-0 rounded-full"
                    style={{ background: r.swatch }}
                  />
                )}
                <span className={cx('truncate text-body', r.active && 'font-semibold')}>{r.label}</span>
                {r.active && <Check size={15} strokeWidth={2.25} className="shrink-0 text-on-accent-soft" aria-hidden />}
              </span>
              {r.sub && <span className="text-caption text-muted">{r.sub}</span>}
            </span>
            <span className="shrink-0 text-body-strong">{r.value}</span>
            {r.chevron && <ChevronRight size={16} strokeWidth={1.75} aria-hidden className="shrink-0 text-muted" />}
          </>
        )
        return (
          <li
            key={r.key}
            className="relative not-first:before:absolute not-first:before:top-0 not-first:before:right-0 not-first:before:left-4 not-first:before:h-px not-first:before:bg-border not-first:before:content-['']"
          >
            {r.onClick ? (
              <button
                type="button"
                onClick={r.onClick}
                aria-pressed={r.chevron ? undefined : r.active}
                className={cx(
                  'press touch-manipulation flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left transition-colors',
                  r.active && 'bg-accent-soft',
                )}
              >
                {inner}
              </button>
            ) : (
              <div className="flex min-h-11 items-center gap-3 px-4 py-2">{inner}</div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** Tonal shade ramp for subcategory slices that share the same base category color. */
const SUB_SHADE_PCTS = [100, 74, 54, 38, 26] as const

function subcategorySliceColors(subs: ReadonlyArray<{ cat: CategoryView }>): string[] {
  const seenByColor = new Map<string, number>()
  return subs.map((s) => {
    const idx = seenByColor.get(s.cat.color) ?? 0
    seenByColor.set(s.cat.color, idx + 1)
    const pct = SUB_SHADE_PCTS[idx % SUB_SHADE_PCTS.length]
    return pct === 100
      ? `var(--cat-${s.cat.color})`
      : `color-mix(in srgb, var(--cat-${s.cat.color}) ${pct}%, var(--surface))`
  })
}

const CategoryChart = memo(function CategoryChart({
  s,
  categories,
  person,
  personName,
  isMe,
  plotsReady,
}: {
  s: CurrencySummary
  categories: CategoryView[]
  person: MemberSpend | null
  personName: string | null
  isMe: boolean
  plotsReady: boolean
}) {
  const title = person ? `By category · ${personName}` : 'By category'
  const activeTotal = person ? person.spent : s.total
  const activeCats = person ? person.byCategory : s.byCategory
  const [drillId, setDrillId] = useState<string | null>(null)
  const rolled = useMemo(() => rollupCategories(activeCats, categories), [activeCats, categories])
  const drilled = useMemo(
    () => (drillId ? (rolled.find((d) => d.parent.id === drillId && d.subcategories.length > 0) ?? null) : null),
    [drillId, rolled],
  )

  if (activeCats.length === 0 || activeTotal === 0) {
    return (
      <ChartCard
        title={title}
        chart={
          <p className="px-4 py-8 text-center text-subhead text-muted">
            {person === null
              ? `No spending in ${s.currency} yet.`
              : isMe
                ? "You don't have a share in any expenses here."
                : `${personName} doesn't have a share in any expenses here.`}
          </p>
        }
      />
    )
  }

  const locale = userLocale()
  const totalClassFor = (minor: number) => {
    const len = formatAmount(minor, s.currency, { locale }).text.length
    return len > 11 ? 'text-headline font-extrabold' : len > 8 ? 'text-title font-extrabold' : 'text-amount-chart'
  }

  if (drilled) {
    const sliceColors = subcategorySliceColors(drilled.subcategories)
    const showSwatches = drilled.subcategories.length > 1
    const subRows: ValueRow[] = drilled.subcategories.map((sub, idx) => {
      const ofParent = percentOf(sub.total, drilled.total)
      const ofTotal = percentOf(sub.total, activeTotal)
      return {
        key: `${drilled.parent.id}::${sub.isDirect ? '__direct__' : sub.cat.id}`,
        leading: <CategoryTile category={sub.cat} size={32} />,
        label: sub.isDirect ? `General ${drilled.parent.name}` : sub.cat.name,
        swatch: showSwatches ? sliceColors[idx] : undefined,
        sub:
          drilled.total < activeTotal
            ? `${ofParent}% of ${drilled.parent.name} · ${ofTotal}% of ${person ? personName : 'total'}`
            : `${ofParent}%`,
        value: <Amount minor={sub.total} currency={s.currency} />,
      }
    })
    const header = (
      <div className="flex items-center justify-between gap-3 border-b border-border pr-4 pl-2">
        <button
          type="button"
          onClick={() => setDrillId(null)}
          className="press flex min-h-11 items-center gap-0.5 px-2 text-body text-link"
        >
          <ChevronLeft size={20} strokeWidth={1.75} aria-hidden />
          All categories
        </button>
        <span className="flex min-w-0 items-center gap-2">
          <CategoryTile category={drilled.parent} size={28} />
          <span className="truncate text-body-strong">{drilled.parent.name}</span>
        </span>
      </div>
    )
    const pieData = drilled.subcategories.map((sub, idx) => ({
      key: sub.isDirect ? '__direct__' : sub.cat.id,
      name: sub.isDirect ? `General ${drilled.parent.name}` : sub.cat.name,
      total: sub.total,
      fill: sliceColors[idx],
    }))
    return (
      <ChartCard
        title={title}
        table={
          <div className="animate-screen-in">
            {header}
            <ValueRows rows={subRows} />
          </div>
        }
        chart={
          <div className="animate-screen-in">
            {header}
            <div className="relative h-64 w-full py-2" aria-hidden>
              {plotsReady && (
                <div className="size-full motion-safe:animate-fade-in">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={pieData} dataKey="total" nameKey="name" innerRadius="74%" outerRadius="92%" stroke="var(--surface)" strokeWidth={2} isAnimationActive={false} startAngle={90} endAngle={-270}>
                        {pieData.map((d) => (
                          <Cell key={d.key} fill={d.fill} style={{ fill: d.fill }} />
                        ))}
                      </Pie>
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-0.5 px-8 text-center">
                <span className="max-w-full truncate text-label text-muted">{drilled.parent.name}</span>
                <Amount minor={drilled.total} currency={s.currency} className={totalClassFor(drilled.total)} />
                {drilled.total < activeTotal && (
                  <span className="text-caption text-muted">{percentOf(drilled.total, activeTotal)}% of {person ? personName : 'total'}</span>
                )}
              </div>
            </div>
            <ValueRows rows={subRows} />
          </div>
        }
      />
    )
  }

  const rows: ValueRow[] = rolled.map((d) => {
    const hasSubs = d.subcategories.length > 0
    const subCount = d.subcategories.filter((x) => !x.isDirect).length
    return {
      key: d.parent.id,
      leading: <CategoryTile category={d.parent} size={32} />,
      label: d.parent.name,
      sub: hasSubs ? `${percentOf(d.total, activeTotal)}% · ${subCount} ${subCount === 1 ? 'subcategory' : 'subcategories'}` : `${percentOf(d.total, activeTotal)}%`,
      value: <Amount minor={d.total} currency={s.currency} />,
      chevron: hasSubs,
      onClick: hasSubs ? () => setDrillId(d.parent.id) : undefined,
    }
  })

  return (
    <ChartCard
      title={title}
      table={<ValueRows rows={rows} />}
      chart={
        <>
          <div className="relative h-64 w-full py-2" aria-hidden>
            {plotsReady && (
              <div className="size-full motion-safe:animate-fade-in">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={rolled}
                      dataKey="total"
                      nameKey="parent.name"
                      innerRadius="74%"
                      outerRadius="92%"
                      stroke="var(--surface)"
                      strokeWidth={2}
                      isAnimationActive={false}
                      startAngle={90}
                      endAngle={-270}
                      onClick={(_, idx) => {
                        const target = rolled[idx]
                        if (target && target.subcategories.length > 0) setDrillId(target.parent.id)
                      }}
                    >
                      {rolled.map((d) => (
                        <Cell
                          key={d.parent.id}
                          fill={`var(--cat-${d.parent.color})`}
                          style={{
                            fill: `var(--cat-${d.parent.color})`,
                            cursor: d.subcategories.length > 0 ? 'pointer' : 'default',
                          }}
                        />
                      ))}
                    </Pie>
                  </PieChart>
                </ResponsiveContainer>
              </div>
            )}
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-0.5 px-8 text-center">
              <span className="max-w-full truncate text-label text-muted">{person ? personName : 'Total'}</span>
              <Amount minor={activeTotal} currency={s.currency} className={totalClassFor(activeTotal)} />
            </div>
          </div>
          <ValueRows rows={rows} />
        </>
      }
    />
  )
})

const OverTimeChart = memo(function OverTimeChart({
  s,
  me,
  person,
  personName,
  personSeed,
  solo = false,
  plotsReady,
}: {
  s: CurrencySummary
  me: string | null
  person: MemberSpend | null
  personName: string | null
  personSeed: string | null
  solo?: boolean
  plotsReady: boolean
}) {
  const { bucket, points } = s.over
  const baseTitle = bucket === 'day' ? 'Spend per day' : 'Spend per month'
  const title = person ? `${baseTitle} · ${personName}` : baseTitle
  const locale = userLocale()
  const formatAxis = useCallback((v: number) => axisAmount(v, s.currency), [s.currency])

  const personData = useMemo(
    () =>
      person
        ? person.over.map((p, i) => ({
            key: p.key,
            label: shortDate(p.key, bucket),
            total: p.total,
            groupTotal: points[i]?.total ?? 0,
          }))
        : null,
    [person, points, bucket],
  )
  const groupData = useMemo(
    () => (person ? null : points.map((p) => ({ ...p, label: shortDate(p.key, bucket) }))),
    [person, points, bucket],
  )

  const dark = useIsDark()
  const personColor = personSeed ? avatarChartColor(personSeed, dark) : 'var(--accent)'
  const personLastIdx = personData ? personData.length - 1 : -1
  const groupLastIdx = groupData ? groupData.length - 1 : -1

  const renderPersonDot = useCallback(
    (d: { cx?: number; cy?: number; index?: number }) =>
      d.index === personLastIdx && d.cx !== undefined && d.cy !== undefined ? (
        <circle key="end" cx={d.cx} cy={d.cy} r={5} fill={personColor} stroke="var(--surface)" strokeWidth={2} />
      ) : null,
    [personLastIdx, personColor],
  )
  const renderGroupDot = useCallback(
    (d: { cx?: number; cy?: number; index?: number }) =>
      d.index === groupLastIdx && d.cx !== undefined && d.cy !== undefined ? (
        <circle key="end" cx={d.cx} cy={d.cy} r={5} fill="var(--accent)" stroke="var(--surface)" strokeWidth={2} />
      ) : null,
    [groupLastIdx],
  )

  if (person !== null && personData !== null) {
    if (person.spent === 0) {
      return (
        <ChartCard
          title={title}
          chart={
            <p className="px-4 py-8 text-center text-subhead text-muted">
              {bucket === 'day' ? 'No daily spending to plot.' : 'No monthly spending to plot.'}
            </p>
          }
        />
      )
    }
    const gradId = `burnFill-${(personSeed ?? '').replace(/[^a-zA-Z0-9-]/g, '')}`
    const peak = personData.reduce((a, p) => (p.total > a.total ? p : a), personData[0] ?? { key: '', label: '', total: 0, groupTotal: 0 })
    const legend: ValueRow[] = [
      {
        key: person.member_id,
        leading: <span aria-hidden className="h-0.5 w-5 shrink-0 rounded-full" style={{ backgroundColor: personColor }} />,
        label: personName ?? 'Someone',
        sub: person.perDay !== null ? 'Average per trip day' : 'Share of expenses',
        value: person.perDay !== null ? <Amount minor={person.perDay} currency={s.currency} /> : <Amount minor={person.spent} currency={s.currency} />,
      },
    ]
    const table = (
      <ValueRows
        rows={[...personData].reverse().filter((p) => p.total !== 0).map((p) => ({
          key: p.key,
          leading: null,
          label: p.label,
          sub: p.groupTotal !== p.total ? `of ${formatAmount(p.groupTotal, s.currency, { locale }).text} group` : undefined,
          value: <Amount minor={p.total} currency={s.currency} />,
        }))}
      />
    )
    return (
      <ChartCard
        title={title}
        table={table}
        chart={
          <>
            <div className="h-52 w-full px-2 pt-4" aria-hidden>
              {plotsReady && (
                <div className="size-full motion-safe:animate-fade-in">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={personData} margin={LINE_CHART_MARGIN}>
                      <defs>
                        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={personColor} stopOpacity={0.14} />
                          <stop offset="100%" stopColor={personColor} stopOpacity={0.14} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid vertical={false} stroke="var(--border)" />
                      <XAxis dataKey="label" axisLine={false} tickLine={false} tick={AXIS_TICK} minTickGap={16} />
                      <YAxis width={48} axisLine={false} tickLine={false} allowDecimals={false} tick={AXIS_TICK} tickFormatter={formatAxis} />
                      <Tooltip
                        cursor={TOOLTIP_CURSOR}
                        content={({ active, payload }) => {
                          const p = active ? (payload?.[0]?.payload as (typeof personData)[number] | undefined) : undefined
                          if (!p) return null
                          return (
                            <TooltipBox>
                              <span className="text-muted">{p.label}</span>
                              <span>
                                {personName} <Amount minor={p.total} currency={s.currency} />
                              </span>
                              {p.groupTotal !== p.total && (
                                <span className="text-muted">
                                  Group <Amount minor={p.groupTotal} currency={s.currency} />
                                </span>
                              )}
                            </TooltipBox>
                          )
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="total"
                        stroke={personColor}
                        strokeWidth={2}
                        fill={`url(#${gradId})`}
                        isAnimationActive={false}
                        dot={renderPersonDot}
                        activeDot={{ r: 4, fill: personColor, stroke: 'var(--surface)', strokeWidth: 2 }}
                      />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
            <ValueRows rows={legend} />
            {peak.total > 0 && (
              <p className="px-4 pb-3 text-caption text-muted">
                Biggest {bucket === 'day' ? 'day' : 'month'}: {peak.label} · {formatAmount(peak.total, s.currency, { locale }).text}
              </p>
            )}
          </>
        }
      />
    )
  }

  if (points.length === 0 || s.total === 0 || groupData === null) {
    return (
      <ChartCard
        title={title}
        chart={
          <p className="px-4 py-8 text-center text-subhead text-muted">
            {bucket === 'day' ? 'No daily spending to plot.' : 'No monthly spending to plot.'}
          </p>
        }
      />
    )
  }

  const myTotal = points.reduce((a, p) => a + p.mine, 0)
  const peak = points.reduce((a, p) => (p.total > a.total ? p : a), points[0] ?? { key: '', total: 0, mine: 0 })
  const showMineOverlay = me !== null && !solo
  const legend: ValueRow[] = [
    { key: 'group', leading: <span aria-hidden className="h-0.5 w-5 shrink-0 rounded-full bg-accent" />, label: solo ? 'Spent' : 'Group', sub: s.perDay !== null ? 'Average per trip day' : undefined, value: s.perDay !== null ? <Amount minor={s.perDay} currency={s.currency} /> : <Amount minor={s.total} currency={s.currency} /> },
    ...(showMineOverlay
      ? [{ key: 'me', leading: <span aria-hidden className="h-0 w-5 shrink-0 border-t-2 border-dashed border-muted" />, label: 'You', sub: s.myPerDay !== null ? 'Average per trip day' : undefined, value: s.myPerDay !== null ? <Amount minor={s.myPerDay} currency={s.currency} /> : <Amount minor={myTotal} currency={s.currency} /> }]
      : []),
  ]
  const table = (
    <ValueRows
      rows={[...points].reverse().filter((p) => p.total !== 0).map((p) => ({
        key: p.key,
        leading: null,
        label: shortDate(p.key, bucket),
        sub: showMineOverlay && p.mine !== 0 ? `You ${formatAmount(p.mine, s.currency, { locale }).text}` : undefined,
        value: <Amount minor={p.total} currency={s.currency} />,
      }))}
    />
  )
  return (
    <ChartCard
      title={title}
      table={table}
      chart={
        <>
          <div className="h-52 w-full px-2 pt-4" aria-hidden>
            {plotsReady && (
              <div className="size-full motion-safe:animate-fade-in">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={groupData} margin={LINE_CHART_MARGIN}>
                    <defs>
                      <linearGradient id="burnFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.12} />
                        <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.12} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid vertical={false} stroke="var(--border)" />
                    <XAxis dataKey="label" axisLine={false} tickLine={false} tick={AXIS_TICK} minTickGap={16} />
                    <YAxis width={48} axisLine={false} tickLine={false} allowDecimals={false} tick={AXIS_TICK} tickFormatter={formatAxis} />
                    <Tooltip
                      cursor={TOOLTIP_CURSOR}
                      content={({ active, payload }) => {
                        const p = active ? (payload?.[0]?.payload as (typeof groupData)[number] | undefined) : undefined
                        if (!p) return null
                        return (
                          <TooltipBox>
                            <span className="text-muted">{p.label}</span>
                            <span>
                              {solo ? 'Spent' : 'Group'} <Amount minor={p.total} currency={s.currency} />
                            </span>
                            {showMineOverlay && (
                              <span>
                                You <Amount minor={p.mine} currency={s.currency} />
                              </span>
                            )}
                          </TooltipBox>
                        )
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="total"
                      stroke="var(--accent)"
                      strokeWidth={2}
                      fill="url(#burnFill)"
                      isAnimationActive={false}
                      dot={renderGroupDot}
                      activeDot={{ r: 4, fill: 'var(--accent)', stroke: 'var(--surface)', strokeWidth: 2 }}
                    />
                    {showMineOverlay && <Line type="monotone" dataKey="mine" stroke="var(--text-muted)" strokeWidth={2} strokeDasharray="4 4" dot={false} isAnimationActive={false} />}
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
          <ValueRows rows={legend} />
          {peak.total > 0 && (
            <p className="px-4 pb-3 text-caption text-muted">
              Biggest {bucket === 'day' ? 'day' : 'month'}: {shortDate(peak.key, bucket)} · {formatAmount(peak.total, s.currency, { locale }).text}
            </p>
          )}
        </>
      }
    />
  )
})

const MemberChart = memo(function MemberChart({
  s,
  name,
  people,
  selectedId,
  onSelect,
  canFilter,
  plotsReady,
}: {
  s: CurrencySummary
  name: (id: string) => string
  people: Map<string, Person>
  selectedId: string | null
  onSelect: (id: string | null) => void
  canFilter: boolean
  plotsReady: boolean
}) {
  const dark = useIsDark()
  const data = useMemo(
    () =>
      s.byMember
        .filter((m) => m.spent !== 0)
        .map((m) => ({ ...m, label: name(m.member_id), color: avatarChartColor(people.get(m.member_id)?.seed ?? m.member_id, dark) })),
    [s.byMember, name, people, dark],
  )
  const locale = userLocale()
  const rows: ValueRow[] = s.byMember.map((m) => {
    const active = selectedId === m.member_id
    return {
      key: m.member_id,
      leading: <Avatar seed={people.get(m.member_id)?.seed ?? m.member_id} name={people.get(m.member_id)?.name ?? '?'} ghost={people.get(m.member_id)?.ghost} size={32} />,
      label: name(m.member_id),
      sub: `Paid ${formatAmount(m.paid, s.currency, { locale }).text}`,
      value: <Amount minor={m.spent} currency={s.currency} />,
      active,
      onClick: canFilter ? () => onSelect(active ? null : m.member_id) : undefined,
    }
  })
  return (
    <ChartCard
      title="By person"
      table={<ValueRows rows={rows} />}
      chart={
        <>
          <div className="w-full px-2 pt-3" style={{ height: Math.max(80, data.length * 40 + 16) }} aria-hidden>
            {plotsReady && (
              <div className="size-full motion-safe:animate-fade-in">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data} layout="vertical" margin={BAR_CHART_MARGIN} barCategoryGap="40%">
                    <CartesianGrid horizontal={false} vertical={false} />
                    <XAxis type="number" hide />
                    <YAxis type="category" dataKey="label" width={84} axisLine={false} tickLine={false} tick={AXIS_TICK} />
                    <Bar
                      dataKey="spent"
                      radius={[0, 4, 4, 0]}
                      isAnimationActive={false}
                      className={canFilter ? 'cursor-pointer' : undefined}
                      onClick={(entry) => {
                        if (!canFilter) return
                        const item = entry as { member_id?: string; payload?: { member_id?: string } } | undefined
                        const id = item?.member_id ?? item?.payload?.member_id
                        if (id) onSelect(id === selectedId ? null : id)
                      }}
                    >
                      {data.map((d) => {
                        const dimmed = selectedId !== null && d.member_id !== selectedId
                        return (
                          <Cell
                            key={d.member_id}
                            fill={d.color}
                            fillOpacity={dimmed ? 0.32 : 1}
                            style={{ fill: d.color, fillOpacity: dimmed ? 0.32 : 1 }}
                          />
                        )
                      })}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
          <p className="px-4 pt-1 pb-2 text-caption text-muted">
            {canFilter
              ? selectedId
                ? `Viewing ${name(selectedId)} · tap again to show everyone.`
                : 'What each person spent: their share of expenses. Tap a person to filter.'
              : 'What each person spent: their share of expenses.'}
          </p>
          <ValueRows rows={rows} />
        </>
      }
    />
  )
})
