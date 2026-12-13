import { useLiveQuery } from 'dexie-react-hooks'
import { useMemo } from 'react'
import {
  Baby,
  Beer,
  BedDouble,
  Building2,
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
  Shirt,
  ShoppingBag,
  ShoppingBasket,
  SquareParking,
  Tent,
  Ticket,
  TrainFront,
  TramFront,
  Utensils,
  Wifi,
  type LucideIcon,
} from 'lucide-react'
import { dbCache, readPersistedGroup, writePersistedGroup } from '../../db/cache'
import { useData } from '../../db/DataProvider'
import type { Category } from '../../db/types'
import { useAuth } from '../auth/AuthProvider'

// Categories (DESIGN.md §2.4): 8 built-in top-level categories + curated
// built-in subcategories (fixed slugs seeded on the server too) plus custom
// group categories/subcategories, which pick an icon from the allowlist below
// (mirrored in backend/internal/groups/categories.go) and one of the 8 colors.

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
  'train-front': TrainFront,
  'square-parking': SquareParking,
  tent: Tent,
  'building-2': Building2,
  shirt: Shirt,
}

export const CATEGORY_COLORS = ['food', 'groceries', 'transport', 'lodging', 'activities', 'utilities', 'shopping', 'other'] as const

export interface CategoryView {
  id: string
  parent_id: string | null
  name: string
  icon: string
  color: string
  builtin: boolean
  deleted: boolean
}

export const BUILTIN_TOP_CATEGORIES: CategoryView[] = [
  { id: 'food', name: 'Food', icon: 'utensils', color: 'food' },
  { id: 'groceries', name: 'Groceries', icon: 'shopping-basket', color: 'groceries' },
  { id: 'transport', name: 'Transport', icon: 'tram-front', color: 'transport' },
  { id: 'lodging', name: 'Lodging', icon: 'bed-double', color: 'lodging' },
  { id: 'activities', name: 'Activities', icon: 'ticket', color: 'activities' },
  { id: 'utilities', name: 'Utilities', icon: 'plug-zap', color: 'utilities' },
  { id: 'shopping', name: 'Shopping', icon: 'shopping-bag', color: 'shopping' },
  { id: 'other', name: 'Other', icon: 'circle-ellipsis', color: 'other' },
].map((c) => ({ ...c, parent_id: null, builtin: true, deleted: false }))

export const BUILTIN_SUBCATEGORIES: CategoryView[] = [
  { id: 'food:dining', parent_id: 'food', name: 'Dining', icon: 'utensils', color: 'food' },
  { id: 'food:coffee', parent_id: 'food', name: 'Coffee', icon: 'coffee', color: 'food' },
  { id: 'food:drinks', parent_id: 'food', name: 'Drinks', icon: 'beer', color: 'food' },
  { id: 'transport:flights', parent_id: 'transport', name: 'Flights', icon: 'plane', color: 'transport' },
  { id: 'transport:train', parent_id: 'transport', name: 'Train', icon: 'train-front', color: 'transport' },
  { id: 'transport:taxi', parent_id: 'transport', name: 'Taxi', icon: 'car', color: 'transport' },
  { id: 'transport:fuel', parent_id: 'transport', name: 'Fuel', icon: 'fuel', color: 'transport' },
  { id: 'lodging:hotel', parent_id: 'lodging', name: 'Hotel', icon: 'building-2', color: 'lodging' },
  { id: 'lodging:rental', parent_id: 'lodging', name: 'Rental', icon: 'house', color: 'lodging' },
  { id: 'lodging:camping', parent_id: 'lodging', name: 'Camping', icon: 'tent', color: 'lodging' },
  { id: 'activities:tickets', parent_id: 'activities', name: 'Tickets', icon: 'ticket', color: 'activities' },
  { id: 'activities:nightlife', parent_id: 'activities', name: 'Nightlife', icon: 'music', color: 'activities' },
  { id: 'utilities:internet', parent_id: 'utilities', name: 'Internet', icon: 'wifi', color: 'utilities' },
  { id: 'utilities:rent', parent_id: 'utilities', name: 'Rent', icon: 'house', color: 'utilities' },
  { id: 'shopping:gifts', parent_id: 'shopping', name: 'Gifts', icon: 'gift', color: 'shopping' },
  { id: 'shopping:clothing', parent_id: 'shopping', name: 'Clothing', icon: 'shirt', color: 'shopping' },
].map((c) => ({ ...c, builtin: true, deleted: false }))

export const BUILTIN_CATEGORIES: CategoryView[] = [...BUILTIN_TOP_CATEGORIES, ...BUILTIN_SUBCATEGORIES]

export const OTHER = BUILTIN_TOP_CATEGORIES[7]

export function categoryViews(custom: readonly Category[]): CategoryView[] {
  return [
    ...BUILTIN_CATEGORIES,
    ...custom.map((c) => ({
      id: c.id,
      parent_id: c.parent_id ?? null,
      name: c.name,
      icon: c.icon,
      color: c.color,
      builtin: false,
      deleted: c.deleted_at !== null,
    })),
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

/** Top-level categories only (parent_id === null). */
export function topLevelCategories(list: readonly CategoryView[], includeId?: string | null): CategoryView[] {
  return list.filter((c) => c.parent_id === null && (!c.deleted || c.id === includeId))
}

/** Live subcategories belonging to a top-level parent category. */
export function subcategoriesOf(list: readonly CategoryView[], parentId: string, includeId?: string | null): CategoryView[] {
  return list.filter((c) => c.parent_id === parentId && (!c.deleted || c.id === includeId))
}

/** Returns the parent CategoryView when `cat` is a subcategory, else null. */
export function parentCategoryOf(list: readonly CategoryView[], cat: CategoryView): CategoryView | null {
  if (!cat.parent_id) return null
  return list.find((c) => c.id === cat.parent_id) ?? null
}

/** Resolves any category id (top-level or subcategory) to its top-level CategoryView. */
export function rootCategory(list: readonly CategoryView[], id: string | null): CategoryView {
  const cat = findCategory(list, id)
  if (!cat.parent_id) return cat
  return list.find((c) => c.id === cat.parent_id) ?? cat
}

/** Full display label: "Transport · Flights" for subcategories, or "Transport" for top-level. */
export function categoryDisplayName(list: readonly CategoryView[], id: string | null, sep = ' · '): string {
  const cat = findCategory(list, id)
  const parent = parentCategoryOf(list, cat)
  return parent ? `${parent.name}${sep}${cat.name}` : cat.name
}

export interface CategoryRollup {
  parent: CategoryView
  total: number
  /** Subcategory breakdown when at least one subcategory has spend (includes direct parent spend if > 0). */
  subcategories: Array<{ cat: CategoryView; total: number; isDirect?: boolean }>
}

/**
 * Rolls subcategory totals up into their top-level parent category (largest
 * total first). Keeps per-subcategory totals attached so Charts can expand a
 * parent row on tap without cluttering the donut.
 */
export function rollupCategories(
  entries: ReadonlyArray<{ id: string | null; total: number }>,
  categories: readonly CategoryView[],
): CategoryRollup[] {
  const buckets = new Map<
    string,
    { parent: CategoryView; total: number; direct: number; subs: Map<string, { cat: CategoryView; total: number }> }
  >()
  for (const e of entries) {
    if (e.total === 0) continue
    const cat = findCategory(categories, e.id)
    const parent = rootCategory(categories, e.id)
    let b = buckets.get(parent.id)
    if (!b) {
      b = { parent, total: 0, direct: 0, subs: new Map() }
      buckets.set(parent.id, b)
    }
    b.total += e.total
    if (cat.parent_id !== null && cat.id !== parent.id) {
      const prev = b.subs.get(cat.id)
      if (prev) prev.total += e.total
      else b.subs.set(cat.id, { cat, total: e.total })
    } else {
      b.direct += e.total
    }
  }
  return [...buckets.values()]
    .map((b) => {
      const hasSubs = b.subs.size > 0
      const subcategories: CategoryRollup['subcategories'] = hasSubs
        ? [
            ...[...b.subs.values()],
            ...(b.direct > 0 ? [{ cat: b.parent, total: b.direct, isDirect: true }] : []),
          ].sort((x, y) => y.total - x.total || x.cat.name.localeCompare(y.cat.name))
        : []
      return { parent: b.parent, total: b.total, subcategories }
    })
    .sort((a, b) => b.total - a.total || a.parent.id.localeCompare(b.parent.id))
}

/** Category icon tile: icon in the color on a 14% tint (DESIGN.md §2.4). */
export function CategoryTile({ category, size = 36 }: { category: Pick<CategoryView, 'icon' | 'color'>; size?: 36 | 32 | 28 }) {
  const Icon = CATEGORY_ICONS[category.icon] ?? CircleEllipsis
  const color = `var(--cat-${category.color})`
  const iconSize = size === 28 ? 16 : 20
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-sm"
      style={{ width: size, height: size, color, background: `color-mix(in srgb, ${color} 14%, var(--surface))` }}
    >
      <Icon size={iconSize} strokeWidth={1.75} />
    </span>
  )
}
