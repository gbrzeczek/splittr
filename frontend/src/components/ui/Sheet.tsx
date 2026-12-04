import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { chrome } from '../../lib/chrome'
import { cx } from './cx'

/**
 * Bottom sheet (DESIGN.md §7.12): grabber, scrim, medium/large detents.
 * Dismiss by dragging the grabber down, tapping the scrim or pressing
 * Escape. When `confirmDiscard` is set, dismissing asks first, inside the
 * sheet. The commit button belongs at the end of `children`.
 */
export function Sheet({ open, onClose, title, headerAction, detent = 'medium', confirmDiscard, children }: {
  open: boolean
  onClose: () => void
  title: string
  /** Optional trailing control in the header row (e.g. "Scan receipt"). */
  headerAction?: ReactNode
  detent?: 'medium' | 'large'
  /** e.g. "Discard expense?" — asked before dismissing unsaved input. */
  confirmDiscard?: string | false
  children: ReactNode
}) {
  const titleId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState(0)
  const [asking, setAsking] = useState(false)
  const start = useRef<number | null>(null)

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
    if (!open) setAsking(false)
  }, [open])

  if (!open) return null

  const requestClose = () => {
    if (confirmDiscard) setAsking(true)
    else onClose()
  }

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
    <div className="fixed inset-0 z-50 flex items-end justify-center" onKeyDown={onKeyDown}>
      <div className="absolute inset-0 bg-scrim animate-fade-in" onClick={requestClose} aria-hidden />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cx(
          'relative flex w-full max-w-lg flex-col rounded-t-xl bg-surface shadow-sheet outline-none animate-sheet-in',
          detent === 'large' ? 'h-[calc(100dvh-12px)]' : 'max-h-[min(85dvh,calc(100dvh-12px))]',
        )}
        style={{ transform: drag ? `translateY(${drag}px)` : undefined, transition: start.current === null ? 'transform 360ms var(--ease-sheet)' : 'none' }}
      >
        <div
          className="flex shrink-0 cursor-grab touch-none justify-center pt-2 pb-1"
          onPointerDown={(e) => {
            start.current = e.clientY
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            if (start.current !== null) setDrag(Math.max(0, e.clientY - start.current))
          }}
          onPointerUp={() => {
            const dismissed = drag > 100
            start.current = null
            setDrag(0)
            if (dismissed) requestClose()
          }}
          onPointerCancel={() => {
            start.current = null
            setDrag(0)
          }}
        >
          <span className="h-[5px] w-9 rounded-full bg-border" aria-hidden />
        </div>
        <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-1 pb-3">
          <h2 id={titleId} className="truncate text-headline">
            {title}
          </h2>
          {headerAction}
        </div>
        {asking ? (
          <div className="flex flex-col gap-3 px-4 pb-safe-sheet">
            <p className="text-body">{confirmDiscard}</p>
            <button type="button" className="press h-13 rounded-full bg-negative-soft text-button-lg text-negative" onClick={onClose}>
              Discard
            </button>
            <button type="button" className="press h-11 rounded-full text-body-strong text-accent" onClick={() => setAsking(false)}>
              Keep editing
            </button>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-safe-sheet">{children}</div>
        )}
      </div>
    </div>,
    document.body,
  )
}
