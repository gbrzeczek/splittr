import { formatAmount } from '../../lib/money'
import { userLocale } from '../../lib/locale'
import { cx } from './cx'

export type AmountEffect = 'owed' | 'owe' | 'none'

/**
 * Money from integer minor units (DESIGN.md §3, §11.5): uniform full-size
 * tabular figures. Never converts to a float.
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
      <span aria-hidden>{f.text}</span>
    </span>
  )
}
