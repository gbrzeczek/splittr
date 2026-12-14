// Platform detection for the iOS "Add to Home Screen" helper (DESIGN.md §7.15).

export function isStandalone(): boolean {
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true
  )
}

/** iOS/iPadOS Safari (not Chrome/Firefox/Edge for iOS, not in-app views). */
export function isIOSSafari(ua = navigator.userAgent, maxTouchPoints = navigator.maxTouchPoints): boolean {
  const iOS = isIOS(ua, maxTouchPoints)
  const safari = /Safari\//.test(ua) && !/(CriOS|FxiOS|EdgiOS|OPiOS|GSA|FBAN|FBAV|Instagram)/.test(ua)
  return iOS && safari
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

/** Any iOS/iPadOS WebKit browser (all iOS browsers are WebKit). */
export function isIOS(ua = navigator.userAgent, maxTouchPoints = navigator.maxTouchPoints): boolean {
  return /iP(hone|od|ad)/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1)
}

/**
 * iOS Safari has no Vibration API, but since iOS 18 toggling a native
 * `<input type="checkbox" switch>` plays the system selection haptic. Clicking
 * a detached label for one does that without showing anything. It needs a user
 * gesture, so it fires on taps and releases (not mid-drag on every version).
 */
let lastIosTick = -Infinity
function iosTick() {
  if (typeof document === 'undefined') return
  // A long press's release tick and a menu item's selection tick can land in
  // the same lift; play them as one.
  const now = performance.now()
  if (now - lastIosTick < 50) return
  lastIosTick = now
  try {
    const label = document.createElement('label')
    label.ariaHidden = 'true'
    label.style.display = 'none'
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.setAttribute('switch', '')
    input.tabIndex = -1
    label.appendChild(input)
    document.head.appendChild(label)
    label.click()
    label.remove()
  } catch {
    // Haptics are decorative.
  }
}

let useIOSHaptics: boolean | null = null
function iosHaptics(): boolean {
  if (useIOSHaptics === null) {
    useIOSHaptics =
      typeof navigator !== 'undefined' &&
      typeof navigator.vibrate !== 'function' &&
      isIOS() &&
      window.matchMedia?.('(pointer: coarse)').matches === true
  }
  return useIOSHaptics
}

export function vibrate(pattern: number | number[] = 5) {
  if (typeof navigator === 'undefined') return
  if (typeof navigator.vibrate === 'function') {
    navigator.vibrate(pattern)
    return
  }
  if (!iosHaptics()) return
  // iOS has one intensity: a pattern becomes that many ticks at its pauses.
  const steps = Array.isArray(pattern) ? pattern : [pattern]
  let at = 0
  steps.forEach((ms, i) => {
    if (i % 2 === 0) {
      if (at === 0) iosTick()
      else window.setTimeout(iosTick, at)
    }
    at += ms
  })
}

/**
 * A hold timer runs outside any user gesture, where iOS will not play the
 * switch haptic, so on iOS the tick waits for the finger to lift (a release is
 * a gesture). Elsewhere it vibrates straight away.
 */
function vibrateOnHold(ms: number) {
  if (typeof navigator === 'undefined') return
  if (typeof navigator.vibrate === 'function') {
    navigator.vibrate(ms)
    return
  }
  if (!iosHaptics()) return
  const done = () => {
    window.removeEventListener('touchend', fire, true)
    window.removeEventListener('touchcancel', done, true)
  }
  const fire = () => {
    done()
    iosTick()
  }
  window.addEventListener('touchend', fire, true)
  window.addEventListener('touchcancel', done, true)
}

/** Semantic tactile feedback patterns (Vibration API, or the iOS switch haptic). */
export const haptic = {
  /** Subtle keystroke / tap tick (keypad digit, chip). */
  tap: () => vibrate(5),
  /** Light selection tick (tab switch, swipe-backspace, threshold exit). */
  tick: () => vibrate(8),
  /** Firm detent snap (crossing full-swipe commit threshold). */
  snap: () => vibrate(14),
  /** Long press that opens a context menu or popover (Android's long-press buzz is ~20ms). */
  longPress: () => vibrateOnHold(20),
  /** Positive confirmation (expense saved, duplicated, payment recorded). */
  success: () => vibrate([10, 90, 14]),
  /** Destructive / clear pulse. */
  warning: () => vibrate([14, 90, 14]),
}

/** Web Animations, skipped where unsupported (old engines, jsdom) and under reduced motion. */
export function animate(el: Element | null | undefined, keyframes: Keyframe[], options: KeyframeAnimationOptions): Animation | null {
  if (!el || typeof (el as HTMLElement).animate !== 'function' || prefersReducedMotion()) return null
  return (el as HTMLElement).animate(keyframes, options)
}
