import { allocate, type Part } from './allocate'
import { LedgerError, MAX_SAFE, compareIds, inRange } from './core'

export type Mode = 'even' | 'exact' | 'percent' | 'shares' | 'items'

/** Fixed-point scale of percent inputs: 100% = 1_000_000. */
export const PERCENT_SCALE = 1_000_000

export interface Entry {
  member_id: string
  input: number
}

export interface Share {
  member_id: string
  amount: number
}

/** Divides total among entries by mode; result follows entry order. */
export function split(total: number, mode: Mode | string, entries: readonly Entry[], seed: string): Share[] {
  if (!inRange(total)) throw new LedgerError('invalid_input')
  if (entries.length === 0) throw new LedgerError('no_participants')
  const seen = new Set<string>()
  for (const e of entries) {
    if (e.member_id === '' || seen.has(e.member_id) || !inRange(e.input) || e.input < 0) {
      throw new LedgerError('invalid_input')
    }
    seen.add(e.member_id)
  }

  let parts: Part[]
  switch (mode) {
    case 'even':
      parts = entries.map((e) => ({ id: e.member_id, weight: 1 }))
      break
    case 'exact': {
      let sum = 0n
      for (const e of entries) {
        sum += BigInt(e.input)
        if (sum > BigInt(MAX_SAFE)) throw new LedgerError('exact_mismatch')
      }
      if (sum !== BigInt(total)) throw new LedgerError('exact_mismatch')
      return entries.map((e) => ({ member_id: e.member_id, amount: e.input }))
    }
    case 'percent': {
      let sum = 0
      for (const e of entries) {
        sum += e.input
        if (sum > PERCENT_SCALE) throw new LedgerError('percent_mismatch')
      }
      if (sum !== PERCENT_SCALE) throw new LedgerError('percent_mismatch')
      parts = entries.map((e) => ({ id: e.member_id, weight: e.input }))
      break
    }
    case 'shares':
      if (!entries.some((e) => e.input > 0)) throw new LedgerError('no_participants')
      parts = entries.map((e) => ({ id: e.member_id, weight: e.input }))
      break
    default:
      throw new LedgerError('invalid_input')
  }
  const amounts = allocate(total, parts, seed)
  return entries.map((e, i) => ({ member_id: e.member_id, amount: amounts[i] }))
}

export interface Item {
  id: string
  amount: number
  /** Quantity weights per member (1 = took part, 2 = "2×"). */
  members: Entry[]
}

/**
 * Itemized split: each item by quantity (seed:itemId), then the net
 * adjustment (tax + tip − discount) proportionally to item subtotals
 * (seed:adj). Result sorted by member id.
 */
export function splitItems(items: readonly Item[], adjustment: number, seed: string): Share[] {
  if (items.length === 0) throw new LedgerError('no_participants')
  if (!inRange(adjustment)) throw new LedgerError('invalid_input')
  const subtotal = new Map<string, number>()
  let itemsSum = 0
  const seenItems = new Set<string>()
  for (const it of items) {
    if (it.id === '' || seenItems.has(it.id) || !inRange(it.amount) || it.amount < 0) {
      throw new LedgerError('invalid_input')
    }
    seenItems.add(it.id)
    if (it.amount === 0) continue
    for (const s of split(it.amount, 'shares', it.members, `${seed}:${it.id}`)) {
      subtotal.set(s.member_id, (subtotal.get(s.member_id) ?? 0) + s.amount)
    }
    itemsSum += it.amount
    if (itemsSum > MAX_SAFE) throw new LedgerError('invalid_input')
  }
  const ids = [...subtotal.entries()].filter(([, v]) => v > 0).map(([id]) => id).sort(compareIds)
  if (ids.length === 0) throw new LedgerError('no_participants')
  if (itemsSum + adjustment < 0) throw new LedgerError('invalid_input')
  const adj = allocate(adjustment, ids.map((id) => ({ id, weight: subtotal.get(id)! })), `${seed}:adj`)
  return ids.map((id, i) => ({ member_id: id, amount: subtotal.get(id)! + adj[i] }))
}
