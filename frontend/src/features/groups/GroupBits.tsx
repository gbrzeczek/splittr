import { useLiveQuery } from 'dexie-react-hooks'
import { Fragment } from 'react'
import { Amount, BalancePill, SyncPill, cx } from '../../components/ui'
import { useData, useSyncStatus } from '../../db/DataProvider'
import type { Group } from '../../db/types'
import { quiltSpec, type QuiltCell } from '../../lib/quilt'
import { groupLedgers, netsOf, type Net } from './balance'
import { useGroupPhoto } from './photo'

export type GroupImageSize = 24 | 40 | 48 | 64

const imageSizeClass: Record<GroupImageSize, string> = {
  24: 'size-6 rounded-sm',
  40: 'size-10 rounded-md',
  48: 'size-12 rounded-md',
  64: 'size-16 rounded-md',
}

function QuiltCellShape({ cell }: { cell: QuiltCell }) {
  const x = cell.col * 32
  const y = cell.row * 32
  const cxPos = x + 16
  const cyPos = y + 16
  const transform = cell.rot !== 0 ? `rotate(${cell.rot} ${cxPos} ${cyPos})` : undefined

  return (
    <Fragment>
      <rect x={x} y={y} width={32} height={32} fill={cell.bg} />
      {cell.kind === 0 && <path d={`M ${x} ${y} L ${x + 32} ${y} A 32 32 0 0 1 ${x} ${y + 32} Z`} fill={cell.fg} transform={transform} />}
      {cell.kind === 1 && <polygon points={`${x},${y} ${x + 32},${y} ${x},${y + 32}`} fill={cell.fg} transform={transform} />}
      {cell.kind === 2 && <path d={`M ${x} ${y + 32} A 16 16 0 0 1 ${x + 32} ${y + 32} Z`} fill={cell.fg} transform={transform} />}
      {cell.kind === 3 && <circle cx={cxPos} cy={cyPos} r={10.5} fill={cell.fg} />}
      {cell.kind === 4 && (
        <Fragment>
          <circle cx={cxPos} cy={cyPos} r={11.5} fill={cell.fg} />
          <circle cx={cxPos} cy={cyPos} r={5.2} fill={cell.bg} />
        </Fragment>
      )}
      {cell.kind === 5 && <rect x={x} y={y} width={16} height={32} fill={cell.fg} transform={transform} />}
      {cell.kind === 6 && (
        <path
          d={`M ${x} ${y} A 16 16 0 0 1 ${x + 16} ${y + 16} L ${x} ${y + 16} Z M ${x + 32} ${y + 32} A 16 16 0 0 1 ${x + 16} ${y + 16} L ${x + 32} ${y + 16} Z`}
          fill={cell.fg}
          transform={transform}
        />
      )}
    </Fragment>
  )
}

/** Group photo as a rounded square, or its deterministic Splittr Quilt (DESIGN.md §7.10). */
export function GroupImage({
  id,
  url,
  size = 40,
  onError,
}: {
  id: string
  url: string | null
  size?: GroupImageSize
  onError?: () => void
}) {
  const cls = cx('shrink-0 object-cover', imageSizeClass[size])
  if (url) return <img src={url} alt="" className={cls} onError={onError} />
  const spec = quiltSpec(id)
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" data-group-quilt={id} className={cx('shrink-0 overflow-hidden', imageSizeClass[size])}>
      <rect width={64} height={64} fill={spec.bg} />
      {spec.cells.map((cell, idx) => (
        <QuiltCellShape key={idx} cell={cell} />
      ))}
    </svg>
  )
}

/** GroupImage for a synced group (photo from the local cache). */
export function GroupAvatar({ group, size = 40 }: { group: Group; size?: GroupImageSize }) {
  const url = useGroupPhoto(group)
  return <GroupImage id={group.id} url={url} size={size} />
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

/** A member's balances in a group (per currency), live from the local ledger. */
export function useMyNet(groupId: string, memberId: string): Net[] | null | undefined {
  const { db } = useData()
  return useLiveQuery(async () => {
    const l = await groupLedgers(db, groupId)
    return l ? netsOf(l, memberId) : null
  }, [db, groupId, memberId])
}

/** Neutral offline/sync pill for the nav bar (DESIGN.md §7.15). */
export function SyncIndicator() {
  const s = useSyncStatus()
  // Background pulls stay invisible; "Syncing…" only while our writes go up.
  return <SyncPill online={s.online} syncing={s.syncing && s.queued > 0} queued={s.queued} />
}
