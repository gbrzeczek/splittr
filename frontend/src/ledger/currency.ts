import { LedgerError, MAX_SAFE, inRange } from './core'

/** Fixed-point scale of fx_rate_micros (1.000000 = 1_000_000). */
export const RATE_SCALE = 1_000_000n

const MINOR_UNIT_EXCEPTIONS: Record<string, number> = {
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0,
  RWF: 0, UGX: 0, UYI: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
  CLF: 4, UYW: 4,
}

/** Whether code looks like an ISO-4217 code (three upper-case ASCII letters). */
export function validCurrency(code: string): boolean {
  return /^[A-Z]{3}$/.test(code)
}

/** Decimal places of a currency's minor unit; unknown codes default to 2. */
export function minorUnits(code: string): number {
  return MINOR_UNIT_EXCEPTIONS[code] ?? 2
}

function divRoundHalfAway(num: bigint, den: bigint): bigint {
  const neg = num < 0n
  const abs = neg ? -num : num
  let q = abs / den
  const r = abs % den
  if (2n * r >= den) q += 1n
  return neg ? -q : q
}

/**
 * Converts `amount` minor units of `from` into `to`, where one major unit of
 * `from` equals rateMicros/1e6 major units of `to`, rounding half away from
 * zero. Same-currency conversion returns `amount` unchanged.
 */
export function convert(amount: number, from: string, to: string, rateMicros: number): number {
  if (!validCurrency(from) || !validCurrency(to) || !inRange(amount) ||
      !Number.isSafeInteger(rateMicros) || rateMicros <= 0) {
    throw new LedgerError('invalid_input')
  }
  if (from === to) return amount
  const num = BigInt(amount) * BigInt(rateMicros) * 10n ** BigInt(minorUnits(to))
  const den = RATE_SCALE * 10n ** BigInt(minorUnits(from))
  const res = divRoundHalfAway(num, den)
  if (res > BigInt(MAX_SAFE) || res < -BigInt(MAX_SAFE)) throw new LedgerError('invalid_input')
  return Number(res)
}

/**
 * Mirrors ledger.CrossRate in Go: the rate from one currency to another out
 * of two rates against a common base (1 base = fromMicros/1e6 "from"),
 * rounded half away from zero.
 */
export function crossRate(fromMicros: number, toMicros: number): number {
  if (!Number.isSafeInteger(fromMicros) || !Number.isSafeInteger(toMicros) || fromMicros <= 0 || toMicros <= 0) {
    throw new LedgerError('invalid_input')
  }
  const res = divRoundHalfAway(BigInt(toMicros) * RATE_SCALE, BigInt(fromMicros))
  if (res <= 0n || res > BigInt(MAX_SAFE)) throw new LedgerError('invalid_input')
  return Number(res)
}
