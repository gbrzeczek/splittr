import { cx } from './cx'

/** Neutral sync/offline indicator (DESIGN.md §7.15). Hidden when synced. */
export function SyncPill({ online, syncing, queued }: { online: boolean; syncing: boolean; queued: number }) {
  if (online && !syncing) return null
  const text = !online ? (queued > 0 ? `Offline · ${queued} queued` : 'Offline') : 'Syncing…'
  return (
    <span role="status" className="inline-flex h-6.5 items-center gap-1.5 whitespace-nowrap rounded-full bg-surface-2 px-2.5 text-caption font-semibold text-muted">
      <span className={cx('size-1.5 rounded-full bg-muted', online && syncing && 'animate-pulse-dot')} aria-hidden />
      {text}
    </span>
  )
}
