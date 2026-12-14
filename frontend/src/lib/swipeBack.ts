import { useEffect, useRef, type RefObject } from 'react'
import { isAnySheetOpen } from './chrome'
import { freezeLayer, type FrozenLayer } from './freeze'
import { isIOS, isStandalone, prefersReducedMotion } from './platform'

// Interactive edge swipe back (DESIGN.md §6.4). In an installed iOS web app
// the system's own back swipe is a screenshot cross-fade, so the nav bar, tab
// bar and screen can't move independently and the page underneath is a stale
// picture. Here the real Groups screen sits underneath (kept alive by
// <Activity>), the current screen follows the finger with a shadow while
// Groups slides in with parallax, and releasing past the midpoint (or with a
// flick) commits. Touches in the edge zone have their default prevented,
// which stops the system gesture (taps there are re-dispatched as clicks).

const EDGE_PX = 20
const START_PX = 10
const COMMIT_FRACTION = 0.4
const COMMIT_VELOCITY = 0.35 // px/ms
const PARALLAX = 0.3
const MAX_DIM = 0.1

let swipeBackActive = false

/** True while the interactive edge swipe-back gesture is tracking or animating (used by SwipeRow). */
export function isSwipeBackActive(): boolean {
  return swipeBackActive
}

export interface SwipeBackOptions {
  /** Whether the current screen can be swiped back to Groups. */
  enabled: boolean
  topRef: RefObject<HTMLElement | null>
  underRef: RefObject<HTMLElement | null>
  /** Shows (synchronously) or hides the screen underneath. */
  setUnderVisible: (visible: boolean) => void
  /** Where the screen underneath was scrolled to. */
  underScroll: () => number
  /** Navigates back (synchronously); `done` runs once the new screen committed. */
  commit: () => void
  /** Blocks the swipe (e.g. a context menu is open). */
  blocked?: () => boolean
}

interface Active {
  top: FrozenLayer
  under: FrozenLayer
  dim: HTMLDivElement
  topEl: HTMLElement
  underEl: HTMLElement
  width: number
}

export function swipeBackSupported(): boolean {
  return typeof window !== 'undefined' && isIOS() && isStandalone()
}

/** Places both layers for progress `dx` (0 = at rest, width = fully back). */
function place(a: Active, dx: number, animateMs = 0) {
  const p = Math.max(0, Math.min(1, dx / a.width))
  const t = animateMs ? `transform ${animateMs}ms cubic-bezier(.2,.8,.2,1)` : 'none'
  a.topEl.style.transition = t
  a.topEl.style.transform = `translate3d(${p * a.width}px, 0, 0)`
  a.underEl.style.transition = t
  a.underEl.style.transform = `translate3d(${-PARALLAX * a.width * (1 - p)}px, 0, 0)`
  a.dim.style.transition = animateMs ? `opacity ${animateMs}ms cubic-bezier(.2,.8,.2,1)` : 'none'
  a.dim.style.opacity = String(MAX_DIM * (1 - p))
}

export function useSwipeBack(opts: SwipeBackOptions): { finishCommit: () => void } {
  const optsRef = useRef(opts)
  optsRef.current = opts
  const activeRef = useRef<Active | null>(null)
  const pendingRef = useRef<{ underScroll: number } | null>(null)

  const releaseAll = (a: Active) => {
    swipeBackActive = false
    a.dim.remove()
    a.under.release()
    a.top.release()
  }

  useEffect(() => {
    if (!opts.enabled || !swipeBackSupported()) return
    let tracking: { id: number; x: number; y: number; lastX: number; lastT: number; vx: number; t0: number; started: boolean } | null = null

    const begin = (): Active | null => {
      const o = optsRef.current
      const topEl = o.topRef.current
      if (!topEl) return null
      const width = window.innerWidth || 390
      // Freeze the current screen first (keeps the window's scroll), then
      // reveal and freeze the one underneath at its own scroll position.
      const top = freezeLayer(topEl)
      topEl.style.zIndex = '2'
      topEl.style.boxShadow = '-10px 0 28px rgba(0, 0, 0, 0.16)'
      topEl.style.background = 'var(--bg)'
      topEl.style.willChange = 'transform'
      o.setUnderVisible(true)
      const underEl = o.underRef.current
      if (!underEl) {
        top.release()
        o.setUnderVisible(false)
        return null
      }
      const under = freezeLayer(underEl, o.underScroll())
      underEl.style.zIndex = '0'
      underEl.style.background = 'var(--bg)'
      underEl.style.willChange = 'transform'
      const dim = document.createElement('div')
      dim.setAttribute('aria-hidden', 'true')
      Object.assign(dim.style, { position: 'fixed', inset: '0', background: '#000', zIndex: '1', pointerEvents: 'none', opacity: String(MAX_DIM) })
      document.body.appendChild(dim)
      const a: Active = { top, under, dim, topEl, underEl, width }
      place(a, 0)
      return a
    }

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || activeRef.current || pendingRef.current) return
      const t = e.touches[0]
      if (t.clientX > EDGE_PX) return
      const o = optsRef.current
      if (isAnySheetOpen() || o.blocked?.()) return
      // Claim the touch: stops the system's screenshot swipe.
      e.preventDefault()
      swipeBackActive = true
      tracking = { id: t.identifier, x: t.clientX, y: t.clientY, lastX: t.clientX, lastT: performance.now(), vx: 0, t0: performance.now(), started: false }
    }

    const onMove = (e: TouchEvent) => {
      if (!tracking) return
      const t = Array.from(e.touches).find((x) => x.identifier === tracking?.id) ?? e.touches[0]
      if (!t) return
      const dx = t.clientX - tracking.x
      const dy = t.clientY - tracking.y
      const now = performance.now()
      if (now > tracking.lastT) tracking.vx = (t.clientX - tracking.lastX) / (now - tracking.lastT)
      tracking.lastX = t.clientX
      tracking.lastT = now
      if (!tracking.started) {
        if (Math.abs(dy) > START_PX && Math.abs(dy) > Math.abs(dx)) {
          tracking = null
          swipeBackActive = false
          return
        }
        if (dx < START_PX) return
        const a = begin()
        if (!a) {
          tracking = null
          swipeBackActive = false
          return
        }
        activeRef.current = a
        tracking.started = true
        tracking.x = t.clientX
      }
      e.preventDefault()
      const a = activeRef.current
      if (a) place(a, Math.max(0, t.clientX - tracking.x))
    }

    const onEnd = (e: TouchEvent) => {
      const tr = tracking
      tracking = null
      if (!tr) return
      if (!tr.started) {
        swipeBackActive = false
        // A tap at the very edge: the default was prevented, so click for it.
        const moved = Math.hypot(tr.lastX - tr.x, 0)
        if (e.type === 'touchend' && moved < START_PX && performance.now() - tr.t0 < 500) {
          const el = document.elementFromPoint(tr.x, tr.y)
          if (el instanceof HTMLElement) {
            if (el.matches('input, textarea, select')) el.focus()
            el.click()
          }
        }
        return
      }
      const a = activeRef.current
      if (!a) {
        swipeBackActive = false
        return
      }
      const dx = tr.lastX - tr.x
      const commit = e.type === 'touchend' && (dx / a.width > COMMIT_FRACTION || (tr.vx > COMMIT_VELOCITY && dx > 24))
      const ms = prefersReducedMotion() ? 0 : Math.round(Math.max(160, Math.min(320, ((commit ? a.width - dx : dx) / Math.max(0.6, Math.abs(tr.vx))) * 1.1)))
      place(a, commit ? a.width : 0, ms)
      window.setTimeout(() => {
        if (commit) {
          pendingRef.current = { underScroll: optsRef.current.underScroll() }
          optsRef.current.commit()
          // finishCommit() runs from the screen's layout effect; this is a fallback.
          window.setTimeout(() => finish(), 600)
        } else {
          activeRef.current = null
          releaseAll(a)
          optsRef.current.setUnderVisible(false)
        }
      }, ms + 16)
    }

    document.addEventListener('touchstart', onStart, { passive: false })
    document.addEventListener('touchmove', onMove, { passive: false })
    document.addEventListener('touchend', onEnd, { passive: true })
    document.addEventListener('touchcancel', onEnd, { passive: true })
    return () => {
      if (tracking && !activeRef.current) swipeBackActive = false
      document.removeEventListener('touchstart', onStart)
      document.removeEventListener('touchmove', onMove)
      document.removeEventListener('touchend', onEnd)
      document.removeEventListener('touchcancel', onEnd)
    }
  }, [opts.enabled])

  const finish = () => {
    const a = activeRef.current
    const pending = pendingRef.current
    if (!a || !pending) return
    activeRef.current = null
    pendingRef.current = null
    releaseAll(a)
    window.scrollTo(0, pending.underScroll)
  }

  // If the swipe is mid-flight when the hook goes away, put everything back.
  useEffect(
    () => () => {
      const a = activeRef.current
      if (a && !pendingRef.current) {
        activeRef.current = null
        releaseAll(a)
      }
    },
    [],
  )

  return { finishCommit: finish }
}
