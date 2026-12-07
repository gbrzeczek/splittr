import { Users } from 'lucide-react'
import type { ReactNode } from 'react'
import { BalancePill } from '../../components/ui/BalancePill'
import { EmptyState } from '../../components/ui/EmptyState'
import { ListGroup, ListRow } from '../../components/ui/ListGroup'
import { dbCache, prefetchGroup } from '../../db/cache'
import { useData, useSyncStatus } from '../../db/DataProvider'
import type { SplittrDB } from '../../db/database'
import { groupSubtitle } from '../../lib/dates'
import { userLocale } from '../../lib/locale'
import { preloadGroupScreen } from '../../lib/preload'
import { GroupAvatar, NetBalancePill } from './GroupBits'
import { useFirstSyncPending, useMyGroups, type GroupSummary } from './queries'
import { sectionGroups } from './sections'

/** Returns whether this session already has warm Groups data in memory. */
export function hasWarmGroupsCache(db: SplittrDB, userId: string): boolean {
  return dbCache(db).myGroups.has(userId)
}

function LiveGroupRow({ s }: { s: GroupSummary }) {
  const { db } = useData()
  const net = s.net
  const people = s.members.filter((m) => m.left_at === null && m.deleted_at === null).length
  return (
    <ListRow
      to={`/groups/${s.group.id}/expenses`}
      onPrefetch={() => {
        preloadGroupScreen()
        prefetchGroup(db, s.group.id)
      }}
      leading={<GroupAvatar group={s.group} />}
      leadingWidth={40}
      title={s.group.name}
      subtitle={`${groupSubtitle(s.group, userLocale())} · ${people} ${people === 1 ? 'person' : 'people'}`}
      trailing={people === 1 && (!net || net.length === 0) ? <BalancePill tone="neutral">Just you</BalancePill> : <NetBalancePill nets={net ?? null} />}
    />
  )
}

/** Live IndexedDB-backed Groups list, loaded after Frame 1 snapshot paint. */
export function GroupsLiveList({ actions }: { actions: ReactNode }) {
  const groups = useMyGroups()
  const firstSync = useFirstSyncPending()
  const { online } = useSyncStatus()

  if (groups === undefined || (groups.length === 0 && firstSync && online)) return null
  if (groups.length === 0) {
    return <EmptyState icon={Users} title="Start a group" subtitle="Split a trip, a flat, or track your own spending." action={actions} />
  }
  const sections = sectionGroups(groups)
  return (
    <>
      <div className="flex flex-col gap-6">
        {sections.map((section) => (
          <ListGroup key={section.key} header={section.label}>
            {section.groups.map((s) => (
              <LiveGroupRow key={s.group.id} s={s} />
            ))}
          </ListGroup>
        ))}
      </div>
      <div className="mx-gutter mt-6 flex flex-col gap-2">{actions}</div>
    </>
  )
}
