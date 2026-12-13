import { Users } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, Route, Routes, useParams, useSearchParams } from '../../lib/router'
import { LaunchShell } from '../../components/LaunchShell'
import { AvatarStack, EmptyState, NavBar, PullToSync, TabBar, cx, groupTabs, useToast } from '../../components/ui'
import { prefetchGroup } from '../../db/cache'
import { useData } from '../../db/DataProvider'
import type { Expense, Group } from '../../db/types'
import { groupSubtitle } from '../../lib/dates'
import { userLocale } from '../../lib/locale'
import { scheduleIdle } from '../../lib/preload'
import { isInViewTransition } from '../../lib/viewTransition'
import { BalancesTab } from '../expenses/BalancesTab'
import { ExpensesTab } from '../expenses/ExpensesTab'
import type { ScannedReceipt } from '../receipts/scan'
import { GroupImage, SyncIndicator } from './GroupBits'
import { uploadGroupPhoto, useGroupPhoto } from './photo'
import { ApiError } from '../../lib/api'
import { useFirstSyncPending, useGroup, type GroupDetail } from './queries'
import { avatarSeed } from '../../lib/avatar'

// Load heavy tabs and the expense editor on demand (all precached offline by
// the service worker, and preloaded once the group view is idle or on tab focus).
const loadGroupCharts = () => import('../charts/GroupCharts')
const loadGroupMoreTab = () => import('./GroupMoreTab').then((m) => ({ default: m.GroupMoreTab }))
const loadExpenseSheet = () => import('../expenses/ExpenseSheet').then((m) => ({ default: m.ExpenseSheet }))
const GroupCharts = lazy(loadGroupCharts)
const GroupMoreTab = lazy(loadGroupMoreTab)
const ExpenseSheet = lazy(loadExpenseSheet)

/** A group: large title, four tabs and the add button (DESIGN.md §6). */
export function GroupScreen() {
  const { groupId = '' } = useParams()
  const { db } = useData()
  const detail = useGroup(groupId)
  const firstSync = useFirstSyncPending()

  useEffect(() => {
    prefetchGroup(db, groupId)
  }, [db, groupId])

  if (detail === undefined || (detail === null && firstSync)) return <LaunchShell />
  if (detail === null) {
    return (
      <main className="mx-auto min-h-dvh w-full max-w-2xl pb-safe">
        <NavBar title="Group" back={{ to: '/', label: 'Groups' }} />
        <EmptyState
          icon={Users}
          title="Group not available"
          subtitle="You're not a member of this group on this device anymore."
          action={
            <Link to="/" back className="text-body-strong text-accent">
              Back to Groups
            </Link>
          }
        />
      </main>
    )
  }

  return <GroupView key={detail.group.id} detail={detail} />
}

const TAB_ORDER = ['expenses', 'balances', 'charts', 'more'] as const

function GroupView({ detail }: { detail: GroupDetail }) {
  const { group, active } = detail
  const photoUrl = useGroupPhoto(group)
  const { '*': splat = '' } = useParams()
  const rawTab = splat.split('/')[0] || 'expenses'
  const tabKey = rawTab === 'activity' ? 'more' : rawTab
  // Skip the fallback CSS mount animation when this screen arrived via a View Transition.
  const [fromVT] = useState(() => isInViewTransition())
  const [tabAnim, setTabAnim] = useState<'none' | 'screen' | 'next' | 'prev' | 'tab'>(() => (fromVT ? 'none' : 'screen'))
  const prevTab = useRef(tabKey)
  if (prevTab.current !== tabKey) {
    const fromIdx = TAB_ORDER.indexOf(prevTab.current as (typeof TAB_ORDER)[number])
    const toIdx = TAB_ORDER.indexOf(tabKey as (typeof TAB_ORDER)[number])
    prevTab.current = tabKey
    const nextAnim = fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx ? (toIdx > fromIdx ? 'next' : 'prev') : 'tab'
    if (tabAnim !== nextAnim) setTabAnim(nextAnim)
  }

  // Warm the editor, More and Charts chunks once the main feed has settled.
  useEffect(
    () =>
      scheduleIdle(
        () => {
          void loadExpenseSheet()
          void loadGroupMoreTab()
          void loadGroupCharts()
        },
        { idleTimeout: 1500, fallbackDelay: 800 },
      ),
    [],
  )

  // The expense sheet: closed, adding (null) or editing an expense (with optional OCR result).
  const [sheet, setSheet] = useState<{ editing: Expense | null; scan?: ScannedReceipt | null; onSaved?: () => void } | null>(null)
  const lastSheetRef = useRef<{ editing: Expense | null; scan?: ScannedReceipt | null; onSaved?: () => void } | null>(null)
  if (sheet) lastSheetRef.current = sheet

  // Support deep-linking straight into Quick Add (e.g. from Groups context menu "Add expense").
  const [params, setParams] = useSearchParams()
  const wantsAdd = params.get('add') === '1'
  useEffect(() => {
    if (!wantsAdd) return
    setSheet({ editing: null })
    const next = new URLSearchParams(params)
    next.delete('add')
    setParams(next, { replace: true })
  }, [wantsAdd, params, setParams])
  const base = `/groups/${group.id}`
  const tabs = useMemo(
    () =>
      groupTabs(base).map((t) =>
        t.to.endsWith('/charts')
          ? { ...t, onPrefetch: () => void loadGroupCharts() }
          : t.to.endsWith('/more')
            ? { ...t, onPrefetch: () => void loadGroupMoreTab() }
            : t,
      ),
    [base],
  )
  return (
    <main className="mx-auto min-h-dvh w-full max-w-2xl pb-tabbar">
      <PullToSync />
      <NavBar
        title={group.name}
        titleClassName={fromVT ? undefined : 'animate-screen-in'}
        leading={<GroupPhotoButton group={group} url={photoUrl} />}
        compactLeading={<GroupImage id={group.id} url={photoUrl} size={24} />}
        back={{ to: '/', label: 'Groups' }}
        subtitle={groupSubtitle(group, userLocale())}
        trailing={
          <>
            <SyncIndicator />
            <Link
              to={`${base}/more?section=members`}
              replace
              aria-label={`Members (${active.length})`}
              onPointerDown={() => void loadGroupMoreTab()}
              onFocus={() => void loadGroupMoreTab()}
              className="-mr-1.5 flex min-h-11 items-center rounded-full px-1.5"
            >
              <AvatarStack people={active.map((m) => ({ id: m.id, seed: avatarSeed(m), name: m.display_name, ghost: m.user_id === null }))} />
            </Link>
          </>
        }
      />
      <div
        key={tabKey}
        className={
          tabAnim === 'none'
            ? undefined
            : tabAnim === 'screen'
              ? 'animate-screen-in'
              : tabAnim === 'next'
                ? 'animate-tab-next'
                : tabAnim === 'prev'
                  ? 'animate-tab-prev'
                  : 'animate-tab-in'
        }
      >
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
          <Route path="more" element={<Suspense><GroupMoreTab detail={detail} /></Suspense>} />
          <Route path="activity" element={<Suspense><GroupMoreTab detail={detail} openActivity /></Suspense>} />
          <Route path="*" element={<Navigate to="expenses" replace />} />
        </Routes>
      </div>
      <TabBar tabs={tabs} onAdd={() => setSheet({ editing: null })} onAddPrefetch={() => void loadExpenseSheet()} />
      {lastSheetRef.current !== null && (
        <Suspense fallback={null}>
          <ExpenseSheet
            open={sheet !== null}
            onClose={() => setSheet(null)}
            onSaved={(sheet ?? lastSheetRef.current).onSaved}
            detail={detail}
            editing={(sheet ?? lastSheetRef.current).editing}
            initialScan={(sheet ?? lastSheetRef.current).scan ?? null}
          />
        </Suspense>
      )}
    </main>
  )
}

/** The large header photo: tapping it picks a new group photo (online only). */
function GroupPhotoButton({ group, url }: { group: Group; url: string | null }) {
  const { db } = useData()
  const toast = useToast()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)

  const onPick = async (f: File | undefined) => {
    if (input.current) input.current.value = ''
    if (!f) return
    setBusy(true)
    try {
      await uploadGroupPhoto(db, group.id, f)
      toast({ message: 'Photo updated' })
    } catch (e) {
      toast({ message: e instanceof ApiError && e.code === 'offline' ? "You're offline. Try again when you're connected." : e instanceof Error ? e.message : 'Something went wrong.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <input ref={input} type="file" accept="image/*" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => void onPick(e.target.files?.[0])} />
      <button
        type="button"
        aria-label={group.photo ? 'Change group photo' : 'Add group photo'}
        aria-busy={busy}
        disabled={busy}
        onClick={() => {
          if (group.version === 0) {
            toast({ message: 'This group is still syncing. Try again when you are online.' })
            return
          }
          input.current?.click()
        }}
        className={cx('shrink-0 rounded-md transition-opacity', busy && 'opacity-50')}
      >
        <GroupImage id={group.id} url={url} size={48} />
      </button>
    </>
  )
}
