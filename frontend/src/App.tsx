import { Activity, lazy, Suspense, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { BrowserRouter, isNestedPath, Navigate, previousEntryScroll, Route, Routes, ScrollRestoration, useLocation, useNavigate } from './lib/router'
import { isContextMenuOpen } from './components/ui/ContextMenu'
import { freezeLayer } from './lib/freeze'
import { isIOS, prefersReducedMotion } from './lib/platform'
import { useSwipeBack } from './lib/swipeBack'
import { setLiveRouteTransition } from './lib/viewTransition'
import { ErrorBoundary } from './components/ErrorBoundary'
import { LaunchShell } from './components/LaunchShell'
import { ToastProvider } from './components/ui/Toast'
import { DataProvider, useOptionalData } from './db/DataProvider'
import { AuthProvider, useAuth } from './features/auth/AuthProvider'
import { GroupsScreen } from './features/groups/GroupsScreen'
import {
  loadAccountScreen,
  loadEmailLinkScreen,
  loadGroupScreen,
  loadGuestScreen,
  loadInviteScreen,
  loadMagicLinkScreen,
  loadResetPasswordScreen,
  loadSignInScreen,
  loadSignUpScreen,
} from './lib/preload'
import { returnPath } from './lib/returnPath'

const AccountScreen = lazy(loadAccountScreen)
const GroupScreen = lazy(loadGroupScreen)
const GuestScreen = lazy(loadGuestScreen)
const InviteScreen = lazy(loadInviteScreen)
const SignInScreen = lazy(loadSignInScreen)
const SignUpScreen = lazy(loadSignUpScreen)
const EmailLinkScreen = lazy(loadEmailLinkScreen)
const MagicLinkScreen = lazy(loadMagicLinkScreen)
const ResetPasswordScreen = lazy(loadResetPasswordScreen)
const UiGallery = import.meta.env.DEV ? lazy(() => import('./features/dev/UiGallery').then((m) => ({ default: m.UiGallery }))) : null

/** Signed-in screens; redirects to sign-in when there is no account. */
function RequireAuth({ children }: { children: ReactNode }) {
  const { me } = useAuth()
  if (me === undefined) return <LaunchShell /> // first check in flight, nothing cached
  if (me === null) return <Navigate to="/sign-in" replace />
  return children
}

/** Waits for the lazy DataRuntime chunk before mounting DB-dependent routes. */
function RequireData({ children }: { children: ReactNode }) {
  const data = useOptionalData()
  if (!data) return <LaunchShell />
  return children
}

/** Signed-out screens; skip straight to the app when already signed in. */
function PublicOnly({ children }: { children: ReactNode }) {
  const { me } = useAuth()
  if (me === undefined) return <LaunchShell />
  if (me) return <Navigate to={returnPath()} replace />
  return children
}

/**
 * The app's screens as a navigation stack: Groups stays mounted (hidden by
 * <Activity>, keeping its state and scroll) underneath Group and Account, so
 * going back is instant and the interactive edge swipe can reveal the real
 * screen while it slides in.
 */
function AppScreens() {
  const { pathname, action } = useLocation()
  const { me } = useAuth()
  const navigate = useNavigate()
  const atRoot = pathname === '/'
  const nested = isNestedPath(pathname)
  const keepGroups = !!me && (atRoot || nested)
  const [underVisible, setUnderVisible] = useState(false)
  const [pushing, setPushing] = useState(false)
  const prevPathRef = useRef(pathname)
  if (prevPathRef.current !== pathname) {
    const wasRoot = prevPathRef.current === '/'
    prevPathRef.current = pathname
    if (wasRoot && keepGroups && nested && action === 'push' && isIOS() && !prefersReducedMotion()) {
      if (!pushing) setPushing(true)
    } else if (pushing) {
      setPushing(false)
    }
  }
  setLiveRouteTransition(pushing)

  const pushingRef = useRef(pushing)
  pushingRef.current = pushing
  const topRef = useRef<HTMLDivElement>(null)
  const underRef = useRef<HTMLDivElement>(null)
  const { finishCommit } = useSwipeBack({
    enabled: keepGroups && nested,
    topRef,
    underRef,
    setUnderVisible: (v) => flushSync(() => setUnderVisible(v)),
    underScroll: previousEntryScroll,
    commit: () => navigate('/', { back: true, instant: true }),
    blocked: () => isContextMenuOpen() || pushingRef.current,
  })
  // Once Groups is the current screen again, put the swiped layers back.
  useLayoutEffect(() => {
    if (!atRoot) return
    finishCommit()
    setUnderVisible(false)
  }, [atRoot]) // finishCommit is stable in behavior

  // Live-DOM iOS push transition (Groups -> Group / Account): keeps the
  // incoming screen in the live DOM instead of a root View Transition snapshot
  // so floating glass (backdrop-filter) blurs live from frame 0.
  useLayoutEffect(() => {
    if (!pushing) return
    const topEl = topRef.current
    const underEl = underRef.current
    if (!topEl || !underEl) {
      setPushing(false)
      return
    }
    const under = freezeLayer(underEl, previousEntryScroll())
    underEl.style.zIndex = '0'
    underEl.style.background = 'var(--bg)'
    underEl.style.willChange = 'transform'
    underEl.style.transform = 'translate3d(0, 0, 0)'

    const dim = document.createElement('div')
    dim.setAttribute('aria-hidden', 'true')
    Object.assign(dim.style, {
      position: 'fixed',
      inset: '0',
      background: '#000',
      zIndex: '1',
      pointerEvents: 'none',
      opacity: '0',
    })
    document.body.appendChild(dim)

    const top = freezeLayer(topEl, 0)
    topEl.style.zIndex = '2'
    topEl.style.background = 'var(--bg)'
    topEl.style.boxShadow = '-8px 0 24px rgba(0, 0, 0, 0.14)'
    topEl.style.willChange = 'transform'
    topEl.style.transform = 'translate3d(100%, 0, 0)'
    // Flush the off-screen start transform before arming the CSS transition.
    void topEl.offsetWidth

    let done = false
    const cleanup = () => {
      if (done) return
      done = true
      cancelAnimationFrame(raf)
      window.clearTimeout(timer)
      topEl.removeEventListener('transitionend', onEnd)
      dim.remove()
      top.release()
      under.release()
    }
    const finish = () => {
      if (done) return
      cleanup()
      setPushing(false)
    }
    const onEnd = (e: TransitionEvent) => {
      if (e.target === topEl && e.propertyName === 'transform') finish()
    }
    topEl.addEventListener('transitionend', onEnd)

    const raf = requestAnimationFrame(() => {
      if (done) return
      const t = 'transform 300ms var(--ease-sheet)'
      topEl.style.transition = t
      topEl.style.transform = 'translate3d(0, 0, 0)'
      underEl.style.transition = t
      underEl.style.transform = 'translate3d(-22%, 0, 0)'
      dim.style.transition = 'opacity 300ms var(--ease-sheet)'
      dim.style.opacity = '0.1'
    })
    const timer = window.setTimeout(finish, 360)

    return () => {
      cleanup()
      setLiveRouteTransition(false)
    }
  }, [pushing])

  return (
    <>
      {keepGroups && (
        <Activity mode={atRoot || underVisible || pushing ? 'visible' : 'hidden'}>
          <div ref={underRef} data-layer={atRoot ? 'top' : 'under'}>
            <GroupsScreen />
          </div>
        </Activity>
      )}
      <div ref={topRef} data-layer="top">
        <Suspense fallback={<LaunchShell />}>
          <Routes>
            <Route path="/" element={<RequireAuth>{null}</RequireAuth>} />
            <Route path="/groups/:groupId/*" element={<RequireAuth><RequireData><GroupScreen /></RequireData></RequireAuth>} />
            <Route path="/account" element={<RequireAuth><RequireData><AccountScreen /></RequireData></RequireAuth>} />
            <Route path="/invite/:token" element={<InviteScreen />} />
            <Route path="/g/:token/*" element={<GuestScreen />} />
            <Route path="/sign-in" element={<PublicOnly><SignInScreen /></PublicOnly>} />
            <Route path="/sign-up" element={<PublicOnly><SignUpScreen /></PublicOnly>} />
            <Route path="/email-link" element={<PublicOnly><EmailLinkScreen purpose="login" /></PublicOnly>} />
            <Route path="/forgot" element={<PublicOnly><EmailLinkScreen purpose="reset" /></PublicOnly>} />
            <Route path="/auth/magic" element={<MagicLinkScreen />} />
            <Route path="/auth/reset" element={<ResetPasswordScreen />} />
            {UiGallery && <Route path="/dev/ui/*" element={<UiGallery />} />}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </div>
    </>
  )
}

/** Resets the error boundary whenever the user navigates to another route. */
function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  return <ErrorBoundary resetKey={pathname}>{children}</ErrorBoundary>
}

export function App() {
  return (
    <BrowserRouter>
      <RouteErrorBoundary>
        <ScrollRestoration />
        <AuthProvider>
          <ToastProvider>
            <DataProvider>
              <AppScreens />
            </DataProvider>
          </ToastProvider>
        </AuthProvider>
      </RouteErrorBoundary>
    </BrowserRouter>
  )
}
