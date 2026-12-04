import { ChartColumn, ReceiptText, Users } from 'lucide-react'
import { Link, Navigate, Route, Routes, useParams } from 'react-router'
import { useLiveQuery } from 'dexie-react-hooks'
import { Avatar, AvatarStack, EmptyState, ListGroup, ListRow, NavBar, TabBar, groupTabs, useToast } from '../../components/ui'
import { useData } from '../../db/DataProvider'
import { groupSubtitle } from '../../lib/dates'
import { userLocale } from '../../lib/locale'
import { groupBalances } from './balance'
import { NetBalancePill, SyncIndicator } from './GroupBits'
import { GroupMoreTab } from './GroupMoreTab'
import { useFirstSyncPending, useGroup, type GroupDetail } from './queries'

/** A group: large title, four tabs and the add button (DESIGN.md §6). */
export function GroupScreen() {
  const { groupId = '' } = useParams()
  const detail = useGroup(groupId)
  const firstSync = useFirstSyncPending()
  const toast = useToast()

  if (detail === undefined || (detail === null && firstSync)) return null
  if (detail === null) {
    return (
      <main className="mx-auto min-h-dvh w-full max-w-2xl pb-safe">
        <NavBar title="Group" back={{ to: '/', label: 'Groups' }} />
        <EmptyState
          icon={Users}
          title="Group not available"
          subtitle="You're not a member of this group on this device anymore."
          action={
            <Link to="/" className="text-body-strong text-accent">
              Back to Groups
            </Link>
          }
        />
      </main>
    )
  }

  const { group, active } = detail
  const base = `/groups/${group.id}`
  return (
    <main className="mx-auto min-h-dvh w-full max-w-2xl pb-tabbar">
      <NavBar
        title={group.name}
        back={{ to: '/', label: 'Groups' }}
        subtitle={groupSubtitle(group, userLocale())}
        trailing={
          <>
            <SyncIndicator />
            <AvatarStack people={active.map((m) => ({ id: m.id, name: m.display_name, ghost: m.user_id === null }))} />
          </>
        }
      />
      <Routes>
        <Route index element={<Navigate to="expenses" replace />} />
        <Route path="expenses" element={<ExpensesTab />} />
        <Route path="balances" element={<BalancesTab detail={detail} />} />
        <Route path="charts" element={<ChartsTab />} />
        <Route path="more" element={<GroupMoreTab detail={detail} />} />
        <Route path="*" element={<Navigate to="expenses" replace />} />
      </Routes>
      <TabBar
        tabs={groupTabs(base)}
        onAdd={() => toast({ message: 'Adding expenses arrives in the next update.' })}
      />
    </main>
  )
}

function ExpensesTab() {
  return <EmptyState icon={ReceiptText} title="No expenses yet" subtitle="Adding expenses arrives in the next update." />
}

function ChartsTab() {
  return <EmptyState icon={ChartColumn} title="No spending yet" subtitle="Charts appear once the group has expenses." />
}

/** Members' net balances from the local ledger (third person for others). */
export function BalancesTab({ detail }: { detail: GroupDetail }) {
  const { db } = useData()
  const nets = useLiveQuery(() => groupBalances(db, detail.group.id), [db, detail.group.id])
  return (
    <ListGroup header="Balances">
      {detail.active.map((m) => (
        <ListRow
          key={m.id}
          leading={<Avatar id={m.id} name={m.display_name} ghost={m.user_id === null} />}
          leadingWidth={40}
          title={m.id === detail.me.id ? `${m.display_name} (you)` : m.display_name}
          trailing={<NetBalancePill net={nets?.get(m.id) ?? null} currency={detail.group.default_currency} self={m.id === detail.me.id} />}
        />
      ))}
    </ListGroup>
  )
}
