// Splitwise-compatible import (SPEC §1.4). Splitwise exports a group as a
// CSV with one row per expense or payment:
//
//   Date,Description,Category,Cost,Currency,Ana,Ben,Cleo
//   2026-05-02,Dinner,Dining out,90.00,EUR,60.00,-30.00,-30.00
//   2026-05-03,Ben paid Ana,Payment,30.00,EUR,-30.00,30.00,0.00
//   2026-05-04,Total balance, , ,EUR,30.00,0.00,-30.00
//
// Each person's column is what they paid minus their share. That's all the
// export says about a split, so expenses are rebuilt to keep every
// balance exact: people with a negative value owe exactly that share; the
// rest of the cost is the payers' own share, divided evenly between them.
// Payments (category "Payment") become settlements. Everything here is
// plain integer minor units and runs on the device, so it works offline.

import { minorUnits, validCurrency } from '../../ledger'

export interface SwRow {
  /** 1-based line in the file, for messages. */
  line: number
  date: string
  title: string
  category: string
  cost: number
  currency: string
  /** paid − owed per column (minor units), same order as `columns`. */
  nets: number[]
  payment: boolean
}

export interface SwFile {
  columns: string[]
  rows: SwRow[]
  /** "Total balance" rows: expected per-column totals by currency. */
  totals: Map<string, number[]>
  /** Lines that couldn't be read at all. */
  problems: Array<{ line: number; reason: string }>
}

export class SplitwiseFormatError extends Error {}

/** RFC 4180 CSV reader (quotes, doubled quotes, CRLF or LF, BOM). */
export function parseCsv(text: string): string[][] {
  const out: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0
  for (; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else quoted = false
      } else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(cell)
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell)
      out.push(row)
      row = []
      cell = ''
    } else cell += c
  }
  if (cell !== '' || row.length) {
    row.push(cell)
    out.push(row)
  }
  return out
}

/**
 * Parses a signed decimal ("-12.50", "1234") into minor units of
 * `currency` without floating point. Extra decimals are allowed only when
 * they're zeros ("1000.00" in JPY).
 */
export function parseMinor(text: string, currency: string): number | null {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text.trim())
  if (!m) return null
  const scale = minorUnits(currency)
  let frac = m[3] ?? ''
  if (frac.length > scale) {
    if (!/^0*$/.test(frac.slice(scale))) return null
    frac = frac.slice(0, scale)
  }
  const n = Number((m[2] + frac.padEnd(scale, '0')).replace(/^0+(?=\d)/, ''))
  if (!Number.isSafeInteger(n)) return null
  return m[1] && n !== 0 ? -n : n
}

const FIXED = ['date', 'description', 'category', 'cost', 'currency']

/** Reads a Splitwise export. Throws SplitwiseFormatError when it isn't one. */
export function parseSplitwise(text: string): SwFile {
  const lines = parseCsv(text)
  const headerAt = lines.findIndex((r) => r.some((c) => c.trim() !== ''))
  const header = headerAt < 0 ? [] : lines[headerAt].map((c) => c.trim())
  if (header.length < 6 || FIXED.some((f, i) => header[i]?.toLowerCase() !== f)) {
    throw new SplitwiseFormatError("This doesn't look like a Splitwise export. It should start with Date, Description, Category, Cost, Currency and a column per person.")
  }
  const columns = header.slice(5)
  const rows: SwRow[] = []
  const totals = new Map<string, number[]>()
  const problems: SwFile['problems'] = []
  for (let i = headerAt + 1; i < lines.length; i++) {
    const r = lines[i]
    const line = i + 1
    if (r.every((c) => c.trim() === '')) continue
    const [date = '', title = '', category = '', costText = '', cur = ''] = r.map((c) => c.trim())
    const currency = cur.toUpperCase()
    if (!validCurrency(currency)) {
      problems.push({ line, reason: `Unknown currency "${cur}".` })
      continue
    }
    const nets: number[] = []
    let bad = false
    for (let c = 0; c < columns.length; c++) {
      const raw = (r[5 + c] ?? '').trim()
      const v = raw === '' ? 0 : parseMinor(raw, currency)
      if (v === null) bad = true
      nets.push(v ?? 0)
    }
    if (bad) {
      problems.push({ line, reason: 'An amount in a person column is not a number.' })
      continue
    }
    if (title.toLowerCase() === 'total balance') {
      const t = totals.get(currency) ?? columns.map(() => 0)
      totals.set(currency, t.map((x, k) => x + nets[k]))
      continue
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date.slice(0, 10)) || Number.isNaN(Date.parse(date.slice(0, 10)))) {
      problems.push({ line, reason: `"${date}" is not a date (YYYY-MM-DD).` })
      continue
    }
    const cost = parseMinor(costText, currency)
    if (cost === null || cost <= 0) {
      problems.push({ line, reason: `"${costText}" is not an amount above zero.` })
      continue
    }
    rows.push({ line, date: date.slice(0, 10), title, category, cost, currency, nets, payment: category.toLowerCase() === 'payment' })
  }
  return { columns, rows, totals, problems }
}

// Splitwise's categories (subcategory names, as exported) → built-in ids.
const CATEGORY_MAP: Record<string, string> = {
  'dining out': 'food', 'food and drink': 'food', liquor: 'food',
  groceries: 'groceries',
  bicycle: 'transport', 'bus/train': 'transport', car: 'transport', 'gas/fuel': 'transport', parking: 'transport', plane: 'transport', taxi: 'transport', transportation: 'transport',
  hotel: 'lodging', rent: 'lodging', mortgage: 'lodging',
  entertainment: 'activities', games: 'activities', movies: 'activities', music: 'activities', sports: 'activities',
  utilities: 'utilities', cleaning: 'utilities', electricity: 'utilities', 'heat/gas': 'utilities', trash: 'utilities', 'tv/phone/internet': 'utilities', water: 'utilities',
  electronics: 'shopping', furniture: 'shopping', 'household supplies': 'shopping', clothing: 'shopping', gifts: 'shopping',
}

/** Built-in category for a Splitwise category name ("other" when unknown). */
export function mapCategory(name: string): string {
  const n = name.trim().toLowerCase()
  return CATEGORY_MAP[n] ?? CATEGORY_MAP[n.split(' - ')[0]] ?? 'other'
}

/** Column → member id, or null for "make a new placeholder". */
export type ColumnMap = Array<string | null>

export interface PlannedExpense {
  line: number
  title: string
  date: string
  category_id: string
  currency: string
  amount: number
  /** Exact amounts in minor units (both sum to `amount`). */
  payers: Array<{ column: number; amount: number }>
  shares: Array<{ column: number; amount: number }>
}

export interface PlannedPayment {
  line: number
  date: string
  from: number
  to: number
  amount: number
  currency: string
  note: string
}

export interface ImportPlan {
  expenses: PlannedExpense[]
  payments: PlannedPayment[]
  /** Rows already in the group (same date, title/people, amount, currency). */
  duplicates: number
  skipped: Array<{ line: number; reason: string }>
  /** Columns that appear in at least one imported row. */
  usedColumns: Set<number>
  /**
   * Per currency: whether the imported rows add up to Splitwise's own
   * "Total balance" row (absent when the file has none).
   */
  check: Array<{ currency: string; matches: boolean }>
}

/** What's already in the group, to skip rows imported before. */
export interface ExistingKeys {
  expenses: string[]
  payments: string[]
}

export const expenseKey = (date: string, title: string, amount: number, currency: string) => `${date}\u0000${title.trim().toLowerCase()}\u0000${amount}\u0000${currency}`
export const paymentKey = (date: string, from: string, to: string, amount: number, currency: string) => `${date}\u0000${from}\u0000${to}\u0000${amount}\u0000${currency}`

const MAX_TITLE = 120

/**
 * Turns the parsed rows into expenses and payments. `columnMember` names
 * the member each column becomes (an existing id or a placeholder id the
 * caller will create), used only to recognise rows imported before.
 */
export function planImport(file: SwFile, columnMember: string[], existing: ExistingKeys = { expenses: [], payments: [] }): ImportPlan {
  const left = (keys: string[]) => {
    const m = new Map<string, number>()
    for (const k of keys) m.set(k, (m.get(k) ?? 0) + 1)
    return m
  }
  const xs = left(existing.expenses)
  const ps = left(existing.payments)
  const take = (m: Map<string, number>, k: string) => {
    const n = m.get(k) ?? 0
    if (n === 0) return false
    m.set(k, n - 1)
    return true
  }

  const plan: ImportPlan = { expenses: [], payments: [], duplicates: 0, skipped: [], usedColumns: new Set(), check: [] }
  const imported = new Map<string, number[]>()
  const count = (r: SwRow) => {
    const t = imported.get(r.currency) ?? file.columns.map(() => 0)
    imported.set(r.currency, t.map((x, k) => x + r.nets[k]))
  }

  for (const r of file.rows) {
    // Two columns mapped to one member are added together.
    const byMember = new Map<string, number>()
    r.nets.forEach((v, c) => byMember.set(columnMember[c], (byMember.get(columnMember[c]) ?? 0) + v))
    const firstColumn = (member: string) => columnMember.indexOf(member)
    const nets = [...byMember].filter(([, v]) => v !== 0).map(([m, v]) => ({ column: firstColumn(m), net: v }))
    if (r.nets.reduce((a, b) => a + b, 0) !== 0) {
      plan.skipped.push({ line: r.line, reason: "The person columns don't add up to zero." })
      continue
    }
    const pos = nets.filter((n) => n.net > 0)
    const neg = nets.filter((n) => n.net < 0)
    if (pos.length === 0) {
      plan.skipped.push({ line: r.line, reason: 'Nobody owes anybody anything on this row.' })
      continue
    }

    if (r.payment) {
      if (pos.length !== 1 || neg.length !== 1) {
        plan.skipped.push({ line: r.line, reason: 'A payment should be between two people.' })
        continue
      }
      const p: PlannedPayment = {
        line: r.line, date: r.date, from: pos[0].column, to: neg[0].column, amount: pos[0].net, currency: r.currency,
        note: r.title.slice(0, 200),
      }
      count(r)
      if (take(ps, paymentKey(p.date, columnMember[p.from], columnMember[p.to], p.amount, p.currency))) {
        plan.duplicates++
        continue
      }
      plan.payments.push(p)
      plan.usedColumns.add(p.from).add(p.to)
      continue
    }

    const paidOwn = pos.reduce((a, n) => a + n.net, 0)
    if (paidOwn > r.cost) {
      plan.skipped.push({ line: r.line, reason: 'The balances are larger than the cost.' })
      continue
    }
    // What the payers spent on themselves, divided evenly between them
    // (the export doesn't say); the leftover units go to the first ones.
    const own = r.cost - paidOwn
    const base = Math.floor(own / pos.length)
    let extra = own - base * pos.length
    const payers = pos.map((n) => {
      const s = base + (extra > 0 ? 1 : 0)
      if (extra > 0) extra--
      return { column: n.column, amount: n.net + s, share: s }
    })
    const title = r.title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) || 'Imported expense'
    const x: PlannedExpense = {
      line: r.line,
      title,
      date: r.date,
      category_id: mapCategory(r.category),
      currency: r.currency,
      amount: r.cost,
      payers: payers.map((p) => ({ column: p.column, amount: p.amount })),
      shares: [...payers.filter((p) => p.share > 0).map((p) => ({ column: p.column, amount: p.share })), ...neg.map((n) => ({ column: n.column, amount: -n.net }))],
    }
    count(r)
    if (take(xs, expenseKey(x.date, x.title, x.amount, x.currency))) {
      plan.duplicates++
      continue
    }
    plan.expenses.push(x)
    for (const e of [...x.payers, ...x.shares]) plan.usedColumns.add(e.column)
  }

  for (const [currency, want] of file.totals) {
    const got = imported.get(currency) ?? file.columns.map(() => 0)
    plan.check.push({ currency, matches: want.every((v, k) => v === got[k]) })
  }
  return plan
}

/**
 * Suggests a member for each column: the same name (ignoring case and
 * accents), else a unique first-name match, else null (new placeholder).
 */
export function suggestColumns(columns: string[], members: ReadonlyArray<{ id: string; display_name: string }>): ColumnMap {
  const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase()
  const first = (s: string) => norm(s).split(/\s+/)[0]
  const used = new Set<string>()
  const pick = (f: (m: { display_name: string }) => boolean) => {
    const hits = members.filter((m) => !used.has(m.id) && f(m))
    return hits.length === 1 ? hits[0].id : null
  }
  const out: ColumnMap = columns.map(() => null)
  columns.forEach((c, i) => {
    const id = pick((m) => norm(m.display_name) === norm(c))
    if (id) {
      out[i] = id
      used.add(id)
    }
  })
  columns.forEach((c, i) => {
    if (out[i]) return
    const id = pick((m) => first(m.display_name) === first(c))
    if (id) {
      out[i] = id
      used.add(id)
    }
  })
  return out
}

/**
 * Toggles "That's me" for a CSV column: claims `col` as `meId` (clearing any
 * other column previously mapped to `meId`), or unclaims `col` back to a new
 * placeholder if it was already `meId`.
 */
export function toggleColumnMe(mapping: ColumnMap, col: number, meId: string): ColumnMap {
  if (col < 0 || col >= mapping.length) return mapping
  if (mapping[col] === meId) return mapping.map((m, i) => (i === col ? null : m))
  return mapping.map((m, i) => (i === col ? meId : m === meId ? null : m))
}
