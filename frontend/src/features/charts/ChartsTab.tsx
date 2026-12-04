import { ChartColumn } from 'lucide-react'
import { useState, type ReactNode } from 'react'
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
import { Amount, Avatar, Button, EmptyState, ListGroup, ListRow, SegmentedControl } from '../../components/ui'
import { avatarColorIndex } from '../../lib/hash'
import { userLocale } from '../../lib/locale'
import { formatAmount, toDecimalString } from '../../lib/money'
import { CategoryTile, findCategory, type CategoryView } from '../expenses/categories'
import type { Person } from '../expenses/rows'
import { percentOf, type CurrencySummary } from '../summaries/summary'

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

/** Compact axis label from minor units ("€1.2K"), built from an exact decimal string. */
function axisAmount(minor: number, currency: string): string {
  const major = toDecimalString(Math.round(minor), currency).split('.')[0]
  try {
    return new Intl.NumberFormat(userLocale(), { style: 'currency', currency, currencyDisplay: 'narrowSymbol', notation: 'compact', maximumFractionDigits: 1 }).format(major as Intl.StringNumericLiteral)
  } catch {
    return major
  }
}

const shortDate = (key: string, bucket: 'day' | 'month') => {
  const [y, m, d] = key.split('-').map(Number)
  return new Intl.DateTimeFormat(userLocale(), bucket === 'day' ? { month: 'short', day: 'numeric', timeZone: 'UTC' } : { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(Date.UTC(y, m - 1, d || 1))
}

/**
 * Summaries and charts (SPEC §1.4, DESIGN.md §8). Everything is per
 * currency; with several, a switch picks one. Payments are never plotted.
 */
export function ChartsTab({ summaries, categories, people, me, tripNote }: ChartsProps) {
  const [picked, setPicked] = useState<string | null>(null)
  if (summaries.length === 0 || summaries.every((s) => s.count === 0)) {
    return <EmptyState icon={ChartColumn} title="No spending yet" subtitle="Charts appear once the group has expenses." />
  }
  const s = summaries.find((x) => x.currency === picked) ?? summaries[0]
  const c = s.currency
  const name = (id: string) => (id === me ? 'You' : (people.get(id)?.name ?? 'Someone'))
  const locale = userLocale()
  return (
    <div className="flex flex-col gap-6">
      {summaries.length > 1 && (
        <div className="mx-gutter flex flex-col gap-2">
          <SegmentedControl label="Currency" value={c} onChange={setPicked} options={summaries.map((x) => ({ value: x.currency, label: x.currency }))} />
          <p className="px-4 text-caption text-muted">Expenses count in the currency the group had when they were added. Currencies are never added together.</p>
        </div>
      )}

      <ListGroup header="Summary">
        <ListRow title="Total spent" subtitle={`${s.count} ${s.count === 1 ? 'expense' : 'expenses'}`} trailing={<Amount minor={s.total} currency={c} className="text-body-strong" />} />
        {me !== null && (
          <>
            <ListRow title="Spent by me" subtitle="My share of expenses" trailing={<Amount minor={s.spentByMe} currency={c} className="text-body-strong" />} />
            <ListRow title="Paid by me" subtitle="Out of my pocket" trailing={<Amount minor={s.paidByMe} currency={c} className="text-body-strong" />} />
            <ListRow
              title="Net balance"
              subtitle="Payments included"
              trailing={
                s.net === 0 ? (
                  <span className="text-body text-muted">Settled up</span>
                ) : (
                  <span className={s.net > 0 ? 'text-body-strong text-positive' : 'text-body-strong text-negative'}>
                    <Amount minor={s.net} currency={c} signed effect={s.net > 0 ? 'owed' : 'owe'} /> {s.net > 0 ? 'owed to you' : 'you owe'}
                  </span>
                )
              }
            />
          </>
        )}
      </ListGroup>

      <ListGroup header="Averages" footer="Payments between members never count as spending.">
        <ListRow title="Per expense" trailing={<Amount minor={s.perExpense} currency={c} className="text-body-strong" />} />
        <ListRow title="Per person" subtitle={`Among ${s.participants} ${s.participants === 1 ? 'person' : 'people'} in the splits`} trailing={<Amount minor={s.perMember} currency={c} className="text-body-strong" />} />
        {s.perDay !== null && (
          <ListRow
            title="Per day"
            subtitle={[tripNote ?? `${s.days} ${s.days === 1 ? 'day' : 'days'} of the trip`, s.myPerDay !== null ? `you ${formatAmount(s.myPerDay, c, { locale }).text} / day` : null].filter(Boolean).join(' · ')}
            trailing={<Amount minor={s.perDay} currency={c} className="text-body-strong" />}
          />
        )}
      </ListGroup>

      <CategoryChart s={s} categories={categories} />
      <OverTimeChart s={s} me={me} />
      <MemberChart s={s} name={name} people={people} />
    </div>
  )
}

/** A chart card with a "Show as table" toggle, so color is never the only key. */
function ChartCard({ title, chart, table }: { title: string; chart: ReactNode; table: ReactNode }) {
  const [asTable, setAsTable] = useState(false)
  return (
    <section className="mx-gutter" aria-label={title}>
      <div className="mb-2 flex items-center justify-between px-4">
        <h2 className="text-label uppercase text-muted">{title}</h2>
        <Button variant="ghost" size="sm" className="-mr-3.5" onClick={() => setAsTable((v) => !v)} aria-pressed={asTable}>
          {asTable ? 'Show chart' : 'Show as table'}
        </Button>
      </div>
      <div className="overflow-hidden rounded-lg bg-surface">{asTable ? table : chart}</div>
    </section>
  )
}

function TooltipBox({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-0.5 rounded-md border border-border bg-surface px-3 py-2 text-caption text-fg shadow-popover tabular-nums">{children}</div>
}

/** Legend/table rows: name and value, always as text. */
function ValueRows({ rows }: { rows: Array<{ key: string; leading: ReactNode; label: string; sub?: string; value: ReactNode }> }) {
  return (
    <ul>
      {rows.map((r) => (
        <li key={r.key} className="relative flex min-h-11 items-center gap-3 px-4 py-2 not-first:before:absolute not-first:before:top-0 not-first:before:right-0 not-first:before:left-4 not-first:before:h-px not-first:before:bg-border not-first:before:content-['']">
          {r.leading}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-body">{r.label}</span>
            {r.sub && <span className="text-caption text-muted">{r.sub}</span>}
          </span>
          <span className="shrink-0 text-body-strong">{r.value}</span>
        </li>
      ))}
    </ul>
  )
}

function CategoryChart({ s, categories }: { s: CurrencySummary; categories: CategoryView[] }) {
  const data = s.byCategory.map((b) => ({ ...b, cat: findCategory(categories, b.id) }))
  const rows = data.map((d) => ({
    key: String(d.id),
    leading: <CategoryTile category={d.cat} size={32} />,
    label: d.cat.name,
    sub: `${percentOf(d.total, s.total)}%`,
    value: <Amount minor={d.total} currency={s.currency} />,
  }))
  const anim = !reducedMotion()
  const totalLen = formatAmount(s.total, s.currency, { locale: userLocale() }).text.length
  const totalClass = totalLen > 11 ? 'text-headline font-extrabold' : totalLen > 8 ? 'text-title font-extrabold' : 'text-amount-chart'
  return (
    <ChartCard
      title="By category"
      table={<ValueRows rows={rows} />}
      chart={
        <>
          <div className="relative h-64 w-full py-2" aria-hidden>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={data} dataKey="total" nameKey="cat.name" innerRadius="74%" outerRadius="92%" stroke="var(--surface)" strokeWidth={2} isAnimationActive={anim} startAngle={90} endAngle={-270}>
                  {data.map((d) => (
                    <Cell key={String(d.id)} fill={`var(--cat-${d.cat.color})`} style={{ fill: `var(--cat-${d.cat.color})` }} />
                  ))}
                </Pie>
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-0.5 px-8 text-center">
              <span className="text-label uppercase text-muted">Total</span>
              <Amount minor={s.total} currency={s.currency} className={totalClass} />
            </div>
          </div>
          <ValueRows rows={rows} />
        </>
      }
    />
  )
}

function OverTimeChart({ s, me }: { s: CurrencySummary; me: string | null }) {
  const { bucket, points } = s.over
  const data = points.map((p) => ({ ...p, label: shortDate(p.key, bucket) }))
  const myTotal = points.reduce((a, p) => a + p.mine, 0)
  const peak = points.reduce((a, p) => (p.total > a.total ? p : a), points[0] ?? { key: '', total: 0, mine: 0 })
  const anim = !reducedMotion()
  const legend = [
    { key: 'group', leading: <span aria-hidden className="h-0.5 w-5 shrink-0 rounded-full bg-accent" />, label: 'Group', sub: s.perDay !== null ? 'Average per trip day' : undefined, value: s.perDay !== null ? <Amount minor={s.perDay} currency={s.currency} /> : <Amount minor={s.total} currency={s.currency} /> },
    ...(me !== null
      ? [{ key: 'me', leading: <span aria-hidden className="h-0 w-5 shrink-0 border-t-2 border-dashed border-muted" />, label: 'You', sub: s.myPerDay !== null ? 'Average per trip day' : undefined, value: s.myPerDay !== null ? <Amount minor={s.myPerDay} currency={s.currency} /> : <Amount minor={myTotal} currency={s.currency} /> }]
      : []),
  ]
  const table = (
    <ValueRows
      rows={[...points].reverse().filter((p) => p.total !== 0).map((p) => ({
        key: p.key,
        leading: null,
        label: shortDate(p.key, bucket),
        sub: me !== null && p.mine !== 0 ? `You ${formatAmount(p.mine, s.currency, { locale: userLocale() }).text}` : undefined,
        value: <Amount minor={p.total} currency={s.currency} />,
      }))}
    />
  )
  return (
    <ChartCard
      title={bucket === 'day' ? 'Spend per day' : 'Spend per month'}
      table={table}
      chart={
        <>
          <div className="h-52 w-full px-2 pt-4" aria-hidden>
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                <defs>
                  <linearGradient id="burnFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.12} />
                    <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.12} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: 'var(--text-muted)', fontSize: 12, fontWeight: 500 }} minTickGap={16} />
                <YAxis width={48} axisLine={false} tickLine={false} allowDecimals={false} tick={{ fill: 'var(--text-muted)', fontSize: 12, fontWeight: 500 }} tickFormatter={(v: number) => axisAmount(v, s.currency)} />
                <Tooltip
                  cursor={{ stroke: 'var(--border)' }}
                  content={({ active, payload }) => {
                    const p = active ? (payload?.[0]?.payload as (typeof data)[number] | undefined) : undefined
                    if (!p) return null
                    return (
                      <TooltipBox>
                        <span className="text-muted">{p.label}</span>
                        <span>
                          Group <Amount minor={p.total} currency={s.currency} />
                        </span>
                        {me !== null && (
                          <span>
                            You <Amount minor={p.mine} currency={s.currency} />
                          </span>
                        )}
                      </TooltipBox>
                    )
                  }}
                />
                <Area type="monotone" dataKey="total" stroke="var(--accent)" strokeWidth={2} fill="url(#burnFill)" isAnimationActive={anim}
                  dot={(d: { cx?: number; cy?: number; index?: number }) =>
                    d.index === data.length - 1 && d.cx !== undefined && d.cy !== undefined ? (
                      <circle key="end" cx={d.cx} cy={d.cy} r={5} fill="var(--accent)" stroke="var(--surface)" strokeWidth={2} />
                    ) : (
                      <g key={`d${d.index}`} />
                    )
                  }
                  activeDot={{ r: 4, fill: 'var(--accent)', stroke: 'var(--surface)', strokeWidth: 2 }} />
                {me !== null && <Line type="monotone" dataKey="mine" stroke="var(--text-muted)" strokeWidth={2} strokeDasharray="4 4" dot={false} isAnimationActive={anim} />}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <ValueRows rows={legend} />
          {peak.total > 0 && (
            <p className="px-4 pb-3 text-caption text-muted">
              Biggest {bucket === 'day' ? 'day' : 'month'}: {shortDate(peak.key, bucket)} · {formatAmount(peak.total, s.currency, { locale: userLocale() }).text}
            </p>
          )}
        </>
      }
    />
  )
}

function MemberChart({ s, name, people }: { s: CurrencySummary; name: (id: string) => string; people: Map<string, Person> }) {
  const data = s.byMember.filter((m) => m.spent !== 0).map((m) => ({ ...m, label: name(m.member_id), color: `var(--avatar-${avatarColorIndex(m.member_id)})` }))
  const anim = !reducedMotion()
  const rows = s.byMember.map((m) => ({
    key: m.member_id,
    leading: <Avatar id={m.member_id} name={people.get(m.member_id)?.name ?? '?'} ghost={people.get(m.member_id)?.ghost} size={32} />,
    label: name(m.member_id),
    sub: `Paid ${formatAmount(m.paid, s.currency, { locale: userLocale() }).text}`,
    value: <Amount minor={m.spent} currency={s.currency} />,
  }))
  return (
    <ChartCard
      title="By person"
      table={<ValueRows rows={rows} />}
      chart={
        <>
          <div className="w-full px-2 pt-3" style={{ height: Math.max(80, data.length * 40 + 16) }} aria-hidden>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} layout="vertical" margin={{ top: 0, right: 16, bottom: 0, left: 0 }} barCategoryGap="40%">
                <CartesianGrid horizontal={false} vertical={false} />
                <XAxis type="number" hide />
                <YAxis type="category" dataKey="label" width={84} axisLine={false} tickLine={false} tick={{ fill: 'var(--text-muted)', fontSize: 12, fontWeight: 500 }} />
                <Bar dataKey="spent" radius={[0, 4, 4, 0]} isAnimationActive={anim}>
                  {data.map((d) => (
                    <Cell key={d.member_id} fill={d.color} style={{ fill: d.color }} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <p className="px-4 pt-1 text-caption text-muted">What each person spent: their share of expenses.</p>
          <ValueRows rows={rows} />
        </>
      }
    />
  )
}
