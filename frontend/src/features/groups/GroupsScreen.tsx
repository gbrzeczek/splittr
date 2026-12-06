import { Users } from 'lucide-react'
import { lazy, Suspense, useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { InstallHelper } from '../../components/InstallHelper'
import { NotificationOffer } from '../../components/NotificationOffer'
import { Avatar } from '../../components/ui/Avatar'
import { BalancePill } from '../../components/ui/BalancePill'
import { Button } from '../../components/ui/Button'
import { EmptyState } from '../../components/ui/EmptyState'
import { ListGroup, ListRow } from '../../components/ui/ListGroup'
import { NavBar } from '../../components/ui/NavBar'
import { useOptionalData } from '../../db/DataProvider'
import type { SplittrDB } from '../../db/database'
import { readPersistedGroups } from '../../db/snapshots'
import { groupSubtitle } from '../../lib/dates'
import { userLocale } from '../../lib/locale'
import { preloadAccountScreen, preloadGroupScreen, scheduleIdle } from '../../lib/preload'
import { Link } from '../../lib/router'
import { useAuth } from '../auth/AuthProvider'
import { GroupImage, NetBalancePill, SyncIndicator } from './GroupVisuals'
import type { GroupSummary } from './queries'

const loadNewGroupSheet = () => import('./NewGroupSheet').then((m) => ({ default: m.NewGroupSheet }))
const loadJoinLinkSheet = () => import('./JoinLinkSheet').then((m) => ({ default: m.JoinLinkSheet }))
const NewGroupSheet = lazy(loadNewGroupSheet)
const JoinLinkSheet = lazy(loadJoinLinkSheet)

interface GroupsLiveModule {
  GroupsLiveList: ComponentType<{ actions: ReactNode }>
  hasWarmGroupsCache: (db: SplittrDB, userId: string) => boolean
}

let cachedLiveModule: GroupsLiveModule | null = null
let liveModulePromise: Promise<GroupsLiveModule> | null = null

function loadGroupsLive(): Promise<GroupsLiveModule> {
  if (cachedLiveModule) return Promise.resolve(cachedLiveModule)
  if (!liveModulePromise) {
    liveModulePromise = import('./GroupsLive').then((m) => {
      cachedLiveModule = m
      return m
    })
  }
  return liveModulePromise
}

function SnapshotGroupRow({ s }: { s: GroupSummary }) {
  const net = s.net
  const people = s.members.filter((m) => m.left_at === null && m.deleted_at === null).length
  return (
    <ListRow
      to={`/groups/${s.group.id}/expenses`}
      onPrefetch={preloadGroupScreen}
      leading={<GroupImage id={s.group.id} url={null} />}
      leadingWidth={40}
      title={s.group.name}
      subtitle={`${groupSubtitle(s.group, userLocale())} · ${people} ${people === 1 ? 'person' : 'people'}`}
      trailing={people === 1 && (!net || net.length === 0) ? <BalancePill tone="neutral">Just you</BalancePill> : <NetBalancePill nets={net ?? null} />}
    />
  )
}

/** Groups root (DESIGN.md §6.4), painted on Frame 1 from snapshot and live-backed by IndexedDB. */
export function GroupsScreen() {
  const data = useOptionalData()
  const { me } = useAuth()
  const [liveMod, setLiveMod] = useState<GroupsLiveModule | null>(() => cachedLiveModule)
  const [returning] = useState(() => Boolean(data && me?.id && cachedLiveModule?.hasWarmGroupsCache(data.db, me.id)))
  const [snapshot] = useState<GroupSummary[] | undefined>(() => (me?.id ? readPersistedGroups(me.id) : undefined))
  const [creating, setCreating] = useState(false)
  const [joining, setJoining] = useState(false)

  useEffect(() => {
    if (!data || liveMod) return
    let cancelled = false
    void loadGroupsLive().then((m) => {
      if (!cancelled) setLiveMod(m)
    })
    return () => {
      cancelled = true
    }
  }, [data, liveMod])

  // Warm the GroupScreen chunk once Groups has painted so tapping a group stays instant.
  useEffect(() => scheduleIdle(preloadGroupScreen, { idleTimeout: 600, fallbackDelay: 180 }), [])

  if (!me) return null

  const actions = (
    <>
      <Button
        size="lg"
        onPointerDown={() => void loadNewGroupSheet()}
        onMouseEnter={() => void loadNewGroupSheet()}
        onFocus={() => void loadNewGroupSheet()}
        onClick={() => setCreating(true)}
      >
        New group
      </Button>
      <Button
        variant="ghost"
        onPointerDown={() => void loadJoinLinkSheet()}
        onMouseEnter={() => void loadJoinLinkSheet()}
        onFocus={() => void loadJoinLinkSheet()}
        onClick={() => setJoining(true)}
      >
        Join with link
      </Button>
    </>
  )

  const LiveList = data && liveMod ? liveMod.GroupsLiveList : null

  return (
    <main className="mx-auto min-h-dvh w-full max-w-2xl pb-safe">
      <NavBar
        title="Groups"
        titleClassName={returning ? 'animate-screen-pop' : undefined}
        trailing={
          <>
            <SyncIndicator />
            <Link
              to="/account"
              aria-label="Account"
              onPointerDown={preloadAccountScreen}
              onMouseEnter={preloadAccountScreen}
              onFocus={preloadAccountScreen}
              className="-mr-1.5 flex size-11 items-center justify-center rounded-full"
            >
              <Avatar id={me.id} name={me.name} size={32} />
            </Link>
          </>
        }
      />
      <div className={returning ? 'animate-screen-pop' : undefined}>
        <InstallHelper className="mb-6" />
        <NotificationOffer className="mb-6" />
        {LiveList ? (
          <LiveList actions={actions} />
        ) : snapshot === undefined ? null : snapshot.length === 0 ? (
          <EmptyState icon={Users} title="Start a group" subtitle="Split a trip, a flat, or track your own spending." action={actions} />
        ) : (
          <>
            <ListGroup>
              {snapshot.map((s) => (
                <SnapshotGroupRow key={s.group.id} s={s} />
              ))}
            </ListGroup>
            <div className="mx-gutter mt-6 flex flex-col gap-2">{actions}</div>
          </>
        )}
      </div>
      <Suspense fallback={null}>
        {creating && <NewGroupSheet open onClose={() => setCreating(false)} />}
        {joining && <JoinLinkSheet open onClose={() => setJoining(false)} />}
      </Suspense>
    </main>
  )
}
