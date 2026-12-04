import { minorUnits } from '../ledger'

// Money display built from integer minor units with string operations only
// (DESIGN.md §11.5, AGENTS.md rule 3): the integer is turned into an exact
// decimal string, which Intl.NumberFormat formats without going through a
// floating-point number.

export type AmountPartType = 'symbol' | 'major' | 'minor' | 'literal'
export interface AmountPart {
  type: AmountPartType
  value: string
}

export interface FormattedAmount {
  /** '' for zero or unsigned positive, '+' or '−' (U+2212). */
  sign: '' | '+' | '−'
  parts: AmountPart[]
  /** The full display string, sign included. */
  text: string
  /** Spoken form without sign, e.g. "86.40 euros". */
  spoken: string
}

/** Exact decimal string ("1234.50") for an integer amount of minor units. */
export function toDecimalString(minor: bigint | number, currency: string): string {
  if (typeof minor === 'number' && !Number.isSafeInteger(minor)) {
    throw new RangeError('amount must be a safe integer of minor units')
  }
  const big = BigInt(minor)
  const neg = big < 0n
  const digits = (neg ? -big : big).toString()
  const scale = minorUnits(currency)
  if (scale === 0) return (neg ? '-' : '') + digits
  const padded = digits.padStart(scale + 1, '0')
  return `${neg ? '-' : ''}${padded.slice(0, -scale)}.${padded.slice(-scale)}`
}

const cache = new Map<string, Intl.NumberFormat>()
function nf(locale: string | undefined, currency: string, display: 'symbol' | 'name'): Intl.NumberFormat {
  const key = `${locale}|${currency}|${display}`
  let f = cache.get(key)
  if (!f) {
    const scale = minorUnits(currency)
    f = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      currencyDisplay: display === 'name' ? 'name' : 'narrowSymbol',
      minimumFractionDigits: scale,
      maximumFractionDigits: scale,
      signDisplay: 'never',
    })
    cache.set(key, f)
  }
  return f
}

/**
 * Formats an integer amount of minor units for display. With `signed`, a
 * positive amount gets an explicit '+'; negatives always use U+2212.
 */
export function formatAmount(
  minor: bigint | number,
  currency: string,
  opts: { locale?: string; signed?: boolean } = {},
): FormattedAmount {
  const dec = toDecimalString(minor, currency)
  const negative = dec.startsWith('-')
  const abs = negative ? dec.slice(1) : dec
  const isZero = /^[0.]+$/.test(abs)
  const sign: FormattedAmount['sign'] = negative && !isZero ? '−' : opts.signed && !isZero ? '+' : ''

  const raw = nf(opts.locale, currency, 'symbol').formatToParts(abs as Intl.StringNumericLiteral)
  const parts: AmountPart[] = []
  const push = (type: AmountPartType, value: string) => {
    const last = parts[parts.length - 1]
    if (last && last.type === type) last.value += value
    else parts.push({ type, value })
  }
  for (const p of raw) {
    switch (p.type) {
      case 'currency':
        push('symbol', p.value)
        break
      case 'integer':
      case 'group':
        push('major', p.value)
        break
      case 'decimal':
      case 'fraction':
        push('minor', p.value)
        break
      case 'minusSign':
      case 'plusSign':
        break
      default:
        push('literal', p.value)
    }
  }
  const text = sign + parts.map((p) => p.value).join('')
  const spoken = nf(opts.locale, currency, 'name').format(abs as Intl.StringNumericLiteral)
  return { sign, parts, text, spoken }
}
