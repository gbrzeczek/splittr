import { useLiveQuery } from 'dexie-react-hooks'
import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { useToast } from '../components/ui'
import { useAuth } from '../features/auth/AuthProvider'
import { startPush } from '../lib/push'
import { clearDbCache, dbCache } from './cache'
import { SplittrDB, dbName } from './database'
import { SyncEngine, type SyncStatus } from './sync'

interface DataValue {
  db: SplittrDB
  engine: SyncEngine
}

const DataContext = createContext<DataValue | null>(null)

/**
 * Opens the signed-in account's local database and runs its sync engine.
 * Renders children either way; screens that need data use useData().
 */
export function DataProvider({ children }: { children: ReactNode }) {
  const { me, setMe } = useAuth()
  const toast = useToast()
  const userId = me?.id
  // The engine outlives renders; keep the latest navigate in a ref.
  const navigate = useNavigate()
  const nav = useRef(navigate)
  nav.current = navigate
  const value = useMemo<DataValue | null>(() => {
    if (!userId) return null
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
  }, [userId, toast, setMe]) // toast and setMe are stable

  useEffect(() => {
    if (!value) return
    value.engine.start()
    return () => {
      value.engine.stop()
      clearDbCache(value.db)
      value.db.close()
    }
  }, [value])

  // Web Push: re-register this device when notifications are allowed.
  useEffect(() => {
    if (value) startPush()
  }, [value])

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>
}

/** The local database and sync engine; only inside signed-in screens. */
export function useData(): DataValue {
  const v = useContext(DataContext)
  if (!v) throw new Error('useData without a signed-in account')
  return v
}

export function useOptionalData(): DataValue | null {
  return useContext(DataContext)
}

export function useSyncStatus(): SyncStatus & { queued: number } {
  const { db, engine } = useData()
  const status = useSyncExternalStore(engine.subscribe, engine.getStatus, engine.getStatus)
  const cache = dbCache(db)
  const queued = useLiveQuery(
    async () => {
      const count = await db.outbox.count()
      cache.outboxCount = count
      return count
    },
    [db],
    cache.outboxCount ?? 0,
  )
  return { ...status, queued }
}
