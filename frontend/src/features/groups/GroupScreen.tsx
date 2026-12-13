import { Users } from 'lucide-react'
import { Activity, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, Navigate, useParams, useSearchParams } from '../../lib/router'
import { LaunchShell } from '../../components/LaunchShell'
import { AvatarStack, EmptyState, NavBar, PullToSync, TabBar, cx, groupTabs, useToast } from '../../components/ui'
import { prefetchGroup } from '../../db/cache'
import { useData } from '../../db/DataProvider'
import type { Expense, Group } from '../../db/types'
import { groupSubtitle } from '../../lib/dates'
import { userLocale } from '../../lib/locale'
import { scheduleIdle } from '../../lib/preload'
import { isInViewTransition } from '../../lib/viewTransition'
import { animate, prefersReducedMotion } from '../../lib/platform'
import { takeSharedReceipt } from '../../lib/sharedReceipt'
import { clearDraft, loadDraft } from '../expenses/draftStore'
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
type TabKey = (typeof TAB_ORDER)[number]
const isTab = (t: string): t is TabKey => (TAB_ORDER as readonly string[]).includes(t)

interface SheetState {
  editing: Expense | null
  scan?: ScannedReceipt | null
  onSaved?: () => void
  /** A photo shared into the app from another app's share sheet. */
  shared?: Blob | null
  /** Open the editor on one picker (context menu "Change currency"). */
  focus?: 'currency'
}

function GroupView({ detail }: { detail: GroupDetail }) {
  const { group, active } = detail
  const { db } = useData()
  const photoUrl = useGroupPhoto(group)
  const { '*': splat = '' } = useParams()
  const rawTab = splat.split('/')[0] || 'expenses'
  const tabKey = rawTab === 'activity' ? 'more' : rawTab
  // Skip the fallback CSS mount animation when this screen arrived via a View Transition.
  const [fromVT] = useState(() => isInViewTransition())

  // Tabs stay alive once visited (native tab bars keep each tab's state):
  // <Activity> hides the others, keeping Charts filters, open sections, etc.
  const [visited, setVisited] = useState<ReadonlySet<TabKey>>(() => new Set(isTab(tabKey) ? [tabKey] : []))
  if (isTab(tabKey) && !visited.has(tabKey)) setVisited(new Set([...visited, tabKey]))

  // Each tab remembers its own scroll position; switching restores it.
  const tabScroll = useRef<Partial<Record<TabKey, number>>>({})
  const tabEls = useRef<Partial<Record<TabKey, HTMLDivElement | null>>>({})
  const shownTab = useRef(tabKey)
  useEffect(() => {
    let frame = 0
    const onScroll = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (document.documentElement.dataset.frozen !== undefined) return
        if (isTab(shownTab.current)) tabScroll.current[shownTab.current] = window.scrollY
      })
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', onScroll)
    }
  }, [])
  useLayoutEffect(() => {
    const prev = shownTab.current
    shownTab.current = tabKey
    if (prev === tabKey || !isTab(tabKey)) return
    window.scrollTo(0, tabScroll.current[tabKey] ?? 0)
    const el = tabEls.current[tabKey]
    if (!el || prefersReducedMotion()) return
    const fromIdx = TAB_ORDER.indexOf(prev as TabKey)
    const toIdx = TAB_ORDER.indexOf(tabKey)
    const dx = fromIdx >= 0 ? (toIdx > fromIdx ? 14 : -14) : 0
    animate(
      el,
      [
        { opacity: 0, transform: dx ? `translate3d(${dx}px, 0, 0)` : 'translate3d(0, 4px, 0)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' },
      ],
      { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' },
    )
  }, [tabKey])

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
  const [sheet, setSheet] = useState<SheetState | null>(null)
  const lastSheetRef = useRef<SheetState | null>(null)
  if (sheet) lastSheetRef.current = sheet

  // Reopen an expense left open when iOS evicted the app, or take a photo
  // shared from another app into Quick Add.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const shared = await takeSharedReceipt()
      if (cancelled) return
      if (shared) {
        clearDraft()
        setSheet({ editing: null, shared })
        return
      }
      const stored = loadDraft(group.id)
      if (!stored) return
      if (!stored.editingId) {
        setSheet((cur) => cur ?? { editing: null })
        return
      }
      const x = await db.expenses.get(stored.editingId)
      if (cancelled) return
      if (x && x.deleted_at === null) setSheet((cur) => cur ?? { editing: x })
      else clearDraft()
    })()
    return () => {
      cancelled = true
    }
  }, [db, group.id])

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

  const renderTab = (t: TabKey): ReactNode => {
    switch (t) {
      case 'expenses':
        return <ExpensesTab detail={detail} editorOpen={sheet !== null} onEdit={(x, scan, onSaved, focus) => setSheet({ editing: x, scan, onSaved, focus })} />
      case 'balances':
        return <BalancesTab detail={detail} />
      case 'charts':
        return (
          <Suspense>
            <GroupCharts detail={detail} />
          </Suspense>
        )
      case 'more':
        return (
          <Suspense>
            <GroupMoreTab detail={detail} openActivity={rawTab === 'activity'} />
          </Suspense>
        )
    }
  }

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
      {splat === '' ? <Navigate to="expenses" replace /> : !isTab(tabKey) && <Navigate to="expenses" replace />}
      <div data-ptr className={fromVT ? undefined : 'animate-screen-in'}>
        {TAB_ORDER.filter((t) => visited.has(t)).map((t) => (
          <Activity key={t} mode={t === tabKey ? 'visible' : 'hidden'}>
            <div
              ref={(el) => {
                tabEls.current[t] = el
              }}
            >
              {renderTab(t)}
            </div>
          </Activity>
        ))}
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
            sharedPhoto={(sheet ?? lastSheetRef.current).shared ?? null}
            focus={(sheet ?? lastSheetRef.current).focus ?? null}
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
        <GroupImage id={group.id} url={url} size={48} morph="header" />
      </button>
    </>
  )
}
