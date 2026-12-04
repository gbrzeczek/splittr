// Summaries and Trip Intelligence (SPEC §1.4), computed on the device from
// the local ledger so they work offline. Integer minor units only
// (AGENTS.md rule 3): amounts are summed as integers and averages use
// integer division rounded half away from zero. Settlements are payments,
// never spending, so only expenses count here (the net balance comes from
// the ledger, where payments do count).
//
// Every figure is per currency: an expense counts in the base currency it
// was locked in, and currencies are never added together.

import type { Expense, Settlement } from '../../db/types'
import { daysBetween, todayISO } from '../../lib/dates'
import { computeLedgers, netsOf } from '../groups/balance'

/** a / b rounded half away from zero (b > 0), exact for any safe integers. */
export function divRound(a: number, b: number): number {
  if (b <= 0) throw new RangeError('divisor must be positive')
  const A = BigInt(a)
  const B = BigInt(b)
  const neg = A < 0n
  const abs = neg ? -A : A
  const q = (abs * 2n + B) / (2n * B)
  return Number(neg ? -q : q)
}

/** Percentage (0–∞, floored) of part in whole, as an integer. */
export function percentOf(part: number, whole: number): number {
  if (whole <= 0) return 0
  return Number((BigInt(Math.max(0, part)) * 100n) / BigInt(whole))
}

export interface TripWindow {
  kind: 'trip' | 'household' | 'other'
  trip_start_date: string | null
  trip_end_date: string | null
}

/**
 * Trip days elapsed so far (the whole trip once it's over), or null when
 * this isn't a trip with a start date or it hasn't started yet.
 */
export function tripDaysElapsed(g: TripWindow, today = todayISO()): number | null {
  const start = g.trip_start_date
  if (g.kind !== 'trip' || !start || today < start) return null
  const last = g.trip_end_date && today > g.trip_end_date ? g.trip_end_date : today
  return daysBetween(start, last) + 1
}

/** "Day 3" when a date falls inside the trip window, else null. */
export function tripDayNumber(g: TripWindow, date: string): number | null {
  if (g.kind !== 'trip' || !g.trip_start_date || date < g.trip_start_date) return null
  if (g.trip_end_date && date > g.trip_end_date) return null
  return daysBetween(g.trip_start_date, date) + 1
}

/** Whether an expense date falls outside the trip's dates. */
export function outsideTrip(g: TripWindow, date: string): boolean {
  if (g.kind !== 'trip') return false
  return Boolean((g.trip_start_date && date < g.trip_start_date) || (g.trip_end_date && date > g.trip_end_date))
}

export interface MemberSpend {
  member_id: string
  /** Their share of expenses (what they spent). */
  spent: number
  /** What they paid out of pocket. */
  paid: number
}

export interface TimePoint {
  /** YYYY-MM-DD (daily) or YYYY-MM (monthly). */
  key: string
  total: number
  /** My share that day/month; 0 in the guest view. */
  mine: number
}

export interface CurrencySummary {
  currency: string
  /** Live expenses counted in this currency. */
  count: number
  /** Total group spend. */
  total: number
  /** My share of expenses: the hero metric. */
  spentByMe: number
  /** My cash out of pocket. */
  paidByMe: number
  /** My net balance from the ledger (payments included); 0 = settled. */
  net: number
  perExpense: number
  /** Total / people who took part in at least one expense. */
  perMember: number
  participants: number
  /** Trips: total / days elapsed, and mine. Null outside a running trip. */
  perDay: number | null
  myPerDay: number | null
  days: number | null
  /** Category id → total, largest first. */
  byCategory: Array<{ id: string | null; total: number }>
  /** Everyone with a share or payment in this currency, biggest spender first. */
  byMember: MemberSpend[]
  over: { bucket: 'day' | 'month'; points: TimePoint[] }
}

export interface SummaryInput {
  expenses: readonly Expense[]
  settlements: readonly Settlement[]
  /** Members counted in balances (not deleted). */
  memberIds: readonly string[]
  /** My member id; null in the guest view. */
  me: string | null
  group: TripWindow & { default_currency: string }
  today?: string
}

const addTo = <K>(m: Map<K, number>, k: K, v: number) => m.set(k, (m.get(k) ?? 0) + v)

function nextDay(d: string): string {
  const [y, m, day] = d.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, day + 1))
  return t.toISOString().slice(0, 10)
}

function nextMonth(k: string): string {
  const [y, m] = k.split('-').map(Number)
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
}

/**
 * Spend over time: daily for spans up to 92 days (trips, short groups),
 * monthly beyond. Days without spend are included as zeros so the burn line
 * is honest. Trips cover their days so far even before anything was spent.
 */
export function overTime(expenses: readonly Expense[], me: string | null, g: TripWindow, today = todayISO()): CurrencySummary['over'] {
  const dates = expenses.map((x) => x.expense_date).sort()
  let lo = dates[0]
  let hi = dates[dates.length - 1]
  if (g.kind === 'trip' && g.trip_start_date && today >= g.trip_start_date) {
    const last = g.trip_end_date && today > g.trip_end_date ? g.trip_end_date : today
    if (!lo || g.trip_start_date < lo) lo = g.trip_start_date
    if (!hi || last > hi) hi = last
  }
  if (!lo || !hi) return { bucket: 'day', points: [] }
  const daily = daysBetween(lo, hi) <= 92
  const key = (d: string) => (daily ? d : d.slice(0, 7))
  const total = new Map<string, number>()
  const mine = new Map<string, number>()
  for (const x of expenses) {
    addTo(total, key(x.expense_date), x.base_amount_minor)
    const s = me ? x.shares.find((e) => e.member_id === me) : undefined
    if (s) addTo(mine, key(x.expense_date), s.amount_minor)
  }
  const points: TimePoint[] = []
  for (let k = key(lo), end = key(hi); k <= end; k = daily ? nextDay(k) : nextMonth(k)) {
    points.push({ key: k, total: total.get(k) ?? 0, mine: mine.get(k) ?? 0 })
  }
  return { bucket: daily ? 'day' : 'month', points }
}

/**
 * Per-currency summaries, the group's current currency first. A currency
 * appears when it has expenses, or a non-zero balance for me.
 */
export function summarize(input: SummaryInput): CurrencySummary[] {
  const today = input.today ?? todayISO()
  const live = input.expenses.filter((x) => x.deleted_at === null)
  const ledgers = computeLedgers(input.memberIds, live, input.settlements) ?? []
  const myNets = input.me ? netsOf(ledgers, input.me) : []
  const currencies = new Set([...live.map((x) => x.base_currency), ...myNets.map((n) => n.currency)])
  const days = tripDaysElapsed(input.group, today)
  const out: CurrencySummary[] = []
  for (const currency of currencies) {
    const xs = live.filter((x) => x.base_currency === currency)
    let total = 0
    let spentByMe = 0
    let paidByMe = 0
    const cats = new Map<string | null, number>()
    const spent = new Map<string, number>()
    const paid = new Map<string, number>()
    for (const x of xs) {
      total += x.base_amount_minor
      addTo(cats, x.category_id, x.base_amount_minor)
      for (const s of x.shares) if (s.amount_minor !== 0) addTo(spent, s.member_id, s.amount_minor)
      for (const p of x.payers) if (p.amount_minor !== 0) addTo(paid, p.member_id, p.amount_minor)
    }
    if (input.me) {
      spentByMe = spent.get(input.me) ?? 0
      paidByMe = paid.get(input.me) ?? 0
    }
    const participants = spent.size
    const ids = new Set([...spent.keys(), ...paid.keys()])
    out.push({
      currency,
      count: xs.length,
      total,
      spentByMe,
      paidByMe,
      net: myNets.find((n) => n.currency === currency)?.net ?? 0,
      perExpense: xs.length ? divRound(total, xs.length) : 0,
      perMember: participants ? divRound(total, participants) : 0,
      participants,
      perDay: days ? divRound(total, days) : null,
      myPerDay: days && input.me ? divRound(spentByMe, days) : null,
      days,
      byCategory: [...cats].map(([id, t]) => ({ id, total: t })).sort((a, b) => b.total - a.total || String(a.id).localeCompare(String(b.id))),
      byMember: [...ids]
        .map((id) => ({ member_id: id, spent: spent.get(id) ?? 0, paid: paid.get(id) ?? 0 }))
        .sort((a, b) => b.spent - a.spent || b.paid - a.paid || (a.member_id < b.member_id ? -1 : 1)),
      over: overTime(xs, input.me, input.group, today),
    })
  }
  const first = input.group.default_currency
  return out.sort((a, b) => (a.currency === first ? -1 : b.currency === first ? 1 : a.currency.localeCompare(b.currency)))
}

/** Expense totals of one day, per currency (feed day headers). */
export function dayTotals(expenses: readonly Expense[]): Array<{ currency: string; total: number }> {
  const m = new Map<string, number>()
  for (const x of expenses) if (x.deleted_at === null) addTo(m, x.base_currency, x.base_amount_minor)
  return [...m].map(([currency, total]) => ({ currency, total })).sort((a, b) => a.currency.localeCompare(b.currency))
}
