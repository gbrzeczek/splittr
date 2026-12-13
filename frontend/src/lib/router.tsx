import {
  Children,
  createContext,
  isValidElement,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react'
import { runRouteViewTransition } from './viewTransition'

// Minimal History API router matching the small client-only subset of
// react-router Splittr uses (~2 KiB gzip vs ~34 KiB for react-router v8).

export interface RouterLocation {
  pathname: string
  search: string
  hash: string
}

export interface NavigateOptions {
  replace?: boolean
  /**
   * Back-button semantics: when the previous history entry is `to`, step back
   * to it instead of stacking a new entry; otherwise replace the current one.
   * Keeps the in-app back link and the iOS edge swipe in agreement.
   */
  back?: boolean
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

function parseURL(raw: string): RouterLocation {
  const hashIdx = raw.indexOf('#')
  const hash = hashIdx >= 0 ? raw.slice(hashIdx) : ''
  const beforeHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw
  const searchIdx = beforeHash.indexOf('?')
  const search = searchIdx >= 0 ? beforeHash.slice(searchIdx) : ''
  const pathname = (searchIdx >= 0 ? beforeHash.slice(0, searchIdx) : beforeHash) || '/'
  return { pathname, search, hash }
}

function formatURL(loc: RouterLocation): string {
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

/** What the router stores in `history.state`: the pathname of the entry below. */
interface HistoryStamp {
  splittrPrev: string | null
}

function readStamp(): HistoryStamp | null {
  const st = window.history.state as Partial<HistoryStamp> | null
  return st && 'splittrPrev' in st ? { splittrPrev: st.splittrPrev ?? null } : null
}

/** Screens whose back link leads to the group list. */
function isNestedPath(pathname: string): boolean {
  return pathname.startsWith('/groups/') || pathname === '/account'
}

/**
 * Stamps the launch entry. A cold start straight into a nested screen (a home
 * screen launch, a notification) gets the group list seeded underneath, so
 * the edge swipe goes to Groups like the back link does.
 */
function initHistory() {
  if (readStamp()) return
  const here = window.location
  const url = `${here.pathname}${here.search}${here.hash}`
  if (isNestedPath(here.pathname)) {
    window.history.replaceState({ splittrPrev: null } satisfies HistoryStamp, '', '/')
    window.history.pushState({ splittrPrev: '/' } satisfies HistoryStamp, '', url)
  } else {
    window.history.replaceState({ splittrPrev: null } satisfies HistoryStamp, '', url)
  }
}

function currentWindowLocation(): RouterLocation {
  return {
    pathname: window.location.pathname || '/',
    search: window.location.search || '',
    hash: window.location.hash || '',
  }
}

export function BrowserRouter({ children }: { children: ReactNode }) {
  const [location, setLocation] = useState<RouterLocation>(() => {
    initHistory()
    return currentWindowLocation()
  })
  // Tracks programmatic back-link navigation so tapping "‹ Groups" can run a
  // View Transition while native iOS edge-swipe popstate stays untouched.
  const programmaticBackRef = useRef<{ from: string; to: string } | null>(null)

  useEffect(() => {
    const onPop = () => {
      const next = currentWindowLocation()
      const back = programmaticBackRef.current
      programmaticBackRef.current = null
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
    const prev = readStamp()?.splittrPrev ?? null
    if (options?.back) {
      if (prev !== null && prev === next.pathname) {
        programmaticBackRef.current = { from: fromPath, to: next.pathname }
        window.history.back()
        return
      }
      window.history.replaceState({ splittrPrev: null } satisfies HistoryStamp, '', url)
    } else if (options?.replace) {
      window.history.replaceState({ splittrPrev: prev } satisfies HistoryStamp, '', url)
    } else {
      window.history.pushState({ splittrPrev: fromPath } satisfies HistoryStamp, '', url)
    }
    if (runRouteViewTransition(fromPath, next.pathname, () => setLocation(next))) {
      return
    }
    // A transition keeps the current screen on display while a lazy route's
    // chunk loads, instead of falling back to the full-screen <Suspense>.
    startTransition(() => setLocation(next))
  }, [])

  const value = useMemo(() => ({ location, navigate }), [location, navigate])
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>
}

export function MemoryRouter({ initialEntries = ['/'], children }: { initialEntries?: string[]; children: ReactNode }) {
  const [state, setState] = useState(() => {
    const entries = (initialEntries.length ? initialEntries : ['/']).map(parseURL)
    return { entries, index: entries.length - 1 }
  })

  const navigate = useCallback((to: string | number, options?: NavigateOptions) => {
    startTransition(() => setState((cur) => {
      if (typeof to === 'number') {
        const nextIndex = Math.max(0, Math.min(cur.entries.length - 1, cur.index + to))
        return { ...cur, index: nextIndex }
      }
      const next = parseURL(to)
      if (options?.back && cur.index > 0 && cur.entries[cur.index - 1].pathname === next.pathname) {
        return { ...cur, index: cur.index - 1 }
      }
      if (options?.replace || options?.back) {
        const entries = cur.entries.slice()
        entries[cur.index] = next
        return { entries, index: cur.index }
      }
      const entries = cur.entries.slice(0, cur.index + 1)
      entries.push(next)
      return { entries, index: entries.length - 1 }
    }))
  }, [])

  const location = state.entries[state.index]
  const value = useMemo(() => ({ location, navigate }), [location, navigate])
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>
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
