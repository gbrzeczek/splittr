import { Users } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, Route, Routes, useParams } from 'react-router'
import { AvatarStack, EmptyState, NavBar, TabBar, groupTabs } from '../../components/ui'
import { prefetchGroup } from '../../db/cache'
import { useData } from '../../db/DataProvider'
import type { Expense } from '../../db/types'
import { groupSubtitle } from '../../lib/dates'
import { userLocale } from '../../lib/locale'
import { BalancesTab } from '../expenses/BalancesTab'
import { ExpenseSheet } from '../expenses/ExpenseSheet'
import { ExpensesTab } from '../expenses/ExpensesTab'
import type { ScannedReceipt } from '../receipts/scan'
import { GroupImage, SyncIndicator } from './GroupBits'
import { GroupMoreTab } from './GroupMoreTab'
import { useGroupPhoto } from './photo'
import { useFirstSyncPending, useGroup, type GroupDetail } from './queries'

// Recharts is sizeable: load the Charts tab on demand (precached by the
// service worker offline, and preloaded once the group view is idle or on tab focus).
const loadGroupCharts = () => import('../charts/GroupCharts')
const GroupCharts = lazy(loadGroupCharts)

/** A group: large title, four tabs and the add button (DESIGN.md §6). */
export function GroupScreen() {
  const { groupId = '' } = useParams()
  const { db } = useData()
  const detail = useGroup(groupId)
  const firstSync = useFirstSyncPending()

  useEffect(() => {
    prefetchGroup(db, groupId)
  }, [db, groupId])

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

  return <GroupView key={detail.group.id} detail={detail} />
}

function GroupView({ detail }: { detail: GroupDetail }) {
  const { group, active } = detail
  const photoUrl = useGroupPhoto(group)
  const { '*': splat = '' } = useParams()
  const rawTab = splat.split('/')[0] || 'expenses'
  const tabKey = rawTab === 'activity' ? 'more' : rawTab
  const [tabAnim, setTabAnim] = useState<'screen' | 'tab'>('screen')
  const prevTab = useRef(tabKey)
  if (prevTab.current !== tabKey) {
    prevTab.current = tabKey
    if (tabAnim !== 'tab') setTabAnim('tab')
  }

  // Warm the Charts chunk once the main feed has settled so tapping Charts feels instant.
  useEffect(() => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    if (typeof win.requestIdleCallback === 'function') {
      const id = win.requestIdleCallback(() => void loadGroupCharts(), { timeout: 1500 })
      return () => win.cancelIdleCallback?.(id)
    }
    const id = window.setTimeout(() => void loadGroupCharts(), 800)
    return () => window.clearTimeout(id)
  }, [])

  // The expense sheet: closed, adding (null) or editing an expense (with optional OCR result).
  const [sheet, setSheet] = useState<{ editing: Expense | null; scan?: ScannedReceipt | null; onSaved?: () => void } | null>(null)
  const base = `/groups/${group.id}`
  const tabs = useMemo(
    () =>
      groupTabs(base).map((t) => (t.to.endsWith('/charts') ? { ...t, onPrefetch: () => void loadGroupCharts() } : t)),
    [base],
  )
  return (
    <main className="mx-auto min-h-dvh w-full max-w-2xl pb-tabbar">
      <NavBar
        title={group.name}
        titleClassName="animate-screen-in"
        leading={<GroupImage id={group.id} url={photoUrl} size={48} />}
        compactLeading={<GroupImage id={group.id} url={photoUrl} size={24} />}
        back={{ to: '/', label: 'Groups' }}
        subtitle={groupSubtitle(group, userLocale())}
        trailing={
          <>
            <SyncIndicator />
            <AvatarStack people={active.map((m) => ({ id: m.id, name: m.display_name, ghost: m.user_id === null }))} />
          </>
        }
      />
      <div key={tabKey} className={tabAnim === 'screen' ? 'animate-screen-in' : 'animate-tab-in'}>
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
      </div>
      <TabBar tabs={tabs} onAdd={() => setSheet({ editing: null })} />
      {sheet !== null && (
        <ExpenseSheet
          open
          onClose={() => setSheet(null)}
          onSaved={sheet.onSaved}
          detail={detail}
          editing={sheet.editing}
          initialScan={sheet.scan ?? null}
        />
      )}
    </main>
  )
}
