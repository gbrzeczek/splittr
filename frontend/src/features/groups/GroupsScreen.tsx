import { ImagePlus, Link2, Plus, Users } from 'lucide-react'
import { lazy, Suspense, useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { InstallHelper } from '../../components/InstallHelper'
import { NotificationOffer } from '../../components/NotificationOffer'
import { Avatar } from '../../components/ui/Avatar'
import { BalancePill } from '../../components/ui/BalancePill'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { EmptyState } from '../../components/ui/EmptyState'
import { ListGroup, ListRow } from '../../components/ui/ListGroup'
import { NavBar } from '../../components/ui/NavBar'
import { PullToSync } from '../../components/ui/PullToSync'
import { useOptionalData } from '../../db/DataProvider'
import type { SplittrDB } from '../../db/database'
import { readPersistedGroups } from '../../db/snapshots'
import { chrome, useAnySheetOpen } from '../../lib/chrome'
import { useCloseWatcher } from '../../lib/closeWatcher'
import { hasSharedReceipt } from '../../lib/sharedReceipt'
import { dimChrome } from '../../lib/themeColor'
import { groupSubtitle } from '../../lib/dates'
import { userLocale } from '../../lib/locale'
import { loadOnce, loadWithRetry, preloadAccountScreen, preloadGroupScreen, scheduleIdle } from '../../lib/preload'
import { Link } from '../../lib/router'
import { isInViewTransition } from '../../lib/viewTransition'
import { useAuth } from '../auth/AuthProvider'
import { GroupImage, NetBalancePill, SyncIndicator } from './GroupVisuals'
import type { GroupSummary } from './queries'
import { sectionGroups } from './sections'

const loadNewGroupSheet = () => import('./NewGroupSheet').then((m) => ({ default: m.NewGroupSheet }))
const loadJoinLinkSheet = () => import('./JoinLinkSheet').then((m) => ({ default: m.JoinLinkSheet }))
const NewGroupSheet = lazy(loadNewGroupSheet)
const JoinLinkSheet = lazy(loadJoinLinkSheet)

interface GroupsLiveModule {
  GroupsLiveList: ComponentType<{ emptyActions: ReactNode; floatingBar: ReactNode; listClassName?: string }>
  hasWarmGroupsCache: (db: SplittrDB, userId: string) => boolean
}

const liveModule = loadOnce<GroupsLiveModule>(() => import('./GroupsLive'))

/**
 * Floating "+" action button in the lower right on Groups (DESIGN.md §6.5).
 * Tapping opens a backdrop-dimmed popover menu with "New group" and "Join with link".
 */
function GroupsActionMenu({
  onNew,
  onJoin,
  onPrefetch,
}: {
  onNew: () => void
  onJoin: () => void
  onPrefetch: () => void
}) {
  const [open, setOpen] = useState(false)
  const sheetOpen = useAnySheetOpen()
  const menuId = useId()
  const fabRef = useRef<HTMLButtonElement>(null)
  const firstItemRef = useRef<HTMLButtonElement>(null)
  const secondItemRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    chrome.tabBarMounted()
    return () => chrome.tabBarUnmounted()
  }, [])

  useEffect(() => {
    if (sheetOpen) setOpen(false)
  }, [sheetOpen])

  // Android Back closes the menu; the status bar dims with the scrim.
  useCloseWatcher(open, () => setOpen(false))
  useEffect(() => {
    if (!open) return
    dimChrome(true)
    return () => dimChrome(false)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setOpen(false)
        fabRef.current?.focus()
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const target = document.activeElement === firstItemRef.current ? secondItemRef.current : firstItemRef.current
        target?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  if (sheetOpen) return null

  const choose = (fn: () => void) => {
    setOpen(false)
    fn()
  }

  return (
    <>
      <div
        aria-hidden
        onClick={() => setOpen(false)}
        className={cx(
          'backdrop-soft fixed inset-0 z-40 bg-scrim transition-opacity duration-200 ease-out motion-reduce:duration-150',
          open ? 'pointer-events-auto touch-none opacity-100' : 'pointer-events-none opacity-0',
        )}
      />
      <div
        data-press-instant
        className="pointer-events-none fixed inset-x-0 z-40 flex justify-center"
        style={{ bottom: 'var(--sheet-bottom)' }}
      >
        <div className="flex w-full max-w-2xl flex-col items-end px-gutter">
          <div
            id={menuId}
            role="menu"
            aria-label="Group actions"
            aria-hidden={!open}
            className={cx(
              'mb-3 min-w-[200px] origin-bottom-right overflow-hidden rounded-lg border border-border bg-surface shadow-popover',
              'transition-[opacity,transform] duration-[220ms] ease-sheet motion-reduce:transition-opacity motion-reduce:duration-150',
              open
                ? 'pointer-events-auto translate-y-0 scale-100 opacity-100'
                : 'pointer-events-none translate-y-2 scale-[0.92] opacity-0 motion-reduce:translate-y-0 motion-reduce:scale-100',
            )}
          >
            <button
              ref={firstItemRef}
              type="button"
              role="menuitem"
              tabIndex={open ? 0 : -1}
              onClick={() => choose(onNew)}
              className="flex min-h-[52px] w-full items-center gap-3 bg-accent-soft px-4 py-3 text-left text-body-strong text-on-accent-soft transition-[background-color,box-shadow] duration-150 pressed:shadow-[inset_0_0_0_999px_color-mix(in_srgb,var(--text)_8%,transparent)]"
            >
              <Plus size={20} strokeWidth={2.25} aria-hidden className="shrink-0" />
              <span>New group</span>
            </button>
            <div className="border-t border-border" aria-hidden />
            <button
              ref={secondItemRef}
              type="button"
              role="menuitem"
              tabIndex={open ? 0 : -1}
              onClick={() => choose(onJoin)}
              className="flex min-h-[52px] w-full items-center gap-3 px-4 py-3 text-left text-body-strong text-fg transition-colors duration-150 pressed:bg-surface-2"
            >
              <Link2 size={20} strokeWidth={1.75} aria-hidden className="shrink-0 text-muted" />
              <span>Join with link</span>
            </button>
          </div>
          <button
            ref={fabRef}
            type="button"
            aria-label={open ? 'Close menu' : 'Add or join group'}
            aria-expanded={open}
            aria-haspopup="menu"
            aria-controls={menuId}
            onPointerDown={onPrefetch}
            onMouseEnter={onPrefetch}
            onFocus={onPrefetch}
            onClick={() => setOpen((v) => !v)}
            className={cx(
              'pointer-events-auto flex size-14 items-center justify-center rounded-full',
              'transition-[transform,background-color,color,box-shadow] duration-200 ease-out pressed:scale-[0.94] motion-reduce:pressed:scale-100',
              open
                ? 'border border-border bg-surface text-fg shadow-popover pressed:bg-surface-2'
                : 'bg-accent text-on-accent shadow-[inset_0_1.5px_0_rgba(255,255,255,.4),0_8px_20px_-6px_color-mix(in_srgb,var(--accent)_70%,transparent),0_2px_6px_-2px_rgba(0,0,0,.18)] pressed:bg-accent-pressed',
            )}
          >
            <Plus
              size={26}
              strokeWidth={2.25}
              aria-hidden
              className={cx(
                'transition-transform duration-[220ms] ease-sheet motion-reduce:transition-none',
                open && 'rotate-45',
              )}
            />
          </button>
        </div>
      </div>
    </>
  )
}

function SnapshotGroupRow({ s }: { s: GroupSummary }) {
  const net = s.net
  const people = s.members.filter((m) => m.left_at === null && m.deleted_at === null).length
  return (
    <ListRow
      to={`/groups/${s.group.id}/expenses`}
      onPrefetch={preloadGroupScreen}
      leading={<GroupImage id={s.group.id} url={null} morph="row" />}
      leadingWidth={40}
      title={s.group.name}
      subtitle={`${groupSubtitle(s.group, userLocale())} · ${people} ${people === 1 ? 'person' : 'people'}`}
      trailing={people === 1 && (!net || net.length === 0) ? <BalancePill tone="neutral">Just you</BalancePill> : <NetBalancePill nets={net ?? null} />}
    />
  )
}

/** Groups root (DESIGN.md §6.5), painted on Frame 1 from snapshot and live-backed by IndexedDB. */
export function GroupsScreen() {
  const data = useOptionalData()
  const { me } = useAuth()
  const [liveMod, setLiveMod] = useState<GroupsLiveModule | null>(() => liveModule.cached())
  const [fromVT] = useState(() => isInViewTransition())
  const [returning] = useState(() => Boolean(data && me?.id && liveModule.cached()?.hasWarmGroupsCache(data.db, me.id)))
  const [snapshot] = useState<GroupSummary[] | undefined>(() => (me?.id ? readPersistedGroups(me.id) : undefined))
  const [creating, setCreating] = useState(false)
  const [joining, setJoining] = useState(false)
  const creatingEver = useRef(false)
  const joiningEver = useRef(false)
  if (creating) creatingEver.current = true
  if (joining) joiningEver.current = true

  useEffect(() => {
    if (!data || liveMod) return
    return loadWithRetry(liveModule.get, setLiveMod)
  }, [data, liveMod])

  // A photo shared from another app waits for a group to be picked.
  const [sharedWaiting, setSharedWaiting] = useState(false)
  useEffect(() => {
    let live = true
    void hasSharedReceipt().then((has) => {
      if (live) setSharedWaiting(has)
    })
    return () => {
      live = false
    }
  }, [])

  // Warm the GroupScreen chunk once Groups has painted so tapping a group stays instant.
  useEffect(() => scheduleIdle(preloadGroupScreen, { idleTimeout: 600, fallbackDelay: 180 }), [])

  if (!me) return null

  const prefetchNew = () => void loadNewGroupSheet()
  const prefetchJoin = () => void loadJoinLinkSheet()

  const emptyActions = (
    <>
      <Button
        size="lg"
        onPointerDown={prefetchNew}
        onMouseEnter={prefetchNew}
        onFocus={prefetchNew}
        onClick={() => setCreating(true)}
      >
        New group
      </Button>
      <Button
        variant="ghost"
        onPointerDown={prefetchJoin}
        onMouseEnter={prefetchJoin}
        onFocus={prefetchJoin}
        onClick={() => setJoining(true)}
      >
        Join with link
      </Button>
    </>
  )

  const floatingBar = (
    <GroupsActionMenu
      onNew={() => setCreating(true)}
      onJoin={() => setJoining(true)}
      onPrefetch={() => {
        prefetchNew()
        prefetchJoin()
      }}
    />
  )

  const LiveList = data && liveMod ? liveMod.GroupsLiveList : null
  const popClass = returning && !fromVT ? 'animate-screen-pop' : undefined

  return (
    <main className="mx-auto min-h-dvh w-full max-w-2xl pb-tabbar">
      <PullToSync />
      <NavBar
        title="Groups"
        titleClassName={popClass}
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
              <Avatar seed={me.id} name={me.name} size={32} />
            </Link>
          </>
        }
      />
      <div data-ptr>
      {sharedWaiting && (
        <div role="status" className="mx-gutter mb-6 flex items-center gap-3 rounded-lg bg-surface p-4">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-sm bg-accent-soft text-on-accent-soft">
            <ImagePlus size={20} strokeWidth={1.75} aria-hidden />
          </span>
          <p className="text-body">Open a group to add the shared photo as a receipt.</p>
        </div>
      )}
      <InstallHelper className={cx('mb-6', popClass)} />
      <NotificationOffer className={cx('mb-6', popClass)} />
      {LiveList ? (
        <LiveList emptyActions={emptyActions} floatingBar={floatingBar} listClassName={popClass} />
      ) : snapshot === undefined ? null : snapshot.length === 0 ? (
        <div className={popClass}>
          <EmptyState icon={Users} title="Start a group" subtitle="Split a trip, a flat, or track your own spending." action={emptyActions} />
        </div>
      ) : (
        <>
          <div className={cx('flex flex-col gap-6', popClass)}>
            {sectionGroups(snapshot).map((section) => (
              <ListGroup key={section.key} header={section.label}>
                {section.groups.map((s) => (
                  <SnapshotGroupRow key={s.group.id} s={s} />
                ))}
              </ListGroup>
            ))}
          </div>
          {floatingBar}
        </>
      )}
      </div>
      <Suspense fallback={null}>
        {creatingEver.current && <NewGroupSheet open={creating} onClose={() => setCreating(false)} />}
        {joiningEver.current && <JoinLinkSheet open={joining} onClose={() => setJoining(false)} />}
      </Suspense>
    </main>
  )
}
