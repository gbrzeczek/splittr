import { Check, RefreshCw, WifiOff } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useOptionalData } from '../../db/DataContext'
import { useAnySheetOpen } from '../../lib/chrome'
import { haptic, prefersReducedMotion } from '../../lib/platform'
import { isContextMenuOpen } from './ContextMenu'
import { cx } from './cx'

const PULL_THRESHOLD = 54
const MIN_SPIN_MS = 420
const DONE_HOLD_MS = 700

type Phase = 'idle' | 'syncing' | 'done' | 'offline'

let contentResetTimer: number | null = null

/**
 * The screen's content follows the pull (elements marked `data-ptr`, offset
 * with `top` so fixed descendants such as the Groups "+" button stay put),
 * and the large title (`data-ptr-title`) stretches slightly, as on iOS.
 */
function moveContent(offset: number, animate: boolean) {
  if (typeof document === 'undefined') return
  if (contentResetTimer !== null) {
    window.clearTimeout(contentResetTimer)
    contentResetTimer = null
  }
  const smooth = animate && !prefersReducedMotion()
  document.querySelectorAll<HTMLElement>('[data-ptr]').forEach((el) => {
    el.style.transition = smooth ? 'top 320ms var(--ease-sheet)' : 'none'
    el.style.position = 'relative'
    el.style.top = `${offset}px`
  })
  document.querySelectorAll<HTMLElement>('[data-ptr-title]').forEach((el) => {
    el.style.transition = smooth ? 'transform 320ms var(--ease-sheet)' : 'none'
    el.style.transform = offset > 0 ? `scale(${1 + Math.min(offset, 90) / 900})` : ''
  })
  if (offset === 0) {
    // Back in place: drop the positioning so nothing else is affected.
    contentResetTimer = window.setTimeout(
      () => {
        contentResetTimer = null
        document.querySelectorAll<HTMLElement>('[data-ptr]').forEach((el) => {
          el.style.transition = ''
          el.style.position = ''
          el.style.top = ''
        })
        document.querySelectorAll<HTMLElement>('[data-ptr-title]').forEach((el) => {
          el.style.transition = ''
          el.style.transform = ''
        })
      },
      smooth ? 340 : 0,
    )
  }
}

function hasScrolledVerticalAncestor(target: EventTarget | null): boolean {
  let el = target instanceof HTMLElement ? target : target instanceof Node ? target.parentElement : null
  while (el && el !== document.body && el !== document.documentElement) {
    if (el.scrollTop > 0) return true
    el = el.parentElement
  }
  return false
}

/**
 * Native-feeling pull-to-sync indicator for top-level lists (Groups, Group).
 * Tracks downward pull at scrollTop === 0 directly on DOM refs (zero React
 * re-renders per touch frame, passive listeners so scroll momentum is never
 * blocked) and triggers an immediate `engine.syncNow()` when released past the
 * detent threshold.
 */
export function PullToSync({ onRefresh }: { onRefresh?: () => Promise<unknown> | void }) {
  const data = useOptionalData()
  const sheetOpen = useAnySheetOpen()
  const [phase, setPhase] = useState<Phase>('idle')
  const phaseRef = useRef<Phase>('idle')
  phaseRef.current = phase

  const pillRef = useRef<HTMLDivElement>(null)
  const iconRef = useRef<HTMLSpanElement>(null)
  const resetTimerRef = useRef<number | null>(null)
  const refreshRef = useRef(onRefresh)
  refreshRef.current = onRefresh
  const dataRef = useRef(data)
  dataRef.current = data

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (sheetOpen) return

    let mode: 'idle' | 'pending' | 'pulling' | 'ignored' = 'idle'
    let startX = 0
    let startY = 0
    let pull = 0
    let armed = false

    const hidePill = (animate: boolean) => {
      const pill = pillRef.current
      if (!pill) return
      pill.dataset.armed = 'false'
      pill.style.transition = animate && !prefersReducedMotion()
        ? 'transform 220ms var(--ease-sheet), opacity 180ms ease-out'
        : 'none'
      pill.style.transform = 'translate3d(-50%, -46px, 0)'
      pill.style.opacity = '0'
      if (iconRef.current) iconRef.current.style.transform = ''
    }

    const settleContent = () => moveContent(0, true)

    const triggerSync = async () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current)
        resetTimerRef.current = null
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setPhase('offline')
        resetTimerRef.current = window.setTimeout(() => {
          setPhase('idle')
          hidePill(true)
        }, 900)
        return
      }
      setPhase('syncing')
      const started = performance.now()
      try {
        if (refreshRef.current) await refreshRef.current()
        else if (dataRef.current?.engine) await dataRef.current.engine.syncNow()
      } catch {
        // SyncEngine already surfaces rejected writes / offline state calmly.
      }
      const elapsed = performance.now() - started
      if (elapsed < MIN_SPIN_MS) {
        await new Promise((r) => window.setTimeout(r, MIN_SPIN_MS - elapsed))
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setPhase('offline')
      } else {
        haptic.tick()
        setPhase('done')
      }
      resetTimerRef.current = window.setTimeout(() => {
        setPhase('idle')
        hidePill(true)
      }, DONE_HOLD_MS)
    }

    const onStart = (e: TouchEvent) => {
      if (phaseRef.current !== 'idle') return
      if (e.touches.length !== 1) return
      if (isContextMenuOpen()) return
      if (window.scrollY > 1 || hasScrolledVerticalAncestor(e.target)) return
      const t = e.touches[0]
      startX = t.clientX
      startY = t.clientY
      pull = 0
      armed = false
      mode = 'pending'
    }

    const onMove = (e: TouchEvent) => {
      if (mode === 'idle' || mode === 'ignored' || e.touches.length !== 1) return
      if (isContextMenuOpen()) {
        mode = 'ignored'
        hidePill(true)
        return
      }
      const t = e.touches[0]
      const dx = t.clientX - startX
      const dy = t.clientY - startY

      if (mode === 'pending') {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
        if (dy > 8 && dy > Math.abs(dx) * 1.25 && window.scrollY <= 1) {
          mode = 'pulling'
        } else {
          mode = 'ignored'
          return
        }
      }

      if (window.scrollY > 2 || dy <= 0) {
        pull = 0
        armed = false
        hidePill(false)
        moveContent(0, false)
        return
      }

      pull = Math.min(92, Math.pow(dy - 8, 0.78) * 1.9)
      const progress = Math.min(1, pull / PULL_THRESHOLD)
      const nextArmed = pull >= PULL_THRESHOLD
      if (nextArmed !== armed) {
        if (nextArmed) haptic.snap()
        else haptic.tick()
        armed = nextArmed
      }

      const pill = pillRef.current
      if (pill) {
        pill.dataset.armed = armed ? 'true' : 'false'
        pill.style.transition = 'none'
        pill.style.transform = `translate3d(-50%, ${pull - 46}px, 0)`
        pill.style.opacity = String(Math.min(1, pull / 32))
      }
      if (!prefersReducedMotion()) moveContent(pull, false)
      const icon = iconRef.current
      if (icon && !prefersReducedMotion()) {
        const scale = armed ? 1.08 : 0.72 + 0.28 * progress
        icon.style.transform = `rotate(${pull * 4.2}deg) scale(${scale})`
      }
    }

    const onEnd = () => {
      if (mode === 'pulling') {
        settleContent()
        if (armed) {
          void triggerSync()
        } else {
          hidePill(true)
        }
      }
      mode = 'idle'
      pull = 0
      armed = false
    }

    window.addEventListener('touchstart', onStart, { passive: true })
    window.addEventListener('touchmove', onMove, { passive: true })
    window.addEventListener('touchend', onEnd, { passive: true })
    window.addEventListener('touchcancel', onEnd, { passive: true })
    return () => {
      window.removeEventListener('touchstart', onStart)
      window.removeEventListener('touchmove', onMove)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', onEnd)
    }
  }, [sheetOpen])

  const active = phase !== 'idle'
  return (
    <div
      ref={pillRef}
      role="status"
      aria-live="polite"
      aria-hidden={!active}
      data-armed="false"
      style={
        active
          ? {
              top: 'calc(var(--navbar-top) + 6px)',
              transform: 'translate3d(-50%, 0, 0)',
              opacity: 1,
              transition: prefersReducedMotion() ? 'none' : 'transform 220ms var(--ease-spring), opacity 160ms ease-out',
            }
          : {
              top: 'calc(var(--navbar-top) + 6px)',
              transform: 'translate3d(-50%, -46px, 0)',
              opacity: 0,
            }
      }
      className={cx(
        'glass pointer-events-none fixed left-1/2 z-40 flex h-9 items-center gap-2 rounded-full px-3.5 text-caption font-semibold will-change-transform',
        'text-muted data-[armed=true]:text-accent',
      )}
    >
      {phase === 'done' ? (
        <>
          <Check size={15} strokeWidth={2.25} className="text-positive" aria-hidden />
          <span className="text-fg">Up to date</span>
        </>
      ) : phase === 'offline' ? (
        <>
          <WifiOff size={15} strokeWidth={1.75} className="text-muted" aria-hidden />
          <span>Offline</span>
        </>
      ) : phase === 'syncing' ? (
        <>
          <RefreshCw size={15} strokeWidth={2} className="animate-spin text-accent motion-reduce:animate-none" aria-hidden />
          <span className="text-fg">Syncing…</span>
        </>
      ) : (
        <span ref={iconRef} className="inline-flex items-center justify-center will-change-transform">
          <RefreshCw size={16} strokeWidth={2} aria-hidden />
        </span>
      )}
    </div>
  )
}
