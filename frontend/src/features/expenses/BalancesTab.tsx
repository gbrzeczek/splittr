import { ArrowRight, Copy, HandCoins } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Amount, Avatar, Button, ListGroup, ListRow, useToast } from '../../components/ui'
import type { Member, PaymentHandle } from '../../db/types'
import { simplify, type Transfer } from '../../ledger'
import { computeBalances } from '../groups/balance'
import { NetBalancePill } from '../groups/GroupBits'
import type { GroupDetail } from '../groups/queries'
import { useGroupLedger } from './queries'
import { SettlementSheet, type SettlementPrefill } from './SettlementSheet'

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/** Net balances, simplified settle-up suggestions and payments (DESIGN.md §7.8–7.9). */
export function BalancesTab({ detail }: { detail: GroupDetail }) {
  const ledger = useGroupLedger(detail.group.id)
  const toast = useToast()
  const { group, me, members, active } = detail
  const currency = group.default_currency
  const [sheet, setSheet] = useState<{ prefill: SettlementPrefill | null } | null>(null)

  const { nets, transfers } = useMemo(() => {
    if (!ledger) return { nets: null, transfers: [] as Transfer[] }
    const n = computeBalances(members.filter((m) => m.deleted_at === null).map((m) => m.id), ledger.expenses, ledger.settlements)
    let t: Transfer[] = []
    if (n) {
      try {
        t = simplify([...n].map(([member_id, net]) => ({ member_id, net })))
      } catch {
        t = []
      }
    }
    return { nets: n, transfers: t }
  }, [ledger, members])

  const byId = new Map(members.map((m) => [m.id, m]))
  const name = (id: string) => (id === me.id ? 'You' : (byId.get(id)?.display_name ?? 'Someone'))
  const myNet = nets?.get(me.id) ?? 0
  const mine = transfers.find((t) => t.from === me.id || t.to === me.id)
  // Show active members, and anyone who left with money still open.
  const listed = members.filter((m) => m.deleted_at === null && (m.left_at === null || (nets?.get(m.id) ?? 0) !== 0))

  const copy = async (h: PaymentHandle) => {
    toast({ message: (await copyText(h.value)) ? `Copied ${h.label}` : `${h.label}: ${h.value}` })
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="mx-gutter flex items-center gap-3 rounded-lg bg-surface p-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-label uppercase text-muted">Net balance</span>
          {myNet === 0 ? (
            <span className="text-headline text-muted">Settled up</span>
          ) : (
            <span className={myNet > 0 ? 'text-headline text-positive' : 'text-headline text-negative'}>
              <Amount minor={myNet} currency={currency} signed effect={myNet > 0 ? 'owed' : 'owe'} /> {myNet > 0 ? 'owed to you' : 'you owe'}
            </span>
          )}
        </div>
        <Button
          size="sm"
          variant="secondary"
          disabled={!mine}
          onClick={() => mine && setSheet({ prefill: { from: mine.from, to: mine.to, amount: mine.amount } })}
        >
          Settle up
        </Button>
      </section>

      <ListGroup header="Settle up" footer={transfers.length ? 'The fewest payments that settle everyone. Recording one updates balances for everybody.' : undefined}>
        {transfers.length === 0 ? (
          <ListRow leading={<HandCoins size={20} strokeWidth={1.75} className="text-muted" aria-hidden />} leadingWidth={20} title="Everyone is settled up" />
        ) : (
          transfers.map((t) => <SuggestionRow key={`${t.from}-${t.to}`} t={t} from={byId.get(t.from)} to={byId.get(t.to)} name={name} currency={currency} onCopy={copy} onRecord={() => setSheet({ prefill: { from: t.from, to: t.to, amount: t.amount } })} />)
        )}
      </ListGroup>

      <ListGroup header="Balances">
        {listed.map((m) => (
          <ListRow
            key={m.id}
            leading={<Avatar id={m.id} name={m.display_name} ghost={m.user_id === null} />}
            leadingWidth={40}
            title={m.id === me.id ? `${m.display_name} (you)` : m.display_name}
            subtitle={m.left_at !== null ? 'Left the group' : undefined}
            trailing={<NetBalancePill net={nets?.get(m.id) ?? null} currency={currency} self={m.id === me.id} />}
          />
        ))}
        <ListRow title={<span className="text-accent">Record a payment</span>} onClick={() => setSheet({ prefill: null })} />
      </ListGroup>

      <SettlementSheet open={sheet !== null} onClose={() => setSheet(null)} detail={detail} prefill={sheet?.prefill ?? null} />
      {active.length < 2 && <p className="mx-gutter text-center text-caption text-muted">Add people in More to start splitting.</p>}
    </div>
  )
}

function SuggestionRow({ t, from, to, name, currency, onCopy, onRecord }: {
  t: Transfer
  from?: Member
  to?: Member
  name: (id: string) => string
  currency: string
  onCopy: (h: PaymentHandle) => void
  onRecord: () => void
}) {
  const handles = to?.payment_info ?? []
  return (
    <div className="relative flex flex-col gap-2 px-4 py-3 not-first:before:absolute not-first:before:top-0 not-first:before:right-0 not-first:before:left-4 not-first:before:h-px not-first:before:bg-border not-first:before:content-['']">
      <div className="flex items-center gap-2">
        <Avatar id={t.from} name={from?.display_name ?? '?'} ghost={from?.user_id === null} size={32} />
        <span className="truncate text-body-strong">{name(t.from)}</span>
        <ArrowRight size={16} strokeWidth={1.75} className="shrink-0 text-muted" aria-label="pays" role="img" />
        <Avatar id={t.to} name={to?.display_name ?? '?'} ghost={to?.user_id === null} size={32} />
        <span className="min-w-0 flex-1 truncate text-body-strong">{name(t.to)}</span>
        <Amount minor={t.amount} currency={currency} className="shrink-0 text-body-strong" />
      </div>
      <div className="flex items-center gap-2 pl-10">
        <div className="flex min-w-0 flex-1 flex-col">
          {handles.map((h) => (
            <span key={h.label + h.value} className="flex min-w-0 items-center gap-1 text-subhead text-muted">
              <span className="truncate">
                {h.label} {h.value}
              </span>
              <button type="button" className="flex size-8 shrink-0 items-center justify-center rounded-full text-accent" aria-label={`Copy ${h.label}`} onClick={() => onCopy(h)}>
                <Copy size={16} strokeWidth={1.75} aria-hidden />
              </button>
            </span>
          ))}
        </div>
        <Button size="sm" variant="secondary" onClick={onRecord} aria-label={`Record payment from ${name(t.from)} to ${name(t.to)}`}>
          Record payment
        </Button>
      </div>
    </div>
  )
}
