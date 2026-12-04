import { LedgerError, MAX_SAFE, compareIds, inRange } from './core'
import { validCurrency } from './currency'
import type { Share } from './split'
import type { ExpenseResult } from './expense'

export interface Settlement {
  from: string
  to: string
  amount: number
}

export interface Balance {
  member_id: string
  net: number
}

export interface Transfer {
  from: string
  to: string
  amount: number
}

/** net = paid − share + settlements paid − settlements received. Sorted by id. */
export function balances(
  members: readonly string[],
  expenses: readonly Pick<ExpenseResult, 'payers' | 'shares'>[],
  settlements: readonly Settlement[],
): Balance[] {
  const net = new Map<string, bigint>()
  const add = (id: string, v: bigint) => net.set(id, (net.get(id) ?? 0n) + v)
  for (const m of members) add(m, 0n)
  for (const e of expenses) {
    for (const p of e.payers) add(p.member_id, BigInt(p.amount))
    for (const s of e.shares) add(s.member_id, -BigInt(s.amount))
  }
  for (const s of settlements) {
    if (!Number.isSafeInteger(s.amount) || s.amount <= 0 || s.from === s.to) throw new LedgerError('invalid_input')
    add(s.from, BigInt(s.amount))
    add(s.to, -BigInt(s.amount))
  }
  const ids = [...net.keys()].sort(compareIds)
  let sum = 0n
  const out: Balance[] = []
  for (const id of ids) {
    const v = net.get(id)!
    if (v > BigInt(MAX_SAFE) || v < -BigInt(MAX_SAFE)) throw new LedgerError('invalid_input')
    out.push({ member_id: id, net: Number(v) })
    sum += v
  }
  if (sum !== 0n) throw new LedgerError('unbalanced')
  return out
}

/** Largest number of non-zero balances solved with the exact partition. */
export const EXACT_SIMPLIFY_LIMIT = 12

/** Mirrors ledger.Simplify in Go; see its documentation. */
export function simplify(input: readonly Balance[]): Transfer[] {
  const seen = new Set<string>()
  let sum = 0n
  const nz: Balance[] = []
  for (const b of input) {
    if (b.member_id === '' || seen.has(b.member_id) || !inRange(b.net)) throw new LedgerError('invalid_input')
    seen.add(b.member_id)
    sum += BigInt(b.net)
    if (b.net !== 0) nz.push(b)
  }
  if (sum !== 0n) throw new LedgerError('unbalanced')
  nz.sort((a, b) => compareIds(a.member_id, b.member_id))
  if (nz.length === 0) return []

  const groups = nz.length <= EXACT_SIMPLIFY_LIMIT ? zeroSumPartition(nz) : [nz.map((_, i) => i)]
  const out: Transfer[] = []
  for (const g of groups) out.push(...greedySettle(g.map((i) => nz[i])))
  return out
}

function zeroSumPartition(nz: Balance[]): number[][] {
  const n = nz.length
  const full = (1 << n) - 1
  const sums = new Array<bigint>(full + 1).fill(0n)
  const dp = new Array<number>(full + 1).fill(0)
  for (let mask = 1; mask <= full; mask++) {
    const low = mask & -mask
    const i = 31 - Math.clz32(low)
    sums[mask] = sums[mask ^ low] + BigInt(nz[i].net)
    let best = -1
    for (let j = 0; j < n; j++) {
      if (mask & (1 << j) && dp[mask ^ (1 << j)] > best) best = dp[mask ^ (1 << j)]
    }
    dp[mask] = best + (sums[mask] === 0n ? 1 : 0)
  }
  const removal: number[] = []
  for (let mask = full; mask !== 0; ) {
    const z = sums[mask] === 0n ? 1 : 0
    for (let j = 0; j < n; j++) {
      if (mask & (1 << j) && dp[mask ^ (1 << j)] + z === dp[mask]) {
        removal.push(j)
        mask ^= 1 << j
        break
      }
    }
  }
  const groups: number[][] = []
  let cur: number[] = []
  let mask = 0
  for (let k = removal.length - 1; k >= 0; k--) {
    const j = removal[k]
    mask |= 1 << j
    cur.push(j)
    if (sums[mask] === 0n) {
      groups.push(cur.sort((a, b) => a - b))
      cur = []
    }
  }
  return groups.sort((a, b) => a[0] - b[0])
}

function greedySettle(members: Balance[]): Transfer[] {
  const bal = members.map((b) => ({ ...b }))
  const out: Transfer[] = []
  for (;;) {
    let c = -1
    let d = -1
    bal.forEach((b, i) => {
      if (b.net > 0 && (c < 0 || b.net > bal[c].net)) c = i
      if (b.net < 0 && (d < 0 || b.net < bal[d].net)) d = i
    })
    if (c < 0 || d < 0) return out
    const amt = Math.min(bal[c].net, -bal[d].net)
    out.push({ from: bal[d].member_id, to: bal[c].member_id, amount: amt })
    bal[c].net -= amt
    bal[d].net += amt
  }
}

export interface CurrencyExpense {
  currency: string
  payers: Share[]
  shares: Share[]
}

export interface CurrencySettlement extends Settlement {
  currency: string
}

export interface CurrencyLedger {
  currency: string
  balances: Balance[]
  transfers: Transfer[]
}

/** Mirrors ledger.SettleUp in Go: balances and transfers per currency, never converted. */
export function settleUp(
  members: readonly string[],
  expenses: readonly CurrencyExpense[],
  settlements: readonly CurrencySettlement[],
): CurrencyLedger[] {
  const exp = new Map<string, CurrencyExpense[]>()
  const set = new Map<string, Settlement[]>()
  for (const e of expenses) {
    if (!validCurrency(e.currency)) throw new LedgerError('invalid_input')
    exp.set(e.currency, [...(exp.get(e.currency) ?? []), e])
  }
  for (const s of settlements) {
    if (!validCurrency(s.currency)) throw new LedgerError('invalid_input')
    set.set(s.currency, [...(set.get(s.currency) ?? []), s])
  }
  const codes = [...new Set([...exp.keys(), ...set.keys()])].sort(compareIds)
  const out: CurrencyLedger[] = []
  for (const c of codes) {
    const bal = balances(members, exp.get(c) ?? [], set.get(c) ?? [])
    const transfers = simplify(bal)
    if (transfers.length > 0) out.push({ currency: c, balances: bal, transfers })
  }
  return out
}
