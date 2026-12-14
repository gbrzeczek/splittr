import { Copy, Eye, Link2Off, ReceiptText } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Navigate, Route, Routes, useParams } from '../../lib/router'
import { Amount, Avatar, EmptyState, ListGroup, ListRow, NavBar, SegmentedControl, SyncPill, TabBar, groupTabs, useToast } from '../../components/ui'
import type { Category, Expense, PaymentHandle, Settlement } from '../../db/types'
import type { CurrencyLedger } from '../../ledger'
import { copyText } from '../expenses/BalancesTab'
import { categoryViews } from '../expenses/categories'
import { dayHeader, feedByDay } from '../expenses/ExpensesTab'
import { ExpenseRow, SettlementRow, type Person } from '../expenses/rows'
import { ApiError, api } from '../../lib/api'
import { groupSubtitle } from '../../lib/dates'
import { userLocale } from '../../lib/locale'
import { setTheme, useTheme, type ThemeChoice } from '../../lib/theme'
import { netsOf } from './balance'
import { GroupImage, NetBalancePill } from './GroupBits'
import { avatarSeed } from '../../lib/avatar'

interface GuestView {
  shared_by: string
  group: {
    id: string
    name: string
    kind: 'trip' | 'household' | 'other'
    default_currency: string
    trip_start_date: string | null
    trip_end_date: string | null
    photo: string | null
    version: number
  }
  members: Array<{ id: string; avatar_seed?: string; display_name: string; placeholder: boolean; left: boolean; payment_info?: PaymentHandle[] }>
  expenses?: Expense[]
  settlements?: Settlement[]
  categories?: Category[]
  /** Per currency, with suggested transfers. */
  balances?: CurrencyLedger[]
}

const GuestCharts = lazy(() => import('../charts/GuestCharts'))

// The last snapshot is kept on the guest's device so the view opens offline.
const cacheKey = (token: string) => `splittr.guest.${token}`

function readCache(token: string): GuestView | null {
  try {
    const raw = localStorage.getItem(cacheKey(token))
    return raw ? (JSON.parse(raw) as GuestView) : null
  } catch {
    return null
  }
}

function writeCache(token: string, v: GuestView | null) {
  try {
    if (v) localStorage.setItem(cacheKey(token), JSON.stringify(v))
    else localStorage.removeItem(cacheKey(token))
  } catch {
    // storage unavailable
  }
}

const GUEST_TAB_ORDER = ['expenses', 'balances', 'charts', 'more'] as const

/** Read-only Guest View, /g/:token (DESIGN.md §7.16). No account needed. */
export function GuestScreen() {
  const { token = '', '*': splat = '' } = useParams()
  const tabKey = splat.split('/')[0] || 'expenses'
  const [tabAnim, setTabAnim] = useState<'none' | 'next' | 'prev' | 'tab'>('none')
  const prevTab = useRef(tabKey)
  if (prevTab.current !== tabKey) {
    const fromIdx = GUEST_TAB_ORDER.indexOf(prevTab.current as (typeof GUEST_TAB_ORDER)[number])
    const toIdx = GUEST_TAB_ORDER.indexOf(tabKey as (typeof GUEST_TAB_ORDER)[number])
    prevTab.current = tabKey
    const nextAnim = fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx ? (toIdx > fromIdx ? 'next' : 'prev') : 'tab'
    if (tabAnim !== nextAnim) setTabAnim(nextAnim)
  }
  const [view, setView] = useState<GuestView | null>(() => readCache(token))
  const [offline, setOffline] = useState(false)
  const toast = useToast()
  const [revoked, setRevoked] = useState(false)
  const [photoFailed, setPhotoFailed] = useState(false)
  const theme = useTheme()

  useEffect(() => {
    setPhotoFailed(false)
  }, [view?.group.photo])

  useEffect(() => {
    let cancelled = false
    const load = () =>
      api<GuestView>('GET', `/api/guest/${encodeURIComponent(token)}`)
        .then((v) => {
          if (cancelled) return
          setView(v)
          setOffline(false)
          writeCache(token, v)
        })
        .catch((e: unknown) => {
          if (cancelled) return
          if (e instanceof ApiError && e.status === 404) {
            writeCache(token, null)
            setView(null)
            setRevoked(true)
          } else setOffline(true)
        })
    void load()
    const onVisible = () => document.visibilityState === 'visible' && void load()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [token])

  if (revoked || (!view && offline)) {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center pt-safe pb-safe">
        <EmptyState
          icon={Link2Off}
          title={revoked ? 'This link no longer works' : "You're offline"}
          subtitle={revoked ? 'It was turned off or replaced. Ask the person who shared it for a new one.' : 'Open the link again when you are connected.'}
        />
      </main>
    )
  }
  if (!view) return null

  const { group, members } = view
  // Snapshots cached by an older version have another shape: ignore them.
  const ledgers = (view.balances ?? []).filter((l) => typeof l === 'object' && l !== null && 'currency' in l && Array.isArray(l.transfers))
  const transfers = ledgers.flatMap((l) => l.transfers.map((t) => ({ ...t, currency: l.currency })))
  const visible = members.filter((m) => !m.left || netsOf(ledgers, m.id).length > 0)
  const copy = async (h: PaymentHandle) => {
    toast({ message: (await copyText(h.value)) ? `Copied ${h.label}` : `${h.label}: ${h.value}` })
  }
  const people = new Map<string, Person>(members.map((m) => [m.id, { id: m.id, seed: avatarSeed(m), name: m.display_name, ghost: m.placeholder }]))
  const name = (id: string) => people.get(id)?.name ?? 'Someone'
  const payInfo = new Map(members.map((m) => [m.id, m.payment_info ?? []]))
  const categories = categoryViews(view.categories ?? [])
  const days = feedByDay(view.expenses ?? [], view.settlements ?? [])
  const base = `/g/${token}`
  const trip = group.kind === 'trip' ? { start: group.trip_start_date, end: group.trip_end_date } : undefined
  const photoUrl = group.photo && !photoFailed ? `/api/guest/${encodeURIComponent(token)}/photo?v=${group.photo}` : null
  return (
    <main className="mx-auto min-h-dvh w-full max-w-2xl pb-tabbar">
      <NavBar
        title={group.name}
        leading={<GroupImage id={group.id} url={photoUrl} size={48} onError={() => setPhotoFailed(true)} />}
        compactLeading={<GroupImage id={group.id} url={photoUrl} size={24} onError={() => setPhotoFailed(true)} />}
        subtitle={groupSubtitle(group, userLocale())}
        trailing={<SyncPill online={!offline} syncing={false} queued={0} />}
      />
      <div className="mx-gutter mb-6 flex items-center gap-2 rounded-lg bg-surface-2 px-4 py-3 text-subhead text-muted" role="note">
        <Eye size={16} strokeWidth={1.75} aria-hidden />
        View only{view.shared_by ? ` · shared by ${view.shared_by}` : ''}
      </div>
      <div
        key={tabKey}
        className={tabAnim === 'next' ? 'animate-tab-next' : tabAnim === 'prev' ? 'animate-tab-prev' : tabAnim === 'tab' ? 'animate-tab-in' : undefined}
      >
      <Routes>
        <Route index element={<Navigate to="expenses" replace />} />
        <Route
          path="expenses"
          element={
            days.length === 0 ? (
              <EmptyState icon={ReceiptText} title="No expenses yet" subtitle="Expenses added to this group show up here." />
            ) : (
              <div className="flex flex-col gap-6">
                {days.map(([day, items]) => (
                  <ListGroup key={day} header={dayHeader(group, day, items).title} trailing={dayHeader(group, day, items).total}>
                    {items.map((i) =>
                      i.kind === 'expense' ? (
                        <ExpenseRow key={i.x.id} x={i.x} people={people} me={null} categories={categories} trip={trip} />
                      ) : (
                        <SettlementRow key={i.s.id} s={i.s} people={people} me={null} />
                      ),
                    )}
                  </ListGroup>
                ))}
              </div>
            )
          }
        />
        <Route
          path="balances"
          element={
            <div className="flex flex-col gap-6">
              <ListGroup header="Settle up">
                {transfers.length === 0 ? (
                  <ListRow title="Everyone is settled up" />
                ) : (
                  transfers.map((t) => (
                    <div
                      key={`${t.currency}-${t.from}-${t.to}`}
                      className="relative flex flex-col gap-1 px-4 py-3 not-first:before:absolute not-first:before:top-0 not-first:before:right-0 not-first:before:left-4 not-first:before:h-px not-first:before:bg-border not-first:before:content-['']"
                    >
                      <div className="flex items-center gap-3">
                        <Avatar seed={people.get(t.from)?.seed ?? t.from} name={name(t.from)} ghost={people.get(t.from)?.ghost} size={32} />
                        <span className="min-w-0 flex-1 truncate text-body-strong">
                          {name(t.from)} owes {name(t.to)}
                        </span>
                        <Amount minor={t.amount} currency={t.currency} className="shrink-0 text-body-strong" />
                      </div>
                      {(payInfo.get(t.to) ?? []).map((h) => (
                        <span key={h.label + h.value} className="flex min-w-0 items-center gap-1 pl-11 text-subhead text-muted">
                          <span className="truncate">
                            {h.label} {h.value}
                          </span>
                          <button type="button" className="flex size-8 shrink-0 items-center justify-center rounded-full text-accent" aria-label={`Copy ${h.label} of ${name(t.to)}`} onClick={() => void copy(h)}>
                            <Copy size={16} strokeWidth={1.75} aria-hidden />
                          </button>
                        </span>
                      ))}
                    </div>
                  ))
                )}
              </ListGroup>
              <ListGroup header="Balances">
                {visible.map((m) => (
                  <ListRow
                    key={m.id}
                    leading={<Avatar seed={avatarSeed(m)} name={m.display_name} ghost={m.placeholder} />}
                    leadingWidth={40}
                    title={m.display_name}
                    trailing={<NetBalancePill nets={netsOf(ledgers, m.id)} self={false} />}
                  />
                ))}
              </ListGroup>
            </div>
          }
        />
        <Route
          path="charts"
          element={
            <Suspense>
              <GuestCharts group={group} members={members} expenses={view.expenses ?? []} settlements={view.settlements ?? []} categories={view.categories ?? []} />
            </Suspense>
          }
        />
        <Route
          path="more"
          element={
            <div className="flex flex-col gap-6">
              <ListGroup header="Members">
                {visible.map((m) => (
                  <ListRow
                    key={m.id}
                    leading={<Avatar seed={avatarSeed(m)} name={m.display_name} ghost={m.placeholder} />}
                    leadingWidth={40}
                    title={
                      <>
                        {m.display_name}
                        {m.placeholder && <span className="font-normal text-muted"> · not joined</span>}
                      </>
                    }
                  />
                ))}
              </ListGroup>
              <ListGroup header="Appearance">
                <div className="p-3">
                  <SegmentedControl<ThemeChoice>
                    label="Appearance"
                    value={theme}
                    onChange={setTheme}
                    options={[
                      { value: 'system', label: 'System' },
                      { value: 'light', label: 'Light' },
                      { value: 'dark', label: 'Dark' },
                    ]}
                  />
                </div>
              </ListGroup>
            </div>
          }
        />
        <Route path="*" element={<Navigate to="expenses" replace />} />
      </Routes>
      </div>
      <TabBar tabs={groupTabs(base)} />
    </main>
  )
}
