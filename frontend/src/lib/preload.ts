// Shared lazy-route loaders and idle scheduler so the entry bundle only ships
// what's needed for the initial Groups screen while keeping navigation instant.

export const loadGroupScreen = () => import('../features/groups/GroupScreen').then((m) => ({ default: m.GroupScreen }))
export const loadAccountScreen = () => import('../features/account/AccountScreen').then((m) => ({ default: m.AccountScreen }))
export const loadGuestScreen = () => import('../features/groups/GuestScreen').then((m) => ({ default: m.GuestScreen }))
export const loadInviteScreen = () => import('../features/groups/InviteScreen').then((m) => ({ default: m.InviteScreen }))
export const loadSignInScreen = () => import('../features/auth/SignInScreen').then((m) => ({ default: m.SignInScreen }))
export const loadSignUpScreen = () => import('../features/auth/SignUpScreen').then((m) => ({ default: m.SignUpScreen }))
export const loadEmailLinkScreen = () => import('../features/auth/EmailLinkScreen').then((m) => ({ default: m.EmailLinkScreen }))
export const loadMagicLinkScreen = () => import('../features/auth/LinkCallbackScreens').then((m) => ({ default: m.MagicLinkScreen }))
export const loadResetPasswordScreen = () => import('../features/auth/LinkCallbackScreens').then((m) => ({ default: m.ResetPasswordScreen }))

export function preloadGroupScreen() {
  void loadGroupScreen()
}

export function preloadAccountScreen() {
  void loadAccountScreen()
}

/**
 * Runs non-critical work once the browser is idle (or after a short fallback
 * delay on browsers without requestIdleCallback, such as iOS Safari).
 */
export function scheduleIdle(fn: () => void, { idleTimeout = 1500, fallbackDelay = 400 } = {}): () => void {
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
    cancelIdleCallback?: (id: number) => void
  }
  if (typeof win.requestIdleCallback === 'function') {
    const id = win.requestIdleCallback(fn, { timeout: idleTimeout })
    return () => win.cancelIdleCallback?.(id)
  }
  const id = window.setTimeout(fn, fallbackDelay)
  return () => window.clearTimeout(id)
}

/**
 * Memoizes a dynamic import. A rejected load (flaky network, a chunk removed
 * by a deploy) is forgotten so the next call retries instead of failing forever.
 */
export function loadOnce<T>(load: () => Promise<T>): { get: () => Promise<T>; cached: () => T | null } {
  let value: T | null = null
  let pending: Promise<T> | null = null
  return {
    cached: () => value,
    get: () => {
      if (value) return Promise.resolve(value)
      if (!pending) {
        pending = load().then(
          (v) => {
            value = v
            return v
          },
          (e: unknown) => {
            pending = null
            throw e
          },
        )
      }
      return pending
    },
  }
}

/**
 * Runs `load` until it succeeds, backing off between attempts (and retrying
 * at once when the browser comes back online). Returns a cancel function.
 */
export function loadWithRetry<T>(load: () => Promise<T>, onLoaded: (v: T) => void): () => void {
  let cancelled = false
  let delay = 1000
  let timer: number | undefined
  const attempt = () => {
    window.clearTimeout(timer)
    timer = undefined
    load().then(
      (v) => {
        if (!cancelled) onLoaded(v)
      },
      () => {
        if (cancelled) return
        timer = window.setTimeout(attempt, delay)
        delay = Math.min(delay * 2, 30_000)
      },
    )
  }
  const onOnline = () => {
    if (timer !== undefined) attempt()
  }
  window.addEventListener('online', onOnline)
  attempt()
  return () => {
    cancelled = true
    window.clearTimeout(timer)
    window.removeEventListener('online', onOnline)
  }
}
