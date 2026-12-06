import { createContext, useContext } from 'react'
import type { SplittrDB } from './database'
import type { SyncEngine, SyncStatus } from './sync'

export interface DataValue {
  db: SplittrDB
  engine: SyncEngine
}

export type FullSyncStatus = SyncStatus & { queued: number }

export const DataContext = createContext<DataValue | null>(null)
export const SyncStatusContext = createContext<FullSyncStatus | null>(null)

/** The local database and sync engine; only inside signed-in screens after DataRuntime loads. */
export function useData(): DataValue {
  const v = useContext(DataContext)
  if (!v) throw new Error('useData without a signed-in account')
  return v
}

export function useOptionalData(): DataValue | null {
  return useContext(DataContext)
}

export function useSyncStatus(): FullSyncStatus {
  const status = useContext(SyncStatusContext)
  if (status) return status
  return { online: typeof navigator === 'undefined' ? true : navigator.onLine, syncing: false, queued: 0 }
}
