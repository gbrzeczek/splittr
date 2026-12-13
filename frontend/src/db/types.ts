// Local copies of synced entities. Field names follow the API (snake_case)
// so server rows are stored as they arrive; see backend/internal/groups.

export type GroupKind = 'trip' | 'household' | 'other'

export interface Group {
  id: string
  name: string
  kind: GroupKind
  default_currency: string
  trip_start_date: string | null
  trip_end_date: string | null
  /** Empty = all active members. */
  default_split_member_ids: string[]
  /** Opaque id of the current photo (changes on replace), null = none. */
  photo: string | null
  guest_link_active: boolean
  created_by: string
  created_at: number
  /** 0 until the server has acknowledged the entity. */
  version: number
  updated_at: number
  deleted_at: number | null
}

export interface Member {
  id: string
  group_id: string
  /** null for placeholder ("ghost") members. */
  user_id: string | null
  display_name: string
  role: 'owner' | 'member'
  joined_at: number
  left_at: number | null
  version: number
  updated_at: number
  deleted_at: number | null
  /** The account's payment details (registered members only). */
  payment_info?: PaymentHandle[]
}

export type EntityType = 'group' | 'group_member' | 'expense' | 'settlement' | 'category' | 'recurring_rule' | 'attachment' | 'member_prefs'
export type Op = 'create' | 'update' | 'delete' | 'restore'

/**
 * My private settings for a group (SPEC §1.4, §1.5), keyed by group id.
 * Only my own devices ever receive them.
 */
export interface MemberPrefs {
  group_id: string
  personal_budget_minor: number | null
  personal_budget_currency: string | null
  push_muted: boolean
  version: number
  updated_at: number
}

export interface PaymentHandle {
  label: string
  value: string
}

export type SplitMode = 'even' | 'exact' | 'percent' | 'shares' | 'items'

/** One member's line in a split: input by mode, amount in the base currency. */
export interface SplitEntry {
  member_id: string
  /** Minor units (exact), parts per million (percent), shares, or 0 (even). */
  input: number
  amount_minor: number
}

export type ItemType = 'item' | 'tax' | 'tip' | 'discount'

export interface ExpenseItem {
  id: string
  name: string
  /** Original currency minor units. */
  amount_minor: number
  item_type: ItemType
  /** Quantities per member (items only). */
  members: Array<{ member_id: string; input: number }>
}

export interface Expense {
  id: string
  group_id: string
  title: string
  notes: string
  category_id: string | null
  expense_date: string
  original_amount_minor: number
  original_currency: string
  fx_rate_micros: number
  /** The group's currency the base amount is locked in. */
  base_currency: string
  base_amount_minor: number
  payer_split_mode: Exclude<SplitMode, 'items'>
  expense_split_mode: SplitMode
  payers: SplitEntry[]
  shares: SplitEntry[]
  items: ExpenseItem[]
  recurring_rule_id: string | null
  /** null when a recurring rule created it. */
  created_by: string | null
  created_at: number
  version: number
  updated_at: number
  deleted_at: number | null
}

export interface Settlement {
  id: string
  group_id: string
  from_member_id: string
  to_member_id: string
  /** What was paid, in original_currency. */
  original_amount_minor: number
  original_currency: string
  /** 1 original = fx_rate_micros / 1e6 base; 1000000 when the currencies match. */
  fx_rate_micros: number
  /** The balance this payment settles. */
  base_currency: string
  /** Locked amount counted in balances (base_currency minor units). */
  base_amount_minor: number
  note: string
  settled_at: string
  created_by?: string
  created_at: number
  version: number
  updated_at: number
  deleted_at: number | null
}

/** A custom group category (built-ins live in features/expenses/categories). */
export interface Category {
  id: string
  group_id: string
  /** Optional top-level parent category id (built-in or same-group custom); null/undefined = top-level. */
  parent_id?: string | null
  name: string
  icon: string
  color: string
  version: number
  updated_at: number
  deleted_at: number | null
}

export type Cadence = 'weekly' | 'monthly' | 'yearly'

/** The editable fields of an expense (create payload and recurring template). */
export interface ExpenseTemplate {
  title: string
  notes: string
  category_id: string | null
  expense_date?: string
  original_amount_minor: number
  original_currency: string
  fx_rate_micros: number
  payer_split_mode: Exclude<SplitMode, 'items'>
  payers: Array<{ member_id: string; input: number }>
  expense_split_mode: SplitMode
  shares: Array<{ member_id: string; input: number }>
  items: ExpenseItem[]
}

export interface RecurringRule {
  id: string
  group_id: string
  template: ExpenseTemplate
  cadence: Cadence
  start_date: string
  occurrences: number
  next_run_date: string
  active: boolean
  created_by?: string
  created_at: number
  version: number
  updated_at: number
  deleted_at: number | null
}

export interface Attachment {
  id: string
  group_id: string
  expense_id: string
  mime_type: string
  size_bytes: number
  uploaded_by?: string
  created_at: number
  /** 0 while the photo waits on this device to be uploaded. */
  version: number
  updated_at: number
  deleted_at: number | null
}

/**
 * Image bytes of an attachment: queued uploads (pending) and a cache of
 * uploaded ones so receipts open offline.
 */
export interface AttachmentBlob {
  id: string
  group_id: string
  expense_id: string
  blob: Blob
  pending: boolean
}

/** Cached ECB rates: 1 EUR = rates[c] / 1e6 of c. */
export interface FxTable {
  base: string
  date: string
  fetched_at: number
  rates: Record<string, number>
}

/** A queued local write waiting to be pushed (SPEC §5.1). */
export interface OutboxEntry {
  seq?: number
  mutation_id: string
  entity_type: EntityType
  entity_id: string
  /** Group the entity belongs to, so leaving a group can drop its entries. */
  group_id: string
  op: Op
  base_version: number
  payload: Record<string, unknown>
  created_at: number
}

/** Cached group photo, so photos render offline. */
export interface PhotoBlob {
  group_id: string
  photo: string
  blob: Blob
}

export interface Meta {
  key: string
  value: unknown
}
