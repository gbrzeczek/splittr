import { lazy, Suspense, useLayoutEffect, type ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation } from './lib/router'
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

/** Resets window scroll on route changes so each screen starts at the top. */
function ScrollToTop() {
  const { pathname } = useLocation()
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
  }, [pathname])
  return null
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
        <ScrollToTop />
        <AuthProvider>
          <ToastProvider>
            <DataProvider>
              <Suspense fallback={<LaunchShell />}>
                <Routes>
                  <Route path="/" element={<RequireAuth><GroupsScreen /></RequireAuth>} />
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
            </DataProvider>
          </ToastProvider>
        </AuthProvider>
      </RouteErrorBoundary>
    </BrowserRouter>
  )
}
