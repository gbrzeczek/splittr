/// <reference types="node" />
// Differential check against the Go ledger: backend's
// TestWriteDifferentialVectors writes thousands of random cases with Go's
// results, and this checks the TypeScript mirror gives the same answer for
// every one. Run both halves with `make ledger-parity` (SEED=… N=…).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  LedgerError,
  allocate,
  balances,
  computeExpense,
  convert,
  crossRate,
  settleUp,
  simplify,
  split,
  splitItems,
  type ExpenseInput,
  type Item,
} from './index'

const file = process.env.LEDGER_DIFF_IN

interface Case {
  name: string
  error?: string
  expected?: unknown
  [key: string]: unknown
}

/** Runs one case and describes the difference from Go's answer, if any. */
function differs(c: Case, run: () => unknown): string | null {
  let got: unknown
  let err: unknown
  try {
    got = run()
  } catch (e) {
    err = e
  }
  if (err !== undefined && !(err instanceof LedgerError)) return `threw ${String(err)}`
  const code = err instanceof LedgerError ? err.code : undefined
  if (c.error !== undefined || code !== undefined) {
    return c.error === code ? null : `Go error ${c.error ?? 'none'}, TS error ${code ?? 'none'}`
  }
  try {
    expect(got).toEqual(c.expected)
    return null
  } catch {
    return `Go ${JSON.stringify(c.expected)}\n     TS ${JSON.stringify(got)}`
  }
}

const RUNNERS: Record<string, (c: any) => unknown> = {
  convert: (c) => convert(c.amount, c.from, c.to, c.rate_micros),
  cross_rate: (c) => crossRate(c.from, c.to),
  allocate: (c) => allocate(c.total, c.parts, c.seed),
  split: (c) => split(c.total, c.mode, c.entries, c.seed),
  split_items: (c) => splitItems(c.items as Item[], c.adjustment, c.seed),
  expense: (c) => computeExpense(c.input as ExpenseInput),
  balances: (c) => balances(c.members, c.expenses ?? [], c.settlements ?? []),
  settle_up: (c) => settleUp(c.members, c.expenses ?? [], c.settlements ?? []),
  simplify: (c) => simplify(c.balances),
}

describe.skipIf(!file)('ledger matches Go on generated cases', () => {
  const vectors = file ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, Case[]>) : {}
  for (const [fn, run] of Object.entries(RUNNERS)) {
    it(fn, () => {
      const cases = vectors[fn] ?? []
      expect(cases.length, `no ${fn} cases in ${file}`).toBeGreaterThan(0)
      const failures: string[] = []
      for (const c of cases) {
        const d = differs(c, () => run(c))
        if (d) failures.push(`${fn} #${c.name}: ${JSON.stringify({ ...c, expected: undefined, error: undefined })}\n     ${d}`)
      }
      expect(failures.slice(0, 5).join('\n\n'), `${failures.length} of ${cases.length} differ`).toBe('')
    })
  }
})
