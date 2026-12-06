import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { useToast } from '../components/ui/Toast'
import { useAuth } from '../features/auth/AuthProvider'
import { useNavigate } from '../lib/router'
import { DataContext, SyncStatusContext, type DataValue, type FullSyncStatus } from './DataContext'
import type { DataRuntimeProps } from './DataRuntime'

export { useData, useOptionalData, useSyncStatus } from './DataContext'

type RuntimeComponent = ComponentType<DataRuntimeProps>

let cachedRuntime: RuntimeComponent | null = null
let runtimePromise: Promise<RuntimeComponent> | null = null

export function loadDataRuntime(): Promise<RuntimeComponent> {
  if (cachedRuntime) return Promise.resolve(cachedRuntime)
  if (!runtimePromise) {
    runtimePromise = import('./DataRuntime').then((m) => {
      cachedRuntime = m.DataRuntime
      return m.DataRuntime
    })
  }
  return runtimePromise
}

/**
 * Lazily loads the IndexedDB + SyncEngine runtime after Frame 1 so Dexie,
 * sync, mutations, and ledger stay out of the cold-start entry bundle.
 * Never remounts children when the runtime becomes ready.
 */
export function DataProvider({ children }: { children: ReactNode }) {
  const { me, setMe } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const userId = me?.id
  const [Runtime, setRuntime] = useState<RuntimeComponent | null>(() => cachedRuntime)
  const [value, setValue] = useState<DataValue | null>(null)
  const [syncStatus, setSyncStatus] = useState<FullSyncStatus>(() => ({
    online: typeof navigator === 'undefined' ? true : navigator.onLine,
    syncing: false,
    queued: 0,
  }))

  useEffect(() => {
    if (!userId) {
      setValue(null)
      return
    }
    if (Runtime) return
    let cancelled = false
    void loadDataRuntime().then((C) => {
      if (!cancelled) setRuntime(() => C)
    })
    return () => {
      cancelled = true
    }
  }, [userId, Runtime])

  return (
    <DataContext.Provider value={value}>
      <SyncStatusContext.Provider value={syncStatus}>
        {userId && Runtime && (
          <Runtime
            userId={userId}
            toast={toast}
            navigate={navigate}
            setMe={setMe}
            onReady={setValue}
            onSyncStatus={setSyncStatus}
          />
        )}
        {children}
      </SyncStatusContext.Provider>
    </DataContext.Provider>
  )
}
