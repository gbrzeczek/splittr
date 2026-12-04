import { cx } from './cx'

/**
 * On/off switch for settings rows (DESIGN.md §7.20): a 51×31 capsule,
 * `--accent` when on and `--surface-2` when off, with a `--surface` thumb.
 * A `role="switch"` button, so it works by keyboard and screen reader.
 */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        'relative inline-flex h-[31px] w-[51px] shrink-0 items-center rounded-full p-0.5 transition-colors duration-200 ease-[var(--ease-thumb)] motion-reduce:transition-none disabled:opacity-40',
        "after:absolute after:-inset-1.5 after:content-['']",
        checked ? 'bg-accent' : 'bg-surface-2',
      )}
    >
      <span
        aria-hidden
        className={cx(
          'size-[27px] rounded-full bg-surface shadow-thumb transition-transform duration-200 ease-[var(--ease-thumb)] motion-reduce:transition-none',
          checked ? 'translate-x-5' : 'translate-x-0',
        )}
      />
    </button>
  )
}
