export const PORT = Number(process.env.E2E_PORT ?? 18080)
export const BASE_URL = `http://localhost:${PORT}`
/** Rates the FX stub serves (base EUR, like Frankfurter). */
export const FX_RATES = { USD: 1.0834, PLN: 4.3215, GBP: 0.8412, JPY: 162.6 }
