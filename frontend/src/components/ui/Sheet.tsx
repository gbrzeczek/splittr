import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { chrome } from '../../lib/chrome'
import { cx } from './cx'

const DISMISS_DISTANCE = 90
const DISMISS_FLICK_MIN = 40
const DISMISS_VELOCITY = 0.45

function shouldDismiss(offset: number, velocity: number): boolean {
  return offset > DISMISS_DISTANCE || (offset > DISMISS_FLICK_MIN && velocity > DISMISS_VELOCITY)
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

function hasHorizontalScrollAncestor(target: EventTarget | null, boundary: HTMLElement): boolean {
  let el = target instanceof HTMLElement ? target : target instanceof Node ? target.parentElement : null
  while (el && el !== boundary) {
    if (el.scrollWidth > el.clientWidth + 1) return true
    el = el.parentElement
  }
  return false
}

/**
 * Bottom sheet (DESIGN.md §7.12): grabber, scrim, medium/large detents.
 * Dismiss by dragging the header/grabber down, pulling down from the top of
 * the sheet body, tapping the scrim, or pressing Escape. Locks page scroll
 * while open so swiping never scrolls the window behind it.
 */
export function Sheet({ open, onClose, title, headerAction, detent = 'medium', confirmDiscard, children }: {
  open: boolean
  onClose: () => void
  title: string
  /** Optional trailing control in the header row (e.g. "Scan receipt" or "Cancel"). */
  headerAction?: ReactNode | ((requestClose: () => void) => ReactNode)
  detent?: 'medium' | 'large'
  /** e.g. "Discard expense?" — asked before dismissing unsaved input. */
  confirmDiscard?: string | false
  children: ReactNode
}) {
  const titleId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const scrimRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [asking, setAsking] = useState(false)
  const dragRef = useRef(0)
  const headerDrag = useRef<{ id: number; startY: number; lastY: number; lastT: number; velocity: number } | null>(null)
  const keyboardBox = useKeyboardViewport(open)

  const requestClose = () => {
    if (confirmDiscard) setAsking(true)
    else onClose()
  }
  const requestCloseRef = useRef(requestClose)
  requestCloseRef.current = requestClose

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

  useEffect(() => {
    if (!open) {
      setAsking(false)
      setDrag(0)
      setDragging(false)
      dragRef.current = 0
      headerDrag.current = null
    }
  }, [open])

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
  // while preventing scroll chaining to the background window.
  useEffect(() => {
    if (!open || asking) return
    const el = bodyRef.current
    if (!el) return
    let mode: 'idle' | 'pending' | 'dragging' | 'ignored' = 'idle'
    let startX = 0
    let startY = 0
    let originY = 0
    let lastY = 0
    let lastT = 0
    let velocity = 0
    let canPull = false
    let inHorizontal = false
    let inNestedScroller = false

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
          setDragging(true)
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
        mode = 'ignored'
        return
      }

      e.preventDefault()
      const now = performance.now()
      const dt = now - lastT
      if (dt > 0) velocity = (t.clientY - lastY) / dt
      lastY = t.clientY
      lastT = now
      const offset = Math.max(0, t.clientY - originY)
      dragRef.current = offset
      setDrag(offset)
    }

    const finish = (cancelled: boolean) => {
      if (mode === 'dragging') {
        const dismissed = !cancelled && shouldDismiss(dragRef.current, velocity)
        dragRef.current = 0
        setDragging(false)
        setDrag(0)
        if (dismissed) requestCloseRef.current()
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

  if (!open) return null

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      requestClose()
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

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center overscroll-contain"
      style={keyboardBox ? { top: keyboardBox.top, height: keyboardBox.height, bottom: 'auto' } : undefined}
      onKeyDown={onKeyDown}
    >
      <div
        ref={scrimRef}
        className={cx('absolute inset-0 bg-scrim touch-none animate-fade-in', keyboardBox && '-bottom-[100lvh]')}
        onClick={requestClose}
        aria-hidden
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cx(
          'relative flex w-full max-w-lg flex-col rounded-t-xl bg-surface shadow-sheet outline-none animate-sheet-in',
          keyboardBox
            ? detent === 'large'
              ? 'h-[calc(100%-12px)]'
              : 'max-h-[calc(100%-12px)]'
            : detent === 'large'
              ? 'h-[calc(100dvh-12px)]'
              : 'max-h-[min(85dvh,calc(100dvh-12px))]',
        )}
        style={{ transform: drag ? `translateY(${drag}px)` : undefined, transition: dragging ? 'none' : 'transform 360ms var(--ease-sheet)' }}
      >
        {keyboardBox && (
          // The sheet is pinned to the visual viewport, which ends above iOS's
          // translucent keyboard accessory bar. Extend the sheet surface below
          // its edge so the bar and keyboard blur the sheet, not the page.
          <div className="pointer-events-none absolute inset-x-0 top-full h-[100lvh] bg-surface" aria-hidden />
        )}
        <div
          data-sheet-handle
          className="shrink-0 cursor-grab touch-none select-none active:cursor-grabbing"
          onPointerDown={(e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return
            if (isInteractiveHeaderTarget(e.target)) return
            headerDrag.current = { id: e.pointerId, startY: e.clientY, lastY: e.clientY, lastT: performance.now(), velocity: 0 }
            dragRef.current = 0
            setDragging(true)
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
            const offset = Math.max(0, e.clientY - g.startY)
            dragRef.current = offset
            setDrag(offset)
          }}
          onPointerUp={(e) => {
            const g = headerDrag.current
            if (!g || g.id !== e.pointerId) return
            const dismissed = shouldDismiss(dragRef.current, g.velocity)
            headerDrag.current = null
            dragRef.current = 0
            setDragging(false)
            setDrag(0)
            if (dismissed) requestClose()
          }}
          onPointerCancel={(e) => {
            if (headerDrag.current?.id !== e.pointerId) return
            headerDrag.current = null
            dragRef.current = 0
            setDragging(false)
            setDrag(0)
          }}
        >
          <div className="flex justify-center pt-2.5 pb-1.5">
            <span className="h-[5px] w-9 rounded-full bg-border" aria-hidden />
          </div>
          <div className="flex items-center justify-between gap-2 px-4 pt-0.5 pb-3">
            <h2 id={titleId} className="truncate text-headline">
              {title}
            </h2>
            {!asking && (typeof headerAction === 'function' ? headerAction(requestClose) : headerAction)}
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
          <div ref={bodyRef} className="-mt-1 flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4 pt-1 pb-safe-sheet">
            {children}
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
