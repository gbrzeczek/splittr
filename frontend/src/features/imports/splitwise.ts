// Lossless Splitwise JSON import (SPEC §1.4).
//
// Reads either a multi-group bundle (`{ groups: [...] }`) or a raw single-group
// Splitwise API response (`{ expenses: [...] }` from /api/v3.0/get_expenses).
// Unlike Splitwise's CSV export—which only contains net balances and silently
// misattributes multi-payer and self-paid expenses—the JSON carries each
// person's exact `paid_share` and `owed_share`.
//
// Everything runs on the device with integer/BigInt minor-unit math only, so
// imports work offline.

import { minorUnits, validCurrency } from '../../ledger'
import type { GroupKind } from '../../db/types'

export class SplitwiseFormatError extends Error {}

export interface SwPerson {
  /** Stable key within the file (Splitwise numeric user_id as string, else name). */
  key: string
  /** Display name built from first_name + last_name. */
  name: string
}

export interface SwShareRaw {
  personKey: string
  /** Exact decimal strings as exported by Splitwise. */
  paid: string
  owed: string
}

export interface SwExpenseRaw {
  /** 1-based index within the group's expenses array, for messages. */
  index: number
  id: string
  date: string
  title: string
  notes: string
  category: string
  cost: string
  currency: string
  /** True for Splitwise payments and debt_consolidation ("Settle all balances"). */
  payment: boolean
  users: SwShareRaw[]
}

export interface SwGroup {
  id: string
  name: string
  kind: GroupKind
  /** Most frequent valid expense currency in this group, or null. */
  defaultCurrency: string | null
  /** People who appear in this group's members or live expenses. */
  people: SwPerson[]
  expenses: SwExpenseRaw[]
  /** Expected per-currency balances per personKey, from `members[].balance` when present. */
  expectedBalances: Map<string, Map<string, string>>
  /** Items in this group that couldn't be read at all. */
  problems: Array<{ index: number; label: string; reason: string }>
}

export interface SwFile {
  /** Splitwise key of the exporting account, when present in the JSON. */
  currentUserKey: string | null
  /** All distinct people across all groups (stable order). */
  people: SwPerson[]
  groups: SwGroup[]
}

const MAX_TITLE = 120
const MAX_NOTES = 1000
const MAX_PAYMENT_NOTE = 200
const MAX_NAME = 64

/** Truncates a string to at most `max` Unicode code points (matching Go utf8.RuneCountInString). */
export function clampRunes(s: string, max: number): string {
  const chars = [...s]
  return chars.length <= max ? s : chars.slice(0, max).join('')
}

const cleanOneLine = (s: string, max: number) => clampRunes(s.replace(/\s+/g, ' ').trim(), max)

interface ParsedDecimal {
  neg: boolean
  /** Magnitude as an integer in units of 10^-fracLen. */
  digits: bigint
  fracLen: number
}

function parseDecimal(raw: unknown): ParsedDecimal | null {
  const text = typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : typeof raw === 'string' ? raw.trim() : ''
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text)
  if (!m) return null
  const frac = m[3] ?? ''
  const digits = BigInt((m[2] + frac).replace(/^0+(?=\d)/, '') || '0')
  return { neg: m[1] === '-' && digits !== 0n, digits, fracLen: frac.length }
}

function divRoundHalfAway(num: bigint, den: bigint): bigint {
  const neg = num < 0n
  const abs = neg ? -num : num
  let q = abs / den
  const r = abs % den
  if (2n * r >= den) q += 1n
  return neg ? -q : q
}

/**
 * Parses a decimal string into integer minor units of `currency` without
 * floating point, rounding half away from zero when Splitwise exports extra
 * decimal places (e.g. ISK has 0 ISO minor units, yet Splitwise exports `.67`).
 */
export function parseMinorRounded(raw: unknown, currency: string): { value: number; rounded: boolean } | null {
  const d = parseDecimal(raw)
  if (!d) return null
  const scale = minorUnits(currency)
  let scaled: bigint
  let rounded = false
  if (d.fracLen <= scale) {
    scaled = d.digits * 10n ** BigInt(scale - d.fracLen)
  } else {
    const den = 10n ** BigInt(d.fracLen - scale)
    rounded = d.digits % den !== 0n
    scaled = divRoundHalfAway(d.digits, den)
  }
  const signed = d.neg ? -scaled : scaled
  if (signed > BigInt(Number.MAX_SAFE_INTEGER) || signed < BigInt(Number.MIN_SAFE_INTEGER)) return null
  return { value: Number(signed), rounded }
}

/**
 * Scales non-negative decimal amounts into integer minor units that sum
 * exactly to `targetTotal`, using Largest Remainder (Hamilton) when Splitwise
 * has finer decimals than the currency's ISO minor units (e.g. ISK).
 * Returns null if any amount is invalid/negative or the raw sum disagrees with
 * `targetTotal` by more than 1 minor unit (or any unit when exact).
 */
function scalePartsToTotal(
  entries: Array<{ key: string; raw: string }>,
  currency: string,
  targetTotal: number,
): { parts: Array<{ key: string; amount: number }>; rounded: boolean } | null {
  const scale = minorUnits(currency)
  const parsed: Array<{ key: string; d: ParsedDecimal }> = []
  let maxExtra = 0
  for (const e of entries) {
    const d = parseDecimal(e.raw)
    if (!d || d.neg) return null
    if (d.fracLen > scale) maxExtra = Math.max(maxExtra, d.fracLen - scale)
    parsed.push({ key: e.key, d })
  }
  const den = 10n ** BigInt(maxExtra)
  const scaled = parsed.map(({ key, d }) => {
    const shift = scale + maxExtra - d.fracLen
    return { key, num: d.digits * 10n ** BigInt(shift) }
  })

  // Aggregate duplicate keys (e.g. two Splitwise users mapped to one Splittr member).
  const byKey = new Map<string, bigint>()
  for (const s of scaled) {
    byKey.set(s.key, (byKey.get(s.key) ?? 0n) + s.num)
  }
  const combined = [...byKey.entries()].filter(([, v]) => v > 0n)
  if (combined.length === 0) return null

  const totalNum = combined.reduce((a, [, v]) => a + v, 0n)
  const targetNum = BigInt(targetTotal) * den
  const diff = totalNum >= targetNum ? totalNum - targetNum : targetNum - totalNum

  if (maxExtra === 0) {
    if (diff !== 0n) return null
    return {
      parts: combined.map(([key, v]) => ({ key, amount: Number(v) })),
      rounded: false,
    }
  }

  // Splitwise's own fractional sums can drift by a fraction of a minor unit.
  if (diff > den) return null

  const rounded = combined.some(([, v]) => v % den !== 0n)
  const items = combined.map(([key, v], idx) => ({
    key,
    idx,
    floor: Number(v / den),
    rem: v % den,
  }))
  let sum = items.reduce((a, x) => a + x.floor, 0)
  const delta = targetTotal - sum
  if (delta > 0) {
    // Largest remainders get +1 each (ties broken by original order).
    const order = [...items].sort((a, b) => (a.rem === b.rem ? a.idx - b.idx : a.rem > b.rem ? -1 : 1))
    for (let i = 0; i < delta; i++) order[i % order.length].floor += 1
  } else if (delta < 0) {
    // Smallest remainders with floor > 0 give back 1 each.
    const order = [...items].filter((x) => x.floor > 0).sort((a, b) => (a.rem === b.rem ? a.idx - b.idx : a.rem < b.rem ? -1 : 1))
    let rem = -delta
    for (const item of order) {
      if (rem === 0) break
      if (item.floor > 0) {
        item.floor -= 1
        rem -= 1
      }
    }
    if (rem > 0) return null
  }
  const parts = items.filter((x) => x.floor > 0).map((x) => ({ key: x.key, amount: x.floor }))
  if (parts.reduce((a, p) => a + p.amount, 0) !== targetTotal) return null
  return { parts, rounded }
}

// Splitwise categories → Splittr built-in category ids.
const CATEGORY_MAP: Record<string, string> = {
  'dining out': 'food', 'food and drink': 'food', liquor: 'food',
  groceries: 'groceries',
  bicycle: 'transport', 'bus/train': 'transport', car: 'transport', 'gas/fuel': 'transport', parking: 'transport', plane: 'transport', taxi: 'transport', transportation: 'transport',
  hotel: 'lodging', rent: 'lodging', mortgage: 'lodging', home: 'lodging',
  entertainment: 'activities', games: 'activities', movies: 'activities', music: 'activities', sports: 'activities',
  utilities: 'utilities', cleaning: 'utilities', electricity: 'utilities', 'heat/gas': 'utilities', trash: 'utilities', 'tv/phone/internet': 'utilities', water: 'utilities',
  electronics: 'shopping', furniture: 'shopping', 'household supplies': 'shopping', clothing: 'shopping', gifts: 'shopping',
}

/** Built-in category for a Splitwise category name ("other" when unknown). */
export function mapCategory(name: string): string {
  const n = name.trim().toLowerCase()
  return CATEGORY_MAP[n] ?? CATEGORY_MAP[n.split(' - ')[0]] ?? 'other'
}

function mapGroupKind(raw: unknown): GroupKind {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (s === 'trip') return 'trip'
  if (s === 'home' || s === 'house' || s === 'apartment' || s === 'household') return 'household'
  return 'other'
}

type Rec = Record<string, unknown>
const isObj = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

function personName(first: unknown, last: unknown, fallback: string): string {
  const parts = [typeof first === 'string' ? first.trim() : '', typeof last === 'string' ? last.trim() : ''].filter(Boolean)
  const joined = cleanOneLine(parts.join(' '), MAX_NAME)
  return joined || cleanOneLine(fallback, MAX_NAME) || 'Unknown'
}

function personKeyOf(id: unknown, name: string): string {
  if (typeof id === 'number' && Number.isFinite(id)) return `sw:${id}`
  if (typeof id === 'string' && id.trim() !== '') return `sw:${id.trim()}`
  return `name:${name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()}`
}

function parseGroupObject(rawGroup: Rec, rawExpenses: unknown[], globalPeople: Map<string, SwPerson>): SwGroup {
  const groupPeople = new Map<string, SwPerson>()
  const remember = (key: string, name: string) => {
    if (!groupPeople.has(key)) groupPeople.set(key, { key, name })
    if (!globalPeople.has(key)) globalPeople.set(key, { key, name })
  }

  const expectedBalances = new Map<string, Map<string, string>>()
  const rawMembers = Array.isArray(rawGroup.members) ? rawGroup.members : []
  for (const m of rawMembers) {
    if (!isObj(m)) continue
    const name = personName(m.first_name, m.last_name, typeof m.name === 'string' ? m.name : '')
    const key = personKeyOf(m.id, name)
    remember(key, name)
    if (Array.isArray(m.balance)) {
      for (const b of m.balance) {
        if (!isObj(b)) continue
        const cur = typeof b.currency_code === 'string' ? b.currency_code.trim().toUpperCase() : ''
        const amt = typeof b.amount === 'string' || typeof b.amount === 'number' ? String(b.amount).trim() : ''
        if (!validCurrency(cur) || !parseDecimal(amt)) continue
        let byPerson = expectedBalances.get(cur)
        if (!byPerson) {
          byPerson = new Map()
          expectedBalances.set(cur, byPerson)
        }
        byPerson.set(key, amt)
      }
    }
  }

  const expenses: SwExpenseRaw[] = []
  const problems: SwGroup['problems'] = []
  const curCounts = new Map<string, number>()

  rawExpenses.forEach((item, idx) => {
    const index = idx + 1
    if (!isObj(item)) {
      problems.push({ index, label: `Item #${index}`, reason: 'Not a valid expense object.' })
      return
    }
    // Skip deleted Splitwise rows silently.
    if (item.deleted_at !== null && item.deleted_at !== undefined && item.deleted_at !== '') return

    const desc = typeof item.description === 'string' ? item.description : ''
    const label = cleanOneLine(desc, 48) || `Item #${index}`
    const dateRaw = typeof item.date === 'string' ? item.date.slice(0, 10) : ''
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateRaw) || Number.isNaN(Date.parse(dateRaw))) {
      problems.push({ index, label, reason: `"${String(item.date ?? '')}" is not a valid date.` })
      return
    }
    const cur = typeof item.currency_code === 'string' ? item.currency_code.trim().toUpperCase() : ''
    if (!validCurrency(cur)) {
      problems.push({ index, label, reason: `Unknown currency "${String(item.currency_code ?? '')}".` })
      return
    }
    const costStr = typeof item.cost === 'string' || typeof item.cost === 'number' ? String(item.cost).trim() : ''
    const costDec = parseDecimal(costStr)
    if (!costDec || costDec.neg || costDec.digits === 0n) {
      problems.push({ index, label, reason: `"${costStr}" is not an amount above zero.` })
      return
    }

    const rawUsers = Array.isArray(item.users) ? item.users : []
    const users: SwShareRaw[] = []
    let badUser = false
    for (const u of rawUsers) {
      if (!isObj(u)) {
        badUser = true
        break
      }
      const nested = isObj(u.user) ? u.user : null
      const uid = u.user_id ?? nested?.id
      const name = personName(
        u.first_name ?? nested?.first_name,
        u.last_name ?? nested?.last_name,
        typeof u.name === 'string' ? u.name : typeof nested?.name === 'string' ? nested.name : '',
      )
      const key = personKeyOf(uid, name)
      remember(key, name)
      const paid = typeof u.paid_share === 'string' || typeof u.paid_share === 'number' ? String(u.paid_share).trim() : ''
      const owed = typeof u.owed_share === 'string' || typeof u.owed_share === 'number' ? String(u.owed_share).trim() : ''
      if (!parseDecimal(paid) || !parseDecimal(owed)) {
        badUser = true
        break
      }
      users.push({ personKey: key, paid, owed })
    }
    if (badUser || users.length === 0) {
      problems.push({ index, label, reason: 'Missing or invalid paid/owed amounts.' })
      return
    }

    const method = typeof item.creation_method === 'string' ? item.creation_method.trim().toLowerCase() : ''
    const payment = item.payment === true || method === 'debt_consolidation'
    if (!payment) curCounts.set(cur, (curCounts.get(cur) ?? 0) + 1)

    const catObj = isObj(item.category) ? item.category : null
    const category = typeof catObj?.name === 'string' ? catObj.name : typeof item.category === 'string' ? item.category : ''
    const details = typeof item.details === 'string' ? clampRunes(item.details.trim(), MAX_NOTES) : ''

    expenses.push({
      index,
      id: item.id !== undefined && item.id !== null ? String(item.id) : `${index}`,
      date: dateRaw,
      title: cleanOneLine(desc, MAX_TITLE) || (payment ? 'Payment' : 'Imported expense'),
      notes: details,
      category,
      cost: costStr,
      currency: cur,
      payment,
      users,
    })
  })

  let defaultCurrency: string | null = null
  let bestCount = -1
  for (const [c, n] of curCounts) {
    if (n > bestCount || (n === bestCount && c < (defaultCurrency ?? ''))) {
      bestCount = n
      defaultCurrency = c
    }
  }
  if (!defaultCurrency && expenses.length > 0) defaultCurrency = expenses[0].currency

  const name = typeof rawGroup.name === 'string' ? cleanOneLine(rawGroup.name, MAX_NAME) : ''
  const id = rawGroup.id !== undefined && rawGroup.id !== null ? String(rawGroup.id) : 'group-0'

  return {
    id,
    name,
    kind: mapGroupKind(rawGroup.group_type),
    defaultCurrency,
    people: [...groupPeople.values()],
    expenses,
    expectedBalances,
    problems,
  }
}

/**
 * Parses a Splitwise JSON export (multi-group bundle or single-group
 * `/api/v3.0/get_expenses` JSON). Throws `SplitwiseFormatError` otherwise.
 */
export function parseSplitwiseJson(text: string): SwFile {
  let root: unknown
  try {
    root = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new SplitwiseFormatError("This doesn't look like a Splitwise JSON export. CSV files are no longer supported because Splitwise's CSV omits who paid what.")
  }
  if (!isObj(root)) {
    throw new SplitwiseFormatError("This doesn't look like a Splitwise JSON export.")
  }

  let currentUserKey: string | null = null
  if (isObj(root.current_user)) {
    const cu = root.current_user
    const name = personName(cu.first_name, cu.last_name, '')
    currentUserKey = personKeyOf(cu.id, name)
  }

  const globalPeople = new Map<string, SwPerson>()
  const groups: SwGroup[] = []

  if (Array.isArray(root.groups)) {
    for (const g of root.groups) {
      if (!isObj(g) || !Array.isArray(g.expenses)) continue
      groups.push(parseGroupObject(g, g.expenses, globalPeople))
    }
    if (groups.length === 0) {
      throw new SplitwiseFormatError('This JSON file contains no Splitwise groups with expenses.')
    }
  } else if (Array.isArray(root.expenses)) {
    const rawGroup = isObj(root.group) ? root.group : {}
    groups.push(parseGroupObject(rawGroup, root.expenses, globalPeople))
  } else {
    throw new SplitwiseFormatError("This doesn't look like a Splitwise JSON export. Expected a \"groups\" or \"expenses\" array.")
  }

  return {
    currentUserKey,
    people: [...globalPeople.values()],
    groups,
  }
}

export interface PlannedExpense {
  index: number
  title: string
  notes: string
  date: string
  category_id: string
  currency: string
  amount: number
  /** Exact amounts in minor units (both sum to `amount`). */
  payers: Array<{ personKey: string; amount: number }>
  shares: Array<{ personKey: string; amount: number }>
}

export interface PlannedPayment {
  index: number
  date: string
  from: string
  to: string
  amount: number
  currency: string
  note: string
}

export interface CurrencyBalanceCheck {
  currency: string
  matches: boolean
  /** True when Splitwise exported fractional decimals for a 0-decimal currency (e.g. ISK). */
  rounded: boolean
}

export interface ImportPlan {
  expenses: PlannedExpense[]
  payments: PlannedPayment[]
  /** Rows already in the group (same date, title/people, amount, currency). */
  duplicates: number
  skipped: Array<{ index: number; label: string; reason: string }>
  /** Person keys (canonical per mapped target) that appear in at least one imported row. */
  usedPeople: Set<string>
  /** Per currency: whether the imported rows add up to Splitwise's `members[].balance`. */
  check: CurrencyBalanceCheck[]
}

export interface ExistingKeys {
  expenses: string[]
  payments: string[]
}

export const expenseKey = (date: string, title: string, amount: number, currency: string) =>
  `${date}\u0000${title.trim().toLowerCase()}\u0000${amount}\u0000${currency}`
export const paymentKey = (date: string, from: string, to: string, amount: number, currency: string) =>
  `${date}\u0000${from}\u0000${to}\u0000${amount}\u0000${currency}`

/**
 * Turns one parsed Splitwise group into exact expenses and payments.
 * `personTarget` maps each `personKey` to a target identifier (an existing
 * member id, a known user id, `'__me__'`, or a placeholder token) so duplicate
 * mappings merge cleanly and already-imported rows are recognised.
 */
export function planGroupImport(
  group: SwGroup,
  personTarget: ReadonlyMap<string, string>,
  existing: ExistingKeys = { expenses: [], payments: [] },
): ImportPlan {
  const targetOf = (key: string) => personTarget.get(key) ?? `__new__:${key}`
  // Pick a stable representative personKey per target id.
  const repByTarget = new Map<string, string>()
  for (const p of group.people) {
    const t = targetOf(p.key)
    if (!repByTarget.has(t)) repByTarget.set(t, p.key)
  }
  const repOf = (key: string) => repByTarget.get(targetOf(key)) ?? key

  const bag = (keys: string[]) => {
    const m = new Map<string, number>()
    for (const k of keys) m.set(k, (m.get(k) ?? 0) + 1)
    return m
  }
  const xs = bag(existing.expenses)
  const ps = bag(existing.payments)
  const take = (m: Map<string, number>, k: string) => {
    const n = m.get(k) ?? 0
    if (n === 0) return false
    m.set(k, n - 1)
    return true
  }

  const plan: ImportPlan = {
    expenses: [],
    payments: [],
    duplicates: 0,
    skipped: [],
    usedPeople: new Set(),
    check: [],
  }

  // Track imported nets by (currency → targetId → netMinor) to compare with Splitwise's expected balances.
  const importedNets = new Map<string, Map<string, number>>()
  const roundedCurrencies = new Set<string>()
  const roundedCounts = new Map<string, number>()
  const addNet = (cur: string, target: string, delta: number) => {
    let m = importedNets.get(cur)
    if (!m) {
      m = new Map()
      importedNets.set(cur, m)
    }
    m.set(target, (m.get(target) ?? 0) + delta)
  }

  for (const e of group.expenses) {
    const costParsed = parseMinorRounded(e.cost, e.currency)
    if (!costParsed || costParsed.value <= 0) {
      plan.skipped.push({ index: e.index, label: e.title, reason: 'Amount is zero or invalid.' })
      continue
    }
    const cost = costParsed.value
    if (costParsed.rounded) {
      roundedCurrencies.add(e.currency)
      roundedCounts.set(e.currency, (roundedCounts.get(e.currency) ?? 0) + 1)
    }

    if (e.payment) {
      const paidParts = scalePartsToTotal(
        e.users.map((u) => ({ key: repOf(u.personKey), raw: u.paid })),
        e.currency,
        cost,
      )
      const owedParts = scalePartsToTotal(
        e.users.map((u) => ({ key: repOf(u.personKey), raw: u.owed })),
        e.currency,
        cost,
      )
      if (!paidParts || !owedParts || paidParts.parts.length !== 1 || owedParts.parts.length !== 1) {
        plan.skipped.push({ index: e.index, label: e.title, reason: 'A payment should be between two people.' })
        continue
      }
      const from = paidParts.parts[0].key
      const to = owedParts.parts[0].key
      if (targetOf(from) === targetOf(to)) {
        plan.skipped.push({ index: e.index, label: e.title, reason: 'Payment is between two entries mapped to the same person.' })
        continue
      }
      if (paidParts.rounded || owedParts.rounded) {
        roundedCurrencies.add(e.currency)
        roundedCounts.set(e.currency, (roundedCounts.get(e.currency) ?? 0) + 1)
      }
      addNet(e.currency, targetOf(from), cost)
      addNet(e.currency, targetOf(to), -cost)
      const noteText = e.notes || (e.title.toLowerCase() === 'payment' ? '' : e.title)
      const p: PlannedPayment = {
        index: e.index,
        date: e.date,
        from,
        to,
        amount: cost,
        currency: e.currency,
        note: cleanOneLine(noteText, MAX_PAYMENT_NOTE),
      }
      if (take(ps, paymentKey(p.date, targetOf(p.from), targetOf(p.to), p.amount, p.currency))) {
        plan.duplicates++
        continue
      }
      plan.payments.push(p)
      plan.usedPeople.add(p.from).add(p.to)
      continue
    }

    const payersScaled = scalePartsToTotal(
      e.users.map((u) => ({ key: repOf(u.personKey), raw: u.paid })),
      e.currency,
      cost,
    )
    const sharesScaled = scalePartsToTotal(
      e.users.map((u) => ({ key: repOf(u.personKey), raw: u.owed })),
      e.currency,
      cost,
    )
    if (!payersScaled || !sharesScaled) {
      plan.skipped.push({ index: e.index, label: e.title, reason: "Paid or owed shares don't add up to the cost." })
      continue
    }
    if (payersScaled.rounded || sharesScaled.rounded) {
      roundedCurrencies.add(e.currency)
      roundedCounts.set(e.currency, (roundedCounts.get(e.currency) ?? 0) + 1)
    }

    for (const p of payersScaled.parts) addNet(e.currency, targetOf(p.key), p.amount)
    for (const s of sharesScaled.parts) addNet(e.currency, targetOf(s.key), -s.amount)

    const x: PlannedExpense = {
      index: e.index,
      title: e.title,
      notes: e.notes,
      date: e.date,
      category_id: mapCategory(e.category),
      currency: e.currency,
      amount: cost,
      payers: payersScaled.parts.map((p) => ({ personKey: p.key, amount: p.amount })),
      shares: sharesScaled.parts.map((s) => ({ personKey: s.key, amount: s.amount })),
    }
    if (take(xs, expenseKey(x.date, x.title, x.amount, x.currency))) {
      plan.duplicates++
      continue
    }
    plan.expenses.push(x)
    for (const p of x.payers) plan.usedPeople.add(p.personKey)
    for (const s of x.shares) plan.usedPeople.add(s.personKey)
  }

  for (const [currency, byPerson] of group.expectedBalances) {
    // Aggregate expected balances by mapped target (in case two people map to one).
    const wantByTarget = new Map<string, number>()
    let anyRounded = roundedCurrencies.has(currency)
    for (const [key, amtStr] of byPerson) {
      const parsed = parseMinorRounded(amtStr, currency)
      if (!parsed) continue
      if (parsed.rounded) anyRounded = true
      const t = targetOf(key)
      wantByTarget.set(t, (wantByTarget.get(t) ?? 0) + parsed.value)
    }
    const gotByTarget = importedNets.get(currency) ?? new Map<string, number>()
    const allTargets = new Set([...wantByTarget.keys(), ...gotByTarget.keys()])
    // Exact currencies must match to the minor unit; rounded 0-decimal currencies
    // (like ISK where Splitwise stores .67) can drift by at most 1 unit per rounded row.
    const tolerance = anyRounded ? Math.max(1, roundedCounts.get(currency) ?? 1) : 0
    let matches = true
    for (const t of allTargets) {
      const diff = Math.abs((wantByTarget.get(t) ?? 0) - (gotByTarget.get(t) ?? 0))
      if (diff > tolerance) {
        matches = false
        break
      }
    }
    plan.check.push({ currency, matches, rounded: anyRounded })
  }

  return plan
}

/** Mapping from Splitwise personKey → target id (member id, user id, `'__me__'`), or null for new placeholder. */
export type PersonMap = Record<string, string | null>

const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase()
const firstWord = (s: string) => norm(s).split(/\s+/)[0]

/**
 * Suggests a target for each Splitwise person: `currentUserKey` maps to `meTarget`
 * immediately; remaining people match by normalized name (or alias), else a unique
 * first-name match, else null (new placeholder).
 */
export function suggestPeople(
  people: ReadonlyArray<SwPerson>,
  candidates: ReadonlyArray<{ id: string; names: string[] }>,
  currentUserKey: string | null,
  meTarget: string | null,
): PersonMap {
  const out: PersonMap = {}
  const used = new Set<string>()
  for (const p of people) out[p.key] = null

  if (currentUserKey && meTarget && currentUserKey in out) {
    out[currentUserKey] = meTarget
    used.add(meTarget)
  }

  const pick = (pred: (c: { id: string; names: string[] }) => boolean) => {
    const hits = candidates.filter((c) => !used.has(c.id) && pred(c))
    return hits.length === 1 ? hits[0].id : null
  }

  for (const p of people) {
    if (out[p.key]) continue
    const pn = norm(p.name)
    const id = pick((c) => c.names.some((n) => norm(n) === pn))
    if (id) {
      out[p.key] = id
      used.add(id)
    }
  }
  for (const p of people) {
    if (out[p.key]) continue
    const pf = firstWord(p.name)
    if (!pf) continue
    const id = pick((c) => c.names.some((n) => firstWord(n) === pf))
    if (id) {
      out[p.key] = id
      used.add(id)
    }
  }
  return out
}

/**
 * Toggles "That's me" for a Splitwise person: claims `personKey` as `meTarget`
 * (clearing any other person previously mapped to `meTarget`), or unclaims back
 * to a new placeholder if it was already `meTarget`.
 */
export function togglePersonMe(mapping: PersonMap, personKey: string, meTarget: string): PersonMap {
  if (!(personKey in mapping)) return mapping
  const next: PersonMap = { ...mapping }
  if (next[personKey] === meTarget) {
    next[personKey] = null
    return next
  }
  for (const k of Object.keys(next)) {
    if (next[k] === meTarget) next[k] = null
  }
  next[personKey] = meTarget
  return next
}
