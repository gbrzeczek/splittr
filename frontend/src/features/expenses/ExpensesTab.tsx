import { History, ImagePlus, Pencil, ReceiptText, Trash2, X } from 'lucide-react'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { Amount, Button, EmptyState, Sheet, useToast } from '../../components/ui'
import { useData } from '../../db/DataProvider'
import { addAttachment, deleteAttachment, restoreAttachment, setExpenseDeleted } from '../../db/mutations'
import type { Attachment, Expense, Settlement } from '../../db/types'
import { userLocale } from '../../lib/locale'
import { formatAmount, rateInput } from '../../lib/money'
import type { GroupDetail } from '../groups/queries'
import { CategoryTile, findCategory, useCategories, type CategoryView } from './categories'
import { compressImage } from './photos'
import { useAttachmentUrl, useGroupLedger } from './queries'
import { HeroCard, useSummaries } from '../summaries/HeroCard'
import { dayTotals, tripDayNumber, type TripWindow } from '../summaries/summary'
import { ExpenseRow, SettlementRow, SwipeRow, dayLabel, paidLine, type Person } from './rows'
import { SettlementSheet } from './SettlementSheet'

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
export function ExpensesTab({ detail, onEdit }: { detail: GroupDetail; onEdit: (x: Expense) => void }) {
  const { db } = useData()
  const toast = useToast()
  const ledger = useGroupLedger(detail.group.id)
  const summaries = useSummaries(detail, ledger)
  const categories = useCategories(detail.group.id)
  const [openId, setOpenId] = useState<string | null>(null)
  const [settlement, setSettlement] = useState<Settlement | null>(null)
  const mounted = useRef(Date.now())
  const { group, me, members, pending } = detail
  const people = useMemo(() => new Map<string, Person>(members.map((m) => [m.id, { id: m.id, name: m.display_name, ghost: m.user_id === null }])), [members])

  if (!ledger || !summaries) return null
  const days = feedByDay(ledger.expenses, ledger.settlements)
  const withPhotos = new Set(ledger.attachments.filter((a) => a.deleted_at === null).map((a) => a.expense_id))
  const trip = group.kind === 'trip' ? { start: group.trip_start_date, end: group.trip_end_date } : undefined
  const open = ledger.expenses.find((x) => x.id === openId) ?? null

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
            <h2 className="text-label uppercase text-muted">{h.title}</h2>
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
        detail={detail}
        people={people}
        categories={categories}
        attachments={ledger.attachments.filter((a) => a.expense_id === openId && a.deleted_at === null)}
        onClose={() => setOpenId(null)}
        onEdit={(x) => {
          setOpenId(null)
          onEdit(x)
        }}
        onDelete={remove}
      />
      <SettlementSheet open={settlement !== null} onClose={() => setSettlement(null)} detail={detail} editing={settlement} />
    </div>
  )
}

function Lines({ title, entries, people, me, currency }: { title: string; entries: Expense['payers']; people: Map<string, Person>; me: string; currency: string }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-label uppercase text-muted">{title}</h3>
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

function ExpenseDetailSheet({ x, detail, people, categories, attachments, onClose, onEdit, onDelete }: {
  x: Expense | null
  detail: GroupDetail
  people: Map<string, Person>
  categories: CategoryView[]
  attachments: Attachment[]
  onClose: () => void
  onEdit: (x: Expense) => void
  onDelete: (x: Expense) => void
}) {
  const { db } = useData()
  const toast = useToast()
  const navigate = useNavigate()
  const fileRef = useRef<HTMLInputElement>(null)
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
  return (
    <Sheet open onClose={onClose} title={x.title} detent="large">
      <div className="flex flex-col gap-5">
        <div className="flex items-center gap-3">
          <CategoryTile category={cat} />
          <div className="flex min-w-0 flex-1 flex-col">
            <Amount minor={x.original_amount_minor} currency={x.original_currency} className="text-title" />
            <span className="text-subhead text-muted">
              {cat.name} · {dayLabel(x.expense_date)}
            </span>
          </div>
        </div>
        <p className="text-subhead text-muted">{paidLine(x, people, detail.me.id, locale)}</p>
        {foreign && (
          <p className="text-caption text-muted">
            1 {x.original_currency} = {rateInput(x.fx_rate_micros, locale)} {x.base_currency} · {formatAmount(x.base_amount_minor, x.base_currency, { locale }).text} locked on this expense
          </p>
        )}
        <Lines title="Paid by" entries={x.payers} people={people} me={detail.me.id} currency={x.base_currency} />
        <Lines title="Split" entries={x.shares} people={people} me={detail.me.id} currency={x.base_currency} />
        {x.items.length > 0 && (
          <section className="flex flex-col gap-1">
            <h3 className="text-label uppercase text-muted">Items</h3>
            <ul className="overflow-hidden rounded-lg bg-surface-2">
              {x.items.map((it) => (
                <li key={it.id} className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-body">
                  <span className="truncate">{it.name || it.item_type}</span>
                  <Amount minor={it.item_type === 'discount' ? -it.amount_minor : it.amount_minor} currency={x.original_currency} />
                </li>
              ))}
            </ul>
          </section>
        )}
        {x.notes && <p className="whitespace-pre-wrap text-body">{x.notes}</p>}
        <section className="flex flex-col gap-2">
          <h3 className="text-label uppercase text-muted">Photos</h3>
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
          <Button variant="secondary" size="sm" className="self-start" icon={<ImagePlus size={16} strokeWidth={1.75} aria-hidden />} onClick={() => fileRef.current?.click()}>
            Add photo
          </Button>
        </section>
        <div className="flex flex-col gap-2">
          <Button variant="ghost" icon={<History size={20} strokeWidth={1.75} aria-hidden />} onClick={() => navigate(`/groups/${detail.group.id}/activity?entity=${x.id}`)}>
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
