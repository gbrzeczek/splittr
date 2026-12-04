import { ChartColumn, Eye, Link2Off, ReceiptText } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Navigate, Route, Routes, useParams } from 'react-router'
import { Amount, Avatar, EmptyState, ListGroup, ListRow, NavBar, SegmentedControl, SyncPill, TabBar, groupTabs } from '../../components/ui'
import type { Category, Expense, Settlement } from '../../db/types'
import { categoryViews } from '../expenses/categories'
import { feedByDay } from '../expenses/ExpensesTab'
import { ExpenseRow, SettlementRow, dayLabel, type Person } from '../expenses/rows'
import { ApiError, api } from '../../lib/api'
import { groupSubtitle } from '../../lib/dates'
import { userLocale } from '../../lib/locale'
import { setTheme, useTheme, type ThemeChoice } from '../../lib/theme'
import { GroupImage, NetBalancePill } from './GroupBits'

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
  members: Array<{ id: string; display_name: string; placeholder: boolean; left: boolean }>
  expenses?: Expense[]
  settlements?: Settlement[]
  categories?: Category[]
  balances?: Array<{ member_id: string; net: number }>
  transfers?: Array<{ from: string; to: string; amount: number }>
}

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

/** Read-only Guest View, /g/:token (DESIGN.md §7.17). No account needed. */
export function GuestScreen() {
  const { token = '' } = useParams()
  const [view, setView] = useState<GuestView | null>(() => readCache(token))
  const [offline, setOffline] = useState(false)
  const [revoked, setRevoked] = useState(false)
  const theme = useTheme()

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
  const nets = new Map((view.balances ?? []).map((b) => [b.member_id, b.net]))
  const visible = members.filter((m) => !m.left || (nets.get(m.id) ?? 0) !== 0)
  const people = new Map<string, Person>(members.map((m) => [m.id, { id: m.id, name: m.display_name, ghost: m.placeholder }]))
  const name = (id: string) => people.get(id)?.name ?? 'Someone'
  const categories = categoryViews(view.categories ?? [])
  const days = feedByDay(view.expenses ?? [], view.settlements ?? [])
  const base = `/g/${token}`
  return (
    <main className="mx-auto min-h-dvh w-full max-w-2xl pb-tabbar">
      <NavBar
        title={group.name}
        subtitle={groupSubtitle(group, userLocale())}
        trailing={
          <>
            <SyncPill online={!offline} syncing={false} queued={0} />
            <GroupImage id={group.id} name={group.name} url={group.photo ? `/api/guest/${encodeURIComponent(token)}/photo?v=${group.photo}` : null} />
          </>
        }
      />
      <div className="mx-gutter mb-6 flex items-center gap-2 rounded-lg bg-surface-2 px-4 py-3 text-subhead text-muted" role="note">
        <Eye size={16} strokeWidth={1.75} aria-hidden />
        View only{view.shared_by ? ` · shared by ${view.shared_by}` : ''}
      </div>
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
                  <ListGroup key={day} header={dayLabel(day)}>
                    {items.map((i) =>
                      i.kind === 'expense' ? (
                        <ExpenseRow key={i.x.id} x={i.x} people={people} me={null} categories={categories} />
                      ) : (
                        <SettlementRow key={i.s.id} s={i.s} people={people} me={null} currency={group.default_currency} />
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
                {(view.transfers ?? []).length === 0 ? (
                  <ListRow title="Everyone is settled up" />
                ) : (
                  (view.transfers ?? []).map((t) => (
                    <ListRow
                      key={`${t.from}-${t.to}`}
                      leading={<Avatar id={t.from} name={name(t.from)} ghost={people.get(t.from)?.ghost} size={32} />}
                      leadingWidth={32}
                      title={`${name(t.from)} owes ${name(t.to)}`}
                      trailing={<Amount minor={t.amount} currency={group.default_currency} className="text-body-strong" />}
                    />
                  ))
                )}
              </ListGroup>
              <ListGroup header="Balances">
                {visible.map((m) => (
                  <ListRow
                    key={m.id}
                    leading={<Avatar id={m.id} name={m.display_name} ghost={m.placeholder} />}
                    leadingWidth={40}
                    title={m.display_name}
                    trailing={<NetBalancePill net={nets.get(m.id) ?? 0} currency={group.default_currency} self={false} />}
                  />
                ))}
              </ListGroup>
            </div>
          }
        />
        <Route path="charts" element={<EmptyState icon={ChartColumn} title="No spending yet" subtitle="Charts appear once the group has expenses." />} />
        <Route
          path="more"
          element={
            <div className="flex flex-col gap-6">
              <ListGroup header="Members">
                {visible.map((m) => (
                  <ListRow
                    key={m.id}
                    leading={<Avatar id={m.id} name={m.display_name} ghost={m.placeholder} />}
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
      <TabBar tabs={groupTabs(base)} />
    </main>
  )
}
