// Shared helpers for the ledger. Mirrors backend/internal/ledger/doc.go.
// Money is always an integer count of minor units (a safe-integer `number`
// at the API boundary); products that may exceed 2^53 use BigInt.

/** Largest magnitude accepted for amounts, weights and inputs (2^53 − 1). */
export const MAX_SAFE = Number.MAX_SAFE_INTEGER

export type LedgerErrorCode =
  | 'invalid_input'
  | 'no_participants'
  | 'exact_mismatch'
  | 'percent_mismatch'
  | 'unbalanced'

export class LedgerError extends Error {
  readonly code: LedgerErrorCode
  constructor(code: LedgerErrorCode) {
    super(`ledger: ${code}`)
    this.code = code
  }
}

export function inRange(v: number): boolean {
  return Number.isSafeInteger(v)
}

const encoder = new TextEncoder()

/** Compares ids by their UTF-8 bytes, like Go string comparison. */
export function compareIds(a: string, b: string): number {
  if (a === b) return 0
  const x = encoder.encode(a)
  const y = encoder.encode(b)
  const n = Math.min(x.length, y.length)
  for (let i = 0; i < n; i++) {
    if (x[i] !== y[i]) return x[i] - y[i]
  }
  return x.length - y.length
}
