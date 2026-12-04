import { useEffect, useState } from 'react'
import { Button, SelectField, Sheet, TextField, useToast } from '../../components/ui'
import { useData } from '../../db/DataProvider'
import { createSettlement, setSettlementDeleted, updateSettlement, type SettlementInput } from '../../db/mutations'
import type { Settlement } from '../../db/types'
import { RATE_SCALE, convert } from '../../ledger'
import { todayISO } from '../../lib/dates'
import { COMMON_CURRENCIES, userLocale } from '../../lib/locale'
import { amountInput, formatAmount, parseAmount, parseRate, rateInput } from '../../lib/money'
import type { GroupDetail } from '../groups/queries'
import { fxRate } from './draft'
import { useFx, useGroupLedger } from './queries'

export interface SettlementPrefill {
  from: string
  to: string
  amount: number
  /** The balance's currency. */
  currency: string
}

/**
 * Record or edit a direct payment between two members (DESIGN.md §7.9).
 * A payment settles the balance in one currency; it can be paid in another
 * at an exchange rate (auto-filled from the cached ECB table, editable),
 * which locks the settled amount.
 */
export function SettlementSheet({ open, onClose, detail, editing, prefill }: {
  open: boolean
  onClose: () => void
  detail: GroupDetail
  editing?: Settlement | null
  prefill?: SettlementPrefill | null
}) {
  const { db } = useData()
  const toast = useToast()
  const fx = useFx()
  const ledger = useGroupLedger(detail.group.id)
  const { group, me, members, active } = detail
  const locale = userLocale()
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const [paidIn, setPaidIn] = useState(group.default_currency)
  const [base, setBase] = useState(group.default_currency)
  const [rate, setRate] = useState('')
  const [rateEdited, setRateEdited] = useState(false)
  const [date, setDate] = useState(todayISO())
  const [note, setNote] = useState('')
  const [tried, setTried] = useState(false)

  useEffect(() => {
    if (!open) return
    setTried(false)
    if (editing) {
      setFrom(editing.from_member_id)
      setTo(editing.to_member_id)
      setAmount(amountInput(editing.original_amount_minor, editing.original_currency, locale))
      setPaidIn(editing.original_currency)
      setBase(editing.base_currency)
      setRate(editing.original_currency === editing.base_currency ? '' : rateInput(editing.fx_rate_micros, locale))
      setRateEdited(true)
      setDate(editing.settled_at)
      setNote(editing.note)
    } else {
      const cur = prefill?.currency ?? group.default_currency
      setFrom(prefill?.from ?? me.id)
      setTo(prefill?.to ?? active.find((m) => m.id !== me.id)?.id ?? '')
      setAmount(prefill ? amountInput(prefill.amount, cur, locale) : '')
      setPaidIn(cur)
      setBase(cur)
      setRate('')
      setRateEdited(false)
      setDate(todayISO())
      setNote('')
    }
  }, [open, editing?.id, prefill?.from, prefill?.to, prefill?.amount, prefill?.currency]) // inputs captured on open

  // Auto-fill the exchange rate from the cached ECB table until edited.
  useEffect(() => {
    if (!open || paidIn === base || rateEdited) return
    const r = fxRate(fx, paidIn, base)
    setRate(r ? rateInput(r, locale) : '')
  }, [open, paidIn, base, rateEdited, fx]) // locale is stable

  const people = members.filter((m) => m.deleted_at === null && (m.left_at === null || m.id === from || m.id === to))
  const options = people.map((m) => ({ value: m.id, label: m.id === me.id ? `${m.display_name} (you)` : m.display_name }))
  // Currencies with expenses or payments come first; any other can be chosen.
  const used = new Set([group.default_currency, base, paidIn])
  for (const x of ledger?.expenses ?? []) if (x.deleted_at === null) used.add(x.base_currency)
  for (const s of ledger?.settlements ?? []) if (s.deleted_at === null) used.add(s.base_currency)
  const currencies = [...new Set([...[...used].sort(), ...COMMON_CURRENCIES])].map((c) => ({ value: c, label: c }))
  const foreign = paidIn !== base

  const minor = parseAmount(amount, paidIn, locale)
  const micros = foreign ? parseRate(rate, locale) : Number(RATE_SCALE)
  let settled: number | null = null
  if (minor !== null && minor > 0 && micros !== null && micros > 0) {
    try {
      settled = convert(minor, paidIn, base, micros)
    } catch {
      settled = null
    }
  }
  const errors: Record<string, string> = {}
  if (!from) errors.from = 'Choose who paid.'
  if (!to || to === from) errors.to = 'Choose who was paid (someone else).'
  if (minor === null || minor <= 0) errors.amount = 'Enter an amount above zero.'
  else if (foreign && (micros === null || micros <= 0)) errors.rate = 'Enter an exchange rate above zero.'
  else if (settled === null || settled <= 0) errors.rate = 'This exchange rate is out of range.'

  const save = async () => {
    setTried(true)
    if (Object.keys(errors).length || minor === null || micros === null) return
    const input: SettlementInput = {
      from_member_id: from,
      to_member_id: to,
      original_amount_minor: minor,
      original_currency: paidIn,
      fx_rate_micros: micros,
      base_currency: base,
      note: note.trim(),
      settled_at: date,
    }
    if (editing) {
      const patch: Partial<SettlementInput> = {}
      for (const k of Object.keys(input) as Array<keyof SettlementInput>) {
        if (editing[k] !== input[k]) (patch as Record<string, unknown>)[k] = input[k]
      }
      if (Object.keys(patch).length) await updateSettlement(db, editing, patch)
    } else {
      await createSettlement(db, group.id, input)
      toast({ message: 'Settlement recorded' })
    }
    onClose()
  }

  const remove = async () => {
    if (!editing) return
    await setSettlementDeleted(db, editing, true)
    onClose()
    toast({ message: 'Payment deleted', action: { label: 'Undo', onClick: () => void setSettlementDeleted(db, editing, false) } })
  }

  return (
    <Sheet open={open} onClose={onClose} title={editing ? 'Payment' : 'Record a payment'} detent="large">
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <SelectField label="From" value={from} onChange={(e) => setFrom(e.target.value)} options={[{ value: '', label: 'Choose…' }, ...options]} />
        {tried && errors.from && <p className="-mt-3 text-caption text-negative">{errors.from}</p>}
        <SelectField label="To" value={to} onChange={(e) => setTo(e.target.value)} options={[{ value: '', label: 'Choose…' }, ...options]} />
        {tried && errors.to && <p className="-mt-3 text-caption text-negative">{errors.to}</p>}
        <div className="flex items-start gap-3">
          <TextField className="min-w-0 flex-1" label={`Amount (${paidIn})`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={tried ? errors.amount : undefined} />
          <SelectField
            className="w-28 shrink-0"
            label="Paid in"
            value={paidIn}
            onChange={(e) => {
              setPaidIn(e.target.value)
              setRateEdited(false)
            }}
            options={currencies}
          />
        </div>
        <SelectField
          label="Settles balance in"
          value={base}
          onChange={(e) => {
            setBase(e.target.value)
            setRateEdited(false)
          }}
          options={currencies}
        />
        {foreign && (
          <TextField
            label={`Exchange rate: 1 ${paidIn} in ${base}`}
            inputMode="decimal"
            value={rate}
            error={tried ? errors.rate : undefined}
            onChange={(e) => {
              setRate(e.target.value)
              setRateEdited(true)
            }}
            hint={
              <>
                {settled !== null && settled > 0 ? `Settles ${formatAmount(settled, base, { locale }).text}, locked on the payment. ` : ''}
                {rateEdited ? 'Your rate.' : fx?.date ? `ECB rate of ${fx.date}.` : 'No cached rate yet: enter it.'}
              </>
            }
          />
        )}
        <TextField label="Date" type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        <TextField label="Note" value={note} maxLength={200} placeholder="Optional" onChange={(e) => setNote(e.target.value)} />
        <p className="text-caption text-muted">Payments settle balances. They never count as spending.</p>
        {editing && (
          <Button variant="destructive" onClick={remove}>
            Delete payment
          </Button>
        )}
        <Button type="submit" size="lg">
          {editing ? 'Save' : 'Record payment'}
        </Button>
      </form>
    </Sheet>
  )
}
