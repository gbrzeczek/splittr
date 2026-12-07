import { Minus, Plus, ScanLine, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Amount, Avatar, Button, Chip, SegmentedControl, cx } from '../../components/ui'
import type { ItemType, SplitMode } from '../../db/types'
import { minorUnits } from '../../ledger'
import { userLocale } from '../../lib/locale'
import { formatAmount } from '../../lib/money'
import { itemsTotalMinor, newItem, remainderHint, type ItemDraft, type LineDraft } from './draft'
import type { Person } from './rows'

const MODE_LABEL: Record<SplitMode, string> = { even: 'Evenly', exact: 'Exact', percent: 'Percent', shares: 'Shares', items: 'Items' }

const inputCls =
  'h-11 w-20 rounded-md bg-surface-2 px-3 text-right text-input tabular-nums text-fg outline-none placeholder:text-muted focus:ring-2 focus:ring-accent'

export interface SplitQuickAction {
  label: string
  active: boolean
  onClick: () => void
}

/**
 * One side of the full split editor (DESIGN.md §7.3): a segmented control
 * for the mode and a row per member with a checkbox or an input.
 */
export function SplitSection<M extends SplitMode>({
  title,
  modes,
  mode,
  onMode,
  lines,
  onLines,
  people,
  currency,
  total,
  preview,
  error,
  quickActions,
  items,
  onItems,
  onSyncTotal,
  onScanReceipt,
  scanning,
}: {
  title: string
  modes: M[]
  mode: M
  onMode: (m: M) => void
  lines: Record<string, LineDraft>
  onLines: (l: Record<string, LineDraft>) => void
  people: Person[]
  currency: string
  total: number | null
  /** Resulting amounts (original currency) by member, when the split is valid. */
  preview: Map<string, number> | null
  error?: string
  /** Optional quick-pick chips in the section header (e.g. "Just me", "Everyone"). */
  quickActions?: SplitQuickAction[]
  items?: ItemDraft[]
  onItems?: (items: ItemDraft[]) => void
  /** Sets the expense's total amount to match the receipt items sum. */
  onSyncTotal?: (minor: number) => void
  /** Optional trigger for scanning a receipt into Items mode. */
  onScanReceipt?: () => void
  scanning?: boolean
}) {
  const set = (id: string, patch: Partial<LineDraft>) => onLines({ ...lines, [id]: { ...(lines[id] ?? { on: false, text: '' }), ...patch } })
  const hint = remainderHint(lines, mode, total, currency)
  const groupLabel = `${title}: ${MODE_LABEL[mode]}`
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-label text-muted">{title}</h3>
        {quickActions && quickActions.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {quickActions.map((a) => (
              <Chip key={a.label} active={a.active} aria-pressed={a.active} onClick={a.onClick}>
                {a.label}
              </Chip>
            ))}
          </div>
        )}
      </div>
      {modes.length > 1 && (
        <SegmentedControl<M> label={`${title} mode`} value={mode} onChange={onMode} options={modes.map((m) => ({ value: m, label: MODE_LABEL[m] }))} />
      )}
      {mode === 'items' && items && onItems ? (
        <ItemsEditor
          items={items}
          onItems={onItems}
          people={people}
          currency={currency}
          total={total}
          preview={preview}
          onSyncTotal={onSyncTotal}
          onScanReceipt={onScanReceipt}
          scanning={scanning}
        />
      ) : (
        <div className="overflow-hidden rounded-lg bg-surface-2" role="group" aria-label={groupLabel}>
          {people.map((p) => {
            const l = lines[p.id] ?? { on: false, text: '' }
            const amount = preview?.get(p.id)
            return (
              <div key={p.id} className="flex min-h-11 items-center gap-3 px-3 py-1.5">
                <input
                  type="checkbox"
                  className="size-5 shrink-0 accent-[var(--accent)]"
                  checked={l.on}
                  onChange={(e) => set(p.id, { on: e.target.checked })}
                  aria-label={`${p.name} ${title === 'Paid by' ? 'paid' : 'takes part'}`}
                />
                <Avatar seed={p.seed} name={p.name.replace(/ \(you\)$/, '')} ghost={p.ghost} size={32} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cx('truncate text-body', !l.on && 'text-muted')}>{p.name}</span>
                  {mode !== 'even' && mode !== 'exact' && l.on && amount !== undefined && (
                    <Amount minor={amount} currency={currency} className="text-subhead text-muted" />
                  )}
                </span>
                {mode !== 'even' && (
                  <span className="flex shrink-0 items-center gap-1">
                    <input
                      className={inputCls}
                      inputMode={mode === 'shares' ? 'numeric' : 'decimal'}
                      value={l.text}
                      placeholder="0"
                      aria-label={`${p.name} ${mode === 'exact' ? 'amount' : mode === 'percent' ? 'percent' : 'shares'} (${title.toLowerCase()})`}
                      onChange={(e) => set(p.id, { text: e.target.value, on: e.target.value.trim() !== '' && e.target.value.trim() !== '0' ? true : l.on })}
                    />
                    {mode === 'percent' && <span className="text-body text-muted">%</span>}
                  </span>
                )}
                {mode === 'even' && l.on && amount !== undefined && (
                  <Amount minor={amount} currency={currency} className="w-20 shrink-0 text-right text-subhead text-muted" />
                )}
              </div>
            )
          })}
        </div>
      )}
      {error ? (
        <p className="text-caption text-negative" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="text-caption text-muted">{hint}</p>
      ) : null}
    </section>
  )
}

const ADJ: Array<{ type: ItemType; label: string }> = [
  { type: 'tax', label: 'Tax' },
  { type: 'tip', label: 'Tip' },
  { type: 'discount', label: 'Discount' },
]

/**
 * Interactive receipt checklist (DESIGN.md §7.11, SPEC §1.6):
 * each line item shows member avatar chips (tap to toggle participation,
 * hold/right-click/Shift+Enter to adjust quantities like 2× Beer); tax, tip
 * and discount distribute proportionally to each participant's item subtotal.
 */
function ItemsEditor({
  items,
  onItems,
  people,
  currency,
  total,
  preview,
  onSyncTotal,
  onScanReceipt,
  scanning,
}: {
  items: ItemDraft[]
  onItems: (i: ItemDraft[]) => void
  people: Person[]
  currency: string
  total: number | null
  preview: Map<string, number> | null
  onSyncTotal?: (minor: number) => void
  onScanReceipt?: () => void
  scanning?: boolean
}) {
  const [stepper, setStepper] = useState<{ itemId: string; memberId: string } | null>(null)
  const locale = userLocale()
  const lines = items.filter((i) => i.type === 'item')
  const update = (id: string, patch: Partial<ItemDraft>) => onItems(items.map((i) => (i.id === id ? { ...i, ...patch } : i)))
  const setQty = (item: ItemDraft, memberId: string, qty: number) => {
    const next = { ...item.members }
    if (qty <= 0) delete next[memberId]
    else next[memberId] = Math.min(99, Math.floor(qty))
    update(item.id, { members: next })
  }
  const adj = (type: ItemType) => items.find((i) => i.type === type)
  const setAdj = (type: ItemType, amount: string) => {
    const cur = adj(type)
    if (cur) update(cur.id, { amount })
    else onItems([...items, { ...newItem(type), name: ADJ.find((a) => a.type === type)!.label, amount }])
  }
  const decimal = minorUnits(currency) > 0
  const totals = itemsTotalMinor(items, currency, locale)
  const assignedCount = lines.filter((l) => Object.values(l.members).some((q) => q > 0)).length

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-caption text-muted">
          {lines.length > 0 ? `${assignedCount} of ${lines.length} assigned · ` : ''}Tap to assign · hold for quantity
        </p>
        {onScanReceipt && (
          <Button variant="ghost" size="sm" loading={scanning} icon={<ScanLine size={16} strokeWidth={1.75} aria-hidden />} onClick={onScanReceipt}>
            Scan receipt
          </Button>
        )}
      </div>

      {lines.map((it, idx) => {
        const memberQtys = Object.values(it.members).filter((q) => q > 0)
        const totalUnits = memberQtys.reduce((a, b) => a + b, 0)
        const hasMultiQty = memberQtys.some((q) => q > 1)
        const allOn = people.length > 0 && people.every((p) => (it.members[p.id] ?? 0) > 0)
        const activeStepper = stepper?.itemId === it.id ? people.find((p) => p.id === stepper.memberId) : null
        const activeQty = activeStepper ? (it.members[activeStepper.id] ?? 0) : 0

        return (
          <div key={it.id} className="flex flex-col gap-2 rounded-lg bg-surface-2 p-3">
            <div className="flex items-center gap-2">
              {hasMultiQty && (
                <span
                  className="shrink-0 rounded-sm bg-surface px-1.5 py-0.5 text-caption font-semibold tabular-nums text-fg"
                  aria-label={`Quantity ${totalUnits} times`}
                >
                  {totalUnits}×
                </span>
              )}
              <input
                className="h-11 min-w-0 flex-1 rounded-md bg-surface px-3 text-input text-fg outline-none placeholder:text-muted focus:ring-2 focus:ring-accent"
                value={it.name}
                placeholder={`Item ${idx + 1}`}
                aria-label={`Item ${idx + 1} name`}
                onChange={(e) => update(it.id, { name: e.target.value })}
              />
              <input
                className={cx(inputCls, 'bg-surface')}
                inputMode={decimal ? 'decimal' : 'numeric'}
                value={it.amount}
                placeholder="0"
                aria-label={`Item ${idx + 1} amount`}
                onChange={(e) => update(it.id, { amount: e.target.value })}
              />
              <button
                type="button"
                className="flex size-11 shrink-0 items-center justify-center text-muted"
                aria-label={`Remove item ${idx + 1}`}
                onClick={() => {
                  if (stepper?.itemId === it.id) setStepper(null)
                  onItems(items.filter((i) => i.id !== it.id))
                }}
              >
                <X size={20} strokeWidth={1.75} aria-hidden />
              </button>
            </div>

            {it.hintQty && it.hintQty > 1 && !hasMultiQty && (
              <p className="text-caption text-muted">{it.hintQty}× on receipt — hold a person to assign quantities</p>
            )}

            <div className="-mx-1 flex flex-wrap items-center gap-2 px-1">
              {people.map((p) => {
                const qty = it.members[p.id] ?? 0
                return (
                  <ReceiptAvatarChip
                    key={p.id}
                    person={p}
                    qty={qty}
                    onToggle={() => {
                      if (stepper?.itemId === it.id && stepper.memberId === p.id) setStepper(null)
                      setQty(it, p.id, qty > 0 ? 0 : 1)
                    }}
                    onLongPress={() => {
                      if (qty === 0) setQty(it, p.id, it.hintQty && it.hintQty > 1 ? it.hintQty : 2)
                      setStepper({ itemId: it.id, memberId: p.id })
                    }}
                  />
                )
              })}
              {people.length > 1 && (
                <button
                  type="button"
                  className={cx(
                    'h-8 rounded-full border-[1.5px] px-2.5 text-caption font-medium',
                    allOn ? 'border-accent bg-accent-soft text-on-accent-soft' : 'border-dashed border-border text-muted',
                  )}
                  aria-pressed={allOn}
                  onClick={() => {
                    if (allOn) update(it.id, { members: {} })
                    else update(it.id, { members: Object.fromEntries(people.map((p) => [p.id, Math.max(1, it.members[p.id] ?? 1)])) })
                  }}
                >
                  All
                </button>
              )}
            </div>

            {activeStepper && (
              <div
                role="group"
                aria-label={`Quantity for ${activeStepper.name}`}
                className="flex items-center justify-between gap-2 rounded-md bg-surface px-3 py-1.5"
              >
                <span className="truncate text-subhead font-semibold">{activeStepper.name.replace(/ \(you\)$/, '')}</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    className="press flex size-11 items-center justify-center rounded-full bg-surface-2 text-fg"
                    aria-label={`Decrease quantity for ${activeStepper.name}`}
                    onClick={() => {
                      const next = activeQty - 1
                      setQty(it, activeStepper.id, next)
                      if (next <= 0) setStepper(null)
                    }}
                  >
                    <Minus size={16} strokeWidth={1.75} aria-hidden />
                  </button>
                  <span className="min-w-9 text-center text-body-strong tabular-nums">{activeQty}×</span>
                  <button
                    type="button"
                    className="press flex size-11 items-center justify-center rounded-full bg-surface-2 text-fg"
                    aria-label={`Increase quantity for ${activeStepper.name}`}
                    onClick={() => setQty(it, activeStepper.id, activeQty + 1)}
                  >
                    <Plus size={16} strokeWidth={1.75} aria-hidden />
                  </button>
                  <Button variant="ghost" size="sm" onClick={() => setStepper(null)}>
                    Done
                  </Button>
                </div>
              </div>
            )}
          </div>
        )
      })}

      <button
        type="button"
        className="press flex h-11 items-center justify-center gap-2 rounded-full bg-accent-soft text-body-strong text-on-accent-soft"
        onClick={() => onItems([...items, newItem('item', Object.fromEntries(people.map((p) => [p.id, 1])))])}
      >
        <Plus size={20} strokeWidth={1.75} aria-hidden /> Add item
      </button>

      <div className="mt-1 flex flex-col gap-1 border-t border-border pt-2">
        <p className="text-caption text-muted">Distributed proportionally</p>
        {ADJ.map((a) => (
          <label key={a.type} className="flex min-h-11 items-center justify-between gap-3 text-body">
            {a.label}
            <input
              className={inputCls}
              inputMode={decimal ? 'decimal' : 'numeric'}
              placeholder="0"
              aria-label={a.label}
              value={adj(a.type)?.amount ?? ''}
              onChange={(e) => setAdj(a.type, e.target.value)}
            />
          </label>
        ))}
      </div>

      {totals && totals.total > 0 && (
        <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
          <span className="text-caption text-muted">
            Items total: <Amount minor={totals.total} currency={currency} className="font-semibold text-fg" />
          </span>
          {onSyncTotal && total !== totals.total && (
            <Button variant="secondary" size="sm" onClick={() => onSyncTotal(totals.total)}>
              Match {formatAmount(totals.total, currency, { locale }).text}
            </Button>
          )}
        </div>
      )}

      {people.length > 1 && preview && preview.size > 0 && (
        <div className="flex flex-col gap-1 rounded-lg bg-surface-2 px-3 py-2">
          <span className="text-label text-muted">Each person&apos;s share</span>
          {people
            .filter((p) => (preview.get(p.id) ?? 0) > 0)
            .map((p) => (
              <div key={p.id} className="flex items-center justify-between text-subhead">
                <span className="truncate text-fg">{p.name}</span>
                <Amount minor={preview.get(p.id) ?? 0} currency={currency} className="font-semibold tabular-nums" />
              </div>
            ))}
        </div>
      )}
    </div>
  )
}

const LONG_PRESS_MS = 420

/**
 * Receipt avatar chip (DESIGN.md §7.11): 32px capsule with 24px avatar and
 * first name. Tap toggles on/off; long-press (or right-click / Shift+Enter /
 * '+' key) opens the quantity stepper.
 */
function ReceiptAvatarChip({
  person,
  qty,
  onToggle,
  onLongPress,
}: {
  person: Person
  qty: number
  onToggle: () => void
  onLongPress: () => void
}) {
  const timer = useRef<number | null>(null)
  const startPos = useRef<{ x: number; y: number } | null>(null)
  const firedLong = useRef(false)

  const clear = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
    startPos.current = null
  }
  useEffect(() => clear, [])

  const on = qty > 0
  const cleanName = person.name.replace(/ \(you\)$/, '')
  const firstName = cleanName.split(' ')[0]

  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={on && qty > 1 ? `${cleanName}, quantity ${qty}, hold to change` : `${cleanName}${on ? ', selected' : ''}, hold for quantity`}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        firedLong.current = false
        startPos.current = { x: e.clientX, y: e.clientY }
        timer.current = window.setTimeout(() => {
          firedLong.current = true
          if (typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate?.(10)
          onLongPress()
        }, LONG_PRESS_MS)
      }}
      onPointerMove={(e) => {
        if (!startPos.current) return
        if (Math.hypot(e.clientX - startPos.current.x, e.clientY - startPos.current.y) > 8) clear()
      }}
      onPointerUp={clear}
      onPointerCancel={clear}
      onContextMenu={(e) => {
        e.preventDefault()
        clear()
        onLongPress()
      }}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' && e.shiftKey) || e.key === '+' || e.key === '=') {
          e.preventDefault()
          onLongPress()
        }
      }}
      onClick={() => {
        if (firedLong.current) {
          firedLong.current = false
          return
        }
        onToggle()
      }}
      className={cx(
        'flex h-8 select-none items-center gap-1.5 rounded-full border-[1.5px] pr-3 pl-1 text-chip',
        on ? 'border-accent bg-surface text-fg' : 'border-dashed border-border text-muted',
      )}
    >
      <Avatar seed={person.seed} name={cleanName} size={24} ghost={!on} />
      <span>{firstName}</span>
      {qty > 1 && <span className="rounded-sm bg-surface-2 px-1 text-caption font-semibold tabular-nums text-fg">{qty}×</span>}
    </button>
  )
}
