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

export function vibrate(ms = 5) {
  navigator.vibrate?.(ms)
}
