import { Users } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { InstallHelper } from '../../components/InstallHelper'
import { NotificationOffer } from '../../components/NotificationOffer'
import { Avatar, BalancePill, Button, EmptyState, ListGroup, ListRow, NavBar } from '../../components/ui'
import { dbCache, prefetchGroup } from '../../db/cache'
import { useData, useSyncStatus } from '../../db/DataProvider'
import { groupSubtitle } from '../../lib/dates'
import { userLocale } from '../../lib/locale'
import { useAuth } from '../auth/AuthProvider'
import { GroupAvatar, NetBalancePill, SyncIndicator } from './GroupBits'
import { JoinLinkSheet } from './JoinLinkSheet'
import { NewGroupSheet } from './NewGroupSheet'
import { useFirstSyncPending, useMyGroups, type GroupSummary } from './queries'

function GroupRow({ s }: { s: GroupSummary }) {
  const { db } = useData()
  const net = s.net
  const people = s.members.filter((m) => m.left_at === null && m.deleted_at === null).length
  return (
    <ListRow
      to={`/groups/${s.group.id}/expenses`}
      onPrefetch={() => prefetchGroup(db, s.group.id)}
      leading={<GroupAvatar group={s.group} />}
      leadingWidth={40}
      title={s.group.name}
      subtitle={`${groupSubtitle(s.group, userLocale())} · ${people} ${people === 1 ? 'person' : 'people'}`}
      trailing={people === 1 && (!net || net.length === 0) ? <BalancePill tone="neutral">Just you</BalancePill> : <NetBalancePill nets={net ?? null} />}
    />
  )
}

/** Groups root (DESIGN.md §6.4), read from the local database. */
export function GroupsScreen() {
  const { db } = useData()
  const { me } = useAuth()
  const [returning] = useState(() => !!(me?.id && dbCache(db).myGroups.has(me.id)))
  const groups = useMyGroups()
  const firstSync = useFirstSyncPending()
  const { online } = useSyncStatus()
  const [creating, setCreating] = useState(false)
  const [joining, setJoining] = useState(false)
  if (!me) return null

  const actions = (
    <>
      <Button size="lg" onClick={() => setCreating(true)}>
        New group
      </Button>
      <Button variant="ghost" onClick={() => setJoining(true)}>
        Join with link
      </Button>
    </>
  )

  return (
    <main className="mx-auto min-h-dvh w-full max-w-2xl pb-safe">
      <NavBar
        title="Groups"
        titleClassName={returning ? 'animate-screen-pop' : undefined}
        trailing={
          <>
            <SyncIndicator />
            <Link to="/account" aria-label="Account" className="-mr-1.5 flex size-11 items-center justify-center rounded-full">
              <Avatar id={me.id} name={me.name} size={32} />
            </Link>
          </>
        }
      />
      <div className={returning ? 'animate-screen-pop' : undefined}>
        <InstallHelper className="mb-6" />
        <NotificationOffer className="mb-6" />
        {groups === undefined || (groups.length === 0 && firstSync && online) ? null : groups.length === 0 ? (
          <EmptyState icon={Users} title="Start a group" subtitle="Split a trip, a flat, or track your own spending." action={actions} />
        ) : (
          <>
            <ListGroup>
              {groups.map((s) => (
                <GroupRow key={s.group.id} s={s} />
              ))}
            </ListGroup>
            <div className="mx-gutter mt-6 flex flex-col gap-2">{actions}</div>
          </>
        )}
      </div>
      {creating && <NewGroupSheet open onClose={() => setCreating(false)} />}
      {joining && <JoinLinkSheet open onClose={() => setJoining(false)} />}
    </main>
  )
}
