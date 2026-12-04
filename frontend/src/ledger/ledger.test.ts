import { describe, expect, it } from 'vitest'
import vectors from '../../../shared/ledger_vectors.json'
import {
  LedgerError,
  allocate,
  balances,
  computeExpense,
  convert,
  crossRate,
  minorUnits,
  settleUp,
  simplify,
  split,
  splitItems,
  type ExpenseInput,
  type Item,
} from './index'

type Vector = { name: string; error?: string; expected?: unknown }

function check(v: Vector, run: () => unknown) {
  if (v.error) {
    let err: unknown
    try {
      run()
    } catch (e) {
      err = e
    }
    expect(err, v.name).toBeInstanceOf(LedgerError)
    expect((err as LedgerError).code, v.name).toBe(v.error)
  } else {
    expect(run(), v.name).toEqual(v.expected)
  }
}

describe('shared/ledger_vectors.json', () => {
  it('minor units', () => {
    for (const v of vectors.minor_units) expect(minorUnits(v.currency), v.currency).toBe(v.expected)
  })
  it('convert', () => {
    for (const v of vectors.convert) check(v, () => convert(v.amount, v.from, v.to, v.rate_micros))
  })
  it('cross_rate', () => {
    for (const v of vectors.cross_rate) check(v, () => crossRate(v.from, v.to))
  })
  it('allocate', () => {
    for (const v of vectors.allocate) check(v, () => allocate(v.total, v.parts, v.seed))
  })
  it('split', () => {
    for (const v of vectors.split) check(v, () => split(v.total, v.mode, v.entries, v.seed))
  })
  it('split_items', () => {
    for (const v of vectors.split_items) check(v, () => splitItems(v.items as Item[], v.adjustment, v.seed))
  })
  it('expense', () => {
    for (const v of vectors.expense) check(v, () => computeExpense(v.input as ExpenseInput))
  })
  it('balances', () => {
    for (const v of vectors.balances) check(v, () => balances(v.members, v.expenses, v.settlements))
  })
  it('settle up', () => {
    for (const v of vectors.settle_up) check(v, () => settleUp(v.members, v.expenses, v.settlements))
  })
  it('simplify', () => {
    for (const v of vectors.simplify) check(v, () => simplify(v.balances))
  })
})

// Deterministic pseudo-random numbers for property checks.
function rng(seed: number) {
  let s = seed >>> 0
  return (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s % n
  }
}

describe('invariants', () => {
  it('allocations sum to the total and stay within one unit of the exact share', () => {
    const r = rng(1)
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    for (let n = 0; n < 3000; n++) {
      const parts = ids.slice(0, 1 + r(ids.length)).map((id) => ({ id, weight: r(1000) }))
      const sumW = parts.reduce((t, p) => t + p.weight, 0)
      if (sumW === 0) continue
      const total = r(1_000_000) - 500_000
      const got = allocate(total, parts, 'seed')
      expect(got.reduce((t, v) => t + v, 0)).toBe(total)
      got.forEach((g, i) => {
        const diff = g * sumW - total * parts[i].weight
        expect(Math.abs(diff)).toBeLessThan(sumW)
      })
    }
  })

  it('simplified transfers settle every balance', () => {
    const r = rng(2)
    const ids = 'abcdefghijklmno'.split('')
    for (let n = 0; n < 200; n++) {
      const k = 2 + r(ids.length - 1)
      const bals = ids.slice(0, k - 1).map((id) => ({ member_id: id, net: r(2000) - 1000 }))
      bals.push({ member_id: ids[k - 1], net: -bals.reduce((t, b) => t + b.net, 0) })
      const net = new Map(bals.map((b) => [b.member_id, b.net]))
      const transfers = simplify(bals)
      for (const t of transfers) {
        expect(t.amount).toBeGreaterThan(0)
        net.set(t.from, net.get(t.from)! + t.amount)
        net.set(t.to, net.get(t.to)! - t.amount)
      }
      for (const v of net.values()) expect(v).toBe(0)
      const nonzero = bals.filter((b) => b.net !== 0).length
      if (nonzero > 0) expect(transfers.length).toBeLessThanOrEqual(nonzero - 1)
    }
  })
})
