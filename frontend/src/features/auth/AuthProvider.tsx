import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { clearPersistedGroups } from '../../db/snapshots'
import { ApiError, api, type Me } from '../../lib/api'

// The signed-in account is cached on the device so the app opens signed in
// while offline; the server stays the source of truth whenever reachable.

const CACHE_KEY = 'splittr.me'

function readCache(): Me | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    return raw ? (JSON.parse(raw) as Me) : null
  } catch {
    return null
  }
}

function writeCache(me: Me | null) {
  try {
    if (me) localStorage.setItem(CACHE_KEY, JSON.stringify(me))
    else localStorage.removeItem(CACHE_KEY)
  } catch {
    // storage unavailable
  }
}

interface AuthValue {
  /** undefined while the first check runs with nothing cached. */
  me: Me | null | undefined
  setMe: (me: Me | null) => void
  /**
   * Signs out (this device, or every device with `all`) and deletes this
   * account's local data from the device. An expired session (401) keeps
   * it, so queued offline changes survive signing back in.
   */
  signOut: (opts?: { all?: boolean }) => Promise<void>
}

const AuthContext = createContext<AuthValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMeState] = useState<Me | null | undefined>(() => readCache() ?? undefined)
  // Bumped on every explicit sign-in/out so a slower start-up /api/me
  // response (e.g. a 401 sent before a magic link set the cookie) cannot
  // overwrite the newer state.
  const generation = useRef(0)

  const setMe = useCallback((next: Me | null) => {
    generation.current++
    writeCache(next)
    if (!next) clearPersistedGroups()
    setMeState(next)
  }, [])

  useEffect(() => {
    let cancelled = false
    const started = generation.current
    const stale = () => cancelled || generation.current !== started
    api<Me>('GET', '/api/me')
      .then((m) => !stale() && setMe(m))
      .catch((e: unknown) => {
        if (stale()) return
        if (e instanceof ApiError && e.status === 401) setMe(null)
        // Offline or server unreachable: keep the cached account.
        else setMeState((cur) => (cur === undefined ? null : cur))
      })
    return () => {
      cancelled = true
    }
  }, [setMe])

  const signOut = useCallback(
    async (opts?: { all?: boolean }) => {
      const id = me?.id
      try {
        await api('POST', opts?.all ? '/api/auth/logout-all' : '/api/auth/logout')
      } catch (e) {
        // Signing this device out also works offline; "everywhere" needs the server.
        if (opts?.all) throw e
      }
      setMe(null)
      if (id && typeof indexedDB !== 'undefined') {
        await new Promise<void>((resolve) => {
          const req = indexedDB.deleteDatabase(`splittr-${id}`)
          req.onsuccess = () => resolve()
          req.onerror = () => resolve()
          req.onblocked = () => resolve()
        }).catch(() => {})
      }
    },
    [me?.id, setMe],
  )

  return <AuthContext.Provider value={{ me, setMe, signOut }}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthValue {
  const v = useContext(AuthContext)
  if (!v) throw new Error('useAuth outside AuthProvider')
  return v
}
