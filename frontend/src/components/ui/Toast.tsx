import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTabBarVisible } from '../../lib/chrome'

interface ToastData {
  id: number
  message: string
  action?: { label: string; onClick: () => void }
}

const ToastContext = createContext<(t: Omit<ToastData, 'id'>) => void>(() => {})

/** Shows a toast; a new one replaces the current one (DESIGN.md §7.14). */
export function useToast() {
  return useContext(ToastContext)
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastData | null>(null)
  const seq = useRef(0)
  const show = useCallback((t: Omit<ToastData, 'id'>) => setToast({ ...t, id: ++seq.current }), [])
  const aboveTabBar = useTabBarVisible()

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), toast.action ? 8000 : 5000)
    return () => clearTimeout(timer)
  }, [toast])

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 z-[60] flex justify-center px-gutter"
        style={{
          bottom: aboveTabBar
            ? 'calc(var(--tabbar-bottom) + var(--tabbar-h) + 12px)'
            : 'calc(env(safe-area-inset-bottom) + 12px)',
        }}
      >
        {toast && (
          <div
            key={toast.id}
            role="status"
            className="pointer-events-auto flex w-full max-w-lg items-center gap-3 rounded-md bg-fg px-4 py-3 text-body text-bg shadow-toast animate-toast-in"
          >
            <span className="flex-1">{toast.message}</span>
            {toast.action && (
              <button
                type="button"
                className="text-body-strong text-[var(--toast-action)]"
                onClick={() => {
                  toast.action?.onClick()
                  setToast(null)
                }}
              >
                {toast.action.label}
              </button>
            )}
          </div>
        )}
      </div>
    </ToastContext.Provider>
  )
}
