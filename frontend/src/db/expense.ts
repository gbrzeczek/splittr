import { RATE_SCALE, computeExpense, convert, type Item } from '../ledger'
import type { Expense, ExpenseItem, ExpenseTemplate, Settlement, SplitEntry } from './types'

// Local copy of the server's expense computation (backend/internal/groups
// expenses.go): the TS ledger mirrors the Go one, so the amounts shown
// offline are the ones the server will store.

/** Net adjustment of an itemized expense: tax + tip − discount. */
export function itemAdjustment(items: readonly ExpenseItem[]): number {
  let adj = 0
  for (const it of items) {
    if (it.item_type === 'tax' || it.item_type === 'tip') adj += it.amount_minor
    else if (it.item_type === 'discount') adj -= it.amount_minor
  }
  return adj
}

export function ledgerItems(items: readonly ExpenseItem[]): Item[] {
  return items.filter((i) => i.item_type === 'item').map((i) => ({ id: i.id, amount: i.amount_minor, members: i.members }))
}

/**
 * Recomputes base amount and split amounts from the expense's inputs.
 * Throws a LedgerError when the inputs don't add up.
 */
export function computeAmounts(x: Pick<Expense, 'id' | 'original_amount_minor' | 'original_currency' | 'base_currency' | 'fx_rate_micros' | 'payer_split_mode' | 'expense_split_mode' | 'payers' | 'shares' | 'items'> | (ExpenseTemplate & { id: string; base_currency: string })) {
  const same = x.original_currency === x.base_currency
  const inputs = (es: ReadonlyArray<{ member_id: string; input: number }>, mode: string) =>
    es.map((e) => ({ member_id: e.member_id, input: mode === 'even' ? 0 : e.input }))
  const payers = inputs(x.payers, x.payer_split_mode)
  const shares = x.expense_split_mode === 'items' ? [] : inputs(x.shares, x.expense_split_mode)
  const r = computeExpense({
    id: x.id,
    original_amount: x.original_amount_minor,
    original_currency: x.original_currency,
    base_currency: x.base_currency,
    fx_rate_micros: same ? 1_000_000 : x.fx_rate_micros,
    payer_mode: x.payer_split_mode,
    payers,
    share_mode: x.expense_split_mode,
    shares,
    items: x.expense_split_mode === 'items' ? ledgerItems(x.items) : undefined,
    adjustment: x.expense_split_mode === 'items' ? itemAdjustment(x.items) : undefined,
  })
  const pin = new Map(payers.map((e) => [e.member_id, e.input]))
  const sin = new Map(shares.map((e) => [e.member_id, e.input]))
  return {
    base_amount_minor: r.base_amount,
    fx_rate_micros: same ? 1_000_000 : x.fx_rate_micros,
    payers: r.payers.map<SplitEntry>((p) => ({ member_id: p.member_id, input: pin.get(p.member_id) ?? 0, amount_minor: p.amount })),
    shares: r.shares.map<SplitEntry>((s) => ({ member_id: s.member_id, input: sin.get(s.member_id) ?? 0, amount_minor: s.amount })),
  }
}

/** Recomputed copy of an expense, or the expense unchanged if it doesn't add up. */
export function recomputeExpense(x: Expense): Expense {
  try {
    return { ...x, ...computeAmounts(x) }
  } catch {
    return x
  }
}

export function templateOf(x: Expense): ExpenseTemplate {
  return {
    title: x.title,
    notes: x.notes,
    category_id: x.category_id,
    expense_date: x.expense_date,
    original_amount_minor: x.original_amount_minor,
    original_currency: x.original_currency,
    fx_rate_micros: x.fx_rate_micros,
    payer_split_mode: x.payer_split_mode,
    payers: x.payers.map((p) => ({ member_id: p.member_id, input: p.input })),
    expense_split_mode: x.expense_split_mode,
    shares: x.shares.map((s) => ({ member_id: s.member_id, input: s.input })),
    items: x.items,
  }
}

/** Recomputes a settlement's locked base amount (offline, before the server confirms). */
export function recomputeSettlement(s: Settlement): Settlement {
  try {
    const rate = s.original_currency === s.base_currency ? Number(RATE_SCALE) : s.fx_rate_micros
    return { ...s, fx_rate_micros: rate, base_amount_minor: convert(s.original_amount_minor, s.original_currency, s.base_currency, rate) }
  } catch {
    return s
  }
}
