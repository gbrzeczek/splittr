import { useLiveQuery } from 'dexie-react-hooks'
import { Amount, BalancePill, SyncPill, cx } from '../../components/ui'
import { useData, useSyncStatus } from '../../db/DataProvider'
import type { Group } from '../../db/types'
import { avatarColorIndex } from '../../lib/hash'
import { groupBalances } from './balance'
import { useGroupPhoto } from './photo'

function initial(name: string) {
  return ([...name.trim()][0] ?? '?').toUpperCase()
}

/** Group photo as a 40px rounded square, or its initial (DESIGN.md §7.10). */
export function GroupImage({ id, name, url, size = 40 }: { id: string; name: string; url: string | null; size?: 40 | 64 }) {
  const cls = cx('shrink-0 rounded-md object-cover', size === 40 ? 'size-10' : 'size-16')
  if (url) return <img src={url} alt="" className={cls} />
  return (
    <span
      aria-hidden
      className={cx(cls, 'inline-flex items-center justify-center font-bold')}
      style={{ background: `var(--avatar-${avatarColorIndex(id)})`, color: 'var(--avatar-initials)', fontSize: size * 0.4 }}
    >
      {initial(name)}
    </span>
  )
}

/** GroupImage for a synced group (photo from the local cache). */
export function GroupAvatar({ group, size = 40 }: { group: Group; size?: 40 | 64 }) {
  const url = useGroupPhoto(group)
  return <GroupImage id={group.id} name={group.name} url={url} size={size} />
}

/**
 * Net balance pill with words, never color alone (DESIGN.md §7.8). `self`
 * says whose balance it is: "you owe" vs third person "owes".
 */
export function NetBalancePill({ net, currency, self = true }: { net: number | null; currency: string; self?: boolean }) {
  if (net === null || net === 0) return <BalancePill tone="neutral">Settled up</BalancePill>
  const words = net > 0 ? (self ? 'owed to you' : 'is owed') : self ? 'you owe' : 'owes'
  return (
    <BalancePill tone={net > 0 ? 'positive' : 'negative'}>
      <Amount minor={net} currency={currency} signed />
      <span className="ml-1">{words}</span>
    </BalancePill>
  )
}

/** My net balance in a group, live from the local ledger. */
export function useMyNet(groupId: string, memberId: string): number | null | undefined {
  const { db } = useData()
  return useLiveQuery(async () => (await groupBalances(db, groupId))?.get(memberId) ?? null, [db, groupId, memberId])
}

/** Neutral offline/sync pill for the nav bar (DESIGN.md §7.15). */
export function SyncIndicator() {
  const s = useSyncStatus()
  // Background pulls stay invisible; "Syncing…" only while our writes go up.
  return <SyncPill online={s.online} syncing={s.syncing && s.queued > 0} queued={s.queued} />
}
