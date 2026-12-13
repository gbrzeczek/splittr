import { ChevronDown, Plus } from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cx } from '../../components/ui'
import { haptic, prefersReducedMotion } from '../../lib/platform'
import { CategoryTile, subcategoriesOf, topLevelCategories, type CategoryView } from './categories'
import type { ReusableCategory } from './recentCategories'

const PRESS_FEEDBACK_MS = 80
const LONG_PRESS_MS = 280
const PICK_ANIM_MS = 160
const MOVE_CANCEL_PX = 10
const HIT_SLOP_X = 6
const HIT_SLOP_Y = 16

interface PopoverState {
  parent: CategoryView
  anchor: { left: number; top: number; right: number; bottom: number; width: number; height: number }
  /** True only when opened from the keyboard (controls initial focus ring). */
  keyboard: boolean
}

const ADD_OPTION_KEY = '__add__'

/**
 * Category picker for Quick Add and the full split editor.
 *
 * - Tap a top-level tile to assign it immediately (or toggle off if already active).
 * - Touch-and-hold (or right-click / Shift+Enter / ArrowDown) on a top-level tile
 *   lifts the tile above a dimmed scrim and opens a floating pill bar with its
 *   subcategories plus "+". Supports both hold -> drag -> release and
 *   hold -> release -> tap.
 * - Pre-promotes the popover onto a GPU layer on Frame 0 while invisible, then
 *   starts a single 2-stop `translate3d`/`scale3d` + `opacity` transition on
 *   Frame 1 (no full-screen blur, no global html * style recalc, no spurious
 *   focus ring on touch).
 */
export function CategoryPicker({
  categories,
  reusable,
  value,
  onChange,
  onNewCategory,
  onReuseCategory,
}: {
  categories: readonly CategoryView[]
  reusable: readonly ReusableCategory[]
  value: string | null
  onChange: (id: string | null) => void
  onNewCategory: (parentId: string | null) => void
  onReuseCategory: (item: ReusableCategory) => void
}) {
  const topCategories = useMemo(() => {
    const selected = value ? categories.find((c) => c.id === value) : null
    const includeTopId = selected?.parent_id ?? selected?.id ?? null
    return topLevelCategories(categories, includeTopId)
  }, [categories, value])

  const selectedCat = value ? (categories.find((c) => c.id === value) ?? null) : null
  const activeTopId = selectedCat ? (selectedCat.parent_id ?? selectedCat.id) : null

  const subsByParent = useMemo(() => {
    const map = new Map<string, CategoryView[]>()
    for (const top of topCategories) {
      map.set(top.id, subcategoriesOf(categories, top.id, value))
    }
    return map
  }, [topCategories, categories, value])

  const hintId = useId()
  const [popover, setPopover] = useState<PopoverState | null>(null)
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const [pickedKey, setPickedKey] = useState<string | null>(null)

  const scrimRef = useRef<HTMLDivElement>(null)
  const liftRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const optionElsRef = useRef<Map<string, HTMLButtonElement>>(new Map())
  const triggerElRef = useRef<HTMLButtonElement | null>(null)
  const pressingElRef = useRef<HTMLButtonElement | null>(null)
  const selectGuardRef = useRef<((e: Event) => void) | null>(null)

  const pressTimerRef = useRef<number | null>(null)
  const holdTimerRef = useRef<number | null>(null)
  const pickTimerRef = useRef<number | null>(null)
  const startPosRef = useRef<{ x: number; y: number } | null>(null)
  const ignoreNextClickRef = useRef(false)
  const draggingRef = useRef(false)
  const hoveredKeyRef = useRef<string | null>(null)
  const popoverParentRef = useRef<CategoryView | null>(null)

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

  const clearTimers = useCallback(() => {
    if (pressTimerRef.current !== null) {
      window.clearTimeout(pressTimerRef.current)
      pressTimerRef.current = null
    }
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    if (pressingElRef.current) {
      pressingElRef.current.style.transform = ''
      pressingElRef.current = null
    }
    startPosRef.current = null
  }, [])

  useEffect(
    () => () => {
      clearTimers()
      releaseSelectGuard()
      if (pickTimerRef.current !== null) window.clearTimeout(pickTimerRef.current)
    },
    [clearTimers, releaseSelectGuard],
  )

  useEffect(() => {
    if (!popover) return
    armSelectGuard()
    return () => releaseSelectGuard()
  }, [popover, armSelectGuard, releaseSelectGuard])

  const closePopover = useCallback((restoreFocus = false) => {
    if (pickTimerRef.current !== null) {
      window.clearTimeout(pickTimerRef.current)
      pickTimerRef.current = null
    }
    draggingRef.current = false
    hoveredKeyRef.current = null
    popoverParentRef.current = null
    setPopover(null)
    setHoveredKey(null)
    setPickedKey(null)
    if (restoreFocus) triggerElRef.current?.focus()
  }, [])

  const openPopover = useCallback((parent: CategoryView, el: HTMLButtonElement, dragging: boolean, keyboard: boolean) => {
    window.getSelection?.()?.removeAllRanges()
    const rect = el.getBoundingClientRect()
    triggerElRef.current = el
    draggingRef.current = dragging
    hoveredKeyRef.current = null
    popoverParentRef.current = parent
    setHoveredKey(null)
    setPickedKey(null)
    setPopover({
      parent,
      anchor: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
      keyboard,
    })
  }, [])

  const commitOption = useCallback(
    (key: string, parent: CategoryView) => {
      if (pickedKey !== null) return
      if (key === ADD_OPTION_KEY) {
        closePopover(false)
        onNewCategory(parent.id)
        return
      }
      if (prefersReducedMotion()) {
        closePopover(false)
        onChange(key)
        return
      }
      draggingRef.current = false
      setPickedKey(key)
      setHoveredKey(null)
      haptic.tick()
      pickTimerRef.current = window.setTimeout(() => {
        pickTimerRef.current = null
        closePopover(false)
        onChange(key)
      }, PICK_ANIM_MS)
    },
    [pickedKey, closePopover, onChange, onNewCategory],
  )

  // Position on Frame 0 while invisible (allowing WebKit to upload the GPU
  // texture), then run a clean 2-stop compositor transition on Frame 1.
  const popoverParentId = popover?.parent.id ?? null
  const popoverAnchor = popover?.anchor ?? null
  useLayoutEffect(() => {
    const el = popoverRef.current
    const scrim = scrimRef.current
    const lift = liftRef.current
    if (!popoverParentId || !popoverAnchor || !el) return
    const width = el.offsetWidth || 220
    const height = el.offsetHeight || 110
    const vw = window.innerWidth
    const pad = 12
    const anchorCx = popoverAnchor.left + popoverAnchor.width / 2
    const left = Math.max(pad, Math.min(vw - width - pad, anchorCx - width / 2))
    const gap = 12
    const aboveTop = popoverAnchor.top - height - gap
    const below = aboveTop < 16
    const top = below ? popoverAnchor.bottom + gap : aboveTop
    const originX = Math.max(20, Math.min(width - 20, anchorCx - left))
    const startY = below ? -8 : 8
    const reduced = prefersReducedMotion()

    el.style.left = `${left}px`
    el.style.top = `${top}px`
    el.style.transformOrigin = `${originX}px ${below ? 'top' : 'bottom'}`
    el.style.transition = 'none'
    el.style.opacity = '0'
    el.style.transform = reduced ? 'translate3d(0, 0, 0)' : `translate3d(0, ${startY}px, 0) scale3d(0.9, 0.9, 1)`
    if (scrim) {
      scrim.style.transition = 'none'
      scrim.style.opacity = '0'
    }
    if (lift) {
      lift.style.transition = 'none'
      lift.style.transform = reduced ? 'scale3d(1, 1, 1)' : 'scale3d(0.96, 0.96, 1)'
    }

    const raf = window.requestAnimationFrame(() => {
      if (!popoverRef.current) return
      el.style.transition = reduced
        ? 'opacity 120ms ease-out'
        : 'transform 240ms cubic-bezier(0.2, 0.95, 0.25, 1), opacity 160ms ease-out'
      el.style.opacity = '1'
      el.style.transform = 'translate3d(0, 0, 0) scale3d(1, 1, 1)'
      if (scrimRef.current) {
        scrimRef.current.style.transition = reduced ? 'opacity 120ms ease-out' : 'opacity 180ms ease-out'
        scrimRef.current.style.opacity = '1'
      }
      if (liftRef.current) {
        liftRef.current.style.transition = reduced ? 'none' : 'transform 220ms cubic-bezier(0.2, 0.95, 0.25, 1)'
        liftRef.current.style.transform = 'scale3d(1.02, 1.02, 1)'
      }
    })
    return () => window.cancelAnimationFrame(raf)
  }, [popoverParentId, popoverAnchor])

  // Drag-to-select & release handling while pointer stays down after long-press.
  useEffect(() => {
    if (!popover) return

    const hitTest = (x: number, y: number): string | null => {
      for (const [key, btn] of optionElsRef.current) {
        const r = btn.getBoundingClientRect()
        if (x >= r.left - HIT_SLOP_X && x <= r.right + HIT_SLOP_X && y >= r.top - HIT_SLOP_Y && y <= r.bottom + HIT_SLOP_Y) {
          return key
        }
      }
      return null
    }

    const onPointerMove = (e: PointerEvent) => {
      if (!draggingRef.current) return
      const hit = hitTest(e.clientX, e.clientY)
      if (hit !== hoveredKeyRef.current) {
        hoveredKeyRef.current = hit
        setHoveredKey(hit)
        if (hit !== null) haptic.tap()
      }
    }

    // Capture phase on window, ahead of the sheet body's own pull-to-dismiss
    // and scroll handling: while sliding from the held tile onto a
    // subcategory, neither the sheet nor the page behind may move.
    const onTouchMove = (e: TouchEvent) => {
      if (!draggingRef.current) return
      if (e.cancelable) e.preventDefault()
      e.stopPropagation()
    }

    const finishDrag = () => {
      if (!draggingRef.current) return
      draggingRef.current = false
      const chosen = hoveredKeyRef.current
      const parent = popoverParentRef.current
      if (chosen && parent) {
        commitOption(chosen, parent)
      } else {
        setHoveredKey(null)
        hoveredKeyRef.current = null
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closePopover(true)
      }
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', finishDrag)
    window.addEventListener('pointercancel', finishDrag)
    window.addEventListener('touchmove', onTouchMove, { passive: false, capture: true })
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', finishDrag)
      window.removeEventListener('pointercancel', finishDrag)
      window.removeEventListener('touchmove', onTouchMove, { capture: true })
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [popover, commitOption, closePopover])

  // Fade the scrim cleanly during the pick pop-out animation.
  useEffect(() => {
    if (!pickedKey || !scrimRef.current) return
    scrimRef.current.style.transition = 'opacity 150ms ease-out'
    scrimRef.current.style.opacity = '0'
  }, [pickedKey])

  // Move focus into the popover ONLY when opened via keyboard (no focus ring on touch).
  useEffect(() => {
    if (!popover || !popover.keyboard) return
    const first = popoverRef.current?.querySelector<HTMLButtonElement>('button')
    first?.focus({ preventScroll: true })
  }, [popover])

  const popoverSubs = popover ? (subsByParent.get(popover.parent.id) ?? []) : []

  const setOptionRef = (key: string) => (el: HTMLButtonElement | null) => {
    if (el) optionElsRef.current.set(key, el)
    else optionElsRef.current.delete(key)
  }

  const anchoredSub = popover && selectedCat && selectedCat.parent_id === popover.parent.id ? selectedCat : null
  const anchoredSelected = popover ? activeTopId === popover.parent.id : false

  return (
    <div className="no-callout flex flex-col gap-5" onDragStart={(e) => e.preventDefault()}>
      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Category">
          {topCategories.map((c) => {
            const subs = subsByParent.get(c.id) ?? []
            const selectedSub = selectedCat && selectedCat.parent_id === c.id ? selectedCat : null
            const isSelected = activeTopId === c.id
            const isAnchored = popover?.parent.id === c.id
            const tileCat = selectedSub ?? c

            return (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                aria-haspopup="menu"
                aria-expanded={isAnchored}
                aria-describedby={hintId}
                aria-label={selectedSub ? `${c.name}, ${selectedSub.name}` : undefined}
                onPointerDown={(e) => {
                  if (e.button !== 0) return
                  const el = e.currentTarget
                  ignoreNextClickRef.current = false
                  startPosRef.current = { x: e.clientX, y: e.clientY }
                  armSelectGuard()
                  pressTimerRef.current = window.setTimeout(() => {
                    pressTimerRef.current = null
                    if (!prefersReducedMotion()) {
                      pressingElRef.current = el
                      el.style.transform = 'scale3d(0.93, 0.93, 1)'
                    }
                  }, PRESS_FEEDBACK_MS)
                  holdTimerRef.current = window.setTimeout(() => {
                    clearTimers()
                    ignoreNextClickRef.current = true
                    haptic.snap()
                    openPopover(c, el, true, false)
                  }, LONG_PRESS_MS)
                }}
                onPointerMove={(e) => {
                  if (!startPosRef.current) return
                  if (Math.hypot(e.clientX - startPosRef.current.x, e.clientY - startPosRef.current.y) > MOVE_CANCEL_PX) {
                    clearTimers()
                    releaseSelectGuard()
                  }
                }}
                onPointerUp={() => {
                  clearTimers()
                  if (!draggingRef.current) releaseSelectGuard()
                }}
                onPointerCancel={() => {
                  clearTimers()
                  if (!draggingRef.current) releaseSelectGuard()
                }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  clearTimers()
                  if (!popover) openPopover(c, e.currentTarget, false, false)
                }}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' && e.shiftKey) || e.key === 'ArrowDown') {
                    e.preventDefault()
                    openPopover(c, e.currentTarget, false, true)
                  }
                }}
                onClick={() => {
                  if (ignoreNextClickRef.current) {
                    ignoreNextClickRef.current = false
                    return
                  }
                  if (popover) return
                  onChange(value === c.id ? null : c.id)
                }}
                className={cx(
                  'no-callout relative flex flex-col items-center gap-1 rounded-lg p-2 text-caption touch-manipulation',
                  'transition-transform duration-150 ease-out motion-reduce:transition-none',
                  isSelected ? 'bg-accent-soft text-on-accent-soft' : 'bg-surface-2 text-fg',
                  isAnchored && 'opacity-0',
                )}
              >
                <CategoryTile category={tileCat} />
                <span className="flex max-w-full items-center justify-center gap-0.5">
                  <span className="truncate font-medium">{selectedSub ? selectedSub.name : c.name}</span>
                  {subs.length > 0 && !selectedSub && (
                    <ChevronDown size={12} strokeWidth={2.25} className="shrink-0 opacity-55" aria-hidden />
                  )}
                </span>
                {selectedSub && <span className="-mt-1 w-full truncate text-center text-tab opacity-75">{c.name}</span>}
              </button>
            )
          })}

          <button
            type="button"
            onClick={() => onNewCategory(null)}
            className="no-callout press flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border bg-surface p-2 text-caption text-accent"
          >
            <span aria-hidden className="inline-flex size-9 shrink-0 items-center justify-center rounded-sm bg-accent-soft text-on-accent-soft">
              <Plus size={20} strokeWidth={2} />
            </span>
            <span className="w-full truncate text-center font-medium">New</span>
          </button>
        </div>

        <p id={hintId} className="px-1 text-caption text-muted">Tap to choose · hold a category for subcategories</p>
      </div>

      {reusable.length > 0 && (
        <section className="flex flex-col gap-2" aria-label="From your other groups">
          <h3 className="px-1 text-label text-muted">From your other groups</h3>
          <div className="overflow-hidden rounded-lg bg-surface-2">
            {reusable.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => onReuseCategory(item)}
                className="press relative flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left not-first:before:absolute not-first:before:top-0 not-first:before:right-0 not-first:before:left-13 not-first:before:h-px not-first:before:bg-border not-first:before:content-['']"
              >
                <CategoryTile category={item} size={28} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-body-strong">{item.name}</span>
                  <span className="truncate text-caption text-muted">
                    {item.parent_name ? `Subcategory of ${item.parent_name}` : 'Category'} · {item.source_group_name}
                  </span>
                </span>
                <span className="shrink-0 rounded-full bg-accent-soft px-2.5 py-1 text-caption font-semibold text-on-accent-soft">Add</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {popover &&
        createPortal(
          <div className="no-callout fixed inset-0 z-50">
            <div
              ref={scrimRef}
              aria-hidden
              className="backdrop-soft fixed inset-0 bg-scrim will-change-[opacity]"
              onClick={() => !pickedKey && closePopover(false)}
            />

            <div
              ref={liftRef}
              aria-hidden
              onClick={() => !pickedKey && closePopover(false)}
              className={cx(
                'pointer-events-auto fixed z-10 flex flex-col items-center justify-center gap-1 rounded-lg p-2 text-caption shadow-popover ring-1 ring-border will-change-transform',
                anchoredSelected ? 'bg-accent-soft text-on-accent-soft' : 'bg-surface text-fg',
                pickedKey && 'opacity-0 transition-opacity duration-150',
              )}
              style={{
                left: popover.anchor.left,
                top: popover.anchor.top,
                width: popover.anchor.width,
                height: popover.anchor.height,
              }}
            >
              <CategoryTile category={anchoredSub ?? popover.parent} />
              <span className="flex max-w-full items-center justify-center gap-0.5">
                <span className="truncate font-medium">{anchoredSub ? anchoredSub.name : popover.parent.name}</span>
                {popoverSubs.length > 0 && !anchoredSub && (
                  <ChevronDown size={12} strokeWidth={2.25} className="shrink-0 opacity-55" />
                )}
              </span>
              {anchoredSub && <span className="-mt-1 w-full truncate text-center text-tab opacity-75">{popover.parent.name}</span>}
            </div>

            <div
              ref={popoverRef}
              role="menu"
              aria-label={`${popover.parent.name} subcategories`}
              className={cx(
                'fixed z-20 flex max-w-[calc(100vw-24px)] flex-col gap-1.5 rounded-xl border border-border bg-surface p-2 shadow-popover will-change-[transform,opacity]',
                pickedKey && 'animate-tapback-bar-out',
              )}
            >
              <div className="px-1.5">
                <span className="text-caption font-semibold text-muted">{popover.parent.name}</span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {popoverSubs.map((sub) => {
                  const active = value === sub.id
                  const hovered = hoveredKey === sub.id
                  const picked = pickedKey === sub.id
                  const siblingDimmed = (hoveredKey !== null && !hovered) || (pickedKey !== null && !picked)
                  return (
                    <button
                      key={sub.id}
                      ref={setOptionRef(sub.id)}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      onClick={() => commitOption(sub.id, popover.parent)}
                      className={cx(
                        'no-callout flex min-w-15 flex-col items-center gap-1 rounded-lg px-2 py-1.5 text-caption touch-manipulation',
                        'transition-[transform,opacity,background-color,color] duration-150 ease-spring motion-reduce:transition-none',
                        picked
                          ? 'animate-tapback-pick bg-accent text-on-accent shadow-popover'
                          : hovered
                            ? 'scale-115 -translate-y-1.5 bg-accent text-on-accent shadow-popover motion-reduce:scale-100 motion-reduce:translate-y-0'
                            : active
                              ? 'bg-accent-soft text-on-accent-soft'
                              : 'bg-surface-2 text-fg',
                        siblingDimmed && 'scale-94 opacity-55 motion-reduce:scale-100',
                      )}
                    >
                      <CategoryTile category={sub} size={32} />
                      <span className="max-w-18 truncate font-medium">{sub.name}</span>
                    </button>
                  )
                })}

                <button
                  ref={setOptionRef(ADD_OPTION_KEY)}
                  type="button"
                  role="menuitem"
                  aria-label={`Add subcategory under ${popover.parent.name}`}
                  onClick={() => commitOption(ADD_OPTION_KEY, popover.parent)}
                  className={cx(
                    'no-callout flex min-w-15 flex-col items-center gap-1 rounded-lg border border-dashed border-border px-2 py-1.5 text-caption text-accent touch-manipulation',
                    'transition-[transform,opacity,background-color,color] duration-150 ease-spring motion-reduce:transition-none',
                    hoveredKey === ADD_OPTION_KEY
                      ? 'scale-115 -translate-y-1.5 border-accent bg-accent text-on-accent shadow-popover motion-reduce:scale-100 motion-reduce:translate-y-0'
                      : 'bg-surface',
                    ((hoveredKey !== null && hoveredKey !== ADD_OPTION_KEY) || pickedKey !== null) && 'scale-94 opacity-55 motion-reduce:scale-100',
                  )}
                >
                  <span
                    aria-hidden
                    className={cx(
                      'inline-flex size-8 shrink-0 items-center justify-center rounded-sm',
                      hoveredKey === ADD_OPTION_KEY ? 'bg-surface/20 text-on-accent' : 'bg-accent-soft text-on-accent-soft',
                    )}
                  >
                    <Plus size={18} strokeWidth={2} />
                  </span>
                  <span className="max-w-18 truncate font-medium">Add</span>
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}
