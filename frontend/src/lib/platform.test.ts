import { expect, it } from 'vitest'
import { isIOSSafari } from './platform'

const iphoneSafari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const iphoneChrome = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1'
const ipadOS = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'
const android = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'

it('detects iOS Safari only', () => {
  expect(isIOSSafari(iphoneSafari, 5)).toBe(true)
  expect(isIOSSafari(ipadOS, 5)).toBe(true)
  expect(isIOSSafari(ipadOS, 0)).toBe(false) // desktop Safari
  expect(isIOSSafari(iphoneChrome, 5)).toBe(false)
  expect(isIOSSafari(android, 5)).toBe(false)
})
