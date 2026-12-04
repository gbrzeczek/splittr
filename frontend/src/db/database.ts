import { Dexie, type EntityTable } from 'dexie'
import type { Group, LocalExpense, LocalSettlement, Member, Meta, OutboxEntry, PhotoBlob } from './types'

/**
 * The device's local source of truth (SPEC §2.1): one IndexedDB database per
 * signed-in account, so a shared device never mixes people's data and
 * signing out can drop it whole.
 */
export class SplittrDB extends Dexie {
  groups!: EntityTable<Group, 'id'>
  members!: EntityTable<Member, 'id'>
  outbox!: EntityTable<OutboxEntry, 'seq'>
  photos!: Dexie.Table<PhotoBlob, string>
  expenses!: EntityTable<LocalExpense, 'id'>
  settlements!: EntityTable<LocalSettlement, 'id'>
  meta!: EntityTable<Meta, 'key'>

  constructor(name: string) {
    super(name)
    this.version(1).stores({
      groups: 'id',
      members: 'id, group_id',
      outbox: '++seq, &mutation_id, entity_id, group_id',
      photos: 'group_id',
      expenses: 'id, group_id',
      settlements: 'id, group_id',
      meta: 'key',
    })
  }
}

export function dbName(userId: string): string {
  return `splittr-${userId}`
}
