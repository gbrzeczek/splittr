import { balances } from '../../ledger'
import type { SplittrDB } from '../../db/database'
import type { Expense, Settlement } from '../../db/types'

/** Ledger effects of live expenses (base-currency amounts). */
export function expenseEffects(expenses: readonly Expense[]) {
  return expenses
    .filter((e) => e.deleted_at === null)
    .map((e) => ({
      payers: e.payers.map((p) => ({ member_id: p.member_id, amount: p.amount_minor })),
      shares: e.shares.map((s) => ({ member_id: s.member_id, amount: s.amount_minor })),
    }))
}

/** Net balances (positive = owed money); null if the ledger can't be balanced. */
export function computeBalances(memberIds: readonly string[], expenses: readonly Expense[], settlements: readonly Settlement[]): Map<string, number> | null {
  try {
    const list = balances(
      memberIds,
      expenseEffects(expenses),
      settlements
        .filter((s) => s.deleted_at === null)
        .map((s) => ({ from: s.from_member_id, to: s.to_member_id, amount: s.amount_minor })),
    )
    return new Map(list.map((b) => [b.member_id, b.net]))
  } catch {
    return null
  }
}

/**
 * Net balances of a group's members in its base currency, from local
 * expenses and settlements (positive = owed money). Members without any
 * activity are 0. Returns null if the local ledger can't be balanced.
 */
export async function groupBalances(db: SplittrDB, groupId: string): Promise<Map<string, number> | null> {
  const [members, expenses, settlements] = await Promise.all([
    db.members.where('group_id').equals(groupId).toArray(),
    db.expenses.where('group_id').equals(groupId).toArray(),
    db.settlements.where('group_id').equals(groupId).toArray(),
  ])
  return computeBalances(
    members.filter((m) => m.deleted_at === null).map((m) => m.id),
    expenses,
    settlements,
  )
}
