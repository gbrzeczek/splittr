import { minorUnits } from '../ledger/currency'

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

// --- Input parsing (string operations only; never through a float) ---------

/** The locale's decimal separator ("." or ","). */
export function decimalSeparator(locale?: string): string {
  try {
    return new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === 'decimal')?.value ?? '.'
  } catch {
    return '.'
  }
}

/**
 * Parses a typed decimal ("12.5", "12,50", "1 234,5", "1,234.50") into an
 * integer scaled by 10^scale. Returns null when it isn't a number, is
 * negative, or has more decimals than `scale`.
 */
export function parseDecimal(text: string, scale: number, locale?: string): number | null {
  let t = text.replace(/[\s  ']/g, '')
  if (t === '') return null
  const dots = (t.match(/\./g) ?? []).length
  const commas = (t.match(/,/g) ?? []).length
  let dec = ''
  if (dots && commas) {
    dec = t.lastIndexOf('.') > t.lastIndexOf(',') ? '.' : ','
  } else if (dots + commas === 1) {
    const sep = dots ? '.' : ','
    const after = t.length - t.indexOf(sep) - 1
    // "1,000" in a locale that uses "." for decimals is a thousands group.
    dec = after === 3 && sep !== decimalSeparator(locale) && scale < 3 ? '' : sep
  } else if (dots + commas > 1) {
    dec = ''
  }
  const group = dec === '.' ? ',' : dec === ',' ? '.' : /[.,]/
  t = dec ? t.split(group as string).join('') : t.replace(/[.,]/g, '')
  const [whole, frac = '', ...rest] = dec ? t.split(dec) : [t]
  if (rest.length || !/^\d*$/.test(whole) || !/^\d*$/.test(frac) || (whole === '' && frac === '')) return null
  if (frac.length > scale) return null
  const digits = (whole || '0') + frac.padEnd(scale, '0')
  const n = Number(digits.replace(/^0+(?=\d)/, ''))
  return Number.isSafeInteger(n) ? n : null
}

/** Parses a money input into minor units of `currency`. */
export function parseAmount(text: string, currency: string, locale?: string): number | null {
  return parseDecimal(text, minorUnits(currency), locale)
}

/** An integer scaled by 10^scale as a plain decimal string, trailing zeros trimmed. */
export function scaledToString(n: number, scale: number, opts: { keep?: number; locale?: string } = {}): string {
  const neg = n < 0
  const digits = String(Math.abs(n)).padStart(scale + 1, '0')
  let frac = scale ? digits.slice(-scale) : ''
  const whole = scale ? digits.slice(0, -scale) : digits
  const keep = opts.keep ?? 0
  while (frac.length > keep && frac.endsWith('0')) frac = frac.slice(0, -1)
  return (neg ? '-' : '') + whole + (frac ? decimalSeparator(opts.locale) + frac : '')
}

/** Minor units as an editable input string ("12.50"). */
export function amountInput(minor: number, currency: string, locale?: string): string {
  const scale = minorUnits(currency)
  return scaledToString(minor, scale, { keep: scale, locale })
}

/** Percent input ("33.3333") ↔ parts per million (333333). */
export const parsePercent = (text: string, locale?: string) => parseDecimal(text, 4, locale)
export const percentInput = (ppm: number, locale?: string) => scaledToString(ppm, 4, { locale })

/** Exchange-rate input ("0.921042") ↔ micros (921042). */
export const parseRate = (text: string, locale?: string) => parseDecimal(text, 6, locale)
export const rateInput = (micros: number, locale?: string) => scaledToString(micros, 6, { locale })
