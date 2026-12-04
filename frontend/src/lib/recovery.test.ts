import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  _resetRecoveryStateForTest,
  installChunkErrorRecovery,
  isChunkLoadError,
  reloadApp,
  tryAutoReloadForChunkError,
} from './recovery'

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v)
    },
    removeItem: (k) => {
      map.delete(k)
    },
  }
}

const origServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')

function mockServiceWorker(sw: unknown) {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: sw,
  })
}

afterEach(() => {
  _resetRecoveryStateForTest()
  sessionStorage.clear()
  if (origServiceWorker) {
    Object.defineProperty(navigator, 'serviceWorker', origServiceWorker)
  } else {
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
    delete (navigator as unknown as Record<string, unknown>).serviceWorker
  }
  vi.useRealTimers()
})

describe('isChunkLoadError', () => {
  it('recognizes stale chunk failures across browsers', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://app/assets/GroupCharts-abc.js'))).toBe(true)
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true)
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module: /assets/ChartsTab.js'))).toBe(true)
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/index.css'))).toBe(true)
    const named = new Error('boom')
    named.name = 'ChunkLoadError'
    expect(isChunkLoadError(named)).toBe(true)
  })

  it('ignores unrelated errors', () => {
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false)
    expect(isChunkLoadError(null)).toBe(false)
    expect(isChunkLoadError(undefined)).toBe(false)
  })
})

describe('reloadApp', () => {
  it('reloads immediately when no waiting service worker is registered', async () => {
    mockServiceWorker({
      getRegistration: vi.fn().mockResolvedValue({ waiting: null }),
    })
    const reload = vi.fn()
    await reloadApp({ reload })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('activates a waiting service worker and reloads on controllerchange', async () => {
    const target = new EventTarget()
    const postMessage = vi.fn(() => {
      queueMicrotask(() => target.dispatchEvent(new Event('controllerchange')))
    })
    mockServiceWorker({
      getRegistration: vi.fn().mockResolvedValue({ waiting: { postMessage } }),
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
    })
    const reload = vi.fn()
    await reloadApp({ reload })
    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('falls back to reload if controllerchange never fires', async () => {
    vi.useFakeTimers()
    const target = new EventTarget()
    const postMessage = vi.fn()
    mockServiceWorker({
      getRegistration: vi.fn().mockResolvedValue({ waiting: { postMessage } }),
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
    })
    const reload = vi.fn()
    const p = reloadApp({ reload, timeoutMs: 200 })
    await vi.advanceTimersByTimeAsync(200)
    await p
    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
    expect(reload).toHaveBeenCalledTimes(1)
  })
})

describe('tryAutoReloadForChunkError', () => {
  it('reloads once and suppresses repeat reloads during the cooldown window', () => {
    const storage = memoryStorage()
    const reload = vi.fn()

    expect(tryAutoReloadForChunkError({ now: 100_000, storage, reload })).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)

    // Simulated page reload resets in-memory state, but sessionStorage keeps the cooldown.
    _resetRecoveryStateForTest()
    expect(tryAutoReloadForChunkError({ now: 110_000, storage, reload })).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)

    // After cooldown expires, a later deployment can recover again.
    expect(tryAutoReloadForChunkError({ now: 135_000, storage, reload })).toBe(true)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('does not loop when storage is unavailable or throws', () => {
    const reload = vi.fn()
    expect(tryAutoReloadForChunkError({ storage: null, reload })).toBe(false)
    expect(
      tryAutoReloadForChunkError({
        storage: {
          getItem: () => {
            throw new Error('blocked')
          },
          setItem: () => {
            throw new Error('blocked')
          },
        },
        reload,
      }),
    ).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })
})

describe('installChunkErrorRecovery', () => {
  it('triggers a one-shot reload on vite:preloadError and cleans up on unsubscribe', () => {
    const reload = vi.fn()
    const unsubscribe = installChunkErrorRecovery({ reload })

    window.dispatchEvent(new Event('vite:preloadError'))
    expect(reload).toHaveBeenCalledTimes(1)

    // Duplicate event in the same session does not re-trigger.
    window.dispatchEvent(new Event('vite:preloadError'))
    expect(reload).toHaveBeenCalledTimes(1)

    unsubscribe()
    _resetRecoveryStateForTest()
    sessionStorage.clear()
    window.dispatchEvent(new Event('vite:preloadError'))
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
