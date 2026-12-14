import { Check, ChevronDown } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { haptic } from '../../lib/platform'
import { cx } from './cx'

/**
 * A value with a small chevron ("Evenly ⌄") that opens a popover menu of
 * options (DESIGN.md §7.12): `--surface`, hairline border, `shadow-popover`,
 * spring scale-in, a check on the current option. Esc and outside taps close it.
 */
export function MenuSelect<T extends string>({
  label,
  options,
  value,
  onChange,
  align = 'left',
  className,
}: {
  /** Accessible name; the button reads "<label>: <current option>". */
  label: string
  options: Array<{ value: T; label: string }>
  value: T
  onChange: (v: T) => void
  align?: 'left' | 'right'
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [up, setUp] = useState(false)
  const wrap = useRef<HTMLSpanElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const current = options.find((o) => o.value === value)?.label ?? value
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true })
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [open])
  const pick = (v: T) => {
    haptic.tap()
    onChange(v)
    setOpen(false)
  }
  return (
    <span ref={wrap} className={cx('relative', className)}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${label}: ${current}`}
        onClick={(e) => {
          if (!open) {
            // Open upward when the menu wouldn't fit above the pinned commit button (~96px).
            const r = e.currentTarget.getBoundingClientRect()
            const need = options.length * 44 + 16
            const below = window.innerHeight - r.bottom - 96
            setUp(below < need && r.top > below)
          }
          setOpen((o) => !o)
        }}
        className="press -my-2 flex min-h-11 items-center gap-0.5 text-body-strong text-fg"
      >
        {current}
        <ChevronDown size={14} strokeWidth={2.25} className={cx('text-muted transition-transform duration-150', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label={label}
          className={cx(
            'absolute z-20 min-w-48 overflow-hidden rounded-lg border border-border bg-surface py-1 shadow-popover',
            up ? 'animate-menu-in-up bottom-full mb-1' : 'animate-menu-in top-full mt-1',
            align === 'left' ? (up ? 'left-0 origin-bottom-left' : 'left-0 origin-top-left') : up ? 'right-0 origin-bottom-right' : 'right-0 origin-top-right',
          )}
          onKeyDown={(e) => {
            const els = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])]
            const idx = els.indexOf(document.activeElement as HTMLElement)
            if (e.key === 'Escape') {
              e.stopPropagation()
              setOpen(false)
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              els[(idx + (e.key === 'ArrowDown' ? 1 : els.length - 1)) % els.length]?.focus()
            }
          }}
        >
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="menuitemradio"
              aria-checked={o.value === value}
              onClick={() => pick(o.value)}
              className="press flex min-h-11 w-full items-center justify-between gap-3 px-4 text-left text-body text-fg focus-visible:bg-surface-2 focus-visible:outline-none"
            >
              {o.label}
              {o.value === value && <Check size={18} strokeWidth={2.25} className="text-accent" aria-hidden />}
            </button>
          ))}
        </div>
      )}
    </span>
  )
}
