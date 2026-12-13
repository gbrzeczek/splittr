import { ChevronDown, Plus } from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { cx } from '../../components/ui'
import { vibrate } from '../../lib/platform'
import { CategoryTile, subcategoriesOf, topLevelCategories, type CategoryView } from './categories'
import type { ReusableCategory } from './recentCategories'

const PRESS_FEEDBACK_MS = 85
const LONG_PRESS_MS = 300
const PICK_ANIM_MS = 170
const MOVE_CANCEL_PX = 10
const HIT_SLOP_X = 6
const HIT_SLOP_Y = 16

const reducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

interface PopoverState {
  parent: CategoryView
  anchor: { left: number; top: number; right: number; bottom: number; width: number; height: number }
  /** True when opened from a touch/mouse hold and the pointer is still down. */
  dragging: boolean
}

const ADD_OPTION_KEY = '__add__'

/**
 * Category picker for Quick Add and the full split editor.
 *
 * - Tap a top-level tile to assign it immediately (or toggle off if already active).
 * - Touch-and-hold (or right-click / Shift+Enter / ArrowDown) on a top-level tile
 *   lifts the tile above a blurred backdrop and blooms an iMessage-reaction style
 *   floating pill bar with its subcategories plus "+". Supports both
 *   hold → drag → release and hold → release → tap.
 * - Includes a "+ New" tile to create a category inline and a "From your other
 *   groups" section (recently used groups first) for one-tap reuse.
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
  const [pressingId, setPressingId] = useState<string | null>(null)
  const [pointerHolding, setPointerHolding] = useState(false)
  const [popover, setPopover] = useState<PopoverState | null>(null)
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const [pickedKey, setPickedKey] = useState<string | null>(null)
  const [popPos, setPopPos] = useState<{ left: number; top: number; originX: number; below: boolean } | null>(null)

  const popoverRef = useRef<HTMLDivElement>(null)
  const optionElsRef = useRef<Map<string, HTMLButtonElement>>(new Map())
  const triggerElRef = useRef<HTMLButtonElement | null>(null)

  const pressTimerRef = useRef<number | null>(null)
  const holdTimerRef = useRef<number | null>(null)
  const pickTimerRef = useRef<number | null>(null)
  const startPosRef = useRef<{ x: number; y: number } | null>(null)
  const ignoreNextClickRef = useRef(false)
  const draggingRef = useRef(false)
  const hoveredKeyRef = useRef<string | null>(null)
  const popoverParentRef = useRef<CategoryView | null>(null)

  const clearTimers = useCallback(() => {
    if (pressTimerRef.current !== null) {
      window.clearTimeout(pressTimerRef.current)
      pressTimerRef.current = null
    }
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    startPosRef.current = null
    setPressingId(null)
    setPointerHolding(false)
  }, [])

  useEffect(
    () => () => {
      clearTimers()
      if (pickTimerRef.current !== null) window.clearTimeout(pickTimerRef.current)
    },
    [clearTimers],
  )

  // Suppress native mobile text selection & callout across the whole document
  // from the moment a tile press begins until the hold/popover ends.
  const lockSelection = pointerHolding || pressingId !== null || popover !== null
  useEffect(() => {
    if (!lockSelection) return
    const root = document.documentElement
    root.classList.add('holding-gesture')
    const stopSelect = (e: Event) => e.preventDefault()
    document.addEventListener('selectstart', stopSelect)
    return () => {
      root.classList.remove('holding-gesture')
      document.removeEventListener('selectstart', stopSelect)
    }
  }, [lockSelection])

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
    setPopPos(null)
    if (restoreFocus) triggerElRef.current?.focus()
  }, [])

  const openPopover = useCallback((parent: CategoryView, el: HTMLButtonElement, dragging: boolean) => {
    window.getSelection?.()?.removeAllRanges()
    const rect = el.getBoundingClientRect()
    triggerElRef.current = el
    draggingRef.current = dragging
    hoveredKeyRef.current = null
    popoverParentRef.current = parent
    setHoveredKey(null)
    setPickedKey(null)
    setPopPos(null)
    setPopover({
      parent,
      anchor: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
      dragging,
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
      if (reducedMotion()) {
        closePopover(false)
        onChange(key)
        return
      }
      // Play the iMessage-style selection pop before closing & assigning.
      draggingRef.current = false
      setPickedKey(key)
      setHoveredKey(null)
      vibrate(8)
      pickTimerRef.current = window.setTimeout(() => {
        pickTimerRef.current = null
        closePopover(false)
        onChange(key)
      }, PICK_ANIM_MS)
    },
    [pickedKey, closePopover, onChange, onNewCategory],
  )

  // Compute clamped floating position ONCE when a popover opens for a parent.
  // Uses offsetWidth/offsetHeight (unaffected by the pop-in CSS scale) so
  // releasing the pointer never re-measures or flips the popover above/below.
  const popoverParentId = popover?.parent.id ?? null
  const popoverAnchor = popover?.anchor ?? null
  useLayoutEffect(() => {
    if (!popoverParentId || !popoverAnchor || !popoverRef.current) return
    const width = popoverRef.current.offsetWidth
    const height = popoverRef.current.offsetHeight
    const vw = window.innerWidth
    const pad = 12
    const anchorCx = popoverAnchor.left + popoverAnchor.width / 2
    const left = Math.max(pad, Math.min(vw - width - pad, anchorCx - width / 2))
    const gap = 14
    const aboveTop = popoverAnchor.top - height - gap
    const below = aboveTop < 16
    const top = below ? popoverAnchor.bottom + gap : aboveTop
    const originX = Math.max(20, Math.min(width - 20, anchorCx - left))
    setPopPos({ left, top, originX, below })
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
        if (hit !== null) vibrate(5)
      }
    }

    const onTouchMove = (e: TouchEvent) => {
      if (draggingRef.current) e.preventDefault()
    }

    const finishDrag = () => {
      if (!draggingRef.current) return
      draggingRef.current = false
      const chosen = hoveredKeyRef.current
      const parent = popoverParentRef.current
      if (chosen && parent) {
        commitOption(chosen, parent)
      } else {
        // Released without choosing an option: stay open in tap mode.
        setPopover((cur) => (cur ? { ...cur, dragging: false } : null))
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
    window.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', finishDrag)
      window.removeEventListener('pointercancel', finishDrag)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [popover, commitOption, closePopover])

  // Move focus into the popover when opened via keyboard/tap mode (not mid-drag).
  useEffect(() => {
    if (!popover || popover.dragging) return
    const first = popoverRef.current?.querySelector<HTMLButtonElement>('button')
    first?.focus({ preventScroll: true })
  }, [popover?.parent.id, popover?.dragging])

  const popoverSubs = popover ? (subsByParent.get(popover.parent.id) ?? []) : []

  const setOptionRef = (key: string) => (el: HTMLButtonElement | null) => {
    if (el) optionElsRef.current.set(key, el)
    else optionElsRef.current.delete(key)
  }

  // Determine the anchored tile's display state so the lifted clone matches it identically.
  const anchoredSub = popover && selectedCat && selectedCat.parent_id === popover.parent.id ? selectedCat : null
  const anchoredSelected = popover ? activeTopId === popover.parent.id : false

  return (
    <div className="no-callout flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Category">
          {topCategories.map((c) => {
            const subs = subsByParent.get(c.id) ?? []
            const selectedSub = selectedCat && selectedCat.parent_id === c.id ? selectedCat : null
            const isSelected = activeTopId === c.id
            const isPressing = pressingId === c.id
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
                  setPointerHolding(true)
                  pressTimerRef.current = window.setTimeout(() => setPressingId(c.id), PRESS_FEEDBACK_MS)
                  holdTimerRef.current = window.setTimeout(() => {
                    clearTimers()
                    ignoreNextClickRef.current = true
                    vibrate(10)
                    openPopover(c, el, true)
                  }, LONG_PRESS_MS)
                }}
                onPointerMove={(e) => {
                  if (!startPosRef.current) return
                  if (Math.hypot(e.clientX - startPosRef.current.x, e.clientY - startPosRef.current.y) > MOVE_CANCEL_PX) {
                    clearTimers()
                  }
                }}
                onPointerUp={clearTimers}
                onPointerCancel={clearTimers}
                onContextMenu={(e) => {
                  e.preventDefault()
                  clearTimers()
                  openPopover(c, e.currentTarget, false)
                }}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' && e.shiftKey) || e.key === 'ArrowDown') {
                    e.preventDefault()
                    openPopover(c, e.currentTarget, false)
                  }
                }}
                onClick={() => {
                  if (ignoreNextClickRef.current) {
                    ignoreNextClickRef.current = false
                    return
                  }
                  if (popover) return
                  // If a subcategory of this parent is active, tapping the parent switches to the parent itself;
                  // tapping the already-active top-level category clears selection.
                  onChange(value === c.id ? null : c.id)
                }}
                className={cx(
                  'no-callout relative flex flex-col items-center gap-1 rounded-lg p-2 text-caption touch-manipulation',
                  'transition-transform duration-150 ease-out motion-reduce:transition-none',
                  isSelected ? 'bg-accent-soft text-on-accent-soft' : 'bg-surface-2 text-fg',
                  isPressing && 'scale-[0.93] motion-reduce:scale-100',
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
            {/* Blurred dimmed backdrop (fades out cleanly during selection pop). */}
            <div
              aria-hidden
              className={cx(
                'fixed inset-0 bg-scrim backdrop-blur-[5px] transition-opacity duration-200',
                pickedKey ? 'opacity-0' : 'animate-fade-in opacity-100',
              )}
              onClick={() => !pickedKey && closePopover(false)}
            />

            {/* Elevated clone of the pressed category tile, lifted crisp above the blur just like iMessage. */}
            <div
              aria-hidden
              onClick={() => !pickedKey && closePopover(false)}
              className={cx(
                'pointer-events-auto fixed z-10 flex flex-col items-center justify-center gap-1 rounded-lg p-2 text-caption shadow-popover ring-1 ring-border',
                anchoredSelected ? 'bg-accent-soft text-on-accent-soft' : 'bg-surface text-fg',
                pickedKey ? 'scale-100 opacity-0 transition-all duration-150' : 'animate-tapback-lift',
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

            {/* Floating iMessage-style reaction pill bar. */}
            <div
              ref={popoverRef}
              role="menu"
              aria-label={`${popover.parent.name} subcategories`}
              className={cx(
                'fixed z-20 flex max-w-[calc(100vw-24px)] flex-col gap-1.5 rounded-xl border border-border bg-surface p-2 shadow-popover',
                pickedKey ? 'animate-tapback-bar-out' : 'animate-tapback-bar',
              )}
              style={
                {
                  left: popPos?.left ?? -9999,
                  top: popPos?.top ?? -9999,
                  visibility: popPos ? 'visible' : 'hidden',
                  transformOrigin: popPos ? `${popPos.originX}px ${popPos.below ? 'top' : 'bottom'}` : undefined,
                  '--pop-dir': popPos?.below ? -1 : 1,
                } as CSSProperties
              }
            >
              <div className="px-1.5">
                <span className="text-caption font-semibold text-muted">{popover.parent.name}</span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {popoverSubs.map((sub, idx) => {
                  const active = value === sub.id
                  const hovered = hoveredKey === sub.id
                  const picked = pickedKey === sub.id
                  const siblingDimmed = (hoveredKey !== null && !hovered) || (pickedKey !== null && !picked)
                  return (
                    <span
                      key={sub.id}
                      className="animate-tapback-item inline-flex"
                      style={{ animationDelay: `${idx * 28}ms` }}
                    >
                      <button
                        ref={setOptionRef(sub.id)}
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        onClick={() => commitOption(sub.id, popover.parent)}
                        className={cx(
                          'no-callout flex min-w-15 flex-col items-center gap-1 rounded-lg px-2 py-1.5 text-caption touch-manipulation',
                          'transition-[transform,opacity,background-color,color] duration-150 ease-[cubic-bezier(0.34,1.56,0.64,1)] motion-reduce:transition-none',
                          picked
                            ? 'animate-tapback-pick bg-accent text-on-accent shadow-popover'
                            : hovered
                              ? 'scale-120 -translate-y-2 bg-accent text-on-accent shadow-popover motion-reduce:scale-100 motion-reduce:translate-y-0'
                              : active
                                ? 'bg-accent-soft text-on-accent-soft'
                                : 'bg-surface-2 text-fg',
                          siblingDimmed && 'scale-92 opacity-55 motion-reduce:scale-100',
                        )}
                      >
                        <CategoryTile category={sub} size={32} />
                        <span className="max-w-18 truncate font-medium">{sub.name}</span>
                      </button>
                    </span>
                  )
                })}

                <span
                  className="animate-tapback-item inline-flex"
                  style={{ animationDelay: `${popoverSubs.length * 28}ms` }}
                >
                  <button
                    ref={setOptionRef(ADD_OPTION_KEY)}
                    type="button"
                    role="menuitem"
                    aria-label={`Add subcategory under ${popover.parent.name}`}
                    onClick={() => commitOption(ADD_OPTION_KEY, popover.parent)}
                    className={cx(
                      'no-callout flex min-w-15 flex-col items-center gap-1 rounded-lg border border-dashed border-border px-2 py-1.5 text-caption text-accent touch-manipulation',
                      'transition-[transform,opacity,background-color,color] duration-150 ease-[cubic-bezier(0.34,1.56,0.64,1)] motion-reduce:transition-none',
                      hoveredKey === ADD_OPTION_KEY
                        ? 'scale-120 -translate-y-2 border-accent bg-accent text-on-accent shadow-popover motion-reduce:scale-100 motion-reduce:translate-y-0'
                        : 'bg-surface',
                      ((hoveredKey !== null && hoveredKey !== ADD_OPTION_KEY) || pickedKey !== null) && 'scale-92 opacity-55 motion-reduce:scale-100',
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
                </span>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}
