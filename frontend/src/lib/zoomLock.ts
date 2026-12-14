/**
 * Like a native app, the page never pinch-zooms (DESIGN.md §3). Android
 * honours `user-scalable=no` in the viewport tag (unless the user forces zoom
 * in Chrome's accessibility settings); iOS ignores it, so its pinch gesture
 * events are cancelled here. Text size still follows the system setting.
 */
export function installZoomLock() {
  const stop = (e: Event) => e.preventDefault()
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
    document.addEventListener(type, stop, { passive: false })
  }
}
