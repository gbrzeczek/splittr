import { allocate } from './allocate'
import { LedgerError, MAX_SAFE } from './core'
import { convert } from './currency'
import { split, splitItems, type Entry, type Item, type Mode, type Share } from './split'

export interface ExpenseInput {
  id: string
  original_amount: number
  original_currency: string
  base_currency: string
  fx_rate_micros: number
  payer_mode: Mode
  payers: Entry[]
  share_mode: Mode
  shares?: Entry[]
  items?: Item[]
  adjustment?: number
}

export interface ExpenseResult {
  base_amount: number
  payers: Share[]
  shares: Share[]
}

function rebase(total: number, shares: Share[], seed: string): Share[] {
  const amounts = allocate(total, shares.map((s) => ({ id: s.member_id, weight: s.amount })), seed)
  return shares.map((s, i) => ({ member_id: s.member_id, amount: amounts[i] }))
}

/** Mirrors ledger.ComputeExpense in Go; see its documentation. */
export function computeExpense(input: ExpenseInput): ExpenseResult {
  const { id, original_amount: orig } = input
  if (id === '' || !Number.isSafeInteger(orig) || orig <= 0 || orig > MAX_SAFE || input.payer_mode === 'items') {
    throw new LedgerError('invalid_input')
  }
  const base = convert(orig, input.original_currency, input.base_currency, input.fx_rate_micros)
  if (base <= 0) throw new LedgerError('invalid_input')
  let payers = split(orig, input.payer_mode, input.payers, `${id}:payers`)
  let shares: Share[]
  if (input.share_mode === 'items') {
    shares = splitItems(input.items ?? [], input.adjustment ?? 0, `${id}:shares`)
    if (shares.reduce((t, s) => t + s.amount, 0) !== orig) throw new LedgerError('exact_mismatch')
  } else {
    shares = split(orig, input.share_mode, input.shares ?? [], `${id}:shares`)
  }
  if (input.original_currency !== input.base_currency) {
    payers = rebase(base, payers, `${id}:payers:base`)
    shares = rebase(base, shares, `${id}:shares:base`)
  }
  return { base_amount: base, payers, shares }
}
