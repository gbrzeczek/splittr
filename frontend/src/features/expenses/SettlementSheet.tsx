import { useEffect, useState } from 'react'
import { Button, SelectField, Sheet, TextField, useToast } from '../../components/ui'
import { useData } from '../../db/DataProvider'
import { createSettlement, setSettlementDeleted, updateSettlement, type SettlementInput } from '../../db/mutations'
import type { Settlement } from '../../db/types'
import { todayISO } from '../../lib/dates'
import { userLocale } from '../../lib/locale'
import { amountInput, parseAmount } from '../../lib/money'
import type { GroupDetail } from '../groups/queries'

export interface SettlementPrefill {
  from: string
  to: string
  amount: number
}

/** Record or edit a direct payment between two members (DESIGN.md §7.9). */
export function SettlementSheet({ open, onClose, detail, editing, prefill }: {
  open: boolean
  onClose: () => void
  detail: GroupDetail
  editing?: Settlement | null
  prefill?: SettlementPrefill | null
}) {
  const { db } = useData()
  const toast = useToast()
  const { group, me, members, active } = detail
  const currency = group.default_currency
  const locale = userLocale()
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(todayISO())
  const [note, setNote] = useState('')
  const [tried, setTried] = useState(false)

  useEffect(() => {
    if (!open) return
    setTried(false)
    if (editing) {
      setFrom(editing.from_member_id)
      setTo(editing.to_member_id)
      setAmount(amountInput(editing.amount_minor, currency, locale))
      setDate(editing.settled_at)
      setNote(editing.note)
    } else {
      setFrom(prefill?.from ?? me.id)
      setTo(prefill?.to ?? active.find((m) => m.id !== me.id)?.id ?? '')
      setAmount(prefill ? amountInput(prefill.amount, currency, locale) : '')
      setDate(todayISO())
      setNote('')
    }
  }, [open, editing?.id, prefill?.from, prefill?.to, prefill?.amount]) // inputs captured on open

  const people = members.filter((m) => m.deleted_at === null && (m.left_at === null || m.id === from || m.id === to))
  const options = people.map((m) => ({ value: m.id, label: m.id === me.id ? `${m.display_name} (you)` : m.display_name }))
  const minor = parseAmount(amount, currency, locale)
  const errors: Record<string, string> = {}
  if (!from) errors.from = 'Choose who paid.'
  if (!to || to === from) errors.to = 'Choose who was paid (someone else).'
  if (minor === null || minor <= 0) errors.amount = 'Enter an amount above zero.'

  const save = async () => {
    setTried(true)
    if (Object.keys(errors).length || minor === null) return
    const input: SettlementInput = { from_member_id: from, to_member_id: to, amount_minor: minor, note: note.trim(), settled_at: date }
    if (editing) {
      const patch: Partial<SettlementInput> = {}
      for (const k of Object.keys(input) as Array<keyof SettlementInput>) {
        const cur = { from_member_id: editing.from_member_id, to_member_id: editing.to_member_id, amount_minor: editing.amount_minor, note: editing.note, settled_at: editing.settled_at }[k]
        if (cur !== input[k]) (patch as Record<string, unknown>)[k] = input[k]
      }
      if (Object.keys(patch).length) await updateSettlement(db, editing, patch)
    } else {
      await createSettlement(db, group.id, currency, input)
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
    <Sheet open={open} onClose={onClose} title={editing ? 'Payment' : 'Record a payment'}>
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
        <TextField label={`Amount (${currency})`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={tried ? errors.amount : undefined} />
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
