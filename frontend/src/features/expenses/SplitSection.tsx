import { Check, ChevronDown, Minus, Plus, ScanLine, X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Amount, Avatar, Button, Chip, cx } from '../../components/ui'
import type { ItemType, SplitMode } from '../../db/types'
import { minorUnits } from '../../ledger'
import { userLocale } from '../../lib/locale'
import { formatAmount } from '../../lib/money'
import { haptic } from '../../lib/platform'
import { assignedProgress, evenHint, itemsTotalMinor, newItem, remainderHint, type ItemDraft, type LineDraft } from './draft'
import type { Person } from './rows'

const MODE_LABEL: Record<SplitMode, string> = { even: 'Evenly', exact: 'Exact', percent: 'Percent', shares: 'Shares', items: 'Items' }

const inputCls =
  'h-11 w-20 rounded-md bg-surface-2 px-3 text-right text-input tabular-nums text-fg outline-none placeholder:text-muted focus:ring-2 focus:ring-accent'

const rowInputCls =
  'h-9 w-24 rounded-full bg-surface px-3 text-right text-body-strong tabular-nums text-fg outline-none placeholder:font-normal placeholder:text-muted focus:ring-2 focus:ring-accent'

export interface SplitQuickAction {
  label: string
  active: boolean
  onClick: () => void
}

/**
 * One side of the full split editor (DESIGN.md §7.13): a header with the
 * mode menu ("Split · Evenly ⌄") and quick chips, then a row per member.
 * The whole row toggles the member; included rows show their amount, an
 * input (Exact/Percent) or a stepper (Shares), excluded rows an empty ring.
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
  const locale = userLocale()
  const set = (id: string, patch: Partial<LineDraft>) => onLines({ ...lines, [id]: { ...(lines[id] ?? { on: false, text: '' }), ...patch } })
  const toggle = (id: string, on: boolean) => {
    haptic.tap()
    if (!on) set(id, { on: false, text: mode === 'even' ? (lines[id]?.text ?? '') : '' })
    else set(id, { on: true, text: mode === 'shares' && !(Number(lines[id]?.text) > 0) ? '1' : (lines[id]?.text ?? '') })
  }
  // In Exact/Percent/Shares the value is the inclusion: any non-zero digit includes the member.
  const setValue = (id: string, text: string) => set(id, { text, on: /[1-9]/.test(text) })
  const idBase = useId()
  const verb = title === 'Paid by' ? 'paid' : 'takes part'
  const groupLabel = `${title}: ${MODE_LABEL[mode]}`
  const onCount = people.filter((p) => lines[p.id]?.on).length

  let summary: ReactNode = null
  if (error) {
    summary = (
      <p className="text-caption text-negative" role="alert">
        {error}
      </p>
    )
  } else if (mode === 'exact' || mode === 'percent') {
    const progress = assignedProgress(lines, mode, total, currency)
    const hint = remainderHint(lines, mode, total, currency)
    const frac = progress && progress.target > 0 ? Math.min(1, progress.sum / progress.target) : 0
    const over = !!progress && progress.sum > progress.target
    summary = (
      <div className="flex flex-col gap-1.5 px-1">
        <div className="h-1 overflow-hidden rounded-full bg-surface-2" aria-hidden>
          <div
            className={cx('h-full rounded-full transition-[width] duration-200 motion-reduce:transition-none', over ? 'bg-negative' : 'bg-accent')}
            style={{ width: `${frac * 100}%` }}
          />
        </div>
        <p className={cx('text-caption', over ? 'text-negative' : 'text-muted')}>{hint ?? 'All assigned'}</p>
      </div>
    )
  } else if (mode === 'shares') {
    const shares = people.reduce((n, p) => n + (lines[p.id]?.on ? Number(lines[p.id]?.text) || 0 : 0), 0)
    summary = <p className="px-1 text-caption text-muted">{shares === 1 ? '1 share' : `${shares} shares`}</p>
  } else if (mode === 'even' && onCount > 1) {
    summary = <p className="px-1 text-caption text-muted">{evenHint(total, onCount, currency, locale)}</p>
  }

  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <div className="flex min-h-9 items-center justify-between gap-2 px-1">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <h3 className="text-label text-muted">{title}</h3>
          {modes.length > 1 && (
            <ModeMenu
              title={title}
              modes={modes}
              mode={mode}
              onMode={(m) => {
                                // Values don't carry across modes: shares start at 1 for everyone included; Exact and Percent start at 0 (typing includes).
                if (m !== mode && m !== 'even' && m !== 'items') {
                  const next = { ...lines }
                  for (const [id, l] of Object.entries(lines)) next[id] = m === 'shares' && l.on ? { on: true, text: '1' } : { on: false, text: '' }
                  onLines(next)
                }
                onMode(m)
              }}
            />
          )}
        </div>
        {quickActions && quickActions.length > 0 && (
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {quickActions.map((a) => (
              <Chip key={a.label} active={a.active} aria-pressed={a.active} onClick={a.onClick}>
                {a.label}
              </Chip>
            ))}
          </div>
        )}
      </div>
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
          {people.map((p, i) => {
            const l = lines[p.id] ?? { on: false, text: '' }
            const amount = preview?.get(p.id)
            const cleanName = p.name.replace(/ \(you\)$/, '')
            const you = cleanName !== p.name
            const kind = mode === 'exact' ? 'amount' : mode === 'percent' ? 'percent' : 'shares'
            const inputId = `${idBase}-${p.id}`
            const inputLabel = `${p.name} ${kind} (${title.toLowerCase()})`
            const nameBlock = (
              <>
                <Avatar seed={p.seed} name={cleanName} ghost={p.ghost} size={32} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cx('truncate text-body', l.on ? 'text-fg' : 'text-muted')}>
                    {cleanName}
                    {you && <span className="text-muted"> (you)</span>}
                  </span>
                  {mode !== 'even' && mode !== 'exact' && l.on && amount !== undefined && (
                    <Amount minor={amount} currency={currency} className="text-subhead text-muted" />
                  )}
                </span>
              </>
            )
            return (
              <div key={p.id} className="relative flex min-h-13 items-center">
                {i > 0 && <span className="pointer-events-none absolute top-0 right-0 left-[60px] h-px bg-[color-mix(in_srgb,var(--text)_10%,transparent)]" aria-hidden />}
                {mode === 'even' ? (
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={l.on}
                    aria-label={`${p.name} ${verb}`}
                    onClick={() => toggle(p.id, !l.on)}
                    className="press flex min-h-13 min-w-0 flex-1 items-center gap-3 self-stretch py-2 pl-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
                  >
                    {nameBlock}
                    {l.on && amount !== undefined && <Amount minor={amount} currency={currency} className="shrink-0 text-body text-muted tabular-nums" />}
                    <CheckMark on={l.on} />
                  </button>
                ) : (
                  <>
                    {/* Tapping the name focuses the value: a non-zero value is what includes the member. */}
                    <label htmlFor={inputId} className="flex min-h-13 min-w-0 flex-1 cursor-text items-center gap-3 self-stretch py-2 pl-4">
                      {nameBlock}
                    </label>
                    {mode === 'shares' ? (
                      <Stepper id={inputId} label={inputLabel} name={p.name} value={l.on ? l.text : ''} onChange={(text) => setValue(p.id, text)} />
                    ) : (
                      <span className="mr-4 flex shrink-0 items-center gap-1">
                        <input
                          id={inputId}
                          className={cx(rowInputCls, !l.on && 'text-muted')}
                          inputMode="decimal"
                          value={l.text}
                          placeholder="0"
                          aria-label={inputLabel}
                          onChange={(e) => setValue(p.id, e.target.value)}
                        />
                        {mode === 'percent' && <span className="text-body text-muted">%</span>}
                      </span>
                    )}
                  </>
                )}
              </div>
            )
          })}
        </div>
      )}
      {summary}
    </section>
  )
}

/** The trailing round check of a member row (DESIGN.md §7.13). */
function CheckMark({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cx(
        'mr-4 flex size-6 shrink-0 items-center justify-center rounded-full transition-[background-color,box-shadow,transform] duration-150 motion-reduce:transition-none',
        on ? 'scale-100 bg-accent' : 'shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--text)_32%,transparent)]',
      )}
    >
      {on && <Check size={15} strokeWidth={3} className="text-white" />}
    </span>
  )
}

/** − n + for Shares; 0 leaves the member out. */
function Stepper({ id, label, name, value, onChange }: { id: string; label: string; name: string; value: string; onChange: (v: string) => void }) {
  const n = Number(value) || 0
  const btn = 'press flex size-9 shrink-0 items-center justify-center rounded-full text-accent disabled:text-muted disabled:opacity-50'
  return (
    <span className="mr-4 flex h-9 shrink-0 items-center rounded-full bg-surface">
      <button
        type="button"
        className={btn}
        aria-label={`One share less for ${name}`}
        disabled={n <= 0}
        onClick={() => {
          haptic.tap()
          onChange(n <= 1 ? '' : String(n - 1))
        }}
      >
        <Minus size={16} strokeWidth={2.25} aria-hidden />
      </button>
      <input
        id={id}
        className={cx('w-7 bg-transparent text-center text-body-strong tabular-nums outline-none placeholder:text-muted', n > 0 ? 'text-fg' : 'text-muted')}
        inputMode="numeric"
        value={value}
        placeholder="0"
        aria-label={label}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 3))}
      />
      <button
        type="button"
        className={btn}
        aria-label={`One share more for ${name}`}
        onClick={() => {
          haptic.tap()
          onChange(String(Math.min(999, n + 1)))
        }}
      >
        <Plus size={16} strokeWidth={2.25} aria-hidden />
      </button>
    </span>
  )
}

/** "Evenly ⌄" button that opens a small popover menu of split modes. */
function ModeMenu<M extends SplitMode>({ title, modes, mode, onMode }: { title: string; modes: M[]; mode: M; onMode: (m: M) => void }) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLSpanElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true })
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [open])
  const pick = (m: M) => {
    haptic.tap()
    onMode(m)
    setOpen(false)
  }
  return (
    <span ref={wrap} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${title} mode: ${MODE_LABEL[mode]}`}
        onClick={() => setOpen((o) => !o)}
        className="press -my-2 flex min-h-11 items-center gap-0.5 text-body-strong text-fg"
      >
        {MODE_LABEL[mode]}
        <ChevronDown size={14} strokeWidth={2.25} className={cx('text-muted transition-transform duration-150', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label={`${title} mode`}
          className="animate-menu-in absolute top-full left-0 z-20 mt-1 min-w-48 origin-top-left overflow-hidden rounded-lg border border-border bg-surface py-1 shadow-popover"
          onKeyDown={(e) => {
            const els = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])]
            const idx = els.indexOf(document.activeElement as HTMLElement)
            if (e.key === 'Escape') {
              e.stopPropagation()
              setOpen(false)
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              els[(idx + (e.key === 'ArrowDown' ? 1 : els.length - 1)) % els.length]?.focus()
            }
          }}
        >
          {modes.map((m) => (
            <button
              key={m}
              type="button"
              role="menuitemradio"
              aria-checked={m === mode}
              onClick={() => pick(m)}
              className="press flex min-h-11 w-full items-center justify-between gap-3 px-4 text-left text-body text-fg focus-visible:bg-surface-2 focus-visible:outline-none"
            >
              {MODE_LABEL[m]}
              {m === mode && <Check size={18} strokeWidth={2.25} className="text-accent" aria-hidden />}
            </button>
          ))}
        </div>
      )}
    </span>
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
