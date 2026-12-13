import {
  Children,
  createContext,
  isValidElement,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react'
import { flushSync } from 'react-dom'
import { isStandalone } from './platform'
import { runRouteViewTransition } from './viewTransition'

// Minimal History API router matching the small client-only subset of
// react-router Splittr uses (~2 KiB gzip vs ~34 KiB for react-router v8).

export type NavigationAction = 'init' | 'push' | 'replace' | 'pop'

export interface RouterLocation {
  pathname: string
  search: string
  hash: string
  /** Stable per history entry (survives replace and reloads); keys scroll restoration. */
  key: string
  /** How this location was reached. */
  action: NavigationAction
}

export interface NavigateOptions {
  replace?: boolean
  /**
   * Back-button semantics: when the previous history entry is `to`, step back
   * to it instead of stacking a new entry; otherwise replace the current one.
   * Keeps the in-app back link and the iOS edge swipe in agreement.
   */
  back?: boolean
  /** Commit synchronously without a View Transition (an interactive swipe already animated it). */
  instant?: boolean
}

export type NavigateFunction = (to: string | number, options?: NavigateOptions) => void

interface RouterContextValue {
  location: RouterLocation
  navigate: (to: string | number, options?: NavigateOptions) => void
}

interface RouteMatchContextValue {
  basePath: string
  params: Record<string, string | undefined>
}

const RouterContext = createContext<RouterContextValue | null>(null)
const RouteMatchContext = createContext<RouteMatchContextValue>({ basePath: '', params: {} })

type ParsedURL = Pick<RouterLocation, 'pathname' | 'search' | 'hash'>

function parseURL(raw: string): ParsedURL {
  const hashIdx = raw.indexOf('#')
  const hash = hashIdx >= 0 ? raw.slice(hashIdx) : ''
  const beforeHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw
  const searchIdx = beforeHash.indexOf('?')
  const search = searchIdx >= 0 ? beforeHash.slice(searchIdx) : ''
  const pathname = (searchIdx >= 0 ? beforeHash.slice(0, searchIdx) : beforeHash) || '/'
  return { pathname, search, hash }
}

function formatURL(loc: ParsedURL): string {
  return `${loc.pathname}${loc.search}${loc.hash}`
}

function trimTrailingSlash(p: string): string {
  return p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p
}

function joinPaths(base: string, rel: string): string {
  if (rel.startsWith('/')) return rel
  const cleanBase = trimTrailingSlash(base)
  if (!rel) return cleanBase || '/'
  return `${cleanBase === '/' ? '' : cleanBase}/${rel.replace(/^\/+/, '')}`
}

function resolvePath(to: string, basePath: string): string {
  if (to.startsWith('/') || to.startsWith('?') || to.startsWith('#')) {
    if (to.startsWith('/')) return to
    return `${basePath || '/'}${to}`
  }
  return joinPaths(basePath, to)
}

/** What the router stores in `history.state`: the pathname of the entry below and this entry's key. */
interface HistoryStamp {
  splittrPrev: string | null
  splittrKey: string
  /** Key of the entry below (its scroll position is shown during the back swipe). */
  splittrPrevKey?: string | null
}

const newKey = () => Math.random().toString(36).slice(2, 10)

function readStamp(): HistoryStamp | null {
  const st = window.history.state as Partial<HistoryStamp> | null
  return st && 'splittrPrev' in st
    ? { splittrPrev: st.splittrPrev ?? null, splittrKey: st.splittrKey || newKey(), splittrPrevKey: st.splittrPrevKey ?? null }
    : null
}

/** The pathname of the history entry below the current one, if the router stacked it. */
export function previousPathname(): string | null {
  return typeof window === 'undefined' ? null : (readStamp()?.splittrPrev ?? null)
}

/** Where the entry below the current one was scrolled to. */
export function previousEntryScroll(): number {
  const k = typeof window === 'undefined' ? null : readStamp()?.splittrPrevKey
  return (k && scrollByKey.get(k)) || 0
}

/** Screens whose back link leads to the group list. */
export function isNestedPath(pathname: string): boolean {
  return pathname.startsWith('/groups/') || pathname === '/account'
}

/** Which screen a path belongs to: tab switches inside a group stay on one screen. */
export function screenOf(pathname: string): string {
  const m = /^\/groups\/[^/]+/.exec(pathname)
  return m ? m[0] : pathname
}

// --- Scroll positions per history entry -------------------------------------

const SCROLL_KEY = 'splittr.scroll'
const scrollByKey = new Map<string, number>()
try {
  const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(SCROLL_KEY) : null
  if (raw) for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, number>)) scrollByKey.set(k, v)
} catch {
  // Scroll memory is a convenience.
}
function persistScrolls() {
  try {
    sessionStorage.setItem(SCROLL_KEY, JSON.stringify(Object.fromEntries([...scrollByKey].slice(-50))))
  } catch {
    // ignore
  }
}

/** True while a sheet or swipe has frozen the page (scroll events are not the user's). */
const scrollFrozen = () => typeof document !== 'undefined' && document.documentElement.dataset.frozen !== undefined

// --- Last route, restored on a cold launch (iOS evicts backgrounded PWAs) ---

const LAST_ROUTE_KEY = 'splittr.lastRoute'
const LAST_GROUP_KEY = 'splittr.lastGroup'
/** How long a launch resumes where you left off. */
export const RESUME_WINDOW_MS = 6 * 60 * 60 * 1000

interface LastRoute {
  path: string
  scroll: number
  t: number
}

function storeGet<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}
function storeSet(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // ignore
  }
}

/** Only app screens are resumed, never auth, invite or guest links. */
function resumable(pathname: string): boolean {
  return pathname === '/' || isNestedPath(pathname)
}

/** One-shot params that must not replay on a resumed launch. */
function resumePath(loc: ParsedURL): string {
  const sp = new URLSearchParams(loc.search)
  sp.delete('add')
  sp.delete('quick-add')
  sp.delete('shared')
  const qs = sp.toString()
  return `${loc.pathname}${qs ? `?${qs}` : ''}`
}

function rememberRoute(loc: ParsedURL, scroll: number) {
  if (!resumable(loc.pathname)) return
  storeSet(LAST_ROUTE_KEY, { path: resumePath(loc), scroll: Math.max(0, Math.round(scroll)), t: Date.now() } satisfies LastRoute)
  const g = /^\/groups\/([^/]+)/.exec(loc.pathname)
  if (g) storeSet(LAST_GROUP_KEY, g[1])
}

/** The group the user was last in (for the "Add expense" home screen shortcut). */
export function lastGroupId(): string | null {
  const id = storeGet<string>(LAST_GROUP_KEY)
  return typeof id === 'string' && /^[\w-]+$/.test(id) ? id : null
}

/**
 * Where a cold launch opens. Home-screen launches land on `/` (start_url);
 * when the last session was recent, resume it like a native app would.
 * `/?quick-add=1` (the manifest shortcut) opens Quick Add in the last group.
 */
export function launchTarget(here: ParsedURL, standalone: boolean, now = Date.now()): { url: string; scroll: number } | null {
  if (here.pathname !== '/') return null
  const sp = new URLSearchParams(here.search)
  if (sp.get('quick-add') === '1') {
    const g = lastGroupId()
    return { url: g ? `/groups/${g}/expenses?add=1` : '/', scroll: 0 }
  }
  // A photo shared from another app (manifest share_target): the group screen takes it.
  if (sp.get('shared') === 'receipt') {
    const g = lastGroupId()
    return g ? { url: `/groups/${g}/expenses`, scroll: 0 } : null
  }
  if (here.search || here.hash || !standalone) return null
  const last = storeGet<LastRoute>(LAST_ROUTE_KEY)
  if (!last || typeof last.path !== 'string' || !last.path.startsWith('/') || now - last.t > RESUME_WINDOW_MS) return null
  const target = parseURL(last.path)
  if (!resumable(target.pathname)) return null
  return { url: last.path, scroll: typeof last.scroll === 'number' ? last.scroll : 0 }
}

/**
 * Stamps the launch entry. A cold start straight into a nested screen (a home
 * screen launch, a notification) gets the group list seeded underneath, so
 * the edge swipe goes to Groups like the back link does.
 */
function initHistory(): { key: string; resumed: boolean } {
  const existing = readStamp()
  if (existing) {
    // A reload keeps history.state; make sure the key is stored.
    if (!(window.history.state as Partial<HistoryStamp>).splittrKey) {
      window.history.replaceState(existing satisfies HistoryStamp, '')
    }
    return { key: existing.splittrKey, resumed: false }
  }
  const here = window.location
  let url = `${here.pathname}${here.search}${here.hash}`
  const resume = launchTarget(parseURL(url), isStandalone())
  if (resume) url = resume.url
  const target = parseURL(url)
  const key = newKey()
  if (resume) scrollByKey.set(key, resume.scroll)
  if (isNestedPath(target.pathname)) {
    const below = newKey()
    window.history.replaceState({ splittrPrev: null, splittrKey: below } satisfies HistoryStamp, '', '/')
    window.history.pushState({ splittrPrev: '/', splittrKey: key, splittrPrevKey: below } satisfies HistoryStamp, '', url)
  } else {
    window.history.replaceState({ splittrPrev: null, splittrKey: key } satisfies HistoryStamp, '', url)
  }
  return { key, resumed: resume !== null }
}

function currentWindowLocation(action: NavigationAction): RouterLocation {
  return {
    pathname: window.location.pathname || '/',
    search: window.location.search || '',
    hash: window.location.hash || '',
    key: readStamp()?.splittrKey ?? 'default',
    action,
  }
}

export function BrowserRouter({ children }: { children: ReactNode }) {
  const [location, setLocation] = useState<RouterLocation>(() => {
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual'
    initHistory()
    return currentWindowLocation('init')
  })
  // Tracks programmatic back-link navigation so tapping "‹ Groups" can run a
  // View Transition while native iOS edge-swipe popstate stays untouched.
  const programmaticBackRef = useRef<{ from: string; to: string; instant: boolean } | null>(null)

  useEffect(() => {
    const onPop = () => {
      const next = currentWindowLocation('pop')
      const back = programmaticBackRef.current
      programmaticBackRef.current = null
      if (back?.instant && back.to === next.pathname) {
        flushSync(() => setLocation(next))
        return
      }
      if (back && back.to === next.pathname && runRouteViewTransition(back.from, next.pathname, () => setLocation(next))) {
        return
      }
      startTransition(() => setLocation(next))
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const navigate = useCallback((to: string | number, options?: NavigateOptions) => {
    if (typeof to === 'number') {
      window.history.go(to)
      return
    }
    const fromPath = window.location.pathname || '/'
    const next = parseURL(to)
    const url = formatURL(next)
    const stamp = readStamp()
    const prev = stamp?.splittrPrev ?? null
    let action: NavigationAction
    let key: string
    if (options?.back) {
      if (prev !== null && prev === next.pathname) {
        programmaticBackRef.current = { from: fromPath, to: next.pathname, instant: options.instant === true }
        window.history.back()
        return
      }
      key = newKey()
      action = 'push' // a fresh screen replacing this one starts at the top
      window.history.replaceState({ splittrPrev: null, splittrKey: key } satisfies HistoryStamp, '', url)
    } else if (options?.replace) {
      key = stamp?.splittrKey ?? newKey()
      action = 'replace'
      window.history.replaceState({ splittrPrev: prev, splittrKey: key, splittrPrevKey: stamp?.splittrPrevKey ?? null } satisfies HistoryStamp, '', url)
    } else {
      key = newKey()
      action = 'push'
      if (stamp) scrollByKey.set(stamp.splittrKey, window.scrollY)
      window.history.pushState({ splittrPrev: fromPath, splittrKey: key, splittrPrevKey: stamp?.splittrKey ?? null } satisfies HistoryStamp, '', url)
    }
    const loc: RouterLocation = { ...next, key, action }
    if (options?.instant) {
      flushSync(() => setLocation(loc))
      return
    }
    if (runRouteViewTransition(fromPath, next.pathname, () => setLocation(loc))) {
      return
    }
    // A transition keeps the current screen on display while a lazy route's
    // chunk loads, instead of falling back to the full-screen <Suspense>.
    startTransition(() => setLocation(loc))
  }, [])

  const value = useMemo(() => ({ location, navigate }), [location, navigate])
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>
}

export function MemoryRouter({ initialEntries = ['/'], children }: { initialEntries?: string[]; children: ReactNode }) {
  const [state, setState] = useState(() => {
    const entries = (initialEntries.length ? initialEntries : ['/']).map((u, i) => ({ ...parseURL(u), key: `m${i}` }))
    return { entries, index: entries.length - 1, action: 'init' as NavigationAction, seq: entries.length }
  })

  const navigate = useCallback((to: string | number, options?: NavigateOptions) => {
    startTransition(() => setState((cur) => {
      if (typeof to === 'number') {
        const nextIndex = Math.max(0, Math.min(cur.entries.length - 1, cur.index + to))
        return { ...cur, index: nextIndex, action: 'pop' }
      }
      const next = parseURL(to)
      if (options?.back && cur.index > 0 && cur.entries[cur.index - 1].pathname === next.pathname) {
        return { ...cur, index: cur.index - 1, action: 'pop' }
      }
      if (options?.replace || options?.back) {
        const entries = cur.entries.slice()
        entries[cur.index] = { ...next, key: options.back ? `m${cur.seq}` : cur.entries[cur.index].key }
        return { entries, index: cur.index, action: options.back ? 'push' : 'replace', seq: cur.seq + 1 }
      }
      const entries = cur.entries.slice(0, cur.index + 1)
      entries.push({ ...next, key: `m${cur.seq}` })
      return { entries, index: entries.length - 1, action: 'push', seq: cur.seq + 1 }
    }))
  }, [])

  const entry = state.entries[state.index]
  const location = useMemo<RouterLocation>(() => ({ ...entry, action: state.action }), [entry, state.action])
  const value = useMemo(() => ({ location, navigate }), [location, navigate])
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>
}

/** Scrolls to `y` once the page is tall enough (content may still be rendering). */
function restoreScroll(y: number) {
  window.scrollTo(0, y)
  if (y <= 0) return
  const until = performance.now() + 700
  const retry = () => {
    if (Math.abs(window.scrollY - y) < 2 || performance.now() > until || scrollFrozen()) return
    window.scrollTo(0, y)
    requestAnimationFrame(retry)
  }
  requestAnimationFrame(retry)
}

/**
 * Native scroll behavior across navigations: a pushed screen starts at the
 * top, going back restores where you were, and a cold launch resumes the
 * last position. Replacing within one screen (tab switches) is left to the
 * screen. Also remembers the route for the next cold launch.
 */
export function ScrollRestoration() {
  const location = useLocation()
  const keyRef = useRef(location.key)
  const locRef = useRef(location)
  const prevScreen = useRef<string | null>(null)

  useLayoutEffect(() => {
    keyRef.current = location.key
    locRef.current = location
    const screen = screenOf(location.pathname)
    const changedScreen = prevScreen.current !== screen
    prevScreen.current = screen
    if (location.action === 'pop' || location.action === 'init') {
      restoreScroll(scrollByKey.get(location.key) ?? 0)
    } else if (location.action === 'push' || changedScreen) {
      window.scrollTo(0, 0)
    }
    rememberRoute(location, window.scrollY)
  }, [location])

  useEffect(() => {
    let frame = 0
    const onScroll = () => {
      if (frame || scrollFrozen()) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (scrollFrozen()) return
        scrollByKey.set(keyRef.current, window.scrollY)
      })
    }
    // Writing localStorage on every frame is wasteful; do it when leaving.
    const flush = () => {
      if (!scrollFrozen()) scrollByKey.set(keyRef.current, window.scrollY)
      rememberRoute(locRef.current, scrollByKey.get(keyRef.current) ?? 0)
      persistScrolls()
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])
  return null
}

function useRouterContext(): RouterContextValue {
  const ctx = useContext(RouterContext)
  if (!ctx) throw new Error('Router hook used outside BrowserRouter/MemoryRouter')
  return ctx
}

export function useLocation(): RouterLocation {
  return useRouterContext().location
}

export function useParams(): Record<string, string | undefined> {
  return useContext(RouteMatchContext).params
}

export function useNavigate(): NavigateFunction {
  const { navigate } = useRouterContext()
  const { basePath } = useContext(RouteMatchContext)
  const baseRef = useRef(basePath)
  baseRef.current = basePath
  return useCallback(
    (to: string | number, options?: NavigateOptions) => {
      if (typeof to === 'number') navigate(to, options)
      else navigate(resolvePath(to, baseRef.current), options)
    },
    [navigate],
  )
}

export function useSearchParams(): [
  URLSearchParams,
  (next: URLSearchParams | Record<string, string>, options?: NavigateOptions) => void,
] {
  const { location, navigate } = useRouterContext()
  const params = useMemo(() => new URLSearchParams(location.search), [location.search])
  const locRef = useRef(location)
  locRef.current = location

  const setParams = useCallback(
    (next: URLSearchParams | Record<string, string>, options?: NavigateOptions) => {
      const sp = next instanceof URLSearchParams ? next : new URLSearchParams(next)
      const qs = sp.toString()
      const search = qs ? `?${qs}` : ''
      navigate(`${locRef.current.pathname}${search}${locRef.current.hash}`, options)
    },
    [navigate],
  )
  return [params, setParams]
}

export interface RouteProps {
  path?: string
  index?: boolean
  element?: ReactNode
}

/** Route descriptor consumed by `<Routes>`. */
export function Route(_props: RouteProps): ReactElement | null {
  return null
}

function splitSegments(p: string): string[] {
  return p.split('/').filter(Boolean)
}

function safeDecode(seg: string): string {
  try {
    return decodeURIComponent(seg)
  } catch {
    return seg
  }
}

interface MatchResult {
  params: Record<string, string>
  matchedBase: string
  score: number
}

function matchRoute(pattern: string | undefined, isIndex: boolean | undefined, remainingPath: string, parentBase: string): MatchResult | null {
  const remSegs = splitSegments(remainingPath)
  if (isIndex) {
    if (remSegs.length !== 0) return null
    return { params: {}, matchedBase: parentBase || '/', score: 1000 }
  }
  if (pattern === undefined) return null
  if (pattern === '*') {
    return {
      params: { '*': remSegs.join('/') },
      matchedBase: parentBase || '/',
      score: 1,
    }
  }

  const patSegs = splitSegments(pattern)
  const hasSplat = patSegs[patSegs.length - 1] === '*'
  const fixedPat = hasSplat ? patSegs.slice(0, -1) : patSegs

  if (hasSplat) {
    if (remSegs.length < fixedPat.length) return null
  } else if (remSegs.length !== fixedPat.length) {
    return null
  }

  const params: Record<string, string> = {}
  let score = hasSplat ? 10 : 100
  const matchedSegs: string[] = []
  for (let i = 0; i < fixedPat.length; i++) {
    const p = fixedPat[i]
    const s = remSegs[i]
    if (p.startsWith(':')) {
      params[p.slice(1)] = safeDecode(s)
      score += 20
    } else if (p === s) {
      score += 50
    } else {
      return null
    }
    matchedSegs.push(s)
  }

  if (hasSplat) {
    params['*'] = remSegs.slice(fixedPat.length).join('/')
  }

  const prefix = matchedSegs.length ? joinPaths(parentBase, matchedSegs.join('/')) : parentBase || '/'
  return { params, matchedBase: prefix, score }
}

export function Routes({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  const parent = useContext(RouteMatchContext)

  const remaining = useMemo(() => {
    const base = trimTrailingSlash(parent.basePath)
    if (!base || base === '/') return pathname
    if (pathname === base) return '/'
    if (pathname.startsWith(`${base}/`)) return pathname.slice(base.length)
    return pathname
  }, [pathname, parent.basePath])

  let best: { element: ReactNode; match: MatchResult } | null = null
  Children.forEach(children, (child) => {
    if (!isValidElement<RouteProps>(child)) return
    const m = matchRoute(child.props.path, child.props.index, remaining, parent.basePath)
    if (m && (!best || m.score > best.match.score)) {
      best = { element: child.props.element ?? null, match: m }
    }
  })

  if (!best) return null
  const { element, match } = best as { element: ReactNode; match: MatchResult }
  const nextContext: RouteMatchContextValue = {
    basePath: match.matchedBase,
    params: { ...parent.params, ...match.params },
  }
  return <RouteMatchContext.Provider value={nextContext}>{element}</RouteMatchContext.Provider>
}

export function Navigate({ to, replace = false }: { to: string; replace?: boolean }) {
  const navigate = useNavigate()
  useEffect(() => {
    navigate(to, { replace })
  }, [navigate, to, replace])
  return null
}

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  to: string
  replace?: boolean
  /** Back-link semantics (see `NavigateOptions.back`). */
  back?: boolean
}

export function Link({ to, replace, back, onClick, target, ...rest }: LinkProps) {
  const { navigate } = useRouterContext()
  const { basePath } = useContext(RouteMatchContext)
  const href = resolvePath(to, basePath)

  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e)
    if (e.defaultPrevented || e.button !== 0 || (target && target !== '_self') || e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) {
      return
    }
    e.preventDefault()
    navigate(href, { replace, back })
  }

  return <a {...rest} href={href} target={target} onClick={handleClick} />
}

export interface NavLinkProps extends Omit<LinkProps, 'className'> {
  className?: string | ((state: { isActive: boolean }) => string)
}

export function NavLink({ to, className, ...rest }: NavLinkProps) {
  const { pathname } = useLocation()
  const { basePath } = useContext(RouteMatchContext)
  const href = resolvePath(to, basePath)
  const targetPath = trimTrailingSlash(parseURL(href).pathname)
  const curPath = trimTrailingSlash(pathname)
  const isActive = curPath === targetPath || (targetPath !== '/' && curPath.startsWith(`${targetPath}/`))
  const resolvedClass = typeof className === 'function' ? className({ isActive }) : className
  return <Link {...rest} to={href} className={resolvedClass} aria-current={isActive ? 'page' : undefined} />
}
