import { Coins, Copy, History, ImagePlus, Pencil, ReceiptText, ScanLine, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from '../../lib/router'
import { Amount, Button, ContextMenuTrigger, EmptyState, Sheet, useToast } from '../../components/ui'
import { useData } from '../../db/DataProvider'
import { templateOf } from '../../db/expense'
import { addAttachment, createExpense, deleteAttachment, restoreAttachment, setExpenseDeleted, setSettlementDeleted } from '../../db/mutations'
import type { Attachment, Expense, Settlement } from '../../db/types'
import { uuidv7 } from '../../db/uuid'
import { todayISO } from '../../lib/dates'
import { userLocale } from '../../lib/locale'
import { formatAmount, rateInput } from '../../lib/money'
import { haptic } from '../../lib/platform'
import type { GroupDetail } from '../groups/queries'
import { scanReceiptAttachment, scanReceiptBlob, useOcrEnabled, type ScannedReceipt } from '../receipts/scan'
import { ActivityFeed } from './ActivityTab'
import { CategoryTile, categoryDisplayName, findCategory, useCategories, type CategoryView } from './categories'
import { compressImage } from './photos'
import { useAttachmentUrl, useGroupLedger } from './queries'
import { HeroCard, useSummaries } from '../summaries/HeroCard'
import { dayTotals, tripDayNumber, type TripWindow } from '../summaries/summary'
import { ExpenseRow, SettlementRow, SwipeRow, dayLabel, isSoloExpense, paidLine, type Person } from './rows'
import { SettlementSheet } from './SettlementSheet'
import { avatarSeed } from '../../lib/avatar'

type FeedItem = { kind: 'expense'; x: Expense } | { kind: 'settlement'; s: Settlement }

const itemDate = (i: FeedItem) => (i.kind === 'expense' ? i.x.expense_date : i.s.settled_at)
const itemCreated = (i: FeedItem) => (i.kind === 'expense' ? i.x.created_at : i.s.created_at)
const itemId = (i: FeedItem) => (i.kind === 'expense' ? i.x.id : i.s.id)

/** Group feed entries by date, newest first. */
export function feedByDay(expenses: Expense[], settlements: Settlement[]): Array<[string, FeedItem[]]> {
  const items: FeedItem[] = [
    ...expenses.filter((x) => x.deleted_at === null).map((x) => ({ kind: 'expense' as const, x })),
    ...settlements.filter((s) => s.deleted_at === null).map((s) => ({ kind: 'settlement' as const, s })),
  ].sort((a, b) => (itemDate(a) === itemDate(b) ? itemCreated(b) - itemCreated(a) || (itemId(a) < itemId(b) ? 1 : -1) : itemDate(a) < itemDate(b) ? 1 : -1))
  const days: Array<[string, FeedItem[]]> = []
  for (const i of items) {
    const d = itemDate(i)
    if (days.length && days[days.length - 1][0] === d) days[days.length - 1][1].push(i)
    else days.push([d, [i]])
  }
  return days
}

/**
 * Feed section header: "DAY 3 · SAT, JUN 14" on trip days, else the date,
 * with the day's expense total (per currency; payments don't count).
 */
export function dayHeader(group: TripWindow, day: string, items: FeedItem[]): { title: string; total: ReactNode } {
  const n = tripDayNumber(group, day)
  const totals = dayTotals(items.flatMap((i) => (i.kind === 'expense' ? [i.x] : [])))
  return {
    title: n ? `Day ${n} · ${dayLabel(day)}` : dayLabel(day),
    total: totals.length ? (
      <span className="tabular-nums">
        {totals.map((t, k) => (
          <span key={t.currency}>
            {k > 0 && ' + '}
            <Amount minor={t.total} currency={t.currency} />
          </span>
        ))}
      </span>
    ) : null,
  }
}

const divider =
  "relative not-first:before:absolute not-first:before:top-0 not-first:before:right-0 not-first:before:left-16 not-first:before:z-10 not-first:before:h-px not-first:before:bg-border not-first:before:content-['']"

/** The expense feed (DESIGN.md §7.5–7.6). */
export function ExpensesTab({
  detail,
  editorOpen = false,
  onEdit,
}: {
  detail: GroupDetail
  /** True while the expense editor sheet is open over this tab. */
  editorOpen?: boolean
  onEdit: (x: Expense, scan?: ScannedReceipt, onSaved?: () => void, focus?: 'currency') => void
}) {
  const { db } = useData()
  const toast = useToast()
  const ledger = useGroupLedger(detail.group.id)
  const summaries = useSummaries(detail, ledger)
  const categories = useCategories(detail.group.id)
  const [params, setParams] = useSearchParams()
  const [openId, setOpenId] = useState<string | null>(() => params.get('expense'))
  const [settlement, setSettlement] = useState<Settlement | null>(null)
  const lastSettlementRef = useRef<Settlement | null>(null)
  if (settlement) lastSettlementRef.current = settlement
  const mounted = useRef(Date.now())
  const { group, me, members, pending } = detail
  const people = useMemo(() => new Map<string, Person>(members.map((m) => [m.id, { id: m.id, seed: avatarSeed(m), name: m.display_name, ghost: m.user_id === null }])), [members])

  const linkedExpense = params.get('expense')
  useEffect(() => {
    if (linkedExpense) setOpenId(linkedExpense)
  }, [linkedExpense])

  const closeExpense = () => {
    setOpenId(null)
    if (params.has('expense')) {
      const next = new URLSearchParams(params)
      next.delete('expense')
      setParams(next, { replace: true })
    }
  }

  const days = useMemo(
    () => (ledger ? feedByDay(ledger.expenses, ledger.settlements) : []),
    [ledger],
  )
  const withPhotos = useMemo(
    () => new Set((ledger?.attachments ?? []).filter((a) => a.deleted_at === null).map((a) => a.expense_id)),
    [ledger],
  )
  const soloGroup = useMemo(
    () =>
      !!ledger &&
      detail.active.length <= 1 &&
      ledger.expenses.every((x) => x.deleted_at !== null || isSoloExpense(x, me.id)) &&
      ledger.settlements.every((s) => s.deleted_at !== null),
    [ledger, detail.active.length, me.id],
  )

  if (!ledger || !summaries) return null
  const trip = group.kind === 'trip' ? { start: group.trip_start_date, end: group.trip_end_date } : undefined
  const open = ledger.expenses.find((x) => x.id === openId && x.deleted_at === null) ?? null

  const remove = async (x: Expense) => {
    await setExpenseDeleted(db, x, true)
    setOpenId(null)
    toast({ message: 'Expense deleted', action: { label: 'Undo', onClick: () => void setExpenseDeleted(db, x, false) } })
  }

  const removeSettlement = async (s: Settlement) => {
    await setSettlementDeleted(db, s, true)
    setSettlement((cur) => (cur?.id === s.id ? null : cur))
    toast({ message: 'Payment deleted', action: { label: 'Undo', onClick: () => void setSettlementDeleted(db, s, false) } })
  }

  const duplicate = async (x: Expense) => {
    const id = uuidv7()
    const tpl = { ...templateOf(x), expense_date: todayISO() }
    await createExpense(db, group.id, x.base_currency, tpl, me.user_id ?? '', id)
    haptic.success()
    toast({
      message: `Duplicated “${x.title}”`,
      action: { label: 'Undo', onClick: () => void setExpenseDeleted(db, { id, group_id: group.id }, true) },
    })
  }

  if (days.length === 0) {
    return <EmptyState icon={ReceiptText} title="No expenses yet" subtitle="Add the first one with the + button." />
  }
  return (
    <div className="flex flex-col gap-6">
      <HeroCard detail={detail} summaries={summaries} />
      {days.map(([day, items]) => {
        const h = dayHeader(group, day, items)
        return (
        <section key={day} className="mx-gutter cv-auto" style={{ containIntrinsicSize: `auto ${40 + items.length * 68}px` }}>
          <div className="mb-2 flex items-baseline justify-between gap-3 px-4">
            <h2 className="text-label text-muted">{h.title}</h2>
            {h.total && <span className="text-label text-muted">{h.total}</span>}
          </div>
          <div className="overflow-hidden rounded-lg bg-surface">
            {items.map((i) => (
              <div key={itemId(i)} className={`${divider} ${itemCreated(i) > mounted.current - 1500 ? 'animate-row-in' : ''}`}>
                {i.kind === 'expense' ? (
                  <SwipeRow
                    label={i.x.title}
                    onDelete={() => void remove(i.x)}
                    leadingAction={{
                      label: 'Duplicate',
                      icon: <Copy size={18} strokeWidth={1.75} aria-hidden />,
                      tone: 'accent',
                      onAction: () => void duplicate(i.x),
                    }}
                  >
                    <ContextMenuTrigger
                      label={i.x.title}
                      subtitle={paidLine(i.x, people, me.id, userLocale())}
                      items={[
                        {
                          id: 'edit',
                          label: 'Edit',
                          icon: <Pencil size={18} strokeWidth={1.75} aria-hidden />,
                          onSelect: () => onEdit(i.x),
                        },
                        {
                          id: 'currency',
                          label: 'Change currency',
                          icon: <Coins size={18} strokeWidth={1.75} aria-hidden />,
                          onSelect: () => onEdit(i.x, undefined, undefined, 'currency'),
                        },
                        {
                          id: 'duplicate',
                          label: 'Duplicate',
                          icon: <Copy size={18} strokeWidth={1.75} aria-hidden />,
                          onSelect: () => void duplicate(i.x),
                        },
                        {
                          id: 'delete',
                          label: 'Delete',
                          icon: <Trash2 size={18} strokeWidth={1.75} aria-hidden />,
                          destructive: true,
                          onSelect: () => void remove(i.x),
                        },
                      ]}
                    >
                      <ExpenseRow
                        x={i.x}
                        people={people}
                        me={me.id}
                        categories={categories}
                        pending={pending.has(i.x.id)}
                        attachment={withPhotos.has(i.x.id)}
                        trip={trip}
                        solo={soloGroup}
                        onOpen={() => setOpenId(i.x.id)}
                      />
                    </ContextMenuTrigger>
                  </SwipeRow>
                ) : (
                  <SwipeRow label="payment" onDelete={() => void removeSettlement(i.s)}>
                    <ContextMenuTrigger
                      label={`${i.s.from_member_id === me.id ? 'You' : (people.get(i.s.from_member_id)?.name ?? 'Someone')} paid ${i.s.to_member_id === me.id ? 'you' : (people.get(i.s.to_member_id)?.name ?? 'Someone')}`}
                      subtitle={formatAmount(i.s.original_amount_minor, i.s.original_currency, { locale: userLocale() }).text}
                      items={[
                        {
                          id: 'edit',
                          label: 'Edit payment',
                          icon: <Pencil size={18} strokeWidth={1.75} aria-hidden />,
                          onSelect: () => setSettlement(i.s),
                        },
                        {
                          id: 'delete',
                          label: 'Delete payment',
                          icon: <Trash2 size={18} strokeWidth={1.75} aria-hidden />,
                          destructive: true,
                          onSelect: () => void removeSettlement(i.s),
                        },
                      ]}
                    >
                      <SettlementRow s={i.s} people={people} me={me.id} pending={pending.has(i.s.id)} onOpen={() => setSettlement(i.s)} />
                    </ContextMenuTrigger>
                  </SwipeRow>
                )}
              </div>
            ))}
          </div>
        </section>
        )
      })}
      <ExpenseDetailSheet
        x={open}
        open={open !== null && !editorOpen}
        detail={detail}
        people={people}
        categories={categories}
        attachments={ledger.attachments.filter((a) => a.expense_id === openId && a.deleted_at === null)}
        onClose={closeExpense}
        onEdit={(x, scan) => onEdit(x, scan, closeExpense)}
        onDelete={remove}
      />
      {lastSettlementRef.current !== null && (
        <SettlementSheet open={settlement !== null} onClose={() => setSettlement(null)} detail={detail} editing={settlement ?? lastSettlementRef.current} />
      )}
    </div>
  )
}

function Lines({ title, entries, people, me, currency }: { title: string; entries: Expense['payers']; people: Map<string, Person>; me: string; currency: string }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-label text-muted">{title}</h3>
      <ul className="overflow-hidden rounded-lg bg-surface-2">
        {entries.map((e) => (
          <li key={e.member_id} className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-body">
            <span className="truncate">{e.member_id === me ? 'You' : (people.get(e.member_id)?.name ?? 'Someone')}</span>
            <Amount minor={e.amount_minor} currency={currency} className="text-body-strong" />
          </li>
        ))}
      </ul>
    </section>
  )
}

function ExpenseDetailSheet({ x, open = true, detail, people, categories, attachments, onClose, onEdit, onDelete }: {
  x: Expense | null
  open?: boolean
  detail: GroupDetail
  people: Map<string, Person>
  categories: CategoryView[]
  attachments: Attachment[]
  onClose: () => void
  onEdit: (x: Expense, scan?: ScannedReceipt) => void
  onDelete: (x: Expense) => void
}) {
  const { db } = useData()
  const toast = useToast()
  const ocrEnabled = useOcrEnabled()
  const [scanning, setScanning] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const lastXRef = useRef<Expense | null>(null)
  if (x) lastXRef.current = x
  const shown = x ?? lastXRef.current
  useEffect(() => {
    setShowHistory(false)
  }, [x?.id])
  if (!shown) return null
  const cat = findCategory(categories, shown.category_id)
  const locale = userLocale()
  const foreign = shown.original_currency !== shown.base_currency
  const addPhotos = async (files: FileList | null) => {
    if (!files?.length) return
    try {
      for (const f of Array.from(files)) await addAttachment(db, shown, await compressImage(f))
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : 'Could not use that photo.' })
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  }
  const scanAttached = async () => {
    const first = attachments[0]
    if (!first) return
    if (!navigator.onLine) {
      toast({ message: "You're offline. Try Scan items when you're connected." })
      return
    }
    setScanning(true)
    try {
      // If the photo is cached locally (including offline-attached photos still
      // waiting to upload), scan its bytes directly; otherwise scan on server.
      const cached = await db.blobs.get(first.id)
      const scanned = cached
        ? await scanReceiptBlob(detail.group.id, cached.blob, shown.original_currency)
        : await scanReceiptAttachment(detail.group.id, first.id, shown.original_currency)
      onEdit(shown, scanned)
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : 'Could not scan this receipt.' })
    } finally {
      setScanning(false)
    }
  }
  return (
    <Sheet
      open={open && x !== null}
      onClose={onClose}
      title={showHistory ? 'History' : shown.title}
      detent="large"
      onBack={showHistory ? () => setShowHistory(false) : undefined}
      backLabel={`Back to ${shown.title}`}
      panelKey={showHistory ? 'history' : 'detail'}
      panelDepth={showHistory ? 1 : 0}
    >
      {showHistory ? (
        <div className="flex flex-col gap-3">
          <ActivityFeed detail={detail} entity={shown.id} />
        </div>
      ) : (
      <div className="flex flex-col gap-5">
        <div className="flex items-center gap-3">
          <CategoryTile category={cat} />
          <div className="flex min-w-0 flex-1 flex-col">
            <Amount minor={shown.original_amount_minor} currency={shown.original_currency} className="text-title" />
            <span className="text-subhead text-muted">
              {categoryDisplayName(categories, shown.category_id)} · {dayLabel(shown.expense_date)}
            </span>
          </div>
        </div>
        <p className="text-subhead text-muted">{paidLine(shown, people, detail.me.id, locale)}</p>
        {foreign && (
          <p className="text-caption text-muted">
            1 {shown.original_currency} = {rateInput(shown.fx_rate_micros, locale)} {shown.base_currency} · {formatAmount(shown.base_amount_minor, shown.base_currency, { locale }).text} locked on this expense
          </p>
        )}
        {isSoloExpense(shown, detail.me.id) ? (
          <p className="rounded-lg bg-surface-2 px-4 py-3 text-body text-muted">Personal expense · just you</p>
        ) : (
          <>
            <Lines title="Paid by" entries={shown.payers} people={people} me={detail.me.id} currency={shown.base_currency} />
            <Lines title="Split" entries={shown.shares} people={people} me={detail.me.id} currency={shown.base_currency} />
          </>
        )}
        {shown.items.length > 0 && (
          <section className="flex flex-col gap-1">
            <h3 className="text-label text-muted">Items</h3>
            <ul className="overflow-hidden rounded-lg bg-surface-2">
              {shown.items.map((it) => {
                const who =
                  it.item_type === 'item'
                    ? it.members
                        .filter((m) => m.input > 0)
                        .map((m) => {
                          const label = m.member_id === detail.me.id ? 'You' : (people.get(m.member_id)?.name ?? 'Someone')
                          return m.input > 1 ? `${m.input}× ${label}` : label
                        })
                        .join(', ')
                    : 'Distributed proportionally'
                return (
                  <li key={it.id} className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-body">
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{it.name || it.item_type}</span>
                      {who && <span className="truncate text-caption text-muted">{who}</span>}
                    </span>
                    <Amount minor={it.item_type === 'discount' ? -it.amount_minor : it.amount_minor} currency={shown.original_currency} />
                  </li>
                )
              })}
            </ul>
          </section>
        )}
        {shown.notes && <p className="whitespace-pre-wrap text-body">{shown.notes}</p>}
        <section className="flex flex-col gap-2">
          <h3 className="text-label text-muted">Photos</h3>
          {attachments.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {attachments.map((a) => (
                <Photo
                  key={a.id}
                  a={a}
                  onRemove={async () => {
                    await deleteAttachment(db, a)
                    if (a.version > 0) toast({ message: 'Photo removed', action: { label: 'Undo', onClick: () => void restoreAttachment(db, a) } })
                  }}
                />
              ))}
            </div>
          )}
          <input ref={fileRef} type="file" accept="image/*" multiple className="sr-only" aria-label="Add receipt photo" onChange={(e) => void addPhotos(e.target.files)} />
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" icon={<ImagePlus size={16} strokeWidth={1.75} aria-hidden />} onClick={() => fileRef.current?.click()}>
              Add photo
            </Button>
            {attachments.length > 0 && ocrEnabled && (
              <Button variant="secondary" size="sm" loading={scanning} icon={<ScanLine size={16} strokeWidth={1.75} aria-hidden />} onClick={() => void scanAttached()}>
                Scan items
              </Button>
            )}
          </div>
        </section>
        <div className="flex flex-col gap-2">
          <Button variant="ghost" icon={<History size={20} strokeWidth={1.75} aria-hidden />} onClick={() => setShowHistory(true)}>
            History
          </Button>
          <Button variant="destructive" icon={<Trash2 size={20} strokeWidth={1.75} aria-hidden />} onClick={() => onDelete(shown)}>
            Delete expense
          </Button>
          <Button size="lg" icon={<Pencil size={20} strokeWidth={1.75} aria-hidden />} onClick={() => onEdit(shown)}>
            Edit
          </Button>
        </div>
      </div>
      )}
    </Sheet>
  )
}

function Photo({ a, onRemove }: { a: Attachment; onRemove: () => void }): ReactNode {
  const url = useAttachmentUrl(a)
  return (
    <div className="relative aspect-square overflow-hidden rounded-md bg-surface-2">
      {url ? (
        <a href={url} target="_blank" rel="noreferrer" aria-label="Open photo">
          <img src={url} alt="Receipt" className="size-full object-cover" />
        </a>
      ) : (
        <span className="flex size-full items-center justify-center p-2 text-center text-caption text-muted">{a.version === 0 ? 'Waiting to upload' : 'Available online'}</span>
      )}
      <button type="button" className="absolute top-1 right-1 flex size-8 items-center justify-center rounded-full bg-fg/60 text-bg" aria-label="Remove photo" onClick={onRemove}>
        <X size={16} strokeWidth={1.75} aria-hidden />
      </button>
    </div>
  )
}
