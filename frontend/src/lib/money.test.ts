import { describe, expect, it } from 'vitest'
import { formatAmount, toDecimalString } from './money'

describe('toDecimalString', () => {
  it('places the decimal point by the currency minor unit', () => {
    expect(toDecimalString(41280, 'EUR')).toBe('412.80')
    expect(toDecimalString(5, 'EUR')).toBe('0.05')
    expect(toDecimalString(-5, 'EUR')).toBe('-0.05')
    expect(toDecimalString(1500, 'JPY')).toBe('1500')
    expect(toDecimalString(3465, 'KWD')).toBe('3.465')
    expect(toDecimalString(9007199254740991, 'EUR')).toBe('90071992547409.91')
    expect(toDecimalString(123456789012345678901234567890n, 'EUR')).toBe('1234567890123456789012345678.90')
  })
  it('rejects non-integers', () => {
    expect(() => toDecimalString(1.5, 'EUR')).toThrow(RangeError)
  })
})

describe('formatAmount', () => {
  it('formats with locale separators and symbol position', () => {
    expect(formatAmount(123456, 'USD', { locale: 'en-US' }).text).toBe('$1,234.56')
    expect(formatAmount(41280, 'EUR', { locale: 'de-DE' }).text).toBe('412,80 €')
    expect(formatAmount(1500, 'JPY', { locale: 'en-US' }).text).toBe('¥1,500')
    expect(formatAmount(9007199254740991, 'EUR', { locale: 'en-US' }).text).toBe('€90,071,992,547,409.91')
  })
  it('splits symbol, major and minor parts', () => {
    const f = formatAmount(41280, 'EUR', { locale: 'en-IE' })
    expect(f.parts).toEqual([
      { type: 'symbol', value: '€' },
      { type: 'major', value: '412' },
      { type: 'minor', value: '.80' },
    ])
    expect(formatAmount(1500, 'JPY', { locale: 'en-US' }).parts.some((p) => p.type === 'minor')).toBe(false)
  })
  it('uses U+2212 for negatives and + only when signed', () => {
    expect(formatAmount(-2400, 'EUR', { locale: 'en-IE' }).text).toBe('−€24.00')
    expect(formatAmount(8640, 'EUR', { locale: 'en-IE', signed: true }).text).toBe('+€86.40')
    expect(formatAmount(8640, 'EUR', { locale: 'en-IE' }).text).toBe('€86.40')
    expect(formatAmount(0, 'EUR', { locale: 'en-IE', signed: true }).text).toBe('€0.00')
  })
  it('has a spoken form', () => {
    expect(formatAmount(8640, 'EUR', { locale: 'en-US' }).spoken).toBe('86.40 euros')
  })
})
