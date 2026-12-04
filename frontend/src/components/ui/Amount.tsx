import { formatAmount } from '../../lib/money'
import { userLocale } from '../../lib/locale'
import { cx } from './cx'

export type AmountEffect = 'owed' | 'owe' | 'none'

/**
 * Money from integer minor units (DESIGN.md §3 amount anatomy, §11.5): the
 * major part at full size; symbol and minor part at 0.6em, 75% opacity.
 * Never converts to a float.
 */
export function Amount({ minor, currency, signed, effect, className, locale = userLocale() }: {
  minor: bigint | number
  currency: string
  signed?: boolean
  /** Adds words for assistive tech: "owed to you" / "you owe". */
  effect?: AmountEffect
  className?: string
  locale?: string
}) {
  const f = formatAmount(minor, currency, { locale, signed })
  const words = effect === 'owed' ? 'owed to you, ' : effect === 'owe' ? 'you owe, ' : ''
  const label = `${words}${f.sign === '−' ? 'minus ' : ''}${f.spoken}`
  return (
    <span className={cx('whitespace-nowrap tabular-nums', className)} role="text" aria-label={label}>
      <span aria-hidden>
        {f.sign}
        {f.parts.map((p, i) =>
          p.type === 'major' ? (
            <span key={i}>{p.value}</span>
          ) : p.type === 'literal' ? (
            <span key={i} className="text-[0.6em]">{p.value}</span>
          ) : (
            <span key={i} className="text-[0.6em] opacity-75">
              {p.value}
            </span>
          ),
        )}
      </span>
    </span>
  )
}
