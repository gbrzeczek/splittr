import { settleUp, type CurrencyLedger } from '../../ledger'
import type { SplittrDB } from '../../db/database'
import type { Expense, Settlement } from '../../db/types'

/** A member's non-zero net balance in one currency (positive = owed money). */
export interface Net {
  currency: string
  net: number
}

/**
 * Balances and simplified transfers per currency from live expenses and
 * settlements. Each expense or payment counts in its own base currency;
 * currencies are never converted into each other. Null if the local
 * ledger can't be balanced.
 */
export function computeLedgers(memberIds: readonly string[], expenses: readonly Expense[], settlements: readonly Settlement[]): CurrencyLedger[] | null {
  try {
    return settleUp(
      memberIds,
      expenses
        .filter((e) => e.deleted_at === null)
        .map((e) => ({
          currency: e.base_currency,
          payers: e.payers.map((p) => ({ member_id: p.member_id, amount: p.amount_minor })),
          shares: e.shares.map((s) => ({ member_id: s.member_id, amount: s.amount_minor })),
        })),
      settlements
        .filter((s) => s.deleted_at === null)
        .map((s) => ({ currency: s.base_currency, from: s.from_member_id, to: s.to_member_id, amount: s.base_amount_minor })),
    )
  } catch {
    return null
  }
}

/** A member's non-zero balances, one per currency (sorted by currency). */
export function netsOf(ledgers: readonly CurrencyLedger[], memberId: string): Net[] {
  const out: Net[] = []
  for (const l of ledgers) {
    const net = l.balances.find((b) => b.member_id === memberId)?.net ?? 0
    if (net !== 0) out.push({ currency: l.currency, net })
  }
  return out
}

/** Per-currency ledgers of a group from the local database. */
export async function groupLedgers(db: SplittrDB, groupId: string): Promise<CurrencyLedger[] | null> {
  const [members, expenses, settlements] = await Promise.all([
    db.members.where('group_id').equals(groupId).toArray(),
    db.expenses.where('group_id').equals(groupId).toArray(),
    db.settlements.where('group_id').equals(groupId).toArray(),
  ])
  return computeLedgers(
    members.filter((m) => m.deleted_at === null).map((m) => m.id),
    expenses,
    settlements,
  )
}
