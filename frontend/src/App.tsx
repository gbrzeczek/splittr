import { Activity, lazy, Suspense, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { BrowserRouter, isNestedPath, Navigate, previousEntryScroll, Route, Routes, ScrollRestoration, useLocation, useNavigate } from './lib/router'
import { isContextMenuOpen } from './components/ui/ContextMenu'
import { useLivePush } from './lib/livePush'
import { useSwipeBack } from './lib/swipeBack'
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
  const topRef = useRef<HTMLDivElement>(null)
  const underRef = useRef<HTMLDivElement>(null)
  const pushing = useLivePush({ pathname, action, canPush: keepGroups && nested, topRef, underRef, underScroll: previousEntryScroll })
  const pushingRef = useRef(pushing)
  pushingRef.current = pushing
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
