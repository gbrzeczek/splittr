import { useRef, type KeyboardEvent } from 'react'
import { cx } from './cx'

/**
 * Capsule segmented control (DESIGN.md §7.3). Arrow keys move the selection,
 * like a radio group. The thumb slides 200ms and cross-fades under reduced motion.
 */
export function SegmentedControl<T extends string>({ label, options, value, onChange }: {
  label: string
  options: Array<{ value: T; label: string }>
  value: T
  onChange: (v: T) => void
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([])
  const idx = Math.max(0, options.findIndex((o) => o.value === value))
  const onKey = (e: KeyboardEvent) => {
    const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!delta) return
    e.preventDefault()
    const next = (idx + delta + options.length) % options.length
    onChange(options[next].value)
    refs.current[next]?.focus()
  }
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onKey} className="relative flex h-9 rounded-full bg-surface-2 p-[3px]">
      <span
        aria-hidden
        className="absolute top-[3px] bottom-[3px] rounded-full bg-surface shadow-thumb transition-transform duration-200 ease-thumb motion-reduce:transition-none"
        style={{ width: `calc((100% - 6px) / ${options.length})`, transform: `translateX(${idx * 100}%)`, left: 3 }}
      />
      {options.map((o, i) => (
        <button
          key={o.value}
          ref={(el) => {
            refs.current[i] = el
          }}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          onClick={() => onChange(o.value)}
          className={cx(
            'relative z-10 flex-1 rounded-full text-chip font-semibold transition-colors duration-200',
            o.value === value ? 'text-fg' : 'text-muted',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
