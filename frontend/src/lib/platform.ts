// Platform detection for the iOS "Add to Home Screen" helper (DESIGN.md §7.16).

export function isStandalone(): boolean {
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true
  )
}

/** iOS/iPadOS Safari (not Chrome/Firefox/Edge for iOS, not in-app views). */
export function isIOSSafari(ua = navigator.userAgent, maxTouchPoints = navigator.maxTouchPoints): boolean {
  const iOS = /iP(hone|od|ad)/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1)
  const safari = /Safari\//.test(ua) && !/(CriOS|FxiOS|EdgiOS|OPiOS|GSA|FBAN|FBAV|Instagram)/.test(ua)
  return iOS && safari
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

export function vibrate(pattern: number | number[] = 5) {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate(pattern)
  }
}

/** Semantic tactile feedback patterns (no-op on platforms without Vibration API). */
export const haptic = {
  /** Subtle keystroke / tap tick (keypad digit, chip). */
  tap: () => vibrate(5),
  /** Light selection tick (tab switch, swipe-backspace, threshold exit). */
  tick: () => vibrate(8),
  /** Firm detent snap (crossing full-swipe commit threshold). */
  snap: () => vibrate(14),
  /** Positive confirmation (expense saved, duplicated, payment recorded). */
  success: () => vibrate([10, 40, 14]),
  /** Destructive / clear pulse. */
  warning: () => vibrate([14, 35, 14]),
}
