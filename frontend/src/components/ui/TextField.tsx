import { ChevronsUpDown } from 'lucide-react'
import { useId, type InputHTMLAttributes, type ReactNode } from 'react'
import { cx } from './cx'

export interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string
  hint?: ReactNode
  error?: string
}

const DATE_INPUT_TYPES = new Set(['date', 'time', 'datetime-local', 'month', 'week'])

/** Labelled input (DESIGN.md §7.4): label above, error below, 16px text. */
export function TextField({ label, hint, error, className, id, ...rest }: TextFieldProps) {
  const auto = useId()
  const inputId = id ?? auto
  const hintId = `${inputId}-hint`
  const errId = `${inputId}-err`
  const isDate = rest.type !== undefined && DATE_INPUT_TYPES.has(rest.type)
  return (
    <div className={cx('flex min-w-0 flex-col gap-1.5', className)}>
      <label htmlFor={inputId} className="text-subhead font-semibold">
        {label}
      </label>
      <input
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errId : hint ? hintId : undefined}
        className={cx(
          isDate ? 'block min-h-11 py-[11px]' : 'block min-h-11',
          'w-full min-w-0 max-w-full appearance-none rounded-md bg-surface-2 px-3 text-left text-input text-fg placeholder:text-muted',
          'outline-none focus-visible:outline-none focus:ring-2',
          error ? 'ring-2 ring-negative focus:ring-negative' : 'focus:ring-accent',
          'disabled:opacity-40',
        )}
        {...rest}
      />
      {error ? (
        <p id={errId} className="text-caption text-negative">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="text-caption text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  )
}

export interface SelectFieldProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label: string
  /** Optional control aligned with the label (e.g. a quick toggle chip). */
  labelAction?: ReactNode
  options: Array<{ value: string; label: string }>
}

export function SelectField({ label, labelAction, options, className, id, ...rest }: SelectFieldProps) {
  const auto = useId()
  const selectId = id ?? auto
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      {labelAction ? (
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={selectId} className="min-w-0 truncate text-subhead font-semibold">
            {label}
          </label>
          {labelAction}
        </div>
      ) : (
        <label htmlFor={selectId} className="text-subhead font-semibold">
          {label}
        </label>
      )}
      {/* The system picker is the most native choice; the chevrons say it's one. */}
      <div className="relative">
        <select
          id={selectId}
          className="min-h-11 w-full appearance-none rounded-md bg-surface-2 pr-9 pl-3 text-input text-fg outline-none focus:ring-2 focus:ring-accent focus-visible:outline-none"
          {...rest}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <ChevronsUpDown size={16} strokeWidth={1.75} aria-hidden className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-muted" />
      </div>
    </div>
  )
}
