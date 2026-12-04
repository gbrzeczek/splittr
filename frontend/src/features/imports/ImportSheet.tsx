import { Check, FileUp } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Chip, SelectField, Sheet, useToast } from '../../components/ui'
import { useData } from '../../db/DataProvider'
import { importBatch, type ImportBatch } from '../../db/mutations'
import type { ExpenseTemplate } from '../../db/types'
import { uuidv7 } from '../../db/uuid'
import type { GroupDetail } from '../groups/queries'
import {
  expenseKey,
  parseSplitwise,
  paymentKey,
  planImport,
  suggestColumns,
  toggleColumnMe,
  SplitwiseFormatError,
  type ColumnMap,
  type ExistingKeys,
  type ImportPlan,
  type SwFile,
} from './splitwise'

const NEW = '__new__'
const MAX_ROWS = 5000

/**
 * Import from Splitwise (SPEC §1.4): reads the group's Splitwise CSV export
 * on the device, lets people match its columns to members (or new
 * placeholders), and queues the expenses and payments like any offline
 * edit.
 */
export function SplitwiseImportSheet({ open, onClose, detail }: { open: boolean; onClose: () => void; detail: GroupDetail }) {
  const { db } = useData()
  const toast = useToast()
  const input = useRef<HTMLInputElement>(null)
  const { group, active, me } = detail
  const [file, setFile] = useState<SwFile | null>(null)
  const [fileName, setFileName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [mapping, setMapping] = useState<ColumnMap>([])
  const [existing, setExisting] = useState<ExistingKeys>({ expenses: [], payments: [] })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setFile(null)
    setFileName('')
    setError(null)
    setMapping([])
    void (async () => {
      const [xs, ss] = await Promise.all([
        db.expenses.where('group_id').equals(group.id).toArray(),
        db.settlements.where('group_id').equals(group.id).toArray(),
      ])
      setExisting({
        expenses: xs.filter((x) => x.deleted_at === null).map((x) => expenseKey(x.expense_date, x.title, x.original_amount_minor, x.original_currency)),
        payments: ss.filter((s) => s.deleted_at === null).map((s) => paymentKey(s.settled_at, s.from_member_id, s.to_member_id, s.original_amount_minor, s.original_currency)),
      })
    })()
  }, [open, db, group.id])

  const columnMember = useMemo(() => mapping.map((m, i) => m ?? `${NEW}${i}`), [mapping])
  const plan: ImportPlan | null = useMemo(() => (file ? planImport(file, columnMember, existing) : null), [file, columnMember, existing])
  // Columns of people who never appear in a row don't need matching.
  const shown = useMemo(() => (file ? file.columns.map((_, i) => i).filter((i) => file.rows.some((r) => r.nets[i] !== 0)) : []), [file])

  const onFile = async (f: File | undefined) => {
    if (!f) return
    setError(null)
    try {
      const parsed = parseSplitwise(await f.text())
      if (parsed.rows.length > MAX_ROWS) throw new SplitwiseFormatError(`This file has ${parsed.rows.length} rows; at most ${MAX_ROWS} can be imported at once.`)
      if (parsed.rows.length === 0) throw new SplitwiseFormatError('This export has no expenses or payments in it.')
      setFile(parsed)
      setFileName(f.name)
      setMapping(suggestColumns(parsed.columns, active))
    } catch (e) {
      setFile(null)
      setError(e instanceof SplitwiseFormatError ? e.message : "This file couldn't be read.")
    } finally {
      if (input.current) input.current.value = ''
    }
  }

  const run = async () => {
    if (!file || !plan) return
    setBusy(true)
    try {
      const ids = new Map<number, string>()
      const ghosts: ImportBatch['ghosts'] = []
      const memberOf = (col: number) => {
        const m = mapping[col]
        if (m) return m
        let id = ids.get(col)
        if (!id) {
          id = uuidv7()
          ids.set(col, id)
          ghosts.push({ id, name: file.columns[col].trim().slice(0, 64) || `Person ${col + 1}` })
        }
        return id
      }
      // Stable order: placeholders in column order.
      for (const c of [...plan.usedColumns].sort((a, b) => a - b)) memberOf(c)
      const expenses = plan.expenses.map((x) => {
        const payers = x.payers.map((p) => ({ member_id: memberOf(p.column), input: p.amount }))
        const shares = x.shares.map((s) => ({ member_id: memberOf(s.column), input: s.amount }))
        const evenShares = x.shares.every((s) => s.amount === x.shares[0].amount)
        const template: ExpenseTemplate = {
          title: x.title,
          notes: '',
          category_id: x.category_id,
          expense_date: x.date,
          original_amount_minor: x.amount,
          original_currency: x.currency,
          fx_rate_micros: 1_000_000,
          payer_split_mode: payers.length === 1 ? 'even' : 'exact',
          payers: payers.length === 1 ? [{ member_id: payers[0].member_id, input: 0 }] : payers,
          expense_split_mode: evenShares ? 'even' : 'exact',
          shares: evenShares ? shares.map((s) => ({ member_id: s.member_id, input: 0 })) : shares,
          items: [],
        }
        // Counted in the currency Splitwise had it in, like an expense added
        // before a currency change (balances stay per currency).
        return { base_currency: x.currency, template }
      })
      const settlements = plan.payments.map((p) => ({
        from_member_id: memberOf(p.from),
        to_member_id: memberOf(p.to),
        original_amount_minor: p.amount,
        original_currency: p.currency,
        fx_rate_micros: 1_000_000,
        base_currency: p.currency,
        note: p.note,
        settled_at: p.date,
      }))
      await importBatch(db, group.id, me.user_id ?? '', { ghosts, expenses, settlements })
      const parts = [plural(expenses.length, 'expense'), settlements.length ? plural(settlements.length, 'payment') : ''].filter(Boolean)
      toast({ message: `Imported ${parts.join(' and ')}` })
      onClose()
    } finally {
      setBusy(false)
    }
  }

  const total = plan ? plan.expenses.length + plan.payments.length : 0
  const memberOptions = (col: number) => [
    ...active.map((m) => ({ value: m.id, label: m.id === me.id ? `${m.display_name} (you)` : m.display_name })),
    { value: NEW, label: `New person: ${file?.columns[col] ?? ''}` },
  ]

  return (
    <Sheet open={open} onClose={onClose} title="Import from Splitwise" detent="large" confirmDiscard={file ? 'Discard this import?' : false}>
      <div className="flex flex-col gap-4">
        <input ref={input} type="file" accept=".csv,text/csv" className="sr-only" aria-label="Splitwise export file" onChange={(e) => void onFile(e.target.files?.[0])} />
        {!file && (
          <>
            <p className="text-body">
              In Splitwise, open the group, then <span className="font-semibold">Settings → Export as spreadsheet</span>. Choose that CSV file here.
            </p>
            <p className="text-subhead text-muted">
              Expenses and payments are added to {group.name} in the currency they had in Splitwise. People are matched by name; anyone else becomes a placeholder. Nothing is sent anywhere until it syncs, like any other change.
            </p>
          </>
        )}
        {error && (
          <div role="alert" className="rounded-md bg-warning-soft px-3 py-2 text-subhead text-warning">
            {error}
          </div>
        )}
        <Button variant={file ? 'secondary' : 'primary'} size={file ? 'md' : 'lg'} icon={<FileUp size={20} strokeWidth={1.75} aria-hidden />} onClick={() => input.current?.click()}>
          {file ? `Choose another file` : 'Choose CSV file'}
        </Button>

        {file && plan && (
          <>
            <p className="text-subhead text-muted">
              {fileName}: {plural(file.rows.filter((r) => !r.payment).length, 'expense')}, {plural(file.rows.filter((r) => r.payment).length, 'payment')}.
            </p>

            <section className="flex flex-col gap-3" aria-labelledby="import-people">
              <div className="flex flex-col gap-0.5">
                <h3 id="import-people" className="text-headline">
                  Who's who
                </h3>
                <p className="text-subhead text-muted">
                  Match people to group members, or tap "That's me" on your name (optional).
                </p>
              </div>
              {shown.map((i) => {
                const isMe = mapping[i] === me.id
                return (
                  <SelectField
                    key={i}
                    label={file.columns[i]}
                    labelAction={
                      <Chip
                        active={isMe}
                        aria-pressed={isMe}
                        aria-label={`That's me: ${file.columns[i]}`}
                        className="inline-flex items-center gap-1"
                        onClick={() => setMapping((cur) => toggleColumnMe(cur, i, me.id))}
                      >
                        {isMe && <Check size={14} strokeWidth={2} aria-hidden />}
                        That's me
                      </Chip>
                    }
                    value={mapping[i] ?? NEW}
                    options={memberOptions(i)}
                    onChange={(e) => setMapping((cur) => cur.map((m, k) => (k === i ? (e.target.value === NEW ? null : e.target.value) : m)))}
                  />
                )
              })}
            </section>

            <section className="flex flex-col gap-2" aria-labelledby="import-summary">
              <h3 id="import-summary" className="text-headline">
                What will be added
              </h3>
              <ul className="flex list-disc flex-col gap-1 pl-5 text-body">
                <li>{plural(plan.expenses.length, 'expense')}</li>
                <li>{plural(plan.payments.length, 'payment')}</li>
                {plan.duplicates > 0 && <li className="text-muted">{plural(plan.duplicates, 'row')} already in this group, skipped</li>}
                {[...plan.usedColumns].some((c) => mapping[c] === null) && (
                  <li className="text-muted">
                    New placeholders: {[...plan.usedColumns].filter((c) => mapping[c] === null).sort((a, b) => a - b).map((c) => file.columns[c]).join(', ')}
                  </li>
                )}
              </ul>
              {plan.check.map((c) =>
                c.matches ? (
                  <p key={c.currency} className="text-subhead text-positive">
                    {c.currency} balances match Splitwise's totals.
                  </p>
                ) : (
                  <p key={c.currency} role="alert" className="rounded-md bg-warning-soft px-3 py-2 text-subhead text-warning">
                    {c.currency} balances won't match Splitwise's totals, because some rows were skipped.
                  </p>
                ),
              )}
              {(plan.skipped.length > 0 || file.problems.length > 0) && (
                <details className="text-subhead">
                  <summary className="cursor-pointer text-warning">{plural(plan.skipped.length + file.problems.length, 'row')} can't be imported</summary>
                  <ul className="mt-2 flex flex-col gap-1 text-muted">
                    {[...file.problems, ...plan.skipped]
                      .sort((a, b) => a.line - b.line)
                      .map((p) => (
                        <li key={p.line}>
                          Line {p.line}: {p.reason}
                        </li>
                      ))}
                  </ul>
                </details>
              )}
              <p className="text-caption text-muted">
                Splitwise exports only what each person paid minus what they owed. When several people paid for one expense, what they spent on themselves is divided evenly between them; every balance stays exact.
              </p>
            </section>

            <Button size="lg" loading={busy} disabled={total === 0} onClick={() => void run()}>
              {total === 0 ? 'Nothing new to import' : `Import ${total} ${total === 1 ? 'row' : 'rows'}`}
            </Button>
          </>
        )}
      </div>
    </Sheet>
  )
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
