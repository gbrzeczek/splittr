import { CalendarDays, ChevronDown, Coins, Image as ImageIcon, ImagePlus, NotebookPen, Plus, Repeat as RepeatIcon, ScanLine, Tag, Users, Wallet, X } from 'lucide-react'
import { Children, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Avatar, Button, Chip, MenuSelect, Sheet, TextField, cx, useToast } from '../../components/ui'
import { useData } from '../../db/DataProvider'
import { computeAmounts, templateOf } from '../../db/expense'
import { addAttachment, createCategory, createExpense, createRecurring, updateExpense } from '../../db/mutations'
import type { Cadence, Expense, ExpenseTemplate } from '../../db/types'
import { uuidv7 } from '../../db/uuid'
import { minorUnits } from '../../ledger'
import { ApiError } from '../../lib/api'
import { todayISO } from '../../lib/dates'
import { COMMON_CURRENCIES, currencyName, userLocale } from '../../lib/locale'
import { amountInput, decimalSeparator, formatAmount, parseAmount, rateInput } from '../../lib/money'
import { haptic, prefersReducedMotion } from '../../lib/platform'
import { useAuth } from '../auth/AuthProvider'
import type { GroupDetail } from '../groups/queries'
import { applyScannedReceipt, scanReceiptBlob, useOcrEnabled, type ScannedReceipt } from '../receipts/scan'
import { suggestCategory, useCategoryHistory } from './autocategorize'
import { CategoryTile, categoryDisplayName, findCategory, topLevelCategories, useCategories } from './categories'
import { CategoryForm } from './CategoryForm'
import { CategoryPicker } from './CategoryPicker'
import { useReusableCategories } from './recentCategories'
import { clearDraft, loadDraft, saveDraft } from './draftStore'
import { buildTemplate, draftFromExpense, evenHint, fxRate, keypadInput, newDraft, newItem, type Draft, type DraftErrors } from './draft'
import { Keypad } from './Keypad'
import { compressImage } from './photos'
import { useFx } from './queries'
import { occurrence } from './recurring'
import type { Person } from './rows'
import { SplitSection } from './SplitSection'
import { avatarSeed } from '../../lib/avatar'

type Panel = 'main' | 'payer' | 'people' | 'currency' | 'date' | 'category' | 'new-category'

const SPLIT_KEYS = ['original_amount_minor', 'original_currency', 'fx_rate_micros', 'payer_split_mode', 'payers', 'expense_split_mode', 'shares', 'items'] as const

const dateFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
const dateYearFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
function dateChip(d: string): string {
  const today = todayISO()
  if (d === today) return 'Today'
  const y = new Date()
  y.setDate(y.getDate() - 1)
  if (d === todayISO(y)) return 'Yesterday'
  const [yy, mm, dd] = d.split('-').map(Number)
  return (d.slice(0, 4) === today.slice(0, 4) ? dateFmt : dateYearFmt).format(Date.UTC(yy, mm - 1, dd))
}

/**
 * Quick Add (DESIGN.md §7.12) and the full split editor in one sheet. New
 * expenses start on the keypad; "More options" (or editing) shows the full
 * form. Saving writes to Dexie and the outbox at once and closes.
 */
export function ExpenseSheet({ open, onClose, onSaved, detail, editing, initialScan, sharedPhoto, focus }: {
  open: boolean
  onClose: () => void
  /** Called right before onClose when an expense is created or saved (not on cancel/discard). */
  onSaved?: () => void
  detail: GroupDetail
  editing?: Expense | null
  /** Optional OCR result (e.g. from scanning an existing expense's attached photo). */
  initialScan?: ScannedReceipt | null
  /** A receipt photo shared from another app: attached, and scanned when possible. */
  sharedPhoto?: Blob | null
  /** Open an edit straight on one picker (e.g. "Change currency" from the context menu), saving from there. */
  focus?: 'currency' | null
}) {
  const { db } = useData()
  const { me: account } = useAuth()
  const toast = useToast()
  const fx = useFx()
  const ocrEnabled = useOcrEnabled()
  const categories = useCategories(detail.group.id)
  const reusableCategories = useReusableCategories(detail.group.id)
  const categoryHistory = useCategoryHistory(detail.group.id, open)
  const { group, me, active, members } = detail
  // New expenses count in the group's currency; an edited one keeps its own.
  const base = editing?.base_currency ?? group.default_currency
  const locale = userLocale()

  // Rows: active members, plus anyone an edited expense already involves.
  const people: Person[] = useMemo(() => {
    const ids = new Set(active.map((m) => m.id))
    if (editing) for (const e of [...editing.payers, ...editing.shares]) ids.add(e.member_id)
    return members.filter((m) => ids.has(m.id) && m.deleted_at === null).map((m) => ({ id: m.id, seed: avatarSeed(m), name: m.id === me.id ? `${m.display_name} (you)` : m.display_name, ghost: m.user_id === null }))
  }, [active, members, editing, me.id])
  const order = people.map((p) => p.id)
  const isSoloGroup = people.length === 1

  const onlyLines = (ids: string[]) => Object.fromEntries(order.map((m) => [m, { on: ids.includes(m), text: '' }]))

  const fresh = (): Draft => {
    if (editing) {
      const baseDraft = draftFromExpense(editing, order, locale)
      if (!isSoloGroup) return baseDraft
      // In a 1-person group there is only one payer/participant; keep even mode
      // (unless itemized) so editing the amount never hits a stale split mismatch.
      return {
        ...baseDraft,
        payerMode: 'even',
        payers: onlyLines(order),
        shareMode: baseDraft.shareMode === 'items' ? 'items' : 'even',
        shares: onlyLines(order),
      }
    }
    const defaults = group.default_split_member_ids.filter((id) => active.some((m) => m.id === id))
    return newDraft({ memberIds: order, me: me.id, participants: defaults.length ? defaults : order, currency: base, date: todayISO() })
  }
  const [d, setD] = useState<Draft>(fresh)
  const [panel, setPanel] = useState<Panel>('main')
  const [newCatParent, setNewCatParent] = useState<string | null>(null)
  const [full, setFull] = useState(!!editing || !!initialScan)
  const [payersOpen, setPayersOpen] = useState(false)
  const [tried, setTried] = useState(false)
  const [photos, setPhotos] = useState<Blob[]>([])
  const [scanning, setScanning] = useState(false)
  const [scanNote, setScanNote] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const scanFileRef = useRef<HTMLInputElement>(null)
  const amountRef = useRef<HTMLParagraphElement>(null)
  const amountSwipeRef = useRef<{ id: number; startX: number; startY: number; triggered: boolean } | null>(null)
  const [initial, setInitial] = useState('')

  useEffect(() => {
    if (!open) return
    const baseDraft = fresh()
    // A draft saved before iOS evicted the app picks up where it was.
    const stored = !initialScan && !sharedPhoto ? loadDraft(group.id) : null
    const resumed = stored && stored.editingId === (editing?.id ?? null) ? stored : null
    const nextDraft = resumed ? resumed.draft : initialScan ? applyScannedReceipt(baseDraft, initialScan, locale) : baseDraft
    setD(nextDraft)
    setInitial(resumed ? resumed.initial : JSON.stringify(baseDraft))
    setPanel('main')
    setNewCatParent(null)
    setFull(resumed ? resumed.full : !!editing || !!initialScan)
    setPayersOpen(false)
    if (!resumed && editing && focus === 'currency') setPanel('currency')
    setTried(false)
    setPhotos([])
    setScanning(false)
    setScanNote(
      initialScan
        ? initialScan.items.length > 0
          ? `Found ${initialScan.items.filter((i) => i.item_type === 'item').length} item(s). Tap who had each one, or hold for quantities.`
          : "Couldn't read line items from that photo. Enter them below or switch split mode."
        : null,
    )
    if (sharedPhoto) void onScanFile([sharedPhoto])
  }, [open, editing?.id, initialScan, sharedPhoto, focus]) // fresh() reads the current props

  // Auto-fill the exchange rate from the cached ECB table until edited.
  useEffect(() => {
    if (d.currency === base || d.rateEdited) return
    const r = fxRate(fx, d.currency, base)
    const text = r ? rateInput(r, locale) : ''
    if (text !== d.rate) setD((cur) => ({ ...cur, rate: text }))
  }, [d.currency, d.rateEdited, fx, base]) // d.rate compared inside

  // Auto-fill the category from the title (and scanned items) until edited.
  const itemNamesKey = d.shareMode === 'items' ? d.items.map((i) => i.name).join('\n') : ''
  useEffect(() => {
    if (!open || d.categoryEdited) return
    const suggested = suggestCategory({
      title: d.title,
      itemNames: d.shareMode === 'items' ? d.items.map((i) => i.name) : undefined,
      groupId: group.id,
      groupKind: group.kind,
      categories,
      history: categoryHistory,
    })
    if (suggested !== d.categoryId) setD((cur) => (cur.categoryEdited ? cur : { ...cur, categoryId: suggested }))
  }, [open, d.title, itemNamesKey, d.shareMode, d.categoryEdited, d.categoryId, group.id, group.kind, categories, categoryHistory])

  const cat = findCategory(categories, d.categoryId)
  const { template, errors } = buildTemplate(d, order, base, cat.name, locale)
  const shown: DraftErrors = tried ? errors : {}
  const total = parseAmount(d.amount, d.currency, locale)
  const dirty = JSON.stringify(d) !== initial || photos.length > 0

  // Keep the open form resumable across an iOS eviction; forget it once closed.
  const draftJson = JSON.stringify(d)
  useEffect(() => {
    if (!open) {
      clearDraft()
      return
    }
    if (!initial) return
    if (draftJson !== initial) saveDraft({ groupId: group.id, editingId: editing?.id ?? null, draft: d, initial, full })
    else clearDraft()
  }, [open, draftJson, initial, full, group.id, editing?.id]) // d is captured via draftJson

  // Per-member amounts in the original currency for the row previews.
  const preview = useMemo(() => {
    if (!template) return { payers: null, shares: null }
    try {
      const r = computeAmounts({ ...template, id: editing?.id ?? 'preview', base_currency: template.original_currency })
      return { payers: new Map(r.payers.map((p) => [p.member_id, p.amount_minor])), shares: new Map(r.shares.map((s) => [s.member_id, s.amount_minor])) }
    } catch {
      return { payers: null, shares: null }
    }
  }, [template ? JSON.stringify(template) : '', editing?.id]) // template is rebuilt every render

  const set = (patch: Partial<Draft>) => setD((cur) => ({ ...cur, ...patch }))
  const onKey = (k: string) => set({ amount: k === 'clear' ? '' : keypadInput(d.amount, k, d.currency) })
  // The amount before the last keypad press, so a press that turns into a swipe can be taken back.
  const amountBeforePad = useRef<string | null>(null)
  const onPadKey = (k: string) => {
    amountBeforePad.current = d.amount
    onKey(k)
  }
  const onPadRevert = () => {
    const before = amountBeforePad.current
    amountBeforePad.current = null
    if (before !== null) set({ amount: before })
  }

  const save = async () => {
    setTried(true)
    if (!template) return
    if (editing) {
      const before = templateOf(editing)
      const patch: Partial<ExpenseTemplate> = {}
      for (const k of Object.keys(template) as Array<keyof ExpenseTemplate>) {
        if (JSON.stringify(template[k]) !== JSON.stringify(before[k])) (patch as Record<string, unknown>)[k] = template[k]
      }
      // Split fields travel together so the server never merges halves.
      if (SPLIT_KEYS.some((k) => k in patch)) for (const k of SPLIT_KEYS) (patch as Record<string, unknown>)[k] = template[k]
      if (Object.keys(patch).length) await updateExpense(db, editing, patch)
      for (const p of photos) await addAttachment(db, editing, p)
      haptic.success()
      onSaved?.()
      onClose()
      return
    }
    const id = uuidv7()
    await createExpense(db, group.id, base, template, account?.id ?? '', id)
    for (const p of photos) await addAttachment(db, { id, group_id: group.id }, p)
    haptic.success()
    if (d.repeat !== 'never') {
      await createRecurring(db, group.id, base, { cadence: d.repeat, start_date: occurrence(d.date, d.repeat, 1), template })
      toast({ message: `${template.title} repeats ${d.repeat === 'weekly' ? 'every week' : d.repeat === 'monthly' ? 'every month' : 'every year'}` })
    }
    onSaved?.()
    onClose()
  }

  const onPhoto = async (files: FileList | null) => {
    if (!files?.length) return
    try {
      const out: Blob[] = []
      for (const f of Array.from(files)) out.push(await compressImage(f))
      setPhotos((cur) => [...cur, ...out].slice(0, 10))
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : 'Could not use that photo.' })
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const onScanFile = async (files: FileList | Blob[] | null) => {
    const file = files?.[0]
    if (!file) return
    if (scanFileRef.current) scanFileRef.current.value = ''
    let compressed: Blob
    try {
      compressed = await compressImage(file)
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : 'Could not use that photo.' })
      return
    }
    // Always keep the receipt photo attached even when offline or if OCR finds nothing.
    setPhotos((cur) => [...cur, compressed].slice(0, 10))
    if (!ocrEnabled) return
    if (!navigator.onLine) {
      toast({ message: 'Photo attached. Save now and tap Scan items once you’re back online.' })
      return
    }
    setScanning(true)
    setScanNote(null)
    try {
      const scanned = await scanReceiptBlob(group.id, compressed, d.currency)
      setD((cur) => applyScannedReceipt(cur, scanned, locale))
      setFull(true)
      setPanel('main')
      const itemCount = scanned.items.filter((i) => i.item_type === 'item').length
      setScanNote(
        itemCount > 0
          ? `Found ${itemCount} item${itemCount === 1 ? '' : 's'}. Tap who had each one, or hold for quantities.`
          : "Couldn't read line items from this photo. Enter them below or switch split mode.",
      )
    } catch (e) {
      if (e instanceof ApiError && e.code === 'offline') {
        toast({ message: 'Photo attached. Save now and tap Scan items once you’re back online.' })
      } else {
        const msg = e instanceof Error ? e.message : 'Could not scan this receipt.'
        toast({ message: `${msg} Photo attached.` })
      }
    } finally {
      setScanning(false)
    }
  }

  // Keyboard entry on the keypad view (desktop, hardware keyboards).
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (full || panel !== 'main' || (e.target as HTMLElement).tagName === 'INPUT') return
    if (/^\d$/.test(e.key)) onKey(e.key)
    else if (e.key === '.' || e.key === ',') onKey('.')
    else if (e.key === 'Backspace') onKey('back')
    else return
    e.preventDefault()
  }

  const payersOn = order.filter((id) => d.payers[id]?.on)
  const sharesOn = order.filter((id) => d.shares[id]?.on)
  const personName = (id: string) => people.find((p) => p.id === id)?.name.replace(/ \(you\)$/, '') ?? 'nobody'
  const soloShareLabel = sharesOn.length === 1 ? (sharesOn[0] === me.id ? 'Just me' : `Just ${personName(sharesOn[0])}`) : undefined
  const payerChip =
    d.payerMode !== 'even' || payersOn.length > 1
      ? `Paid by ${payersOn.length} people`
      : payersOn[0] === me.id
        ? 'Paid by me'
        : `Paid by ${personName(payersOn[0])}`
  const splitChip =
    d.shareMode === 'even'
      ? (soloShareLabel ?? `Evenly · ${sharesOn.length}`)
      : { exact: 'Exact amounts', percent: 'By percent', shares: 'By shares', items: 'By items' }[d.shareMode]
  const payerShort =
    d.payerMode !== 'even' || payersOn.length > 1 ? `${payersOn.length} people` : payersOn[0] === me.id ? 'Me' : personName(payersOn[0])
  const splitShort =
    d.shareMode === 'even'
      ? (soloShareLabel ?? `Equal · ${sharesOn.length}`)
      : { exact: 'Exact', percent: 'Percent', shares: 'Shares', items: 'Items' }[d.shareMode]
  const justMePaid = d.payerMode === 'even' && payersOn.length === 1 && payersOn[0] === me.id
  const justMeSplit = d.shareMode === 'even' && sharesOn.length === 1 && sharesOn[0] === me.id
  const everyoneSplit = d.shareMode === 'even' && sharesOn.length === order.length

  const title = editing ? 'Edit expense' : 'New expense'
  const photoButton = (
    <>
      <input ref={fileRef} type="file" accept="image/*" multiple className="sr-only" aria-label="Attach receipt photo" onChange={(e) => void onPhoto(e.target.files)} />
      <Button variant="ghost" size="sm" icon={<ImagePlus size={16} strokeWidth={1.75} aria-hidden />} onClick={() => fileRef.current?.click()}>
        {photos.length ? `${photos.length} photo${photos.length > 1 ? 's' : ''} attached` : 'Attach photo'}
      </Button>
    </>
  )

  const sym = formatAmount(0, d.currency, { locale }).parts
  const symIdx = sym.findIndex((p) => p.type === 'symbol')
  const symFirst = symIdx === 0
  const symbol = symIdx >= 0 ? sym[symIdx].value : d.currency
  const prefixSep = symFirst && sym[1]?.type === 'literal' ? sym[1].value : ''
  const suffixSep = !symFirst ? (symIdx > 0 && sym[symIdx - 1]?.type === 'literal' ? sym[symIdx - 1].value : '\u00a0') : ''
  const categoryRow = (
    <button
      type="button"
      className="press flex w-full items-center gap-3 px-4 py-3 text-left"
      onClick={() => setPanel('category')}
      aria-label={`Category ${d.categoryId ? cat.name : 'none'}`}
    >
      {d.categoryId ? (
        <CategoryTile category={cat} size={32} />
      ) : (
        <span className="flex size-8 shrink-0 items-center justify-center">
          <Tag size={22} strokeWidth={1.75} className="text-muted" aria-hidden />
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-label text-muted">Category</span>
        <span className="flex min-w-0 items-center gap-0.5 text-body-strong text-fg">
          <span className="truncate">{d.categoryId ? categoryDisplayName(categories, d.categoryId) : 'None'}</span>
          <ChevronDown size={13} strokeWidth={2.25} className="shrink-0 text-muted" aria-hidden />
        </span>
      </span>
    </button>
  )
  const currencyField: DefaultField = { key: 'currency', icon: Coins, label: 'Currency', value: d.currency, aria: `Currency ${d.currency}`, onClick: () => setPanel('currency') }
  const dateField: DefaultField = { key: 'date', icon: CalendarDays, label: 'Date', value: dateChip(d.date), aria: `Date ${dateChip(d.date)}`, onClick: () => setPanel('date') }
  // Paid by collapses to one row while a single person paid the whole amount (the usual case).
  const payersSimple = d.payerMode === 'even' && payersOn.length === 1
  const showPayers = payersOpen || !payersSimple

  let body: ReactNode
  if (panel !== 'main') {
    body = (
      <PanelFrame>
        {panel === 'payer' && (
          <ChoiceList
            label="Who paid?"
            options={people.map((p) => ({ value: p.id, label: p.name }))}
            value={payersOn.length === 1 && d.payerMode === 'even' ? payersOn[0] : null}
            onChange={(id) => {
              const payers = Object.fromEntries(order.map((m) => [m, { on: m === id, text: '' }]))
              set({ payers, payerMode: 'even' })
              setPanel('main')
            }}
            footer={
              !isSoloGroup ? (
                <Button variant="ghost" onClick={() => { setFull(true); setPayersOpen(true); setPanel('main') }}>
                  Several people paid
                </Button>
              ) : undefined
            }
          />
        )}
        {panel === 'people' && (
          <div className="flex flex-col gap-3">
            <p className="text-subhead text-muted">Split evenly between</p>
            {!isSoloGroup && (
              <div className="flex flex-wrap gap-2">
                <Chip active={justMeSplit} aria-pressed={justMeSplit} onClick={() => set({ shareMode: 'even', shares: onlyLines([me.id]) })}>
                  Just me
                </Chip>
                <Chip active={everyoneSplit} aria-pressed={everyoneSplit} onClick={() => set({ shareMode: 'even', shares: onlyLines(order) })}>
                  Everyone
                </Chip>
              </div>
            )}
            <div className="overflow-hidden rounded-lg bg-surface-2">
              {people.map((p) => (
                <label key={p.id} className="flex min-h-11 cursor-pointer items-center gap-3 px-4 py-2">
                  <input
                    type="checkbox"
                    className="size-5 accent-[var(--accent)]"
                    checked={!!d.shares[p.id]?.on}
                    onChange={(e) => set({ shareMode: 'even', shares: { ...d.shares, [p.id]: { on: e.target.checked, text: '' } } })}
                  />
                  <span className="text-body">{p.name}</span>
                </label>
              ))}
            </div>
            {!isSoloGroup && (
              <Button variant="ghost" onClick={() => { setFull(true); setPanel('main') }}>
                Split unevenly
              </Button>
            )}
            <Button size="lg" onClick={() => setPanel('main')} disabled={sharesOn.length === 0}>
              Done
            </Button>
          </div>
        )}
        {panel === 'currency' && (
          <CurrencyPanel
            d={d}
            base={base}
            fxDate={fx?.date}
            known={fx ? Object.keys(fx.rates) : []}
            onChange={(patch) => set(patch)}
            doneLabel={focus === 'currency' && editing ? 'Save' : 'Done'}
            onDone={() => {
              if (!(focus === 'currency' && editing)) {
                setPanel('main')
                return
              }
              // Saving straight from the picker; anything the new currency made
              // invalid (an amount with too many decimals, a missing rate) is
              // shown in the full editor.
              if (template) void save()
              else {
                setTried(true)
                setPanel('main')
              }
            }}
            rateError={shown.rate}
            template={template}
          />
        )}
        {panel === 'date' && (
          <div className="flex flex-col gap-4">
            <TextField label="Date" type="date" value={d.date} onChange={(e) => e.target.value && set({ date: e.target.value })} />
            <div className="flex gap-2">
              <Chip active={d.date === todayISO()} onClick={() => { set({ date: todayISO() }); setPanel('main') }}>
                Today
              </Chip>
              <Chip
                onClick={() => {
                  const y = new Date()
                  y.setDate(y.getDate() - 1)
                  set({ date: todayISO(y) })
                  setPanel('main')
                }}
              >
                Yesterday
              </Chip>
            </div>
            <Button size="lg" onClick={() => setPanel('main')}>
              Done
            </Button>
          </div>
        )}
        {panel === 'category' && (
          <CategoryPicker
            categories={categories}
            reusable={reusableCategories}
            value={d.categoryId}
            onChange={(id) => {
              set({ categoryId: id, categoryEdited: true })
              setPanel('main')
            }}
            onNewCategory={(parentId) => {
              setNewCatParent(parentId)
              setPanel('new-category')
            }}
            onReuseCategory={async (item) => {
              const id = await createCategory(db, group.id, {
                name: item.name,
                icon: item.icon,
                color: item.color,
                parent_id: item.parent_id,
              })
              set({ categoryId: id, categoryEdited: true })
              toast({ message: `Added ${item.name} to this group` })
              setPanel('main')
            }}
          />
        )}
        {panel === 'new-category' && (
          <CategoryForm
            key={newCatParent ?? 'top'}
            defaultParentId={newCatParent}
            parents={topLevelCategories(categories)}
            submitLabel="Add category"
            onDone={async (v) => {
              const id = await createCategory(db, group.id, v)
              set({ categoryId: id, categoryEdited: true })
              setPanel('main')
            }}
          />
        )}
      </PanelFrame>
    )
  } else if (!full) {
    const typed = (d.amount || '0').replace('.', decimalSeparator(locale))
    body = (
      <div className="flex flex-col gap-3" onKeyDown={onKeyDown}>
        <input
          className="h-11 w-full rounded-md bg-surface-2 px-3 text-input text-fg outline-none placeholder:text-muted focus:ring-2 focus:ring-accent"
          placeholder="What was it for?"
          aria-label="What was it for?"
          autoCapitalize="sentences"
          enterKeyHint="done"
          value={d.title}
          maxLength={120}
          onChange={(e) => set({ title: e.target.value })}
        />
        <p
          ref={amountRef}
          className="cursor-ew-resize text-center text-amount-entry tabular-nums select-none touch-pan-y"
          aria-live="polite"
          aria-label={`Amount ${total ? formatAmount(total, d.currency, { locale }).spoken : 'zero'}`}
          onPointerDown={(e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return
            if (!d.amount) return
            amountSwipeRef.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, triggered: false }
            e.currentTarget.setPointerCapture?.(e.pointerId)
          }}
          onPointerMove={(e) => {
            const g = amountSwipeRef.current
            if (!g || g.id !== e.pointerId || g.triggered) return
            const dx = e.clientX - g.startX
            const dy = e.clientY - g.startY
            if (Math.abs(dy) > 16 && Math.abs(dy) > Math.abs(dx)) {
              amountSwipeRef.current = null
              if (amountRef.current) {
                amountRef.current.style.transition = 'transform 160ms var(--ease-thumb)'
                amountRef.current.style.transform = ''
              }
              return
            }
            if (Math.abs(dx) > 6 && !prefersReducedMotion() && amountRef.current) {
              const clamped = Math.max(-14, Math.min(14, dx * 0.35))
              amountRef.current.style.transition = 'none'
              amountRef.current.style.transform = `translate3d(${clamped}px, 0, 0)`
            }
            if (Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy) * 1.2) {
              g.triggered = true
              haptic.tick()
              onKey('back')
              if (amountRef.current) {
                amountRef.current.style.transition = 'transform 180ms var(--ease-spring)'
                amountRef.current.style.transform = ''
              }
            }
          }}
          onPointerUp={(e) => {
            if (amountSwipeRef.current?.id !== e.pointerId) return
            amountSwipeRef.current = null
            if (amountRef.current) {
              amountRef.current.style.transition = 'transform 160ms var(--ease-thumb)'
              amountRef.current.style.transform = ''
            }
          }}
          onPointerCancel={(e) => {
            if (amountSwipeRef.current?.id !== e.pointerId) return
            amountSwipeRef.current = null
            if (amountRef.current) {
              amountRef.current.style.transition = 'transform 160ms var(--ease-thumb)'
              amountRef.current.style.transform = ''
            }
          }}
        >
          {symFirst && `${symbol}${prefixSep}`}
          {typed}
          {!symFirst && `${suffixSep}${symbol}`}
        </p>
        <p className="-mt-2 text-center text-caption text-muted">
          {d.shareMode === 'even' ? evenHint(total, sharesOn.length, d.currency, locale, isSoloGroup ? 'Just you' : soloShareLabel) : splitChip}
          {d.currency !== base && template && ` · ${formatAmount(computeAmounts({ ...template, id: 'p', base_currency: base }).base_amount_minor, base, { locale }).text}`}
        </p>
        {(shown.payers || shown.shares || shown.rate) && (
          <p className="text-center text-caption text-negative" role="alert">
            {shown.rate ?? shown.payers ?? shown.shares}
          </p>
        )}
        <DefaultsCard
          fields={[
            ...(!isSoloGroup ? [{ key: 'payer', icon: Wallet, label: 'Paid by', value: payerShort, aria: payerChip, onClick: () => setPanel('payer') }] : []),
            ...(!isSoloGroup || d.shareMode === 'items'
              ? [{ key: 'split', icon: Users, label: 'Split', value: splitShort, aria: splitChip, onClick: () => (d.shareMode === 'even' ? setPanel('people') : setFull(true)) }]
              : []),
            currencyField,
            dateField,
          ]}
          category={categoryRow}
        />
        <div className="flex items-center justify-between">
          <Button variant="ghost" size="sm" onClick={() => setFull(true)}>
            More options
          </Button>
          {photoButton}
        </div>
        <Keypad currency={d.currency} onKey={onPadKey} onRevert={onPadRevert} />
        <Button size="lg" onClick={save} disabled={!total || total <= 0}>
          Add expense
        </Button>
      </div>
    )
  } else {
    body = (
      <form
        className="flex flex-col gap-5"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        {scanNote && (
          <p className="rounded-md bg-accent-soft px-3 py-2 text-caption text-on-accent-soft" role="status">
            {scanNote}
          </p>
        )}
        <input
          className="h-11 w-full rounded-md bg-surface-2 px-3 text-input text-fg outline-none placeholder:text-muted focus:ring-2 focus:ring-accent"
          placeholder="What was it for?"
          aria-label="Title"
          autoCapitalize="sentences"
          enterKeyHint="next"
          value={d.title}
          maxLength={120}
          onChange={(e) => set({ title: e.target.value })}
        />
        <div className="-my-1 flex flex-col items-center">
          <label className="flex max-w-full items-baseline justify-center text-amount-entry tabular-nums">
            {symFirst && <span aria-hidden>{symbol + prefixSep}</span>}
            <input
              className={cx(
                'min-w-[1ch] bg-transparent text-amount-entry tabular-nums text-fg caret-accent outline-none placeholder:text-muted',
                symFirst ? 'text-left' : 'text-right',
              )}
              // Sized to the typed digits so the symbol sits right against them, as on the Quick Add readout.
              style={{ width: `${Math.max(1, (d.amount || '0').length) + 0.15}ch` }}
              inputMode={minorUnits(d.currency) ? 'decimal' : 'numeric'}
              placeholder="0"
              aria-label={`Amount (${d.currency})`}
              aria-invalid={!!shown.amount}
              value={d.amount}
              onChange={(e) => set({ amount: e.target.value })}
            />
            {!symFirst && <span aria-hidden>{suffixSep + symbol}</span>}
          </label>
          {shown.amount && (
            <p className="text-caption text-negative" role="alert">
              {shown.amount}
            </p>
          )}
        </div>
        {d.currency !== base && <RateField d={d} base={base} fxDate={fx?.date} onChange={set} error={shown.rate} template={template} />}
        <DefaultsCard fields={[currencyField, dateField]} category={categoryRow} />
        {isSoloGroup ? (
          d.shareMode === 'items' ? (
            <SplitSection
              title="Items"
              modes={['items']}
              mode="items"
              onMode={() => {}}
              lines={d.shares}
              onLines={(shares) => set({ shares })}
              people={people}
              currency={d.currency}
              total={total}
              preview={preview.shares}
              error={shown.items}
              quickActions={[
                {
                  label: 'Simple amount',
                  active: false,
                  onClick: () => set({ shareMode: 'even', shares: onlyLines(order) }),
                },
              ]}
              items={d.items}
              onItems={(items) => set({ items })}
              onSyncTotal={(minor) => set({ amount: amountInput(minor, d.currency, locale) })}
              onScanReceipt={ocrEnabled ? () => scanFileRef.current?.click() : undefined}
              scanning={scanning}
            />
          ) : (
            <div className="flex items-center justify-between gap-2">
              <span className="text-subhead text-muted">Personal expense · just you</span>
              <Button
                variant="ghost"
                size="sm"
                className="-mr-3.5"
                onClick={() =>
                  set({
                    shareMode: 'items',
                    items: d.items.length ? d.items : [newItem('item', { [me.id]: 1 })],
                  })
                }
              >
                Itemize receipt
              </Button>
            </div>
          )
        ) : (
          <>
            {showPayers ? (
              <SplitSection
                title="Paid by"
                modes={['even', 'exact', 'percent', 'shares']}
                mode={d.payerMode}
                onMode={(payerMode) => set({ payerMode })}
                lines={d.payers}
                onLines={(payers) => set({ payers })}
                people={people}
                currency={d.currency}
                total={total}
                preview={preview.payers}
                error={shown.payers}
                quickActions={[
                  {
                    label: 'Just me',
                    active: justMePaid,
                    onClick: () => set({ payerMode: 'even', payers: onlyLines([me.id]) }),
                  },
                ]}
              />
            ) : (
              <section className="flex flex-col gap-2" aria-label="Paid by">
                <h3 className="px-1 text-label text-muted">Paid by</h3>
                <button
                  type="button"
                  className="press flex min-h-13 items-center gap-3 rounded-lg bg-surface-2 px-4 py-2 text-left"
                  aria-label={`Paid by ${payersOn[0] === me.id ? 'me' : personName(payersOn[0])}, change`}
                  aria-expanded={false}
                  onClick={() => setPayersOpen(true)}
                >
                  {(() => {
                    const p = people.find((x) => x.id === payersOn[0])
                    return p ? <Avatar seed={p.seed} name={p.name.replace(/ \(you\)$/, '')} ghost={p.ghost} size={32} /> : null
                  })()}
                  <span className="min-w-0 flex-1 truncate text-body text-fg">
                    {payersOn[0] === me.id ? 'Me' : personName(payersOn[0])}
                  </span>
                  {!!total && total > 0 && <span className="shrink-0 text-body text-muted tabular-nums">{formatAmount(total, d.currency, { locale }).text}</span>}
                  <ChevronDown size={16} strokeWidth={2.25} className="shrink-0 text-muted" aria-hidden />
                </button>
              </section>
            )}
            <SplitSection
              title="Split"
              modes={['even', 'exact', 'percent', 'shares', 'items']}
              mode={d.shareMode}
              onMode={(shareMode) => set({ shareMode })}
              lines={d.shares}
              onLines={(shares) => set({ shares })}
              people={people}
              currency={d.currency}
              total={total}
              preview={preview.shares}
              error={shown.shares ?? shown.items}
              quickActions={[
                {
                  label: 'Just me',
                  active: justMeSplit,
                  onClick: () => set({ shareMode: 'even', shares: onlyLines([me.id]) }),
                },
                {
                  label: 'Everyone',
                  active: everyoneSplit,
                  onClick: () => set({ shareMode: 'even', shares: onlyLines(order) }),
                },
              ]}
              items={d.items}
              onItems={(items) => set({ items })}
              onSyncTotal={(minor) => set({ amount: amountInput(minor, d.currency, locale) })}
              onScanReceipt={ocrEnabled ? () => scanFileRef.current?.click() : undefined}
              scanning={scanning}
            />
          </>
        )}
        <ExtrasCard>
          <label className="flex min-h-13 items-start gap-3 px-4 py-3.5">
            <NotebookPen size={20} strokeWidth={1.75} className="mt-px shrink-0 text-muted" aria-hidden />
            <AutoGrowTextarea
              aria-label="Notes"
              placeholder="Add a note"
              value={d.notes}
              maxLength={1000}
              onChange={(notes) => set({ notes })}
            />
          </label>
          {!editing && (
            <div className="flex min-h-13 items-center gap-3 px-4 py-2">
              <RepeatIcon size={20} strokeWidth={1.75} className="shrink-0 text-muted" aria-hidden />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-body text-fg">Repeat</span>
                {d.repeat !== 'never' && <span className="text-subhead text-muted">Next one on {dateChip(occurrence(d.date, d.repeat, 1))}</span>}
              </span>
              <MenuSelect<Cadence | 'never'>
                label="Repeat"
                align="right"
                value={d.repeat}
                onChange={(repeat) => set({ repeat })}
                options={[
                  { value: 'never', label: 'Never' },
                  { value: 'weekly', label: 'Weekly' },
                  { value: 'monthly', label: 'Monthly' },
                  { value: 'yearly', label: 'Yearly' },
                ]}
              />
            </div>
          )}
          <div className="flex min-h-13 flex-col gap-3 px-4 py-2">
            <div className="flex min-h-9 items-center gap-3">
              <ImageIcon size={20} strokeWidth={1.75} className="shrink-0 text-muted" aria-hidden />
              <span className="flex-1 text-body text-fg">Photos</span>
              <input ref={fileRef} type="file" accept="image/*" multiple className="sr-only" aria-label="Attach receipt photo" onChange={(e) => void onPhoto(e.target.files)} />
              {photos.length === 0 && (
                <button type="button" aria-label="Add photo" className="press -my-2 flex min-h-11 items-center gap-0.5 text-body-strong text-link" onClick={() => fileRef.current?.click()}>
                  Add
                  <Plus size={16} strokeWidth={2.25} aria-hidden />
                </button>
              )}
            </div>
            {photos.length > 0 && (
              <div className="flex flex-wrap gap-2 pb-1 pl-8">
                {photos.map((blob, i) => (
                  <PhotoThumb key={i} blob={blob} index={i} onRemove={() => setPhotos((cur) => cur.filter((_, j) => j !== i))} />
                ))}
                {photos.length < 10 && (
                  <button
                    type="button"
                    aria-label="Add photo"
                    className="press flex size-16 items-center justify-center rounded-md border-[1.5px] border-dashed border-[color-mix(in_srgb,var(--text)_24%,transparent)] text-muted"
                    onClick={() => fileRef.current?.click()}
                  >
                    <Plus size={20} strokeWidth={1.75} aria-hidden />
                  </button>
                )}
              </div>
            )}
          </div>
        </ExtrasCard>
        {/* Pinned commit (DESIGN.md §7.12): stays in thumb reach while the long form scrolls. */}
        <div className="sticky-commit">
          <Button type="submit" size="lg" className="w-full">
            {editing ? 'Save' : 'Add expense'}
          </Button>
        </div>
      </form>
    )
  }

  const headerAction =
    panel === 'main' && editing
      ? (requestClose: () => void) => (
          <Button variant="ghost" size="sm" onClick={requestClose}>
            Cancel
          </Button>
        )
      : panel === 'main' && !editing && ocrEnabled
        ? (
            <Button variant="ghost" size="sm" loading={scanning} icon={<ScanLine size={16} strokeWidth={1.75} aria-hidden />} onClick={() => scanFileRef.current?.click()}>
              Scan receipt
            </Button>
          )
        : undefined

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={
        panel === 'main'
          ? title
          : {
              payer: 'Paid by',
              people: 'Split between',
              currency: 'Currency',
              date: 'Date',
              category: 'Category',
              'new-category': newCatParent ? 'New subcategory' : 'New category',
            }[panel]
      }
      headerAction={headerAction}
      detent="large"
      confirmDiscard={dirty ? (editing ? 'Discard changes?' : 'Discard expense?') : false}
      onBack={panel === 'main' ? undefined : () => setPanel(panel === 'new-category' ? 'category' : 'main')}
      panelKey={panel === 'main' ? (full ? 'full' : 'quick') : panel}
      panelDepth={panel === 'main' ? 0 : panel === 'new-category' ? 2 : 1}
    >
      <input
        ref={scanFileRef}
        type="file"
        accept="image/*"
        className="sr-only"
        aria-label="Scan receipt photo"
        onChange={(e) => void onScanFile(e.target.files)}
      />
      {body}
    </Sheet>
  )
}

function PanelFrame({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-3">{children}</div>
}

function ChoiceList({ label, options, value, onChange, footer }: {
  label: string
  options: Array<{ value: string; label: string }>
  value: string | null
  onChange: (v: string) => void
  footer?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-3">
      <div role="radiogroup" aria-label={label} className="overflow-hidden rounded-lg bg-surface-2">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            className={cx('flex min-h-11 w-full items-center px-4 text-left text-body', o.value === value && 'font-semibold text-accent')}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
      {footer}
    </div>
  )
}

function RateField({ d, base, fxDate, onChange, error, template }: {
  d: Draft
  base: string
  fxDate?: string
  onChange: (p: Partial<Draft>) => void
  error?: string
  template?: ExpenseTemplate
}) {
  const locale = userLocale()
  let converted: string | null = null
  if (template) {
    try {
      converted = formatAmount(computeAmounts({ ...template, id: 'p', base_currency: base }).base_amount_minor, base, { locale }).text
    } catch {
      converted = null
    }
  }
  return (
    <TextField
      label={`Exchange rate: 1 ${d.currency} in ${base}`}
      inputMode="decimal"
      value={d.rate}
      error={error}
      onChange={(e) => onChange({ rate: e.target.value, rateEdited: true })}
      hint={
        <>
          {converted ? `${converted}, locked on the expense. ` : ''}
          {d.rateEdited ? 'Your rate.' : fxDate ? `ECB rate of ${fxDate}.` : 'No cached rate yet: enter it.'}
        </>
      }
    />
  )
}

function CurrencyPanel({ d, base, fxDate, known, onChange, onDone, doneLabel = 'Done', rateError, template }: {
  d: Draft
  base: string
  fxDate?: string
  known: string[]
  onChange: (p: Partial<Draft>) => void
  onDone: () => void
  doneLabel?: string
  rateError?: string
  template?: ExpenseTemplate
}) {
  const list = [...new Set([base, ...COMMON_CURRENCIES, ...known.sort()])]
  return (
    <div className="flex flex-col gap-3">
      {d.currency !== base && <RateField d={d} base={base} fxDate={fxDate} onChange={onChange} error={rateError} template={template} />}
      <Button size="lg" onClick={onDone}>
        {doneLabel}
      </Button>
      <div role="radiogroup" aria-label="Currency" className="overflow-hidden rounded-lg bg-surface-2">
        {list.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={c === d.currency}
            className={cx('flex min-h-11 w-full items-center gap-3 px-4 text-left text-body', c === d.currency && 'font-semibold text-accent')}
            onClick={() => onChange({ currency: c, rate: c === d.currency ? d.rate : '', rateEdited: c === d.currency && d.rateEdited, amount: parseAmount(d.amount, c) !== null ? d.amount : '' })}
          >
            <span className="w-12 font-semibold">{c}</span>
            <span className="truncate text-muted">{currencyName(c)}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

type DefaultField = { key: string; icon: typeof Wallet; label: string; value: string; aria: string; onClick: () => void }

/**
 * Quick Add defaults (DESIGN.md §7.12): an inset card with one labelled
 * column per default (icon, label, value ⌄) and a full-width Category row.
 */
function DefaultsCard({ fields, category }: { fields: DefaultField[]; category: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-lg bg-surface-2">
      <div className="grid" style={{ gridTemplateColumns: `repeat(${fields.length}, minmax(0, 1fr))` }}>
        {fields.map((f, i) => {
          const Icon = f.icon
          return (
            <button
              key={f.key}
              type="button"
              aria-label={f.aria}
              onClick={f.onClick}
              className="press relative flex min-w-0 flex-col items-center gap-1 px-0.5 pt-3.5 pb-3"
            >
              {i > 0 && <span className="absolute top-4 bottom-4 left-0 w-px bg-[color-mix(in_srgb,var(--text)_14%,transparent)]" aria-hidden />}
              <Icon size={22} strokeWidth={1.75} className="text-muted" aria-hidden />
              <span className="text-label text-muted">{f.label}</span>
              <span className="flex max-w-full items-center gap-0.5 text-body-strong text-fg">
                <span className="truncate">{f.value}</span>
                <ChevronDown size={13} strokeWidth={2.25} className="shrink-0 text-muted" aria-hidden />
              </span>
            </button>
          )
        })}
      </div>
      <div className="mx-4 h-px bg-[color-mix(in_srgb,var(--text)_14%,transparent)]" aria-hidden />
      {category}
    </div>
  )
}

const hairline = 'bg-[color-mix(in_srgb,var(--text)_14%,transparent)]'

/** Notes, Repeat and Photos as one inset card of rows (DESIGN.md §7.12). */
function ExtrasCard({ children }: { children: ReactNode }) {
  const rows = Children.toArray(children).filter(Boolean)
  return (
    <div className="overflow-visible rounded-lg bg-surface-2">
      {rows.map((row, i) => (
        <div key={i} className="relative">
          {i > 0 && <span className={cx('pointer-events-none absolute top-0 right-0 left-12 h-px', hairline)} aria-hidden />}
          {row}
        </div>
      ))}
    </div>
  )
}

/** Borderless textarea that grows with its content (one line when empty). */
function AutoGrowTextarea({ value, onChange, ...rest }: Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange' | 'value'> & { value: string; onChange: (v: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [value])
  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="min-h-5 w-full flex-1 resize-none overflow-hidden bg-transparent text-input text-fg outline-none placeholder:text-muted"
      {...rest}
    />
  )
}

/** 64px square photo thumbnail with a remove badge. */
function PhotoThumb({ blob, index, onRemove }: { blob: Blob; index: number; onRemove: () => void }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    const u = URL.createObjectURL(blob)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [blob])
  return (
    <span className="relative size-16 shrink-0">
      {url && <img src={url} alt={`Photo ${index + 1}`} className="size-16 rounded-md object-cover" />}
      <button
        type="button"
        aria-label={`Remove photo ${index + 1}`}
        onClick={onRemove}
        className="press absolute -top-1.5 -right-1.5 flex size-6 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--text)_80%,transparent)] text-bg shadow-sm after:absolute after:-inset-2.5 after:content-['']"
      >
        <X size={14} strokeWidth={2.5} aria-hidden />
      </button>
    </span>
  )
}
