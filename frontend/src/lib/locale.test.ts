import { expect, it } from 'vitest'
import { currencyForLocale } from './locale'

it('infers the default currency from the locale region', () => {
  expect(currencyForLocale('pl-PL')).toBe('PLN')
  expect(currencyForLocale('pl')).toBe('PLN')
  expect(currencyForLocale('de-AT')).toBe('EUR')
  expect(currencyForLocale('en-GB')).toBe('GBP')
  expect(currencyForLocale('en-US')).toBe('USD')
  expect(currencyForLocale('ja')).toBe('JPY')
  expect(currencyForLocale('xx-QQ')).toBe('EUR')
  expect(currencyForLocale(undefined)).toBe('EUR')
})
