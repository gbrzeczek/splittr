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
