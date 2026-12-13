import { useEffect, useRef } from 'react'

// Android's system Back (and Esc on desktop) should close the topmost sheet or
// menu, as it does in native apps, instead of leaving the screen behind it.
// The CloseWatcher API (Chromium 120+) does exactly that without touching
// history. Browsers without it (Safari: iOS has no Back button) keep Esc
// handling in the components themselves.

interface CloseWatcherLike {
  onclose: ((e: Event) => void) | null
  destroy: () => void
}

type CloseWatcherCtor = new () => CloseWatcherLike

function closeWatcherCtor(): CloseWatcherCtor | null {
  if (typeof window === 'undefined') return null
  const ctor = (window as Window & { CloseWatcher?: CloseWatcherCtor }).CloseWatcher
  return typeof ctor === 'function' ? ctor : null
}

/**
 * While `active`, a system close request (Android Back, Esc) calls `onClose`.
 * When `onClose` keeps the surface open (e.g. it asks "Discard expense?"), the
 * watcher is re-armed so the next Back press is caught too.
 */
export function useCloseWatcher(active: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    if (!active) return
    const Ctor = closeWatcherCtor()
    if (!Ctor) return
    let watcher: CloseWatcherLike | null = null
    let disposed = false
    const arm = () => {
      try {
        watcher = new Ctor()
      } catch {
        watcher = null
        return
      }
      watcher.onclose = () => {
        watcher = null
        onCloseRef.current()
        // Still open (a confirmation was shown): catch the next request too.
        window.setTimeout(() => {
          if (!disposed && !watcher) arm()
        }, 0)
      }
    }
    arm()
    return () => {
      disposed = true
      watcher?.destroy()
      watcher = null
    }
  }, [active])
}
