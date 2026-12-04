const CHUNK_RELOAD_KEY = 'splittr.chunkReloadAt'
const CHUNK_RELOAD_COOLDOWN_MS = 30_000
const SW_ACTIVATE_TIMEOUT_MS = 1_000

const CHUNK_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /unable to preload css/i,
  /loading chunk [\w-]+ failed/i,
]

let reloading = false

/** Resets in-memory reload guard (tests only). */
export function _resetRecoveryStateForTest() {
  reloading = false
}

/** True when an error looks like a stale/missing Vite code-split chunk. */
export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false
  if (typeof error === 'string') return CHUNK_ERROR_PATTERNS.some((p) => p.test(error))
  if (typeof error === 'object') {
    const { name, message } = error as { name?: unknown; message?: unknown }
    if (name === 'ChunkLoadError') return true
    if (typeof message === 'string') return CHUNK_ERROR_PATTERNS.some((p) => p.test(message))
  }
  return false
}

export interface ReloadOptions {
  reload?: () => void
  timeoutMs?: number
}

/**
 * Reloads the app. If a newer service worker is waiting, asks it to take over
 * first so the reload picks up the updated precache instead of staying on the
 * previous worker.
 */
export async function reloadApp(options: ReloadOptions = {}): Promise<void> {
  const reload = options.reload ?? (() => window.location.reload())
  const timeoutMs = options.timeoutMs ?? SW_ACTIVATE_TIMEOUT_MS
  reloading = true

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && navigator.serviceWorker) {
    try {
      const reg = await navigator.serviceWorker.getRegistration()
      if (reg?.waiting) {
        await new Promise<void>((resolve) => {
          let done = false
          const finish = () => {
            if (done) return
            done = true
            clearTimeout(timer)
            navigator.serviceWorker.removeEventListener('controllerchange', finish)
            reload()
            resolve()
          }
          const timer = setTimeout(finish, timeoutMs)
          navigator.serviceWorker.addEventListener('controllerchange', finish, { once: true })
          reg.waiting!.postMessage({ type: 'SKIP_WAITING' })
        })
        return
      }
    } catch {
      // Fall back to a plain reload if registration lookup fails.
    }
  }

  reload()
}

export interface ChunkReloadOptions extends ReloadOptions {
  now?: number
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
}

/**
 * Triggers a single automatic reload on a stale-chunk failure, bounded by a
 * cooldown in sessionStorage so a broken network or missing asset can never
 * cause a reload loop.
 */
export function tryAutoReloadForChunkError(options: ChunkReloadOptions = {}): boolean {
  if (reloading) return false
  const now = options.now ?? Date.now()
  const storage = options.storage === undefined ? safeSessionStorage() : options.storage
  if (!storage) return false

  try {
    const raw = storage.getItem(CHUNK_RELOAD_KEY)
    const last = raw ? Number(raw) : Number.NaN
    if (Number.isFinite(last) && now - last < CHUNK_RELOAD_COOLDOWN_MS) return false
    storage.setItem(CHUNK_RELOAD_KEY, String(now))
  } catch {
    return false
  }

  void reloadApp(options)
  return true
}

function safeSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null
  } catch {
    return null
  }
}

/**
 * Listens for Vite's `vite:preloadError` event (fired when a dynamic import or
 * its CSS fails to load, e.g. after a deployment) and recovers with a one-shot
 * reload. Returns an unsubscribe function.
 */
export function installChunkErrorRecovery(options: ReloadOptions = {}): () => void {
  const onPreloadError = () => {
    tryAutoReloadForChunkError(options)
  }
  window.addEventListener('vite:preloadError', onPreloadError)
  return () => window.removeEventListener('vite:preloadError', onPreloadError)
}
