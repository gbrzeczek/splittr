import { ArrowRight, Copy, HandCoins, Users } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from '../../lib/router'
import { Amount, Avatar, Button, EmptyState, ListGroup, ListRow, useToast } from '../../components/ui'
import type { Member, PaymentHandle } from '../../db/types'
import type { Transfer } from '../../ledger'
import { computeLedgers, netsOf } from '../groups/balance'
import { NetBalancePill } from '../groups/GroupBits'
import type { GroupDetail } from '../groups/queries'
import { useGroupLedger } from './queries'
import { SettlementSheet, type SettlementPrefill } from './SettlementSheet'
import { avatarSeed } from '../../lib/avatar'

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
  const { me, members, active } = detail
  const [sheet, setSheet] = useState<{ prefill: SettlementPrefill | null } | null>(null)

  // Balances are kept per currency (an expense counts in the currency the
  // group had when it was added), so there is one set of transfers each.
  const { ledgers, transfers } = useMemo(() => {
    if (!ledger) return { ledgers: null, transfers: [] as CurrencyTransfer[] }
    const l = computeLedgers(members.filter((m) => m.deleted_at === null).map((m) => m.id), ledger.expenses, ledger.settlements)
    return { ledgers: l, transfers: (l ?? []).flatMap((c) => c.transfers.map((t) => ({ ...t, currency: c.currency }))) }
  }, [ledger, members])

  const byId = new Map(members.map((m) => [m.id, m]))
  const name = (id: string) => (id === me.id ? 'You' : (byId.get(id)?.display_name ?? 'Someone'))
  const nets = (id: string) => (ledgers ? netsOf(ledgers, id) : null)
  const myNets = nets(me.id) ?? []
  const mine = transfers.find((t) => t.from === me.id || t.to === me.id)
  const record = (t: CurrencyTransfer) => setSheet({ prefill: { from: t.from, to: t.to, amount: t.amount, currency: t.currency } })
  // Show active members, and anyone who left with money still open.
  const listed = members.filter((m) => m.deleted_at === null && (m.left_at === null || (nets(m.id) ?? []).length > 0))
  const solo = active.length < 2 && listed.length < 2 && transfers.length === 0

  const copy = async (h: PaymentHandle) => {
    toast({ message: (await copyText(h.value)) ? `Copied ${h.label}` : `${h.label}: ${h.value}` })
  }

  if (!ledger) return null

  if (solo) {
    return (
      <EmptyState
        icon={Users}
        title="Just you in this group"
        subtitle="Track your own expenses, budgets and charts here. Add people in More whenever you want to split costs."
        action={
          <Link to={`/groups/${detail.group.id}/more`} replace className="text-body-strong text-accent">
            Open More
          </Link>
        }
      />
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="mx-gutter flex items-center gap-3 rounded-lg bg-surface p-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-label text-muted">Net balance</span>
          {myNets.length === 0 ? (
            <span className="text-headline text-muted">Settled up</span>
          ) : (
            myNets.map(({ currency, net }) => (
              <span key={currency} className={net > 0 ? 'text-headline text-positive' : 'text-headline text-negative'}>
                <Amount minor={Math.abs(net)} currency={currency} effect={net > 0 ? 'owed' : 'owe'} /> {net > 0 ? 'owed to you' : 'you owe'}
              </span>
            ))
          )}
        </div>
        <Button
          size="sm"
          disabled={!mine}
          onClick={() => mine && record(mine)}
        >
          Settle up
        </Button>
      </section>

      <ListGroup
        header="Settle up"
        footer={
          transfers.length
            ? ledgers && ledgers.length > 1
              ? 'The fewest payments that settle everyone, per currency. A payment can be made in another currency at an exchange rate.'
              : 'The fewest payments that settle everyone. Recording one updates balances for everybody.'
            : undefined
        }
      >
        {transfers.length === 0 ? (
          <ListRow leading={<HandCoins size={20} strokeWidth={1.75} className="text-muted" aria-hidden />} leadingWidth={20} title="Everyone is settled up" />
        ) : (
          transfers.map((t) => <SuggestionRow key={`${t.currency}-${t.from}-${t.to}`} t={t} from={byId.get(t.from)} to={byId.get(t.to)} name={name} onCopy={copy} onRecord={() => record(t)} />)
        )}
      </ListGroup>

      <ListGroup header="Balances">
        {listed.map((m) => (
          <ListRow
            key={m.id}
            leading={<Avatar seed={avatarSeed(m)} name={m.display_name} ghost={m.user_id === null} />}
            leadingWidth={40}
            title={m.id === me.id ? `${m.display_name} (you)` : m.display_name}
            subtitle={m.left_at !== null ? 'Left the group' : undefined}
            trailing={<NetBalancePill nets={nets(m.id)} self={m.id === me.id} />}
          />
        ))}
        {listed.length >= 2 && <ListRow title={<span className="text-accent">Record a payment</span>} onClick={() => setSheet({ prefill: null })} />}
      </ListGroup>

      {sheet !== null && <SettlementSheet open onClose={() => setSheet(null)} detail={detail} prefill={sheet.prefill} />}
      {active.length < 2 && <p className="mx-gutter text-center text-caption text-muted">Add people in More whenever you want to split new expenses.</p>}
    </div>
  )
}

type CurrencyTransfer = Transfer & { currency: string }

function SuggestionRow({ t, from, to, name, onCopy, onRecord }: {
  t: CurrencyTransfer
  from?: Member
  to?: Member
  name: (id: string) => string
  onCopy: (h: PaymentHandle) => void
  onRecord: () => void
}) {
  const handles = to?.payment_info ?? []
  return (
    <div className="relative flex flex-col gap-2 px-4 py-3 not-first:before:absolute not-first:before:top-0 not-first:before:right-0 not-first:before:left-4 not-first:before:h-px not-first:before:bg-border not-first:before:content-['']">
      <div className="flex items-center gap-2">
        <Avatar seed={from ? avatarSeed(from) : t.from} name={from?.display_name ?? '?'} ghost={from?.user_id === null} size={32} />
        <span className="truncate text-body-strong">{name(t.from)}</span>
        <ArrowRight size={16} strokeWidth={1.75} className="shrink-0 text-muted" aria-label="pays" role="img" />
        <Avatar seed={to ? avatarSeed(to) : t.to} name={to?.display_name ?? '?'} ghost={to?.user_id === null} size={32} />
        <span className="min-w-0 flex-1 truncate text-body-strong">{name(t.to)}</span>
        <Amount minor={t.amount} currency={t.currency} className="shrink-0 text-body-strong" />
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
        <Button size="sm" variant="ghost" className="-mr-3.5" onClick={onRecord} aria-label={`Record payment from ${name(t.from)} to ${name(t.to)} in ${t.currency}`}>
          Record
        </Button>
      </div>
    </div>
  )
}
