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

it('uses the iOS switch haptic when the Vibration API is missing', async () => {
  const { vi } = await import('vitest')
  vi.resetModules()
  const nav = navigator as Navigator & { vibrate?: unknown }
  const savedVibrate = nav.vibrate
  Object.defineProperty(navigator, 'vibrate', { value: undefined, configurable: true })
  Object.defineProperty(navigator, 'userAgent', { value: iphoneSafari, configurable: true })
  const savedMatch = window.matchMedia
  window.matchMedia = ((q: string) => ({ matches: q.includes('coarse'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  const clicks: string[] = []
  const spy = vi.spyOn(HTMLLabelElement.prototype, 'click').mockImplementation(function (this: HTMLLabelElement) {
    clicks.push(this.querySelector('input')?.getAttribute('switch') ?? 'none')
  })
  try {
    const { haptic } = await import('./platform')
    haptic.tap()
    expect(clicks).toEqual([''])
    expect(document.head.querySelector('label')).toBeNull()
  } finally {
    spy.mockRestore()
    window.matchMedia = savedMatch
    Object.defineProperty(navigator, 'vibrate', { value: savedVibrate, configurable: true })
  }
})

it('plays the iOS long-press haptic when the finger lifts, and on Android right away', async () => {
  const { vi } = await import('vitest')
  vi.resetModules()
  const nav = navigator as Navigator & { vibrate?: unknown }
  const savedVibrate = nav.vibrate
  const savedUA = navigator.userAgent
  const savedMatch = window.matchMedia
  Object.defineProperty(navigator, 'vibrate', { value: undefined, configurable: true })
  Object.defineProperty(navigator, 'userAgent', { value: iphoneSafari, configurable: true })
  window.matchMedia = ((q: string) => ({ matches: q.includes('coarse'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  let clicks = 0
  const spy = vi.spyOn(HTMLLabelElement.prototype, 'click').mockImplementation(() => {
    clicks++
  })
  try {
    const { haptic } = await import('./platform')
    haptic.longPress()
    expect(clicks).toBe(0)
    window.dispatchEvent(new Event('touchend'))
    expect(clicks).toBe(1)
    window.dispatchEvent(new Event('touchend'))
    expect(clicks).toBe(1)

    // A cancelled touch drops it.
    haptic.longPress()
    window.dispatchEvent(new Event('touchcancel'))
    window.dispatchEvent(new Event('touchend'))
    expect(clicks).toBe(1)
  } finally {
    spy.mockRestore()
    window.matchMedia = savedMatch
    Object.defineProperty(navigator, 'userAgent', { value: savedUA, configurable: true })
  }

  vi.resetModules()
  const vibrate = vi.fn()
  Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true })
  try {
    const { haptic } = await import('./platform')
    haptic.longPress()
    expect(vibrate).toHaveBeenCalledWith(20)
  } finally {
    Object.defineProperty(navigator, 'vibrate', { value: savedVibrate, configurable: true })
  }
})
