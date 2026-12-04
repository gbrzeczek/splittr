import type { ReactNode } from 'react'
import { cx } from './cx'

const tones = {
  positive: 'bg-positive-soft text-positive',
  negative: 'bg-negative-soft text-negative',
  neutral: 'bg-surface-2 text-muted',
}

/** 26px status pill (DESIGN.md §7.8). Always carries words, not just color. */
export function BalancePill({ tone, children }: { tone: keyof typeof tones; children: ReactNode }) {
  return (
    <span className={cx('inline-flex h-6.5 items-center rounded-full px-2.5 text-caption font-semibold tabular-nums', tones[tone])}>
      {children}
    </span>
  )
}
