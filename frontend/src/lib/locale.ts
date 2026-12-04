// Locale helpers: the user's default currency is inferred from their locale
// region at sign-up (SPEC §1.1) and can be changed later.

const EURO_REGIONS = 'AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK AD MC SM VA ME XK'.split(' ')

const REGION_CURRENCY: Record<string, string> = {
  PL: 'PLN', GB: 'GBP', US: 'USD', CH: 'CHF', LI: 'CHF', CZ: 'CZK', SE: 'SEK', NO: 'NOK',
  DK: 'DKK', IS: 'ISK', HU: 'HUF', RO: 'RON', RS: 'RSD', UA: 'UAH', TR: 'TRY', IL: 'ILS',
  JP: 'JPY', KR: 'KRW', CN: 'CNY', HK: 'HKD', TW: 'TWD', SG: 'SGD', IN: 'INR', TH: 'THB',
  ID: 'IDR', MY: 'MYR', PH: 'PHP', VN: 'VND', AU: 'AUD', NZ: 'NZD', CA: 'CAD', MX: 'MXN',
  BR: 'BRL', AR: 'ARS', CL: 'CLP', CO: 'COP', PE: 'PEN', ZA: 'ZAR', EG: 'EGP', MA: 'MAD',
  AE: 'AED', SA: 'SAR', QA: 'QAR', KW: 'KWD', BH: 'BHD', GE: 'GEL', AM: 'AMD', KZ: 'KZT',
}
for (const r of EURO_REGIONS) REGION_CURRENCY[r] = 'EUR'

/** Currency for a BCP 47 locale's region, or EUR when unknown. */
export function currencyForLocale(locale: string | undefined): string {
  if (!locale) return 'EUR'
  let region: string | undefined
  try {
    region = new Intl.Locale(locale).maximize().region
  } catch {
    region = undefined
  }
  return (region && REGION_CURRENCY[region]) || 'EUR'
}

export function userLocale(): string {
  return typeof navigator !== 'undefined' ? navigator.language : 'en'
}

/** Common currencies offered in pickers, most likely first. */
export const COMMON_CURRENCIES = [
  'EUR', 'USD', 'GBP', 'PLN', 'CHF', 'CZK', 'SEK', 'NOK', 'DKK', 'HUF', 'RON', 'TRY',
  'JPY', 'KRW', 'CNY', 'HKD', 'SGD', 'INR', 'THB', 'AUD', 'NZD', 'CAD', 'MXN', 'BRL',
  'ZAR', 'AED', 'ILS', 'UAH', 'ISK', 'KWD',
]

export function currencyName(code: string, locale = userLocale()): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'currency' }).of(code) ?? code
  } catch {
    return code
  }
}
