import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { useToast } from '../components/ui/Toast'
import { useAuth } from '../features/auth/AuthProvider'
import { loadOnce, loadWithRetry } from '../lib/preload'
import { useNavigate } from '../lib/router'
import { DataContext, SyncStatusContext, type DataValue, type FullSyncStatus } from './DataContext'
import type { DataRuntimeProps } from './DataRuntime'

export { useData, useOptionalData, useSyncStatus } from './DataContext'

type RuntimeComponent = ComponentType<DataRuntimeProps>

const runtime = loadOnce<RuntimeComponent>(() => import('./DataRuntime').then((m) => m.DataRuntime))

export function loadDataRuntime(): Promise<RuntimeComponent> {
  return runtime.get()
}

const initialSyncStatus = (): FullSyncStatus => ({
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  syncing: false,
  queued: 0,
})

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
  const [Runtime, setRuntime] = useState<RuntimeComponent | null>(() => runtime.cached())
  const [value, setValue] = useState<DataValue | null>(null)
  const [syncStatus, setSyncStatus] = useState<FullSyncStatus>(initialSyncStatus)
  // The status belongs to the account's engine: don't show the previous
  // account's queue while the next one's runtime starts.
  const [statusUser, setStatusUser] = useState(userId)
  if (statusUser !== userId) {
    setStatusUser(userId)
    setSyncStatus(initialSyncStatus())
  }

  useEffect(() => {
    if (!userId) {
      setValue(null)
      return
    }
    if (Runtime) return
    return loadWithRetry(loadDataRuntime, (C) => setRuntime(() => C))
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
