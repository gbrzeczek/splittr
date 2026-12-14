import { computeAmounts } from '../../db/expense'
import type { Cadence, Expense, ExpenseTemplate, ItemType, SplitMode } from '../../db/types'
import { uuidv7 } from '../../db/uuid'
import { LedgerError, crossRate, minorUnits } from '../../ledger'
import { amountInput, formatAmount, parseAmount, parsePercent, parseRate, percentInput, rateInput } from '../../lib/money'
import type { FxTable } from '../../db/types'

// The editable state of the expense sheets and its conversion to the
// expense template the outbox carries. Inputs stay strings while typing and
// are parsed with string operations into integers (minor units, ppm, micros).

export type PayerMode = Exclude<SplitMode, 'items'>

export interface LineDraft {
  on: boolean
  /** Exact amount, percent or share count, as typed. */
  text: string
}

export interface ItemDraft {
  id: string
  name: string
  amount: string
  type: ItemType
  /** Positive integer quantity per participating member (1 = took part once, 2 = 2×). */
  members: Record<string, number>
  /** Optional quantity hint extracted by receipt OCR (e.g. "2× Beer" on the receipt). */
  hintQty?: number
}

export interface Draft {
  title: string
  notes: string
  categoryId: string | null
  /** True once the user picked or cleared a category (auto-fill stops overwriting it). */
  categoryEdited: boolean
  date: string
  amount: string
  currency: string
  /** Rate as typed (1 original = rate base); '' = not set. */
  rate: string
  /** True once the user typed a rate (auto-fill stops overwriting it). */
  rateEdited: boolean
  payerMode: PayerMode
  payers: Record<string, LineDraft>
  shareMode: SplitMode
  shares: Record<string, LineDraft>
  items: ItemDraft[]
  repeat: Cadence | 'never'
}

export function newDraft(opts: { memberIds: string[]; me: string; participants: string[]; currency: string; date: string }): Draft {
  const payers: Record<string, LineDraft> = {}
  const shares: Record<string, LineDraft> = {}
  for (const id of opts.memberIds) {
    payers[id] = { on: id === opts.me, text: '' }
    shares[id] = { on: opts.participants.includes(id), text: '' }
  }
  return {
    title: '', notes: '', categoryId: null, categoryEdited: false, date: opts.date, amount: '', currency: opts.currency, rate: '', rateEdited: false,
    payerMode: 'even', payers, shareMode: 'even', shares, items: [], repeat: 'never',
  }
}

function lineText(mode: SplitMode, input: number, currency: string, locale?: string): string {
  switch (mode) {
    case 'exact':
      return amountInput(input, currency, locale)
    case 'percent':
      return percentInput(input, locale)
    case 'shares':
      return String(input)
  }
  return ''
}

export function draftFromExpense(x: Expense, memberIds: string[], locale?: string): Draft {
  const lines = (entries: Expense['payers'], mode: SplitMode) => {
    const out: Record<string, LineDraft> = {}
    for (const id of memberIds) out[id] = { on: false, text: '' }
    for (const e of entries) out[e.member_id] = { on: true, text: lineText(mode, e.input, x.original_currency, locale) }
    return out
  }
  return {
    title: x.title,
    notes: x.notes,
    categoryId: x.category_id,
    categoryEdited: true,
    date: x.expense_date,
    amount: amountInput(x.original_amount_minor, x.original_currency, locale),
    currency: x.original_currency,
    rate: x.original_currency === x.base_currency ? '' : rateInput(x.fx_rate_micros, locale),
    rateEdited: true,
    payerMode: x.payer_split_mode,
    payers: lines(x.payers, x.payer_split_mode),
    shareMode: x.expense_split_mode,
    shares: x.expense_split_mode === 'items' ? lines([], 'even') : lines(x.shares, x.expense_split_mode),
    items: x.items.map((i) => ({
      id: i.id,
      name: i.name,
      amount: amountInput(i.amount_minor, x.original_currency, locale),
      type: i.item_type,
      members: Object.fromEntries(i.members.filter((m) => m.input > 0).map((m) => [m.member_id, m.input])),
    })),
    repeat: 'never',
  }
}

export function newItem(type: ItemType = 'item', members: Record<string, number> = {}): ItemDraft {
  return { id: uuidv7(), name: '', amount: '', type, members }
}

/**
 * Sum of drafted receipt lines in minor units: items + tax + tip − discount.
 * Returns null if no item has a parseable amount.
 */
export function itemsTotalMinor(items: ItemDraft[], currency: string, locale?: string): { itemsSum: number; adjustment: number; total: number } | null {
  let itemsSum = 0
  let adjustment = 0
  let any = false
  for (const it of items) {
    if (it.amount.trim() === '') continue
    const a = parseAmount(it.amount, currency, locale)
    if (a === null) return null
    any = true
    if (it.type === 'item') itemsSum += a
    else if (it.type === 'discount') adjustment -= a
    else adjustment += a
  }
  if (!any) return null
  return { itemsSum, adjustment, total: itemsSum + adjustment }
}

/** The cached ECB cross rate from → to as micros, if known. */
export function fxRate(table: FxTable | undefined, from: string, to: string): number | null {
  if (from === to) return 1_000_000
  const f = table?.rates[from]
  const t = table?.rates[to]
  if (!f || !t) return null
  try {
    return crossRate(f, t)
  } catch {
    return null
  }
}

export type DraftErrors = Partial<Record<'amount' | 'rate' | 'payers' | 'shares' | 'items' | 'title', string>>

function entries(lines: Record<string, LineDraft>, order: string[], mode: SplitMode, currency: string, locale: string | undefined, field: 'payers' | 'shares', errors: DraftErrors) {
  const out: Array<{ member_id: string; input: number }> = []
  for (const id of order) {
    const l = lines[id]
    if (!l?.on) continue
    if (mode === 'even') {
      out.push({ member_id: id, input: 0 })
      continue
    }
    const v = mode === 'exact' ? parseAmount(l.text || '0', currency, locale) : mode === 'percent' ? parsePercent(l.text || '0', locale) : parseAmountInt(l.text || '0')
    if (v === null) {
      errors[field] = mode === 'shares' ? 'Shares are whole numbers.' : 'Check the amounts.'
      continue
    }
    out.push({ member_id: id, input: v })
  }
  if (out.length === 0) errors[field] ??= 'Choose at least one person.'
  return out
}

function parseAmountInt(t: string): number | null {
  const s = t.trim()
  return /^\d{1,9}$/.test(s) ? Number(s) : null
}

/**
 * Builds the expense template from a draft. `order` is the member order of
 * split rows. Errors say what to fix; the template is only set without
 * errors and when the ledger accepts it.
 */
export function buildTemplate(d: Draft, order: string[], baseCurrency: string, categoryName: string, locale?: string): { template?: ExpenseTemplate; errors: DraftErrors } {
  const errors: DraftErrors = {}
  const amount = parseAmount(d.amount, d.currency, locale)
  if (amount === null || amount <= 0) errors.amount = 'Enter an amount above zero.'
  let rate = 1_000_000
  if (d.currency !== baseCurrency) {
    const r = parseRate(d.rate, locale)
    if (r === null || r <= 0) errors.rate = 'Enter the exchange rate.'
    else rate = r
  }
  const payers = entries(d.payers, order, d.payerMode, d.currency, locale, 'payers', errors)
  const shares = d.shareMode === 'items' ? [] : entries(d.shares, order, d.shareMode, d.currency, locale, 'shares', errors)
  const items = d.shareMode === 'items' ? d.items.filter((i) => i.amount.trim() !== '' || i.name.trim() !== '') : []
  const outItems: ExpenseTemplate['items'] = []
  if (d.shareMode === 'items') {
    for (const it of items) {
      const a = parseAmount(it.amount || '0', d.currency, locale)
      if (a === null) {
        errors.items = 'Check the item amounts.'
        continue
      }
      const assigned = order
        .map((m) => ({ member_id: m, input: Math.floor(it.members[m] ?? 0) }))
        .filter((e) => e.input > 0)
      if (it.type === 'item' && a > 0 && assigned.length === 0) errors.items = `Choose who had ${it.name.trim() || 'each item'}.`
      outItems.push({
        id: it.id,
        name: it.name.trim(),
        amount_minor: a,
        item_type: it.type,
        members: it.type === 'item' ? assigned : [],
      })
    }
    if (!outItems.some((i) => i.item_type === 'item')) errors.items ??= 'Add at least one item.'
  }
  const template: ExpenseTemplate = {
    title: d.title.trim().replace(/\s+/g, ' ') || categoryName,
    notes: d.notes.trim(),
    category_id: d.categoryId,
    expense_date: d.date,
    original_amount_minor: amount ?? 0,
    original_currency: d.currency,
    fx_rate_micros: rate,
    payer_split_mode: d.payerMode,
    payers,
    expense_split_mode: d.shareMode,
    shares,
    items: outItems,
  }
  if (Object.keys(errors).length) return { errors }
  try {
    computeAmounts({ ...template, id: 'check', base_currency: baseCurrency })
  } catch (e) {
    if (!(e instanceof LedgerError)) throw e
    Object.assign(errors, ledgerErrors(template, e))
    return { errors }
  }
  return { template, errors }
}

function ledgerErrors(t: ExpenseTemplate, e: LedgerError): DraftErrors {
  // Which side failed? Check payers alone first.
  try {
    computeAmounts({ ...t, id: 'check', base_currency: t.original_currency, expense_split_mode: 'even', shares: t.payers, items: [] })
  } catch (pe) {
    return { payers: message(pe as LedgerError, 'paid') }
  }
  return t.expense_split_mode === 'items' ? { items: message(e, 'items') } : { shares: message(e, 'split') }
}

function message(e: LedgerError, side: 'paid' | 'split' | 'items'): string {
  switch (e.code) {
    case 'exact_mismatch':
      return side === 'items' ? 'The items must add up to the total.' : 'The amounts must add up to the total.'
    case 'percent_mismatch':
      return 'The percentages must add up to 100%.'
    case 'no_participants':
      return 'Choose at least one person.'
  }
  return 'Check the amounts.'
}

/**
 * What's left to assign in exact/percent modes, e.g. "€3.00 left" or
 * "5% over". null when there's nothing to say.
 */
/** How much of an Exact/Percent split is assigned so far (minor units or percent micros), or null when unparseable. */
export function assignedProgress(lines: Record<string, LineDraft>, mode: SplitMode, total: number | null, currency: string, locale?: string): { sum: number; target: number } | null {
  if (mode !== 'exact' && mode !== 'percent') return null
  let sum = 0
  for (const l of Object.values(lines)) {
    if (!l.on) continue
    const v = mode === 'exact' ? parseAmount(l.text || '0', currency, locale) : parsePercent(l.text || '0', locale)
    if (v === null) return null
    sum += v
  }
  return { sum, target: mode === 'exact' ? (total ?? 0) : 1_000_000 }
}

export function remainderHint(lines: Record<string, LineDraft>, mode: SplitMode, total: number | null, currency: string, locale?: string): string | null {
  const progress = assignedProgress(lines, mode, total, currency, locale)
  if (!progress) return null
  const { sum, target } = progress
  const diff = target - sum
  if (diff === 0) return null
  const fmt = (n: number) => (mode === 'exact' ? formatAmount(n, currency, { locale }).text : `${percentInput(n, locale)}%`)
  return diff > 0 ? `${fmt(diff)} left to assign` : `${fmt(-diff)} too much`
}

/** "4 people · €16.12–€16.13 each" for an even split (DESIGN.md §7.12). */
export function evenHint(total: number | null, count: number, currency: string, locale?: string, soloLabel?: string): string {
  if (count === 0) return 'Nobody to split with'
  if (count === 1) return soloLabel ?? '1 person'
  const people = `${count} people`
  if (!total || total <= 0) return people
  const lo = Math.floor(total / count)
  const hi = lo + (total % count ? 1 : 0)
  const f = (n: number) => formatAmount(n, currency, { locale }).text
  return `${people} · ${lo === hi ? f(lo) : `${f(lo)}–${f(hi)}`} each`
}

/** Typed keypad amount: digits with at most one '.' and the currency's decimals. */
export function keypadInput(cur: string, key: string, currency: string): string {
  const scale = minorUnits(currency)
  if (key === 'back') return cur.slice(0, -1)
  if (key === '.') {
    if (scale === 0 || cur.includes('.')) return cur
    return (cur || '0') + '.'
  }
  if (!/^\d$/.test(key)) return cur
  const [whole, frac] = cur.split('.')
  if (frac !== undefined && frac.length >= scale) return cur
  if (frac === undefined && whole.replace(/^0+/, '').length >= 12) return cur
  if (cur === '0') return key
  return cur + key
}
