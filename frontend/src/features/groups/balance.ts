import { balances } from '../../ledger'
import type { SplittrDB } from '../../db/database'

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
  try {
    const list = balances(
      members.map((m) => m.id),
      expenses.filter((e) => e.deleted_at === null),
      settlements
        .filter((s) => s.deleted_at === null)
        .map((s) => ({ from: s.from_member_id, to: s.to_member_id, amount: s.amount_minor })),
    )
    return new Map(list.map((b) => [b.member_id, b.net]))
  } catch {
    return null
  }
}
