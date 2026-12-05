import { Users } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { Link, Navigate, Route, Routes, useParams } from 'react-router'
import { AvatarStack, EmptyState, NavBar, TabBar, groupTabs } from '../../components/ui'
import type { Expense } from '../../db/types'
import { groupSubtitle } from '../../lib/dates'
import { userLocale } from '../../lib/locale'
import { BalancesTab } from '../expenses/BalancesTab'
import { ExpenseSheet } from '../expenses/ExpenseSheet'
import { ExpensesTab } from '../expenses/ExpensesTab'
import type { ScannedReceipt } from '../receipts/scan'
import { SyncIndicator } from './GroupBits'
import { GroupMoreTab } from './GroupMoreTab'
import { useGroupPhoto } from './photo'
import { useFirstSyncPending, useGroup, type GroupDetail } from './queries'

// Recharts is sizeable: load the Charts tab on first visit (the chunk is
// precached by the service worker, so it still opens offline).
const GroupCharts = lazy(() => import('../charts/GroupCharts'))

/** A group: large title, four tabs and the add button (DESIGN.md §6). */
export function GroupScreen() {
  const { groupId = '' } = useParams()
  const detail = useGroup(groupId)
  const firstSync = useFirstSyncPending()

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

  return <GroupView detail={detail} />
}

function GroupView({ detail }: { detail: GroupDetail }) {
  const { group, active } = detail
  const photoUrl = useGroupPhoto(group)
  // The expense sheet: closed, adding (null) or editing an expense (with optional OCR result).
  const [sheet, setSheet] = useState<{ editing: Expense | null; scan?: ScannedReceipt | null; onSaved?: () => void } | null>(null)
  const base = `/groups/${group.id}`
  return (
    <main className="mx-auto min-h-dvh w-full max-w-2xl pb-tabbar">
      <NavBar
        title={group.name}
        leading={photoUrl ? <img src={photoUrl} alt="" className="size-12 shrink-0 rounded-md object-cover" /> : undefined}
        compactLeading={photoUrl ? <img src={photoUrl} alt="" className="size-6 shrink-0 rounded-sm object-cover" /> : undefined}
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
        <Route
          path="expenses"
          element={
            <ExpensesTab
              detail={detail}
              editorOpen={sheet !== null}
              onEdit={(x, scan, onSaved) => setSheet({ editing: x, scan, onSaved })}
            />
          }
        />
        <Route path="balances" element={<BalancesTab detail={detail} />} />
        <Route path="charts" element={<Suspense><GroupCharts detail={detail} /></Suspense>} />
        <Route path="more" element={<GroupMoreTab detail={detail} />} />
        <Route path="activity" element={<GroupMoreTab detail={detail} openActivity />} />
        <Route path="*" element={<Navigate to="expenses" replace />} />
      </Routes>
      <TabBar tabs={groupTabs(base)} onAdd={() => setSheet({ editing: null })} />
      <ExpenseSheet
        open={sheet !== null}
        onClose={() => setSheet(null)}
        onSaved={sheet?.onSaved}
        detail={detail}
        editing={sheet?.editing ?? null}
        initialScan={sheet?.scan ?? null}
      />
    </main>
  )
}
