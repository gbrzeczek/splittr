import { describe, expect, it } from 'vitest'
import { formatAmount, toDecimalString, amountInput, parseAmount, parsePercent, percentInput, parseRate, rateInput } from './money'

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

describe('input parsing', () => {
  it('parses decimals without floats', () => {
    expect(parseAmount('12.5', 'EUR', 'en-US')).toBe(1250)
    expect(parseAmount('12,50', 'EUR', 'pl-PL')).toBe(1250)
    expect(parseAmount('1 234,56', 'EUR', 'pl-PL')).toBe(123456)
    expect(parseAmount('1,234.56', 'USD', 'en-US')).toBe(123456)
    expect(parseAmount('1,000', 'USD', 'en-US')).toBe(100000)
    expect(parseAmount('0.1', 'USD')).toBe(10)
    expect(parseAmount('12.345', 'EUR')).toBeNull()
    expect(parseAmount('1.234', 'KWD')).toBe(1234)
    expect(parseAmount('1500', 'JPY')).toBe(1500)
    expect(parseAmount('15.5', 'JPY')).toBeNull()
    expect(parseAmount('-3', 'EUR')).toBeNull()
    expect(parseAmount('abc', 'EUR')).toBeNull()
    expect(parseAmount('', 'EUR')).toBeNull()
  })
  it('round-trips percents and rates', () => {
    expect(parsePercent('33.3333')).toBe(333333)
    expect(parsePercent('100')).toBe(1000000)
    expect(percentInput(333334, 'en-US')).toBe('33.3334')
    expect(parseRate('0.921042')).toBe(921042)
    expect(rateInput(162600000, 'en-US')).toBe('162.6')
    expect(rateInput(1000000, 'en-US')).toBe('1')
    expect(amountInput(1250, 'EUR', 'de-DE')).toBe('12,50')
    expect(amountInput(1500, 'JPY', 'en-US')).toBe('1500')
  })
})
