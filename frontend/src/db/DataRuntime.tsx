import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { scheduleIdle } from '../lib/preload'
import type { NavigateFunction } from '../lib/router'
import { clearDbCache, dbCache } from './cache'
import type { DataValue, FullSyncStatus } from './DataContext'
import { SplittrDB, dbName } from './database'
import { SyncEngine } from './sync'

export interface DataRuntimeProps {
  userId: string
  toast: (opts: { message: string; action?: { label: string; onClick: () => void } }) => void
  navigate: NavigateFunction
  setMe: (me: null) => void
  onReady: (value: DataValue | null) => void
  onSyncStatus: (status: FullSyncStatus) => void
}

/**
 * Lazy-loaded IndexedDB + SyncEngine host so Dexie, mutations, sync, and ledger
 * stay out of the Frame-1 entry bundle while GroupsScreen paints from snapshot.
 */
export function DataRuntime({ userId, toast, navigate, setMe, onReady, onSyncStatus }: DataRuntimeProps) {
  const nav = useRef(navigate)
  nav.current = navigate

  const value = useMemo<DataValue>(() => {
    const db = new SplittrDB(dbName(userId))
    const engine = new SyncEngine(db, {
      onConflict: (c) =>
        toast({
          message: `${c.by} edited this while you were offline. Their version is kept in the history.`,
          action: c.groupId ? { label: 'View', onClick: () => nav.current(`/groups/${c.groupId}/activity?entity=${c.entityId}`) } : undefined,
        }),
      onRejected: (message) => toast({ message: `A change wasn't saved: ${message}` }),
      onSignedOut: () => setMe(null),
    })
    return { db, engine }
  }, [userId, toast, setMe])

  useEffect(() => {
    onReady(value)
    value.engine.start()
    return () => {
      value.engine.stop()
      clearDbCache(value.db)
      value.db.close()
      onReady(null)
    }
  }, [value, onReady])

  // Web Push: re-register this device when idle so startup stays fast.
  useEffect(
    () =>
      scheduleIdle(
        () => {
          void import('../lib/push').then(({ startPush }) => startPush())
        },
        { idleTimeout: 2500, fallbackDelay: 1200 },
      ),
    [value],
  )

  const status = useSyncExternalStore(value.engine.subscribe, value.engine.getStatus, value.engine.getStatus)
  const cache = dbCache(value.db)
  const queued = useLiveQuery(
    async () => {
      const count = await value.db.outbox.count()
      cache.outboxCount = count
      return count
    },
    [value.db],
    cache.outboxCount ?? 0,
  )

  useEffect(() => {
    onSyncStatus({ ...status, queued })
  }, [status, queued, onSyncStatus])

  return null
}
