import { Dexie, type EntityTable } from 'dexie'
import type {
  Attachment,
  AttachmentBlob,
  Category,
  EntityType,
  Expense,
  Group,
  Member,
  MemberPrefs,
  Meta,
  OutboxEntry,
  PhotoBlob,
  RecurringRule,
  Settlement,
} from './types'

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
  expenses!: EntityTable<Expense, 'id'>
  settlements!: EntityTable<Settlement, 'id'>
  categories!: EntityTable<Category, 'id'>
  recurring!: EntityTable<RecurringRule, 'id'>
  attachments!: EntityTable<Attachment, 'id'>
  blobs!: EntityTable<AttachmentBlob, 'id'>
  meta!: EntityTable<Meta, 'key'>
  prefs!: EntityTable<MemberPrefs, 'group_id'>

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
    // Phase 3: expenses and settlements take their synced shape (the
    // Phase 2 placeholders were never filled), plus the new entities.
    this.version(2)
      .stores({
        expenses: 'id, group_id',
        settlements: 'id, group_id',
        categories: 'id, group_id',
        recurring: 'id, group_id',
        attachments: 'id, group_id, expense_id',
        blobs: 'id, group_id, pending',
      })
      .upgrade(async (tx) => {
        await tx.table('expenses').clear()
        await tx.table('settlements').clear()
      })
    // Phase 4: my private per-group settings (budget, notification mute).
    this.version(3).stores({ prefs: 'group_id' })
  }

  /** The table holding an entity type. */
  table_(t: EntityType) {
    switch (t) {
      case 'group':
        return this.groups
      case 'group_member':
        return this.members
      case 'expense':
        return this.expenses
      case 'settlement':
        return this.settlements
      case 'category':
        return this.categories
      case 'recurring_rule':
        return this.recurring
      case 'attachment':
        return this.attachments
      case 'member_prefs':
        return this.prefs
    }
  }

  /** Every table a sync write may touch (for rw transactions). */
  get syncTables() {
    return [
      this.groups,
      this.members,
      this.outbox,
      this.photos,
      this.expenses,
      this.settlements,
      this.categories,
      this.recurring,
      this.attachments,
      this.blobs,
      this.meta,
      this.prefs,
    ]
  }
}

export function dbName(userId: string): string {
  return `splittr-${userId}`
}
