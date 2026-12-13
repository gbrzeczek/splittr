// Client-side CSV export (SPEC §1.4): every live expense with its full
// split breakdown, then a table of payments. Built from the local ledger,
// so it works offline. Amounts are exact decimals made from integer minor
// units ("48.10"), with "." as the decimal mark so spreadsheets parse them
// in any locale.

import type { Expense, Member, Settlement } from '../../db/types'
import { scaledToString, toDecimalString } from '../../lib/money'
import { categoryDisplayName, type CategoryView } from '../expenses/categories'

export interface CsvInput {
  members: readonly Pick<Member, 'id' | 'display_name' | 'deleted_at'>[]
  expenses: readonly Expense[]
  settlements: readonly Settlement[]
  categories: readonly CategoryView[]
}

/** Quotes a cell when needed and defuses spreadsheet formulas in text. */
export function cell(v: string | number, text = true): string {
  let s = String(v)
  if (text && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

const row = (cells: string[]) => cells.join(',')
const money = (minor: number, currency: string) => toDecimalString(minor, currency)
const rate = (micros: number) => scaledToString(micros, 6, { keep: 6, locale: 'en' })

/** Unique column names for members ("Ola", "Ola (2)"). */
function columnNames(members: CsvInput['members']): Map<string, string> {
  const seen = new Map<string, number>()
  const out = new Map<string, string>()
  for (const m of members) {
    const n = (seen.get(m.display_name) ?? 0) + 1
    seen.set(m.display_name, n)
    out.set(m.id, n === 1 ? m.display_name : `${m.display_name} (${n})`)
  }
  return out
}

export function buildCsv({ members, expenses, settlements, categories }: CsvInput): string {
  const live = expenses.filter((x) => x.deleted_at === null).sort((a, b) => (a.expense_date === b.expense_date ? a.created_at - b.created_at : a.expense_date < b.expense_date ? -1 : 1))
  const pays = settlements.filter((s) => s.deleted_at === null).sort((a, b) => (a.settled_at === b.settled_at ? a.created_at - b.created_at : a.settled_at < b.settled_at ? -1 : 1))
  // Everyone in the group, plus anyone a past expense still names.
  const used = new Set(live.flatMap((x) => [...x.payers, ...x.shares].map((e) => e.member_id)))
  const cols = members.filter((m) => m.deleted_at === null || used.has(m.id))
  const names = columnNames(cols)
  const name = (id: string) => names.get(id) ?? members.find((m) => m.id === id)?.display_name ?? 'Unknown'

  const lines: string[] = []
  lines.push(
    row([
      'Date', 'Title', 'Category', 'Amount', 'Currency', 'Exchange rate', 'Counted amount', 'Counted currency', 'Paid by', 'Split', 'Notes',
      ...cols.flatMap((m) => [cell(`${name(m.id)} paid`), cell(`${name(m.id)} share`)]),
    ]),
  )
  for (const x of live) {
    const paid = new Map(x.payers.map((p) => [p.member_id, p.amount_minor]))
    const share = new Map(x.shares.map((s) => [s.member_id, s.amount_minor]))
    lines.push(
      row([
        x.expense_date,
        cell(x.title),
        cell(categoryDisplayName(categories, x.category_id, ' / ')),
        money(x.original_amount_minor, x.original_currency),
        x.original_currency,
        rate(x.fx_rate_micros),
        money(x.base_amount_minor, x.base_currency),
        x.base_currency,
        cell(x.payers.filter((p) => p.amount_minor !== 0).map((p) => name(p.member_id)).join('; ')),
        x.expense_split_mode,
        cell(x.notes),
        ...cols.flatMap((m) => [paid.has(m.id) ? money(paid.get(m.id)!, x.base_currency) : '', share.has(m.id) ? money(share.get(m.id)!, x.base_currency) : '']),
      ]),
    )
  }
  lines.push('')
  lines.push('Payments')
  lines.push(row(['Date', 'From', 'To', 'Amount', 'Currency', 'Exchange rate', 'Settles amount', 'Settles currency', 'Note']))
  for (const s of pays) {
    lines.push(
      row([
        s.settled_at,
        cell(name(s.from_member_id)),
        cell(name(s.to_member_id)),
        money(s.original_amount_minor, s.original_currency),
        s.original_currency,
        rate(s.fx_rate_micros),
        money(s.base_amount_minor, s.base_currency),
        s.base_currency,
        cell(s.note),
      ]),
    )
  }
  // BOM so Excel reads UTF-8; CRLF per RFC 4180.
  return '﻿' + lines.join('\r\n') + '\r\n'
}
