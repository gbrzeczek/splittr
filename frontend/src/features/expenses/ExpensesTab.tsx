import { ChevronLeft, History, ImagePlus, Pencil, ReceiptText, ScanLine, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from '../../lib/router'
import { Amount, Button, EmptyState, Sheet, useToast } from '../../components/ui'
import { useData } from '../../db/DataProvider'
import { addAttachment, deleteAttachment, restoreAttachment, setExpenseDeleted } from '../../db/mutations'
import type { Attachment, Expense, Settlement } from '../../db/types'
import { userLocale } from '../../lib/locale'
import { formatAmount, rateInput } from '../../lib/money'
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
  onEdit: (x: Expense, scan?: ScannedReceipt, onSaved?: () => void) => void
}) {
  const { db } = useData()
  const toast = useToast()
  const ledger = useGroupLedger(detail.group.id)
  const summaries = useSummaries(detail, ledger)
  const categories = useCategories(detail.group.id)
  const [params, setParams] = useSearchParams()
  const [openId, setOpenId] = useState<string | null>(() => params.get('expense'))
  const [settlement, setSettlement] = useState<Settlement | null>(null)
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

  if (days.length === 0) {
    return <EmptyState icon={ReceiptText} title="No expenses yet" subtitle="Add the first one with the + button." />
  }
  return (
    <div className="flex flex-col gap-6">
      <HeroCard detail={detail} summaries={summaries} />
      {days.map(([day, items]) => {
        const h = dayHeader(group, day, items)
        return (
        <section key={day} className="mx-gutter">
          <div className="mb-2 flex items-baseline justify-between gap-3 px-4">
            <h2 className="text-label text-muted">{h.title}</h2>
            {h.total && <span className="text-label text-muted">{h.total}</span>}
          </div>
          <div className="overflow-hidden rounded-lg bg-surface">
            {items.map((i) => (
              <div key={itemId(i)} className={`${divider} ${itemCreated(i) > mounted.current - 1500 ? 'animate-row-in' : ''}`}>
                {i.kind === 'expense' ? (
                  <SwipeRow label={i.x.title} onDelete={() => void remove(i.x)}>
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
                  </SwipeRow>
                ) : (
                  <SettlementRow s={i.s} people={people} me={me.id} pending={pending.has(i.s.id)} onOpen={() => setSettlement(i.s)} />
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
      {settlement !== null && <SettlementSheet open onClose={() => setSettlement(null)} detail={detail} editing={settlement} />}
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
  useEffect(() => {
    setShowHistory(false)
  }, [x?.id])
  if (!x) return null
  const cat = findCategory(categories, x.category_id)
  const locale = userLocale()
  const foreign = x.original_currency !== x.base_currency
  const addPhotos = async (files: FileList | null) => {
    if (!files?.length) return
    try {
      for (const f of Array.from(files)) await addAttachment(db, x, await compressImage(f))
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
        ? await scanReceiptBlob(detail.group.id, cached.blob, x.original_currency)
        : await scanReceiptAttachment(detail.group.id, first.id, x.original_currency)
      onEdit(x, scanned)
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : 'Could not scan this receipt.' })
    } finally {
      setScanning(false)
    }
  }
  return (
    <Sheet open={open} onClose={onClose} title={showHistory ? 'History' : x.title} detent="large">
      {showHistory ? (
        <div className="flex flex-col gap-3">
          <button
            type="button"
            className="-ml-2 flex min-h-11 max-w-full items-center self-start pr-2 text-body text-link"
            aria-label={`Back to ${x.title}`}
            onClick={() => setShowHistory(false)}
          >
            <ChevronLeft size={24} strokeWidth={1.75} className="shrink-0" aria-hidden />
            <span className="truncate">{x.title}</span>
          </button>
          <ActivityFeed detail={detail} entity={x.id} />
        </div>
      ) : (
      <div className="flex flex-col gap-5">
        <div className="flex items-center gap-3">
          <CategoryTile category={cat} />
          <div className="flex min-w-0 flex-1 flex-col">
            <Amount minor={x.original_amount_minor} currency={x.original_currency} className="text-title" />
            <span className="text-subhead text-muted">
              {categoryDisplayName(categories, x.category_id)} · {dayLabel(x.expense_date)}
            </span>
          </div>
        </div>
        <p className="text-subhead text-muted">{paidLine(x, people, detail.me.id, locale)}</p>
        {foreign && (
          <p className="text-caption text-muted">
            1 {x.original_currency} = {rateInput(x.fx_rate_micros, locale)} {x.base_currency} · {formatAmount(x.base_amount_minor, x.base_currency, { locale }).text} locked on this expense
          </p>
        )}
        {isSoloExpense(x, detail.me.id) ? (
          <p className="rounded-lg bg-surface-2 px-4 py-3 text-body text-muted">Personal expense · just you</p>
        ) : (
          <>
            <Lines title="Paid by" entries={x.payers} people={people} me={detail.me.id} currency={x.base_currency} />
            <Lines title="Split" entries={x.shares} people={people} me={detail.me.id} currency={x.base_currency} />
          </>
        )}
        {x.items.length > 0 && (
          <section className="flex flex-col gap-1">
            <h3 className="text-label text-muted">Items</h3>
            <ul className="overflow-hidden rounded-lg bg-surface-2">
              {x.items.map((it) => {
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
                    <Amount minor={it.item_type === 'discount' ? -it.amount_minor : it.amount_minor} currency={x.original_currency} />
                  </li>
                )
              })}
            </ul>
          </section>
        )}
        {x.notes && <p className="whitespace-pre-wrap text-body">{x.notes}</p>}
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
          <Button variant="destructive" icon={<Trash2 size={20} strokeWidth={1.75} aria-hidden />} onClick={() => onDelete(x)}>
            Delete expense
          </Button>
          <Button size="lg" icon={<Pencil size={20} strokeWidth={1.75} aria-hidden />} onClick={() => onEdit(x)}>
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
