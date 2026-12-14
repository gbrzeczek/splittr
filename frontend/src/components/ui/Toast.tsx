import { createContext, useCallback, useContext, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTabBarVisible } from '../../lib/chrome'
import { prefersReducedMotion } from '../../lib/platform'

interface ToastData {
  id: number
  message: string
  action?: { label: string; onClick: () => void }
}

const ToastContext = createContext<(t: Omit<ToastData, 'id'>) => void>(() => {})

const EXIT_MS = 180
const DISMISS_PX = 48

/** Shows a toast; a new one replaces the current one (DESIGN.md §7.13). */
export function useToast() {
  return useContext(ToastContext)
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastData | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [held, setHeld] = useState(false)
  const seq = useRef(0)
  const cardRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; y: number; dx: number; dy: number } | null>(null)
  const show = useCallback((t: Omit<ToastData, 'id'>) => {
    setLeaving(false)
    setToast({ ...t, id: ++seq.current })
  }, [])
  const aboveTabBar = useTabBarVisible()

  const dismiss = useCallback(() => setLeaving(true), [])

  // Auto-dismiss; paused while a finger is on the toast.
  useEffect(() => {
    if (!toast || leaving || held) return
    const timer = setTimeout(dismiss, toast.action ? 8000 : 5000)
    return () => clearTimeout(timer)
  }, [toast, leaving, held, dismiss])

  useEffect(() => {
    if (!leaving) return
    const timer = setTimeout(
      () => {
        setToast(null)
        setLeaving(false)
      },
      prefersReducedMotion() ? 120 : EXIT_MS,
    )
    return () => clearTimeout(timer)
  }, [leaving])

  // Swipe down or sideways to dismiss.
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' || (e.target as Element).closest('button')) return
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0 }
    setHeld(true)
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    const el = cardRef.current
    if (!d || d.id !== e.pointerId || !el) return
    d.dx = e.clientX - d.x
    d.dy = Math.max(0, e.clientY - d.y)
    el.style.transition = 'none'
    el.style.transform = `translate3d(${d.dx}px, ${d.dy}px, 0)`
    el.style.opacity = String(Math.max(0.3, 1 - Math.max(Math.abs(d.dx), d.dy) / 160))
  }
  const onPointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    setHeld(false)
    const el = cardRef.current
    if (!el) return
    if (Math.abs(d.dx) > DISMISS_PX || d.dy > DISMISS_PX * 0.6) {
      el.style.transition = 'transform 180ms ease-in, opacity 180ms ease-in'
      el.style.transform = Math.abs(d.dx) > d.dy ? `translate3d(${Math.sign(d.dx) * 120}%, 0, 0)` : 'translate3d(0, 120%, 0)'
      el.style.opacity = '0'
      window.setTimeout(() => {
        setToast(null)
        setLeaving(false)
      }, 180)
      return
    }
    el.style.transition = 'transform 240ms var(--ease-spring), opacity 200ms ease-out'
    el.style.transform = ''
    el.style.opacity = ''
  }

  const layer = (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 z-[60] flex justify-center px-gutter"
      style={{
        bottom: aboveTabBar ? 'calc(var(--tabbar-bottom) + var(--tabbar-h) + 12px)' : 'var(--bottom-edge)',
      }}
    >
      {toast && (
        <div
          key={toast.id}
          ref={cardRef}
          role="status"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          className={`pointer-events-auto flex w-full max-w-lg touch-none items-center gap-3 rounded-md bg-fg px-4 py-3 text-body text-bg shadow-toast ${leaving ? 'animate-toast-out' : 'animate-toast-in'}`}
        >
          <span className="flex-1">{toast.message}</span>
          {toast.action && (
            <button
              type="button"
              className="text-body-strong text-[var(--toast-action)]"
              onClick={() => {
                toast.action?.onClick()
                dismiss()
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  )

  return (
    <ToastContext.Provider value={show}>
      {children}
      {/* Outside #root so a receding screen (behind a sheet) never scales it. */}
      {typeof document !== 'undefined' ? createPortal(layer, document.body) : layer}
    </ToastContext.Provider>
  )
}
