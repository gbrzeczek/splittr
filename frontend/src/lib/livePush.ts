import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { freezeLayer, type FrozenLayer } from './freeze'
import { isIOS, prefersReducedMotion } from './platform'
import { setLiveRouteTransition } from './viewTransition'

// Live-DOM push transition (Groups -> Group / Account) on iOS. WebKit's root
// View Transition snapshot drops `backdrop-filter` on the floating glass tab
// bar and clips behind Safari's toolbar (webkit.org/b/285400), so instead the
// incoming screen stays in the live DOM and slides in over Groups, which is
// frozen underneath with parallax and a light dim.

const DURATION_MS = 300

/**
 * Releases a frozen layer but keeps the `display` React's <Activity> may have
 * just set on it in the same commit (release restores the whole style
 * attribute, which would otherwise un-hide Groups).
 */
function releaseKeepingDisplay(layer: FrozenLayer, el: HTMLElement) {
  const display = el.style.getPropertyValue('display')
  const priority = el.style.getPropertyPriority('display')
  layer.release()
  if (display) el.style.setProperty('display', display, priority)
}
const PARALLAX = 0.22
const MAX_DIM = 0.1

export interface LivePushOptions {
  pathname: string
  action: string
  /** Whether the new screen is one Groups stays mounted underneath. */
  canPush: boolean
  topRef: RefObject<HTMLElement | null>
  underRef: RefObject<HTMLElement | null>
  /** Where Groups was scrolled to. */
  underScroll: () => number
}

/**
 * Runs the push slide when navigating from Groups (`/`) to a nested screen.
 * Returns true while it runs; the caller keeps Groups visible meanwhile.
 */
export function useLivePush({ pathname, action, canPush, topRef, underRef, underScroll }: LivePushOptions): boolean {
  const [pushing, setPushing] = useState(false)
  const prevPathRef = useRef(pathname)
  if (prevPathRef.current !== pathname) {
    const wasRoot = prevPathRef.current === '/'
    prevPathRef.current = pathname
    if (wasRoot && canPush && action === 'push' && isIOS() && !prefersReducedMotion()) {
      if (!pushing) setPushing(true)
    } else if (pushing) {
      setPushing(false)
    }
  }
  // Read by newly mounted screens so they skip their own CSS mount animation.
  setLiveRouteTransition(pushing)

  const underScrollRef = useRef(underScroll)
  underScrollRef.current = underScroll

  useLayoutEffect(() => {
    if (!pushing) return
    const topEl = topRef.current
    const underEl = underRef.current
    if (!topEl || !underEl) {
      setPushing(false)
      return
    }
    const under = freezeLayer(underEl, underScrollRef.current())
    underEl.style.zIndex = '0'
    underEl.style.background = 'var(--bg)'
    underEl.style.willChange = 'transform'

    const dim = document.createElement('div')
    dim.setAttribute('aria-hidden', 'true')
    Object.assign(dim.style, { position: 'fixed', inset: '0', background: '#000', zIndex: '1', pointerEvents: 'none', opacity: '0' })
    document.body.appendChild(dim)

    const top = freezeLayer(topEl, 0)
    topEl.style.zIndex = '2'
    topEl.style.background = 'var(--bg)'
    topEl.style.boxShadow = '-8px 0 24px rgba(0, 0, 0, 0.14)'
    topEl.style.willChange = 'transform'
    topEl.style.transform = 'translate3d(100%, 0, 0)'
    // Flush the off-screen start position before arming the CSS transition.
    void topEl.offsetWidth

    let ended = false
    // Ending must hide Groups in the same commit that puts the layers back
    // into normal flow (the cleanup below). A plain setState from a timer or
    // transitionend renders on a later task, after the browser may have
    // painted a frame with both screens stacked in the page: the flicker on
    // opening a group.
    const finish = () => {
      if (ended) return
      ended = true
      flushSync(() => setPushing(false))
    }
    const onEnd = (e: TransitionEvent) => {
      if (e.target === topEl && e.propertyName === 'transform') finish()
    }
    topEl.addEventListener('transitionend', onEnd)

    const raf = requestAnimationFrame(() => {
      const t = `transform ${DURATION_MS}ms var(--ease-sheet)`
      topEl.style.transition = t
      topEl.style.transform = 'translate3d(0, 0, 0)'
      underEl.style.transition = t
      underEl.style.transform = `translate3d(${-PARALLAX * 100}%, 0, 0)`
      dim.style.transition = `opacity ${DURATION_MS}ms var(--ease-sheet)`
      dim.style.opacity = String(MAX_DIM)
    })
    // Fallback if transitionend never fires (tab hidden, transition skipped).
    const timer = window.setTimeout(finish, DURATION_MS + 60)

    return () => {
      ended = true
      cancelAnimationFrame(raf)
      window.clearTimeout(timer)
      topEl.removeEventListener('transitionend', onEnd)
      dim.remove()
      releaseKeepingDisplay(top, topEl)
      releaseKeepingDisplay(under, underEl)
      setLiveRouteTransition(false)
    }
  }, [pushing, topRef, underRef])

  return pushing
}
