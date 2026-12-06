import { useLiveQuery } from 'dexie-react-hooks'
import { useMemo } from 'react'
import {
  Baby,
  Beer,
  BedDouble,
  Car,
  CircleEllipsis,
  Coffee,
  Dog,
  Fuel,
  Gift,
  HeartPulse,
  House,
  Music,
  Plane,
  PlugZap,
  ShoppingBag,
  ShoppingBasket,
  Ticket,
  TramFront,
  Utensils,
  Wifi,
  type LucideIcon,
} from 'lucide-react'
import { dbCache, readPersistedGroup, writePersistedGroup } from '../../db/cache'
import { useData } from '../../db/DataProvider'
import type { Category } from '../../db/types'
import { useAuth } from '../auth/AuthProvider'

// Categories (DESIGN.md §2.4): 8 built-ins with fixed ids (seeded on the
// server too) plus custom group categories, which pick an icon from the
// allowlist below (mirrored in backend/internal/groups/categories.go) and
// one of the 8 category colors.

export const CATEGORY_ICONS: Record<string, LucideIcon> = {
  utensils: Utensils,
  'shopping-basket': ShoppingBasket,
  'tram-front': TramFront,
  'bed-double': BedDouble,
  ticket: Ticket,
  'plug-zap': PlugZap,
  'shopping-bag': ShoppingBag,
  'circle-ellipsis': CircleEllipsis,
  coffee: Coffee,
  beer: Beer,
  fuel: Fuel,
  plane: Plane,
  gift: Gift,
  'heart-pulse': HeartPulse,
  house: House,
  baby: Baby,
  dog: Dog,
  music: Music,
  wifi: Wifi,
  car: Car,
}

export const CATEGORY_COLORS = ['food', 'groceries', 'transport', 'lodging', 'activities', 'utilities', 'shopping', 'other'] as const

export interface CategoryView {
  id: string
  name: string
  icon: string
  color: string
  builtin: boolean
  deleted: boolean
}

export const BUILTIN_CATEGORIES: CategoryView[] = [
  { id: 'food', name: 'Food', icon: 'utensils', color: 'food' },
  { id: 'groceries', name: 'Groceries', icon: 'shopping-basket', color: 'groceries' },
  { id: 'transport', name: 'Transport', icon: 'tram-front', color: 'transport' },
  { id: 'lodging', name: 'Lodging', icon: 'bed-double', color: 'lodging' },
  { id: 'activities', name: 'Activities', icon: 'ticket', color: 'activities' },
  { id: 'utilities', name: 'Utilities', icon: 'plug-zap', color: 'utilities' },
  { id: 'shopping', name: 'Shopping', icon: 'shopping-bag', color: 'shopping' },
  { id: 'other', name: 'Other', icon: 'circle-ellipsis', color: 'other' },
].map((c) => ({ ...c, builtin: true, deleted: false }))

export const OTHER = BUILTIN_CATEGORIES[7]

export function categoryViews(custom: readonly Category[]): CategoryView[] {
  return [
    ...BUILTIN_CATEGORIES,
    ...custom.map((c) => ({ id: c.id, name: c.name, icon: c.icon, color: c.color, builtin: false, deleted: c.deleted_at !== null })),
  ]
}

/** Built-in and custom categories of a group (deleted ones included, flagged). */
export function useCategories(groupId: string): CategoryView[] {
  const { db } = useData()
  const { me } = useAuth()
  const meId = me?.id ?? ''
  const cache = dbCache(db)
  const cached = cache.categories.get(groupId) ?? (meId ? readPersistedGroup(meId, groupId)?.categories : undefined)
  const res = useLiveQuery(
    async () => {
      const list = await db.categories.where('group_id').equals(groupId).toArray()
      cache.categories.set(groupId, list)
      const detail = meId ? cache.groupDetail.get(`${meId}:${groupId}`) : undefined
      if (meId && detail) writePersistedGroup(meId, detail, cache.groupLedger.get(groupId), list)
      return { groupId, list }
    },
    [db, groupId, meId],
    cached ? { groupId, list: cached } : { groupId, list: [] },
  )
  const custom = res.groupId === groupId ? res.list : (cached ?? [])
  return useMemo(() => categoryViews(custom), [custom])
}

export function findCategory(list: readonly CategoryView[], id: string | null): CategoryView {
  return list.find((c) => c.id === id) ?? OTHER
}

/** 36px category tile: icon in the color on a 14% tint (DESIGN.md §2.4). */
export function CategoryTile({ category, size = 36 }: { category: Pick<CategoryView, 'icon' | 'color'>; size?: 36 | 32 }) {
  const Icon = CATEGORY_ICONS[category.icon] ?? CircleEllipsis
  const color = `var(--cat-${category.color})`
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-sm"
      style={{ width: size, height: size, color, background: `color-mix(in srgb, ${color} 14%, var(--surface))` }}
    >
      <Icon size={20} strokeWidth={1.75} />
    </span>
  )
}
