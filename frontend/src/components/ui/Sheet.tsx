import { ChevronLeft } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { chrome } from '../../lib/chrome'
import { useCloseWatcher } from '../../lib/closeWatcher'
import { animate, haptic, prefersReducedMotion } from '../../lib/platform'
import { cx } from './cx'

const DISMISS_DISTANCE = 90
const DISMISS_FLICK_MIN = 40
const DISMISS_VELOCITY = 0.45
/** Pulling a medium sheet up this far (or flicking it) expands it to large. */
const EXPAND_DISTANCE = 56
const EXPAND_VELOCITY = -0.4
/** From an expanded sheet, a hard flick still dismisses; a slower drag steps down to medium. */
const COLLAPSE_DISTANCE = 48
const HARD_FLICK = 1.1

function shouldDismiss(offset: number, velocity: number): boolean {
  return offset > DISMISS_DISTANCE || (offset > DISMISS_FLICK_MIN && velocity > DISMISS_VELOCITY)
}

/** Gentle rubber-band resistance when pulling past the top of a sheet. */
function rubberBand(raw: number): number {
  if (raw >= 0) return raw
  return -Math.pow(Math.min(-raw, 140), 0.65) * 1.35
}

function isInteractiveHeaderTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('button, a, input, select, textarea') !== null
}

function isRangeInput(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement && target.type === 'range'
}

function hasScrolledVerticalAncestor(target: EventTarget | null, boundary: HTMLElement): boolean {
  let el = target instanceof HTMLElement ? target : target instanceof Node ? target.parentElement : null
  while (el && el !== boundary) {
    if (el.scrollTop > 0) return true
    el = el.parentElement
  }
  return boundary.scrollTop > 0
}

function hasNestedVerticalScroller(target: EventTarget | null, boundary: HTMLElement): boolean {
  let el = target instanceof HTMLElement ? target : target instanceof Node ? target.parentElement : null
  while (el && el !== boundary) {
    if (el.scrollHeight > el.clientHeight + 1) {
      const oy = getComputedStyle(el).overflowY
      if (oy === 'auto' || oy === 'scroll') return true
    }
    el = el.parentElement
  }
  return false
}

/**
 * While the iOS software keyboard is up, the layout viewport keeps its full
 * height and the visible area (visual viewport) can be panned down behind the
 * keyboard. Track the visual viewport so the sheet stays pinned above the
 * keyboard instead of being scrollable past its own bottom edge.
 */
function useKeyboardViewport(active: boolean): { top: number; height: number } | null {
  const [box, setBox] = useState<{ top: number; height: number } | null>(null)
  useEffect(() => {
    if (!active) return
    const vv = typeof window !== 'undefined' ? window.visualViewport : null
    if (!vv) return
    const update = () => {
      const layoutH = document.documentElement.clientHeight
      // Ignore pinch-zoom and small toolbar changes; only react to a keyboard.
      const keyboard = vv.scale < 1.01 && layoutH - vv.height > 120
      setBox((prev) => {
        if (!keyboard) return prev ? null : prev
        const next = { top: Math.round(vv.offsetTop), height: Math.round(vv.height) }
        return prev && prev.top === next.top && prev.height === next.height ? prev : next
      })
    }
    update()
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
      setBox(null)
    }
  }, [active])
  return active ? box : null
}

/** Breathing room kept between a focused field and the sheet body's edges. */
const FOCUS_MARGIN = 16

/**
 * The part of `body` that content can be seen in: its own box minus any
 * sticky bars pinned to its top or bottom edge (e.g. the expense form's
 * "Add expense" bar), which cover whatever scrolls beneath them.
 */
function visibleBand(body: HTMLElement, focused: HTMLElement): { top: number; bottom: number } {
  const b = body.getBoundingClientRect()
  let top = b.top
  let bottom = b.bottom
  for (const el of body.querySelectorAll<HTMLElement>('*')) {
    if (el.contains(focused) || getComputedStyle(el).position !== 'sticky') continue
    const r = el.getBoundingClientRect()
    if (r.height === 0) continue
    if (r.bottom >= b.bottom - 1 && r.top > b.top) bottom = Math.min(bottom, r.top)
    else if (r.top <= b.top + 1 && r.bottom < b.bottom) top = Math.max(top, r.bottom)
  }
  return { top, bottom }
}

/**
 * Scrolls `body` (and only it, never the page or the visual viewport) so the
 * focused field inside it is fully visible and clear of sticky bars. A field
 * taller than the space keeps its top in view.
 */
function revealFocused(body: HTMLElement) {
  const el = document.activeElement
  if (!(el instanceof HTMLElement) || el === body || !body.contains(el)) return
  const band = visibleBand(body, el)
  const r = el.getBoundingClientRect()
  let delta = 0
  if (r.bottom > band.bottom - FOCUS_MARGIN) delta = r.bottom - (band.bottom - FOCUS_MARGIN)
  if (r.top - delta < band.top + FOCUS_MARGIN) delta = r.top - (band.top + FOCUS_MARGIN)
  if (Math.abs(delta) >= 1) body.scrollTop += delta
}

function hasHorizontalScrollAncestor(target: EventTarget | null, boundary: HTMLElement): boolean {
  let el = target instanceof HTMLElement ? target : target instanceof Node ? target.parentElement : null
  while (el && el !== boundary) {
    if (el.scrollWidth > el.clientWidth + 1) return true
    el = el.parentElement
  }
  return false
}

interface ExitMeta {
  drag: number
  opacity: number
  ms: number
}

/**
 * Bottom sheet (DESIGN.md §7.11): grabber, scrim, medium/large detents.
 * Dismiss by dragging the header/grabber down, pulling down from the top of
 * the sheet body, tapping the scrim, or pressing Escape. Drag tracking updates
 * GPU transforms directly on DOM refs (zero React re-renders per frame) for
 * native 120Hz responsiveness, with velocity-matched exit transitions.
 */
export function Sheet({ open, onClose, title, headerAction, detent = 'medium', confirmDiscard, onBack, backLabel, panelKey, panelDepth = 0, children }: {
  open: boolean
  onClose: () => void
  title: string
  /** Optional trailing control in the header row (e.g. "Scan receipt" or "Cancel"). */
  headerAction?: ReactNode | ((requestClose: () => void) => ReactNode)
  detent?: 'medium' | 'large'
  /** e.g. "Discard expense?" — asked before dismissing unsaved input. */
  confirmDiscard?: string | false
  /** Shows a back chevron before the title (a pushed panel inside the sheet). */
  onBack?: () => void
  /** Accessible name of the back chevron (defaults to "Back"). */
  backLabel?: string
  /** Identifies the panel shown in the body; changing it slides panels like a navigation stack. */
  panelKey?: string
  /** Depth of `panelKey` in the sheet's stack: deeper slides in from the right, shallower from the left. */
  panelDepth?: number
  children: ReactNode
}) {
  const titleId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const scrimRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const recedeId = useId()
  const [expanded, setExpanded] = useState(false)
  const expandedRef = useRef(false)
  expandedRef.current = expanded
  const liftRef = useRef<{ from: number } | null>(null)
  const heightFrom = useRef<number | null>(null)
  const [rendered, setRendered] = useState(open)
  const [prevOpen, setPrevOpen] = useState(open)
  const [exitMeta, setExitMeta] = useState<ExitMeta | null>(null)
  const [asking, setAsking] = useState(false)
  const dragRef = useRef(0)
  const velocityRef = useRef(0)
  const headerDrag = useRef<{ id: number; startY: number; lastY: number; lastT: number; velocity: number; canLift: boolean } | null>(null)
  const keyboardBox = useKeyboardViewport(open)

  // Track open -> closed transitions synchronously so the exit animation starts
  // on the very first frame without flashing back to translateY(0).
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) {
      setRendered(true)
      setExitMeta(null)
      setAsking(false)
      setExpanded(false)
    } else if (rendered) {
      if (prefersReducedMotion()) {
        setRendered(false)
        setExitMeta(null)
      } else {
        const startDrag = Math.max(0, dragRef.current)
        const panelH = Math.max(240, panel.current?.offsetHeight || 480)
        const startOpacity = Math.max(0.12, 1 - (startDrag / panelH) * 0.85)
        const ms = Math.round(Math.max(150, Math.min(250, 240 - Math.max(0, velocityRef.current) * 85)))
        setExitMeta({ drag: startDrag, opacity: startOpacity, ms })
      }
    }
  }

  const clearDragStyles = () => {
    const p = panel.current
    if (p) {
      p.style.transition = ''
      p.style.transform = ''
      p.style.willChange = ''
    }
    const s = scrimRef.current
    if (s) {
      s.style.transition = ''
      s.style.opacity = ''
    }
  }

  /** A medium sheet whose content overflows can be pulled up to the large detent. */
  const canExpand = () => {
    const b = bodyRef.current
    return detent === 'medium' && !expandedRef.current && !!b && b.scrollHeight > b.clientHeight + 1
  }

  /** Grows a medium sheet while it's pulled upward (live, before committing to large). */
  const applyLift = (lift: number) => {
    const p = panel.current
    if (!p) return
    if (!liftRef.current) liftRef.current = { from: p.offsetHeight }
    const max = window.innerHeight - 12
    const h = Math.min(max, liftRef.current.from + lift)
    p.style.transition = 'none'
    p.style.maxHeight = 'none'
    p.style.height = `${h}px`
  }

  const endLift = (commit: boolean) => {
    const p = panel.current
    const from = liftRef.current
    liftRef.current = null
    if (!p || !from) return
    if (commit) {
      heightFrom.current = p.offsetHeight
      p.style.height = ''
      p.style.maxHeight = ''
      haptic.tick()
      setExpanded(true)
    } else {
      const cur = p.offsetHeight
      p.style.height = ''
      p.style.maxHeight = ''
      animate(p, [{ height: `${cur}px` }, { height: `${from.from}px` }], { duration: 260, easing: 'cubic-bezier(.32,.72,0,1)' })
    }
  }

  const applyDrag = (rawOffset: number) => {
    const offset = rubberBand(rawOffset)
    dragRef.current = offset
    const p = panel.current
    if (p) {
      p.style.transition = 'none'
      p.style.willChange = 'transform'
      p.style.transform = `translate3d(0, ${offset}px, 0)`
    }
    const h = Math.max(240, p?.offsetHeight || 480)
    const s = scrimRef.current
    if (s) {
      const op = offset > 0 ? Math.max(0.12, 1 - (offset / h) * 0.85) : 1
      s.style.transition = 'none'
      s.style.opacity = String(op)
    }
    if (offset > 0) chrome.recedeProgress(1 - offset / h)
  }

  const snapBack = () => {
    dragRef.current = 0
    velocityRef.current = 0
    const p = panel.current
    if (p) {
      p.style.transition = 'transform 320ms var(--ease-sheet)'
      p.style.transform = 'translate3d(0, 0, 0)'
      p.style.willChange = ''
    }
    const s = scrimRef.current
    if (s) {
      s.style.transition = 'opacity 240ms ease-out'
      s.style.opacity = ''
    }
    chrome.recedeProgress(1, true)
  }

  /** Where a released drag-down goes: dismiss, step down to medium, or snap back. */
  const settleDrag = (offset: number, velocity: number) => {
    if (expandedRef.current && detent === 'medium') {
      const h = panel.current?.offsetHeight || 600
      if (velocity > HARD_FLICK || offset > h * 0.6) {
        velocityRef.current = velocity
        requestCloseRef.current()
      } else if (offset > COLLAPSE_DISTANCE || velocity > DISMISS_VELOCITY) {
        heightFrom.current = panel.current?.offsetHeight ?? null
        snapBack()
        setExpanded(false)
      } else {
        snapBack()
      }
      return
    }
    if (shouldDismiss(offset, velocity)) {
      velocityRef.current = velocity
      requestCloseRef.current()
    } else {
      snapBack()
    }
  }
  const settleDragRef = useRef(settleDrag)
  settleDragRef.current = settleDrag
  const liftRefs = useRef({ canExpand, applyLift, endLift })
  liftRefs.current = { canExpand, applyLift, endLift }

  // Animate the height between detents (content height <-> full height).
  useLayoutEffect(() => {
    const from = heightFrom.current
    heightFrom.current = null
    const p = panel.current
    if (from === null || !p) return
    const to = p.offsetHeight
    if (Math.abs(to - from) < 2) return
    animate(p, [{ height: `${from}px` }, { height: `${to}px` }], { duration: 360, easing: 'cubic-bezier(.32,.72,0,1)' })
  }, [expanded])

  // Pushed and popped panels slide like a navigation stack; the title follows.
  const prevPanel = useRef({ key: panelKey, depth: panelDepth })
  useLayoutEffect(() => {
    const prev = prevPanel.current
    prevPanel.current = { key: panelKey, depth: panelDepth }
    if (prev.key === panelKey || !open) return
    if (bodyRef.current) bodyRef.current.scrollTop = 0
    const dir = panelDepth >= prev.depth ? 1 : -1
    const easing = 'cubic-bezier(.32,.72,0,1)'
    animate(
      contentRef.current,
      [
        { transform: `translate3d(${dir * 28}%, 0, 0)`, opacity: 0 },
        { transform: 'translate3d(0, 0, 0)', opacity: 1 },
      ],
      { duration: 320, easing },
    )
    animate(
      titleRef.current,
      [
        { transform: `translate3d(${dir * 24}px, 0, 0)`, opacity: 0 },
        { transform: 'translate3d(0, 0, 0)', opacity: 1 },
      ],
      { duration: 260, easing },
    )
  }, [panelKey, panelDepth, open])

  const requestClose = (): boolean => {
    if (confirmDiscard) {
      snapBack()
      setAsking(true)
      return false
    }
    clearDragStyles()
    onClose()
    return true
  }
  const requestCloseRef = useRef(requestClose)
  requestCloseRef.current = requestClose

  // Android Back / Esc: step back a panel, cancel the discard question, or close.
  useCloseWatcher(open, () => {
    if (asking) setAsking(false)
    else if (onBack) onBack()
    else requestCloseRef.current()
  })

  // Full-height sheets push the screen behind them back (iOS page sheet).
  const fullHeight = detent === 'large' || expanded
  useEffect(() => {
    if (!open) return
    chrome.setRecede(recedeId, fullHeight)
    return () => chrome.setRecede(recedeId, false)
  }, [open, fullHeight, recedeId])

  useEffect(() => {
    if (!open) return
    chrome.sheetOpened()
    const prev = document.activeElement as HTMLElement | null
    panel.current?.focus()
    return () => {
      chrome.sheetClosed()
      prev?.focus?.()
    }
  }, [open])

  // The sheet shrinks to the space above the keyboard as it opens, which can
  // leave the field that summoned it (e.g. Notes near the bottom of a form)
  // below the sheet's new bottom edge. Keep the focused field in view.
  const keyboardTop = keyboardBox?.top
  const keyboardHeight = keyboardBox?.height
  useLayoutEffect(() => {
    if (keyboardHeight === undefined || !bodyRef.current) return
    revealFocused(bodyRef.current)
  }, [keyboardTop, keyboardHeight])

  // Moving focus to another field while the keyboard stays up.
  const keyboardShown = keyboardBox !== null
  useEffect(() => {
    if (!keyboardShown) return
    const body = bodyRef.current
    if (!body) return
    let frame = 0
    const onFocus = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => revealFocused(body))
    }
    body.addEventListener('focusin', onFocus)
    return () => {
      cancelAnimationFrame(frame)
      body.removeEventListener('focusin', onFocus)
    }
  }, [keyboardShown])

  // Dismiss the software keyboard as soon as the sheet starts closing, not
  // when the panel unmounts after its exit animation, so it is gone by the
  // time the receded screen behind is unfrozen.
  useLayoutEffect(() => {
    if (open) return
    const active = document.activeElement
    if (active instanceof HTMLElement && panel.current?.contains(active)) active.blur()
  }, [open])

  useEffect(() => {
    if (open) {
      dragRef.current = 0
      velocityRef.current = 0
      headerDrag.current = null
      clearDragStyles()
      return
    }
    if (!exitMeta) return
    clearDragStyles()
    const timer = window.setTimeout(() => {
      setRendered(false)
      setExitMeta(null)
      dragRef.current = 0
      velocityRef.current = 0
      headerDrag.current = null
    }, exitMeta.ms + 20)
    return () => window.clearTimeout(timer)
  }, [open, exitMeta])

  // Prevent touch scrolling the page behind the dimmed scrim (especially iOS Safari).
  useEffect(() => {
    if (!open) return
    const scrim = scrimRef.current
    if (!scrim) return
    const stop = (e: TouchEvent) => e.preventDefault()
    scrim.addEventListener('touchmove', stop, { passive: false })
    return () => scrim.removeEventListener('touchmove', stop)
  }, [open])

  // Allow pulling down anywhere in the sheet body when scrolled to the top,
  // pulling a medium sheet up to large, and handing a scroll that reaches the
  // top straight into a dismiss drag, while preventing scroll chaining to the
  // background window.
  useEffect(() => {
    if (!open || asking) return
    const el = bodyRef.current
    if (!el) return
    let mode: 'idle' | 'pending' | 'dragging' | 'lifting' | 'scrolling' | 'ignored' = 'idle'
    let startX = 0
    let startY = 0
    let originY = 0
    let lastY = 0
    let lastT = 0
    let velocity = 0
    let canPull = false
    let canLift = false
    let inHorizontal = false
    let inNestedScroller = false

    const track = (y: number) => {
      const now = performance.now()
      const dt = now - lastT
      if (dt > 0) velocity = (y - lastY) / dt
      lastY = y
      lastT = now
    }

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || isRangeInput(e.target)) {
        mode = 'ignored'
        return
      }
      const t = e.touches[0]
      startX = t.clientX
      startY = t.clientY
      originY = t.clientY
      lastY = t.clientY
      lastT = performance.now()
      velocity = 0
      canPull = !hasScrolledVerticalAncestor(e.target, el)
      inHorizontal = hasHorizontalScrollAncestor(e.target, el)
      inNestedScroller = hasNestedVerticalScroller(e.target, el)
      canLift = !inNestedScroller && liftRefs.current.canExpand()
      mode = 'pending'
    }

    const onMove = (e: TouchEvent) => {
      if (mode === 'idle' || mode === 'ignored' || e.touches.length !== 1) return
      const t = e.touches[0]
      const dx = t.clientX - startX
      const dy = t.clientY - startY

      if (mode === 'pending') {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return
        if (dy > 0 && dy > Math.abs(dx) * 1.2 && canPull && el.scrollTop <= 0) {
          mode = 'dragging'
          originY = t.clientY
          lastY = t.clientY
          lastT = performance.now()
          velocity = 0
          dragRef.current = 0
          e.preventDefault()
          return
        }
        // Medium sheet with more content: the first upward pull expands it.
        if (dy < 0 && -dy > Math.abs(dx) * 1.2 && canLift && el.scrollTop <= 0) {
          mode = 'lifting'
          originY = t.clientY
          lastY = t.clientY
          lastT = performance.now()
          velocity = 0
          e.preventDefault()
          return
        }
        // When the sheet body cannot scroll vertically, prevent vertical swipes
        // from chaining to the background document on iOS Safari.
        if (Math.abs(dy) > Math.abs(dx) && canPull && el.scrollTop === 0 && el.scrollHeight <= el.clientHeight && !inHorizontal) {
          e.preventDefault()
          return
        }
        // Swiping up with the body already at its bottom would otherwise pan
        // the iOS visual viewport (keyboard open) and reveal the page behind.
        if (-dy > Math.abs(dx) && !inHorizontal && !inNestedScroller && el.scrollTop + el.clientHeight >= el.scrollHeight - 1) {
          e.preventDefault()
          return
        }
        mode = Math.abs(dy) > Math.abs(dx) && !inHorizontal && !inNestedScroller ? 'scrolling' : 'ignored'
        track(t.clientY)
        return
      }

      if (mode === 'scrolling') {
        // A scroll that reaches the top and keeps pulling becomes a dismiss drag.
        const down = t.clientY > lastY
        track(t.clientY)
        if (down && el.scrollTop <= 0 && e.cancelable) {
          mode = 'dragging'
          originY = t.clientY
          dragRef.current = 0
          e.preventDefault()
        }
        return
      }

      e.preventDefault()
      track(t.clientY)
      if (mode === 'lifting') {
        liftRefs.current.applyLift(Math.max(0, originY - t.clientY))
        return
      }
      applyDrag(Math.max(0, t.clientY - originY))
    }

    const finish = (cancelled: boolean) => {
      if (mode === 'dragging') {
        if (cancelled) snapBack()
        else settleDragRef.current(dragRef.current, velocity)
      } else if (mode === 'lifting') {
        const lift = originY - lastY
        liftRefs.current.endLift(!cancelled && (lift > EXPAND_DISTANCE || velocity < EXPAND_VELOCITY))
      }
      mode = 'idle'
    }

    const onEnd = () => finish(false)
    const onCancel = () => finish(true)

    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd, { passive: true })
    el.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onCancel)
    }
  }, [open, asking])

  if (!rendered) return null

  const exiting = !open

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (exiting) return
    if (e.key === 'Escape') {
      // preventDefault: the close watcher would otherwise handle this Esc too.
      e.preventDefault()
      e.stopPropagation()
      if (asking) setAsking(false)
      else if (onBack) onBack()
      else requestClose()
    }
    if (e.key === 'Tab' && panel.current) {
      // Keep focus inside the sheet.
      const f = panel.current.querySelectorAll<HTMLElement>('button:not(:disabled), input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')
      if (f.length === 0) return
      const first = f[0]
      const last = f[f.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  const exitStyle = exiting && exitMeta
    ? ({
        '--sheet-drag': `${exitMeta.drag}px`,
        '--sheet-exit-ms': `${exitMeta.ms}ms`,
        '--scrim-opacity': String(exitMeta.opacity),
      } as CSSProperties)
    : undefined

  return createPortal(
    <div
      className={cx('fixed inset-0 z-50 flex items-end justify-center overscroll-contain', exiting && 'pointer-events-none')}
      style={keyboardBox ? { top: keyboardBox.top, height: keyboardBox.height, bottom: 'auto', ...exitStyle } : exitStyle}
      aria-hidden={exiting || undefined}
      onKeyDown={onKeyDown}
    >
      <div
        ref={scrimRef}
        className={cx(
          'absolute inset-0 bg-scrim touch-none',
          exiting ? 'animate-fade-out' : 'animate-fade-in',
          keyboardBox && '-bottom-[100lvh]',
        )}
        onClick={exiting ? undefined : () => void requestClose()}
        aria-hidden
      />
      <div
        ref={panel}
        role={exiting ? undefined : 'dialog'}
        aria-modal={exiting ? undefined : true}
        aria-labelledby={exiting ? undefined : titleId}
        tabIndex={exiting ? undefined : -1}
        data-sheet=""
        data-detent={fullHeight ? 'large' : 'medium'}
        className={cx(
          'relative flex w-full max-w-lg flex-col rounded-t-xl bg-surface shadow-sheet outline-none',
          exiting ? 'animate-sheet-out' : 'animate-sheet-in',
          keyboardBox
            ? fullHeight
              ? 'h-[calc(100%-12px)]'
              : 'max-h-[calc(100%-12px)]'
            : fullHeight
              ? 'h-[calc(100dvh-var(--sheet-top))]'
              : 'max-h-[min(85dvh,calc(100dvh-var(--sheet-top)))]',
        )}
      >
        {/* Apron below the sheet so upward rubber-banding (and iOS keyboard accessory bars) never expose a gap. */}
        <div className={cx('pointer-events-none absolute inset-x-0 top-full bg-surface', keyboardBox ? 'h-[100lvh]' : 'h-12')} aria-hidden />
        <div
          data-sheet-handle
          className="shrink-0 cursor-grab touch-none select-none active:cursor-grabbing"
          onPointerDown={(e) => {
            if (exiting) return
            if (e.pointerType === 'mouse' && e.button !== 0) return
            if (isInteractiveHeaderTarget(e.target)) return
            headerDrag.current = { id: e.pointerId, startY: e.clientY, lastY: e.clientY, lastT: performance.now(), velocity: 0, canLift: canExpand() }
            dragRef.current = 0
            e.currentTarget.setPointerCapture?.(e.pointerId)
          }}
          onPointerMove={(e) => {
            const g = headerDrag.current
            if (!g || g.id !== e.pointerId) return
            const now = performance.now()
            const dt = now - g.lastT
            if (dt > 0) g.velocity = (e.clientY - g.lastY) / dt
            g.lastY = e.clientY
            g.lastT = now
            const raw = e.clientY - g.startY
            if (raw < 0 && g.canLift) applyLift(-raw)
            else applyDrag(raw)
          }}
          onPointerUp={(e) => {
            const g = headerDrag.current
            if (!g || g.id !== e.pointerId) return
            headerDrag.current = null
            if (liftRef.current) {
              endLift(g.startY - e.clientY > EXPAND_DISTANCE || g.velocity < EXPAND_VELOCITY)
              return
            }
            settleDrag(dragRef.current, g.velocity)
          }}
          onPointerCancel={(e) => {
            if (headerDrag.current?.id !== e.pointerId) return
            headerDrag.current = null
            if (liftRef.current) endLift(false)
            else snapBack()
          }}
        >
          <div className="flex justify-center pt-2.5 pb-1.5">
            <span className="h-[5px] w-9 rounded-full bg-border" aria-hidden />
          </div>
          <div className="flex items-center justify-between gap-2 px-4 pt-0.5 pb-3">
            <div className="flex min-w-0 items-center">
              {onBack && !asking && (
                <button
                  type="button"
                  aria-label={backLabel ?? 'Back'}
                  className="-my-2 -ml-2.5 flex size-11 shrink-0 items-center justify-center text-link"
                  onClick={onBack}
                >
                  <ChevronLeft size={26} strokeWidth={1.75} aria-hidden />
                </button>
              )}
              <h2 ref={titleRef} id={titleId} className="truncate text-headline">
                {title}
              </h2>
            </div>
            {!asking && (typeof headerAction === 'function' ? headerAction(() => void requestClose()) : headerAction)}
          </div>
        </div>
        {asking ? (
          <div className="flex flex-col gap-3 px-4 touch-none pb-safe-sheet">
            <p className="text-body">{confirmDiscard}</p>
            <button type="button" className="press h-13 rounded-full bg-negative-soft text-button-lg text-negative" onClick={onClose}>
              Discard
            </button>
            <button type="button" className="press h-11 rounded-full text-body-strong text-accent" onClick={() => setAsking(false)}>
              Keep editing
            </button>
          </div>
        ) : (
          <div ref={bodyRef} className="-mt-1 flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain px-4 pt-1 pb-safe-sheet">
            <div ref={contentRef} className="flex shrink-0 grow flex-col">
              {children}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
