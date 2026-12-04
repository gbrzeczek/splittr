import { Plus, X } from 'lucide-react'
import { Amount, Avatar, SegmentedControl, cx } from '../../components/ui'
import type { ItemType, SplitMode } from '../../db/types'
import { minorUnits } from '../../ledger'
import { newItem, remainderHint, type ItemDraft, type LineDraft } from './draft'
import type { Person } from './rows'

const MODE_LABEL: Record<SplitMode, string> = { even: 'Evenly', exact: 'Exact', percent: 'Percent', shares: 'Shares', items: 'Items' }

const inputCls =
  'h-11 w-20 rounded-md bg-surface-2 px-3 text-right text-input tabular-nums text-fg outline-none placeholder:text-muted focus:ring-2 focus:ring-accent'

/**
 * One side of the full split editor (DESIGN.md §7.3): a segmented control
 * for the mode and a row per member with a checkbox or an input.
 */
export function SplitSection<M extends SplitMode>({ title, modes, mode, onMode, lines, onLines, people, currency, total, preview, error, items, onItems }: {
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
  items?: ItemDraft[]
  onItems?: (items: ItemDraft[]) => void
}) {
  const set = (id: string, patch: Partial<LineDraft>) => onLines({ ...lines, [id]: { ...(lines[id] ?? { on: false, text: '' }), ...patch } })
  const hint = remainderHint(lines, mode, total, currency)
  const groupLabel = `${title}: ${MODE_LABEL[mode]}`
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <h3 className="text-label uppercase text-muted">{title}</h3>
      <SegmentedControl<M> label={`${title} mode`} value={mode} onChange={onMode} options={modes.map((m) => ({ value: m, label: MODE_LABEL[m] }))} />
      {mode === 'items' && items && onItems ? (
        <ItemsEditor items={items} onItems={onItems} people={people} currency={currency} />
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
                <Avatar id={p.id} name={p.name.replace(/ \(you\)$/, '')} ghost={p.ghost} size={32} />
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

/** Manual receipt items with avatar chips (DESIGN.md §7.11). */
function ItemsEditor({ items, onItems, people, currency }: { items: ItemDraft[]; onItems: (i: ItemDraft[]) => void; people: Person[]; currency: string }) {
  const lines = items.filter((i) => i.type === 'item')
  const update = (id: string, patch: Partial<ItemDraft>) => onItems(items.map((i) => (i.id === id ? { ...i, ...patch } : i)))
  const adj = (type: ItemType) => items.find((i) => i.type === type)
  const setAdj = (type: ItemType, amount: string) => {
    const cur = adj(type)
    if (cur) update(cur.id, { amount })
    else onItems([...items, { ...newItem(type), name: ADJ.find((a) => a.type === type)!.label, amount }])
  }
  const decimal = minorUnits(currency) > 0
  return (
    <div className="flex flex-col gap-2">
      {lines.map((it, idx) => (
        <div key={it.id} className="flex flex-col gap-2 rounded-lg bg-surface-2 p-3">
          <div className="flex items-center gap-2">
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
            <button type="button" className="flex size-11 items-center justify-center text-muted" aria-label={`Remove item ${idx + 1}`} onClick={() => onItems(items.filter((i) => i.id !== it.id))}>
              <X size={20} strokeWidth={1.75} aria-hidden />
            </button>
          </div>
          <div className="-mx-1 flex flex-wrap gap-2 px-1">
            {people.map((p) => {
              const on = it.members.includes(p.id)
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => update(it.id, { members: on ? it.members.filter((m) => m !== p.id) : [...it.members, p.id] })}
                  className={cx(
                    'flex h-8 items-center gap-1.5 rounded-full border-[1.5px] pr-3 pl-1 text-chip',
                    on ? 'border-accent bg-surface text-fg' : 'border-dashed border-border text-muted',
                  )}
                >
                  <Avatar id={p.id} name={p.name.replace(/ \(you\)$/, '')} size={24} ghost={!on} />
                  {p.name.split(' ')[0]}
                </button>
              )
            })}
          </div>
        </div>
      ))}
      <button type="button" className="press flex h-11 items-center justify-center gap-2 rounded-full bg-accent-soft text-body-strong text-on-accent-soft" onClick={() => onItems([...items, newItem('item', people.map((p) => p.id))])}>
        <Plus size={20} strokeWidth={1.75} aria-hidden /> Add item
      </button>
      <div className="mt-1 flex flex-col gap-1 border-t border-border pt-2">
        <p className="text-caption text-muted">Distributed proportionally</p>
        {ADJ.map((a) => (
          <label key={a.type} className="flex min-h-11 items-center justify-between gap-3 text-body">
            {a.label}
            <input className={inputCls} inputMode="decimal" placeholder="0" value={adj(a.type)?.amount ?? ''} onChange={(e) => setAdj(a.type, e.target.value)} />
          </label>
        ))}
      </div>
    </div>
  )
}
