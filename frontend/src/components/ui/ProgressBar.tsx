import { cx } from './cx'

/**
 * 6px capsule progress bar (DESIGN.md §7.7). Takes integer parts (e.g.
 * spent and budget in minor units) and compares them as integers.
 */
export function ProgressBar({ value, max, label }: { value: number; max: number; label: string }) {
  const pctTimes100 = max > 0 ? Math.min(10000, Math.floor((Math.max(0, value) * 10000) / max)) : 0
  const tone = value > max ? 'bg-negative' : value * 10 >= max * 9 ? 'bg-warning' : 'bg-accent'
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.floor(pctTimes100 / 100)}
      className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
    >
      <div className={cx('h-full rounded-full', tone)} style={{ width: `${pctTimes100 / 100}%` }} />
    </div>
  )
}
