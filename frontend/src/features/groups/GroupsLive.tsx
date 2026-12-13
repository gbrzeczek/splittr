import { Bell, BellOff, LogOut, Plus, Trash2, Users } from 'lucide-react'
import type { ReactNode } from 'react'
import { BalancePill } from '../../components/ui/BalancePill'
import { ContextMenuTrigger, type ContextMenuItem } from '../../components/ui/ContextMenu'
import { cx } from '../../components/ui/cx'
import { EmptyState } from '../../components/ui/EmptyState'
import { ListGroup, ListRow } from '../../components/ui/ListGroup'
import { useToast } from '../../components/ui/Toast'
import { dbCache, prefetchGroup } from '../../db/cache'
import { useData, useSyncStatus } from '../../db/DataProvider'
import type { SplittrDB } from '../../db/database'
import { leaveGroup, setGroupDeleted, setGroupMuted } from '../../db/mutations'
import { groupSubtitle } from '../../lib/dates'
import { userLocale } from '../../lib/locale'
import { preloadGroupScreen } from '../../lib/preload'
import { useNavigate } from '../../lib/router'
import { GroupAvatar, NetBalancePill } from './GroupBits'
import { useFirstSyncPending, useMyGroups, type GroupSummary } from './queries'
import { sectionGroups } from './sections'

/** Returns whether this session already has warm Groups data in memory. */
export function hasWarmGroupsCache(db: SplittrDB, userId: string): boolean {
  return dbCache(db).myGroups.has(userId)
}

const groupRowDivider =
  "relative not-first:before:absolute not-first:before:top-0 not-first:before:right-0 not-first:before:left-[68px] not-first:before:z-10 not-first:before:h-px not-first:before:bg-border not-first:before:content-['']"

function LiveGroupRow({ s }: { s: GroupSummary }) {
  const { db } = useData()
  const toast = useToast()
  const navigate = useNavigate()
  const net = s.net
  const people = s.members.filter((m) => m.left_at === null && m.deleted_at === null).length
  const subtitle = `${groupSubtitle(s.group, userLocale())} · ${people} ${people === 1 ? 'person' : 'people'}`
  const muted = Boolean(s.muted)
  const isOwner = s.me.role === 'owner'
  const hasBalance = Boolean(net && net.length > 0)

  const menuItems: ContextMenuItem[] = [
    {
      id: 'add-expense',
      label: 'Add expense',
      icon: <Plus size={18} strokeWidth={2} aria-hidden />,
      onSelect: () => {
        preloadGroupScreen()
        prefetchGroup(db, s.group.id)
        navigate(`/groups/${s.group.id}/expenses?add=1`)
      },
    },
    {
      id: 'mute',
      label: muted ? 'Unmute notifications' : 'Mute notifications',
      icon: muted ? <Bell size={18} strokeWidth={1.75} aria-hidden /> : <BellOff size={18} strokeWidth={1.75} aria-hidden />,
      onSelect: () => {
        const next = !muted
        void setGroupMuted(db, s.group.id, next)
        toast({ message: next ? `Muted ${s.group.name}` : `Unmuted ${s.group.name}` })
      },
    },
    isOwner
      ? {
          id: 'delete',
          label: 'Delete group',
          icon: <Trash2 size={18} strokeWidth={1.75} aria-hidden />,
          destructive: true,
          onSelect: () => {
            void setGroupDeleted(db, s.group.id, true)
            toast({
              message: `Deleted “${s.group.name}”`,
              action: { label: 'Undo', onClick: () => void setGroupDeleted(db, s.group.id, false) },
            })
          },
        }
      : {
          id: 'leave',
          label: 'Leave group',
          icon: <LogOut size={18} strokeWidth={1.75} aria-hidden />,
          destructive: true,
          onSelect: () => {
            if (hasBalance) {
              // Non-zero balance must show the warning in More before leaving (DESIGN.md §7.18).
              preloadGroupScreen()
              prefetchGroup(db, s.group.id)
              navigate(`/groups/${s.group.id}/more`)
              toast({ message: `Settle up or confirm leaving ${s.group.name} in More` })
              return
            }
            void leaveGroup(db, s.me)
            toast({ message: `Left “${s.group.name}”` })
          },
        },
  ]

  return (
    <ContextMenuTrigger label={s.group.name} subtitle={subtitle} items={menuItems} className={groupRowDivider}>
      <ListRow
        to={`/groups/${s.group.id}/expenses`}
        onPrefetch={() => {
          preloadGroupScreen()
          prefetchGroup(db, s.group.id)
        }}
        leading={<GroupAvatar group={s.group} morph="row" />}
        leadingWidth={40}
        title={s.group.name}
        subtitle={subtitle}
        trailing={people === 1 && (!net || net.length === 0) ? <BalancePill tone="neutral">Just you</BalancePill> : <NetBalancePill nets={net ?? null} />}
      />
    </ContextMenuTrigger>
  )
}

/** Live IndexedDB-backed Groups list, loaded after Frame 1 snapshot paint. */
export function GroupsLiveList({
  emptyActions,
  floatingBar,
  listClassName,
}: {
  emptyActions: ReactNode
  floatingBar: ReactNode
  listClassName?: string
}) {
  const groups = useMyGroups()
  const firstSync = useFirstSyncPending()
  const { online } = useSyncStatus()

  if (groups === undefined || (groups.length === 0 && firstSync && online)) return null
  if (groups.length === 0) {
    return (
      <div className={listClassName}>
        <EmptyState icon={Users} title="Start a group" subtitle="Split a trip, a flat, or track your own spending." action={emptyActions} />
      </div>
    )
  }
  const sections = sectionGroups(groups)
  return (
    <>
      <div className={cx('flex flex-col gap-6', listClassName)}>
        {sections.map((section) => (
          <ListGroup key={section.key} header={section.label}>
            {section.groups.map((s) => (
              <LiveGroupRow key={s.group.id} s={s} />
            ))}
          </ListGroup>
        ))}
      </div>
      {floatingBar}
    </>
  )
}
