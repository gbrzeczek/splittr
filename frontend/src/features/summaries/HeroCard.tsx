import { useMemo, useState, type FormEvent } from 'react'
import { Amount, Button, ProgressBar, Sheet, TextField } from '../../components/ui'
import { useData } from '../../db/DataProvider'
import { setBudget } from '../../db/mutations'
import type { MemberPrefs } from '../../db/types'
import { userLocale } from '../../lib/locale'
import { amountInput, formatAmount, parseAmount } from '../../lib/money'
import type { GroupDetail } from '../groups/queries'
import type { GroupLedger } from '../expenses/queries'
import { percentOf, summarize, type CurrencySummary } from './summary'

/** Per-currency summaries of a group for the signed-in member. */
export function useSummaries(detail: GroupDetail, ledger: GroupLedger | undefined, me: string | null = detail.me.id): CurrencySummary[] | null {
  const { group, members } = detail
  return useMemo(() => {
    if (!ledger) return null
    return summarize({
      expenses: ledger.expenses,
      settlements: ledger.settlements,
      memberIds: members.filter((m) => m.deleted_at === null).map((m) => m.id),
      me,
      group,
    })
  }, [ledger, members, group, me])
}

/** "€58.97 / DAY" */
function perDayLabel(minor: number, currency: string): string {
  return `${formatAmount(minor, currency, { locale: userLocale() }).text} / day`
}

/**
 * The *Spent by me* hero card (DESIGN.md §7.7): my share of expenses in the
 * group's main currency (other currencies listed below it), my daily burn
 * rate on trips with dates, and my private budget's progress.
 */
export function HeroCard({ detail, summaries }: { detail: GroupDetail; summaries: CurrencySummary[] }) {
  const [editing, setEditing] = useState(false)
  const { group, prefs } = detail
  const main = summaries.find((s) => s.currency === group.default_currency) ?? summaries[0]
  const currency = main?.currency ?? group.default_currency
  const others = summaries.filter((s) => s !== main && s.spentByMe !== 0)
  const budget = prefs.personal_budget_minor
  const budgetCurrency = prefs.personal_budget_currency ?? currency
  const budgetSpent = summaries.find((s) => s.currency === budgetCurrency)?.spentByMe ?? 0
  const locale = userLocale()
  return (
    <section className="mx-gutter flex flex-col gap-2 rounded-lg bg-surface p-4" aria-label="Spent by me">
      <div className="flex items-center justify-between gap-2">
        <span className="text-label uppercase text-muted">Spent by me</span>
        {main?.myPerDay != null && <span className="text-label uppercase text-muted">{perDayLabel(main.myPerDay, currency)}</span>}
      </div>
      <Amount minor={main?.spentByMe ?? 0} currency={currency} className="text-amount-hero" />
      {others.map((s) => (
        <span key={s.currency} className="text-subhead text-muted">
          + <Amount minor={s.spentByMe} currency={s.currency} /> in {s.currency}
        </span>
      ))}
      {budget !== null ? (
        <button type="button" className="-mx-1 mt-1 flex flex-col gap-1.5 rounded-md px-1 py-1 text-left" onClick={() => setEditing(true)} aria-label="Edit your private budget">
          <ProgressBar value={budgetSpent} max={budget} label="Spent of your private budget" />
          <span className={budgetSpent > budget ? 'text-caption text-negative' : budgetSpent * 10 >= budget * 9 ? 'text-caption text-warning' : 'text-caption text-muted'}>
            {budgetSpent > budget
              ? `${formatAmount(budgetSpent - budget, budgetCurrency, { locale }).text} over your private ${formatAmount(budget, budgetCurrency, { locale }).text} budget`
              : `${percentOf(budgetSpent, budget)}% of your private ${formatAmount(budget, budgetCurrency, { locale }).text} budget`}
          </span>
        </button>
      ) : (
        <Button variant="ghost" size="sm" className="-ml-3.5 self-start" onClick={() => setEditing(true)}>
          Set a private budget
        </Button>
      )}
      <BudgetSheet open={editing} onClose={() => setEditing(false)} prefs={prefs} currency={budgetCurrency} />
    </section>
  )
}

/** Sets or removes my private budget (only my devices ever see it). */
export function BudgetSheet({ open, onClose, prefs, currency }: { open: boolean; onClose: () => void; prefs: MemberPrefs; currency: string }) {
  const { db } = useData()
  const locale = userLocale()
  const initial = prefs.personal_budget_minor != null ? amountInput(prefs.personal_budget_minor, currency, locale) : ''
  const [text, setText] = useState(initial)
  const [error, setError] = useState<string>()
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setText(initial)
      setError(undefined)
    }
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const v = parseAmount(text, currency, locale)
    if (v === null || v <= 0) {
      setError('Enter an amount above zero.')
      return
    }
    await setBudget(db, prefs.group_id, { amount_minor: v, currency })
    onClose()
  }
  return (
    <Sheet open={open} onClose={onClose} title="Private budget">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TextField
          label={`Budget in ${currency}`}
          name="budget"
          inputMode="decimal"
          autoComplete="off"
          value={text}
          onChange={(e) => setText(e.target.value)}
          error={error}
          hint="Only you can see this. It's compared with what you spent in this group: your share of expenses, not payments."
        />
        {prefs.personal_budget_minor != null && (
          <Button
            variant="destructive"
            onClick={async () => {
              await setBudget(db, prefs.group_id, null)
              onClose()
            }}
          >
            Remove budget
          </Button>
        )}
        <Button type="submit" size="lg">
          Save budget
        </Button>
      </form>
    </Sheet>
  )
}
