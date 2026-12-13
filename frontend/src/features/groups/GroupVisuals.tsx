import { Amount } from '../../components/ui/Amount'
import { BalancePill } from '../../components/ui/BalancePill'
import { cx } from '../../components/ui/cx'
import { SyncPill } from '../../components/ui/SyncPill'
import { useSyncStatus } from '../../db/DataContext'
import { quiltSpec } from '../../lib/quilt'
import { QuiltCells } from '../../components/ui/QuiltCells'
import type { Net } from './balance'

export type GroupImageSize = 24 | 40 | 48 | 64

const imageSizeClass: Record<GroupImageSize, string> = {
  24: 'size-6 rounded-sm',
  40: 'size-10 rounded-md',
  48: 'size-12 rounded-md',
  64: 'size-16 rounded-md',
}

/** Group photo as a rounded square, or its deterministic Splittr Quilt (DESIGN.md §7.10). */
export function GroupImage({
  id,
  url,
  size = 40,
  onError,
  morph,
}: {
  id: string
  url: string | null
  size?: GroupImageSize
  onError?: () => void
  /** Marks the miniature that morphs between the list row and the group header (lib/viewTransition.ts). */
  morph?: 'row' | 'header'
}) {
  const cls = cx('shrink-0 object-cover', imageSizeClass[size])
  const morphAttr = morph ? { 'data-group-mini': id, 'data-mini-role': morph } : undefined
  if (url) return <img src={url} alt="" className={cls} onError={onError} {...morphAttr} />
  const spec = quiltSpec(id)
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" data-group-quilt={id} {...morphAttr} className={cx('shrink-0 overflow-hidden', imageSizeClass[size])}>
      <QuiltCells spec={spec} />
    </svg>
  )
}

/**
 * Net balance pills with words, never color alone (DESIGN.md §7.8): one
 * per currency the member has an open balance in, stacked. `self` says
 * whose balance it is: "you owe" vs third person "owes".
 */
export function NetBalancePill({ nets, self = true }: { nets: readonly Net[] | null; self?: boolean }) {
  if (!nets || nets.length === 0) return <BalancePill tone="neutral">Settled up</BalancePill>
  return (
    <span className="flex flex-col items-end gap-1">
      {nets.map(({ currency, net }) => (
        <BalancePill key={currency} tone={net > 0 ? 'positive' : 'negative'}>
          <Amount minor={Math.abs(net)} currency={currency} effect={net > 0 ? 'owed' : 'owe'} />
          <span className="ml-1">{net > 0 ? (self ? 'owed to you' : 'is owed') : self ? 'you owe' : 'owes'}</span>
        </BalancePill>
      ))}
    </span>
  )
}

/** Neutral offline/sync pill for the nav bar (DESIGN.md §7.15). */
export function SyncIndicator() {
  const s = useSyncStatus()
  // Background pulls stay invisible; "Syncing…" only while our writes go up.
  return <SyncPill online={s.online} syncing={s.syncing && s.queued > 0} queued={s.queued} />
}
