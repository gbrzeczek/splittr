import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useState } from 'react'
import { dbCache, readPersistedGroup, writePersistedGroup } from '../../db/cache'
import { useData } from '../../db/DataProvider'
import { fxTable } from '../../db/sync'
import type { Attachment, Expense, FxTable, RecurringRule, Settlement } from '../../db/types'
import { useAuth } from '../auth/AuthProvider'

export interface GroupLedger {
  expenses: Expense[]
  settlements: Settlement[]
  attachments: Attachment[]
  recurring: RecurringRule[]
}

/** A group's expenses, settlements, attachments and recurring rules, live. */
export function useGroupLedger(groupId: string): GroupLedger | undefined {
  const { db } = useData()
  const { me } = useAuth()
  const meId = me?.id ?? ''
  const cache = dbCache(db)
  const cached = cache.groupLedger.get(groupId) ?? (meId ? readPersistedGroup(meId, groupId)?.ledger : undefined)
  const res = useLiveQuery(
    async () => {
      const [expenses, settlements, attachments, recurring] = await Promise.all([
        db.expenses.where('group_id').equals(groupId).toArray(),
        db.settlements.where('group_id').equals(groupId).toArray(),
        db.attachments.where('group_id').equals(groupId).toArray(),
        db.recurring.where('group_id').equals(groupId).toArray(),
      ])
      const ledger: GroupLedger = { expenses, settlements, attachments, recurring }
      cache.groupLedger.set(groupId, ledger)
      const detail = meId ? cache.groupDetail.get(`${meId}:${groupId}`) : undefined
      if (meId && detail) writePersistedGroup(meId, detail, ledger, cache.categories.get(groupId))
      return { groupId, ledger }
    },
    [db, groupId, meId],
    cached ? { groupId, ledger: cached } : undefined,
  )
  if (!res || res.groupId !== groupId) return cached
  return res.ledger
}

/** The cached exchange-rate table (undefined until the first pull with rates). */
export function useFx(): FxTable | undefined {
  const { db } = useData()
  const cache = dbCache(db)
  return useLiveQuery(
    async () => {
      const table = await fxTable(db)
      cache.fx = table
      return table
    },
    [db],
    cache.fx,
  )
}

/** Object URL of an attachment's image (cached on the device), or null. */
export function useAttachmentUrl(a: Attachment | null): string | null {
  const { db } = useData()
  const cached = useLiveQuery(() => (a ? db.blobs.get(a.id) : undefined), [db, a?.id])
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!a || cached || a.version === 0 || !navigator.onLine) return
    let cancelled = false
    void fetch(`/api/groups/${a.group_id}/attachments/${a.id}`, { credentials: 'same-origin' })
      .then(async (res) => {
        if (!res.ok || cancelled) return
        const blob = await res.blob()
        await db.blobs.put({ id: a.id, group_id: a.group_id, expense_id: a.expense_id, blob, pending: false })
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [db, a, cached])
  useEffect(() => {
    if (!cached) {
      setUrl(null)
      return
    }
    const u = URL.createObjectURL(cached.blob)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [cached])
  return url
}
