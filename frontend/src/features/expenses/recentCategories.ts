import { useLiveQuery } from 'dexie-react-hooks'
import { useData } from '../../db/DataProvider'
import type { Category, Expense, Group } from '../../db/types'
import { BUILTIN_CATEGORIES, BUILTIN_TOP_CATEGORIES } from './categories'

export interface ReusableCategory {
  key: string
  name: string
  icon: string
  color: string
  /** Resolved parent_id valid in `currentGroupId` (built-in id, matching local top-level id, or null). */
  parent_id: string | null
  parent_name: string | null
  source_group_id: string
  source_group_name: string
}

const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase()

const BUILTIN_TOP_BY_ID = new Map(BUILTIN_TOP_CATEGORIES.map((c) => [c.id, c]))

/**
 * Collects live custom categories from the user's other active groups so they
 * can be copied into `currentGroupId` in one tap, ordered with categories from
 * the most recently used groups first. Runs 100% locally against Dexie.
 */
export function collectReusableCategories(input: {
  groups: readonly Group[]
  expenses: readonly Pick<Expense, 'group_id' | 'expense_date' | 'created_at' | 'updated_at' | 'deleted_at'>[]
  categories: readonly Category[]
  currentGroupId: string
}): ReusableCategory[] {
  const { groups, expenses, categories, currentGroupId } = input

  const liveGroups = new Map<string, Group>()
  for (const g of groups) {
    if (g.deleted_at === null && g.id !== currentGroupId) liveGroups.set(g.id, g)
  }
  if (liveGroups.size === 0) return []

  // Group recency: latest live expense timestamp, falling back to latest category
  // or group creation/update time. Latest expense date breaks ties cleanly.
  const groupRecency = new Map<string, { ts: number; date: string }>()
  for (const g of liveGroups.values()) {
    groupRecency.set(g.id, { ts: Math.max(g.created_at, g.updated_at), date: '' })
  }
  for (const x of expenses) {
    if (x.deleted_at !== null) continue
    const rec = groupRecency.get(x.group_id)
    if (!rec) continue
    const ts = Math.max(x.created_at, x.updated_at)
    if (ts > rec.ts) rec.ts = ts
    if (x.expense_date > rec.date) rec.date = x.expense_date
  }
  for (const c of categories) {
    if (c.deleted_at !== null) continue
    const rec = groupRecency.get(c.group_id)
    if (!rec) continue
    if (c.updated_at > rec.ts) rec.ts = c.updated_at
  }

  // Index categories already live in currentGroupId (plus built-ins) so we
  // never suggest duplicates and can re-link custom subcategories whose parent
  // already exists in the current group by name.
  const currentLive = categories.filter((c) => c.group_id === currentGroupId && c.deleted_at === null)
  const existingKeys = new Set<string>()
  const currentTopByName = new Map<string, { id: string; name: string }>()
  for (const b of BUILTIN_CATEGORIES) {
    existingKeys.add(`${b.parent_id ?? ''}:${norm(b.name)}`)
    if (b.parent_id === null) currentTopByName.set(norm(b.name), { id: b.id, name: b.name })
  }
  for (const c of currentLive) {
    existingKeys.add(`${c.parent_id ?? ''}:${norm(c.name)}`)
    if (!c.parent_id) currentTopByName.set(norm(c.name), { id: c.id, name: c.name })
  }

  // Lookup map of custom categories across other groups to resolve custom parents.
  const byId = new Map<string, Category>()
  for (const c of categories) byId.set(c.id, c)

  // Candidate custom categories from other live groups (skip subcategories whose
  // custom parent in the source group was deleted).
  const candidates = categories.filter((c) => {
    if (c.deleted_at !== null || !liveGroups.has(c.group_id)) return false
    if (c.parent_id && !BUILTIN_TOP_BY_ID.has(c.parent_id)) {
      const srcParent = byId.get(c.parent_id)
      if (!srcParent || srcParent.deleted_at !== null) return false
    }
    return true
  })

  candidates.sort((a, b) => {
    const ra = groupRecency.get(a.group_id)!
    const rb = groupRecency.get(b.group_id)!
    if (rb.ts !== ra.ts) return rb.ts - ra.ts
    if (rb.date !== ra.date) return rb.date.localeCompare(ra.date)
    if (b.updated_at !== a.updated_at) return b.updated_at - a.updated_at
    return b.id.localeCompare(a.id)
  })

  const seen = new Set<string>()
  const out: ReusableCategory[] = []

  for (const c of candidates) {
    let parentId: string | null = null
    let parentName: string | null = null
    if (c.parent_id) {
      const builtinParent = BUILTIN_TOP_BY_ID.get(c.parent_id)
      if (builtinParent) {
        parentId = builtinParent.id
        parentName = builtinParent.name
      } else {
        const srcParent = byId.get(c.parent_id)
        const match = srcParent ? currentTopByName.get(norm(srcParent.name)) : undefined
        if (match) {
          parentId = match.id
          parentName = match.name
        }
      }
    }

    const dedupeKey = `${parentId ?? ''}:${norm(c.name)}`
    if (existingKeys.has(dedupeKey) || seen.has(dedupeKey)) continue
    seen.add(dedupeKey)

    const g = liveGroups.get(c.group_id)!
    out.push({
      key: `${c.id}:${dedupeKey}`,
      name: c.name,
      icon: c.icon,
      color: c.color,
      parent_id: parentId,
      parent_name: parentName,
      source_group_id: g.id,
      source_group_name: g.name,
    })
  }

  return out
}

/** Live list of custom categories from other active groups, most recently used groups first. */
export function useReusableCategories(currentGroupId: string): ReusableCategory[] {
  const { db } = useData()
  return useLiveQuery(
    async () => {
      const [groups, expenses, categories] = await Promise.all([
        db.groups.toArray(),
        db.expenses.toArray(),
        db.categories.toArray(),
      ])
      return collectReusableCategories({ groups, expenses, categories, currentGroupId })
    },
    [db, currentGroupId],
    [],
  )
}
