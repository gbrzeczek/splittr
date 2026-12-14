import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { useCloseWatcher } from '../../lib/closeWatcher'
import { haptic, prefersReducedMotion } from '../../lib/platform'
import { dimChrome } from '../../lib/themeColor'
import { cx } from './cx'

const PRESS_HINT_MS = 90
const HOLD_MS = 280
const MOVE_CANCEL_PX = 10
const HIT_SLOP = 6

let activeMenus = 0

/** True while any long-press context menu is open (used by SwipeRow & PullToSync). */
export function isContextMenuOpen(): boolean {
  return activeMenus > 0
}

export interface ContextMenuItem {
  id: string
  label: string
  icon?: ReactNode
  destructive?: boolean
  disabled?: boolean
  onSelect: () => void
}

interface MenuState {
  anchor: { left: number; top: number; right: number; bottom: number; width: number; height: number }
  /** True only when opened from the keyboard (controls initial focus ring). */
  keyboard: boolean
}

/**
 * Native-feeling long-press / right-click context menu.
 * - Static `.no-callout` rules prevent iOS Safari text selection and link
 *   callouts before `touchstart` without global DOM style invalidation.
 * - Pre-promotes the menu onto a GPU layer on Frame 0 while invisible, then
 *   starts a single 2-stop `translate3d`/`scale3d` + `opacity` transition on
 *   the next animation frame so zero frames are dropped to initial texture
 *   upload and there is no mid-curve keyframe hitch.
 * - Never moves DOM focus on touch/mouse open (avoiding spurious focus rings).
 */
export function ContextMenuTrigger({
  label,
  subtitle,
  items,
  disabled = false,
  className,
  children,
}: {
  label: string
  subtitle?: string
  items: ContextMenuItem[]
  disabled?: boolean
  className?: string
  children: ReactNode
}) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const scrimRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const itemElsRef = useRef<Map<string, HTMLButtonElement>>(new Map())

  const [menu, setMenu] = useState<MenuState | null>(null)

  const hintTimerRef = useRef<number | null>(null)
  const holdTimerRef = useRef<number | null>(null)
  const startRef = useRef<{ id: number; x: number; y: number } | null>(null)
  const suppressClickRef = useRef(false)
  const draggingRef = useRef(false)
  const hoveredRef = useRef<string | null>(null)
  const selectGuardRef = useRef<((e: Event) => void) | null>(null)
  const itemsRef = useRef(items)
  itemsRef.current = items

  const releaseSelectGuard = useCallback(() => {
    if (selectGuardRef.current) {
      document.removeEventListener('selectstart', selectGuardRef.current)
      selectGuardRef.current = null
    }
  }, [])

  const armSelectGuard = useCallback(() => {
    if (selectGuardRef.current) return
    const stop = (e: Event) => e.preventDefault()
    selectGuardRef.current = stop
    document.addEventListener('selectstart', stop)
  }, [])

  const clearAnticipation = useCallback(() => {
    const el = wrapperRef.current
    if (el) {
      el.style.transition = 'transform 150ms var(--ease-thumb)'
      el.style.transform = ''
    }
  }, [])

  const clearTimers = useCallback(() => {
    if (hintTimerRef.current !== null) {
      window.clearTimeout(hintTimerRef.current)
      hintTimerRef.current = null
    }
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    startRef.current = null
    clearAnticipation()
  }, [clearAnticipation])

  useEffect(() => {
    return () => {
      clearTimers()
      releaseSelectGuard()
    }
  }, [clearTimers, releaseSelectGuard])

  useEffect(() => {
    if (!menu) return
    activeMenus++
    armSelectGuard()
    dimChrome(true)
    return () => {
      activeMenus = Math.max(0, activeMenus - 1)
      releaseSelectGuard()
      dimChrome(false)
    }
  }, [menu, armSelectGuard, releaseSelectGuard])

  const paintHovered = useCallback((nextId: string | null) => {
    const prevId = hoveredRef.current
    if (prevId === nextId) return
    if (prevId) {
      const prevBtn = itemElsRef.current.get(prevId)
      if (prevBtn) prevBtn.dataset.hovered = 'false'
    }
    if (nextId) {
      const nextBtn = itemElsRef.current.get(nextId)
      if (nextBtn) nextBtn.dataset.hovered = 'true'
      haptic.tap()
    }
    hoveredRef.current = nextId
  }, [])

  const closeMenu = useCallback(
    (restoreFocus = false) => {
      draggingRef.current = false
      paintHovered(null)
      setMenu(null)
      if (restoreFocus) {
        const focusable = wrapperRef.current?.querySelector<HTMLElement>('a[href], button:not(:disabled)') ?? wrapperRef.current
        focusable?.focus?.()
      }
    },
    [paintHovered],
  )

  const openMenu = useCallback((dragging: boolean, keyboard: boolean) => {
    const el = wrapperRef.current
    if (!el || itemsRef.current.length === 0) return
    window.getSelection?.()?.removeAllRanges()
    const rect = el.getBoundingClientRect()
    draggingRef.current = dragging
    hoveredRef.current = null
    setMenu({
      anchor: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
      keyboard,
    })
  }, [])

  const selectItem = useCallback(
    (item: ContextMenuItem) => {
      if (item.disabled) return
      haptic.tick()
      closeMenu(false)
      item.onSelect()
    },
    [closeMenu],
  )

  // Android Back closes the menu.
  useCloseWatcher(menu !== null, () => closeMenu(true))

  // Position on Frame 0 while invisible (allowing WebKit to upload the GPU
  // texture), then run a clean 2-stop compositor transition on Frame 1.
  const menuAnchor = menu?.anchor ?? null
  useLayoutEffect(() => {
    const el = menuRef.current
    const scrim = scrimRef.current
    if (!menuAnchor || !el) return
    const width = el.offsetWidth || 224
    const height = el.offsetHeight || 160
    const vw = window.innerWidth
    const vh = window.innerHeight
    const pad = 12
    const gap = 8

    const anchorCx = menuAnchor.left + menuAnchor.width / 2
    const left = Math.max(pad, Math.min(vw - width - pad, anchorCx - width / 2))
    const belowTop = menuAnchor.bottom + gap
    const fitsBelow = belowTop + height <= vh - pad - 16
    const aboveTop = menuAnchor.top - height - gap
    const below = fitsBelow || aboveTop < pad + 16
    const top = Math.max(pad + 8, Math.min(vh - height - pad, below ? belowTop : aboveTop))
    const originX = Math.max(24, Math.min(width - 24, anchorCx - left))
    const startY = below ? -6 : 6

    el.style.left = `${left}px`
    el.style.top = `${top}px`
    el.style.transformOrigin = `${originX}px ${below ? '0%' : '100%'}`
    el.style.transition = 'none'
    el.style.opacity = '0'
    el.style.transform = prefersReducedMotion()
      ? 'translate3d(0, 0, 0)'
      : `translate3d(0, ${startY}px, 0) scale3d(0.9, 0.9, 1)`
    if (scrim) {
      scrim.style.transition = 'none'
      scrim.style.opacity = '0'
    }

    // The pressed row lifts above the blurred screen as a live-looking copy
    // (UIContextMenu's preview); skipped for rows too tall or off screen.
    const preview = previewRef.current
    const source = wrapperRef.current
    if (preview && source) {
      const show = menuAnchor.height > 0 && menuAnchor.height < vh * 0.4 && menuAnchor.top >= 0 && menuAnchor.bottom <= vh
      preview.style.display = show ? '' : 'none'
      if (show) {
        const copy = source.cloneNode(true) as HTMLElement
        copy.className = 'no-callout'
        copy.removeAttribute('style')
        copy.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'))
        copy.querySelectorAll('[data-pressed]').forEach((n) => n.removeAttribute('data-pressed'))
        copy.setAttribute('inert', '')
        preview.replaceChildren(copy)
        preview.style.left = `${menuAnchor.left}px`
        preview.style.top = `${menuAnchor.top}px`
        preview.style.width = `${menuAnchor.width}px`
        preview.style.height = `${menuAnchor.height}px`
      }
    }

    const raf = window.requestAnimationFrame(() => {
      if (!menuRef.current) return
      const reduced = prefersReducedMotion()
      el.style.transition = reduced
        ? 'opacity 120ms ease-out'
        : 'transform 240ms cubic-bezier(0.2, 0.95, 0.25, 1), opacity 160ms ease-out'
      el.style.opacity = '1'
      el.style.transform = 'translate3d(0, 0, 0) scale3d(1, 1, 1)'
      if (scrimRef.current) {
        scrimRef.current.style.transition = reduced ? 'opacity 120ms ease-out' : 'opacity 180ms ease-out'
        scrimRef.current.style.opacity = '1'
      }
    })
    return () => window.cancelAnimationFrame(raf)
  }, [menuAnchor])

  // Focus first item ONLY when opened via keyboard so touch never shows a focus ring.
  useEffect(() => {
    if (!menu || !menu.keyboard) return
    const first = itemsRef.current.find((i) => !i.disabled)
    if (first) itemElsRef.current.get(first.id)?.focus({ preventScroll: true })
  }, [menu])

  // Drag-to-select & keyboard navigation while open.
  useEffect(() => {
    if (!menu) return

    const hitTest = (x: number, y: number): string | null => {
      for (const [id, btn] of itemElsRef.current) {
        if (btn.disabled) continue
        const r = btn.getBoundingClientRect()
        if (x >= r.left - HIT_SLOP && x <= r.right + HIT_SLOP && y >= r.top - HIT_SLOP && y <= r.bottom + HIT_SLOP) {
          return id
        }
      }
      return null
    }

    const onPointerMove = (e: PointerEvent) => {
      if (!draggingRef.current) return
      paintHovered(hitTest(e.clientX, e.clientY))
    }

    const onTouchMove = (e: TouchEvent) => {
      if (draggingRef.current) e.preventDefault()
    }

    const finishDrag = () => {
      if (!draggingRef.current) return
      draggingRef.current = false
      const chosenId = hoveredRef.current
      if (chosenId) {
        const chosen = itemsRef.current.find((i) => i.id === chosenId)
        if (chosen && !chosen.disabled) {
          selectItem(chosen)
          return
        }
      }
      paintHovered(null)
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeMenu(true)
        return
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const enabled = itemsRef.current.filter((i) => !i.disabled)
        if (!enabled.length) return
        const idx = enabled.findIndex((i) => itemElsRef.current.get(i.id) === document.activeElement)
        const delta = e.key === 'ArrowDown' ? 1 : -1
        const next = enabled[(idx + delta + enabled.length) % enabled.length]
        itemElsRef.current.get(next.id)?.focus()
      }
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('pointerup', finishDrag)
    window.addEventListener('pointercancel', finishDrag)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('pointerup', finishDrag)
      window.removeEventListener('pointercancel', finishDrag)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [menu, closeMenu, selectItem, paintHovered])

  if (disabled || items.length === 0) return <>{children}</>

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' || menu) return
    startRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
    suppressClickRef.current = false
    armSelectGuard()

    hintTimerRef.current = window.setTimeout(() => {
      hintTimerRef.current = null
      if (!prefersReducedMotion() && wrapperRef.current) {
        wrapperRef.current.style.transition = 'transform 180ms var(--ease-thumb)'
        wrapperRef.current.style.transform = 'scale3d(0.985, 0.985, 1)'
      }
    }, PRESS_HINT_MS)

    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null
      suppressClickRef.current = true
      clearAnticipation()
      haptic.longPress()
      openMenu(true, false)
    }, HOLD_MS)
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = startRef.current
    if (!s || s.id !== e.pointerId) return
    if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > MOVE_CANCEL_PX) {
      clearTimers()
      releaseSelectGuard()
    }
  }

  const onPointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (startRef.current?.id === e.pointerId) {
      clearTimers()
      if (!draggingRef.current) releaseSelectGuard()
    }
  }

  const onContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    clearTimers()
    if (!menu) openMenu(false, false)
  }

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault()
      openMenu(false, true)
    }
  }

  const normalItems = items.filter((i) => !i.destructive)
  const destructiveItems = items.filter((i) => i.destructive)

  const renderItem = (item: ContextMenuItem) => (
    <button
      key={item.id}
      ref={(el) => {
        if (el) itemElsRef.current.set(item.id, el)
        else itemElsRef.current.delete(item.id)
      }}
      type="button"
      role="menuitem"
      disabled={item.disabled}
      data-hovered="false"
      onClick={() => selectItem(item)}
      className={cx(
        'flex min-h-11 w-full items-center gap-3 px-4 py-2.5 text-left text-body-strong transition-colors duration-100 disabled:opacity-40',
        item.destructive
          ? 'text-negative pressed:bg-negative-soft data-[hovered=true]:bg-negative-soft'
          : 'text-fg pressed:bg-surface-2 data-[hovered=true]:bg-surface-2',
      )}
    >
      {item.icon && <span className={cx('shrink-0', item.destructive ? 'text-negative' : 'text-muted')}>{item.icon}</span>}
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
    </button>
  )

  return (
    <>
      <div
        ref={wrapperRef}
        className={cx('no-callout', className)}
        onDragStart={(e) => e.preventDefault()}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onContextMenu={onContextMenu}
        onKeyDown={onKeyDown}
        onClickCapture={(e) => {
          if (suppressClickRef.current) {
            e.preventDefault()
            e.stopPropagation()
            suppressClickRef.current = false
          }
        }}
      >
        {children}
      </div>
      {menu &&
        createPortal(
          <div className="no-callout fixed inset-0 z-50" data-context-menu-open="true">
            <div
              ref={scrimRef}
              aria-hidden
              onClick={() => closeMenu(false)}
              className="backdrop-soft fixed inset-0 bg-scrim will-change-[opacity]"
            />
            <div
              ref={previewRef}
              aria-hidden
              onClick={() => closeMenu(false)}
              className="animate-preview-lift fixed overflow-hidden rounded-lg bg-surface shadow-popover"
            />
            <div
              ref={menuRef}
              role="menu"
              aria-label={label}
              className="fixed min-w-[224px] max-w-[min(288px,calc(100vw-24px))] overflow-hidden rounded-lg border border-border bg-surface shadow-popover will-change-[transform,opacity]"
            >
              <div className="border-b border-border bg-surface-2/60 px-4 py-2">
                <p className="truncate text-caption font-semibold text-fg">{label}</p>
                {subtitle && <p className="truncate text-caption text-muted">{subtitle}</p>}
              </div>
              <div className="divide-y divide-border">{normalItems.map(renderItem)}</div>
              {destructiveItems.length > 0 && (
                <div className={cx('divide-y divide-border', normalItems.length > 0 && 'border-t border-border')}>
                  {destructiveItems.map(renderItem)}
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
