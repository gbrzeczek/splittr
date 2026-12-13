// App icon badge (Badging API: installed PWAs on iOS 16.4+ with notification
// permission, Android and desktop Chromium). The service worker counts
// notifications onto the badge; opening the app clears it, like native apps.

type BadgeNavigator = Navigator & { clearAppBadge?: () => Promise<void> }

function clearBadge() {
  const nav = navigator as BadgeNavigator
  if (typeof nav.clearAppBadge === 'function') void nav.clearAppBadge().catch(() => undefined)
  // Delivered notifications are read once the app is open.
  if ('serviceWorker' in navigator) {
    void navigator.serviceWorker.ready
      .then((reg) => reg.getNotifications())
      .then((list) => list.forEach((n) => n.close()))
      .catch(() => undefined)
  }
}

export function installBadgeClearing() {
  if (typeof document === 'undefined') return
  clearBadge()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') clearBadge()
  })
}
