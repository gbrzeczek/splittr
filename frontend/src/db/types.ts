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
  /** Private: only ever set on the viewer's own membership. */
  personal_budget_minor: number | null
  joined_at: number
  left_at: number | null
  version: number
  updated_at: number
  deleted_at: number | null
}

export type EntityType = 'group' | 'group_member'
export type Op = 'create' | 'update' | 'delete' | 'restore'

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

/**
 * Minimal local shape of expenses and settlements, in the group's base
 * currency, used for balances (the leave warning). Phase 3 syncs and fills
 * these tables.
 */
export interface LocalExpense {
  id: string
  group_id: string
  deleted_at: number | null
  payers: Array<{ member_id: string; amount: number }>
  shares: Array<{ member_id: string; amount: number }>
}

export interface LocalSettlement {
  id: string
  group_id: string
  deleted_at: number | null
  from_member_id: string
  to_member_id: string
  amount_minor: number
}

export interface Meta {
  key: string
  value: unknown
}
