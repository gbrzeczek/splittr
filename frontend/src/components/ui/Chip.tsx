import type { ButtonHTMLAttributes } from 'react'
import { cx } from './cx'

/** 32px capsule that shows a current value and opens a picker (DESIGN.md §7.2). */
export function Chip({ active, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return (
    <button
      type="button"
      className={cx(
        "press relative h-8 shrink-0 whitespace-nowrap rounded-full px-3 text-chip after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-['']",
        active ? 'bg-accent-soft font-semibold text-on-accent-soft' : 'border border-border text-fg',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  )
}

/** Horizontally scrolling single row of chips; never wraps. */
export function ChipRow({ children }: { children: React.ReactNode }) {
  return <div className="-mx-4 flex gap-2 overflow-x-auto px-4 py-1.5 [scrollbar-width:none]">{children}</div>
}
