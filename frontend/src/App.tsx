import { lazy, Suspense, useLayoutEffect, type ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router'
import { ErrorBoundary } from './components/ErrorBoundary'
import { ToastProvider } from './components/ui'
import { DataProvider } from './db/DataProvider'
import { AccountScreen } from './features/account/AccountScreen'
import { AuthProvider, useAuth } from './features/auth/AuthProvider'
import { EmailLinkScreen } from './features/auth/EmailLinkScreen'
import { MagicLinkScreen, ResetPasswordScreen } from './features/auth/LinkCallbackScreens'
import { SignInScreen } from './features/auth/SignInScreen'
import { SignUpScreen } from './features/auth/SignUpScreen'
import { GroupScreen } from './features/groups/GroupScreen'
import { GroupsScreen } from './features/groups/GroupsScreen'
import { GuestScreen } from './features/groups/GuestScreen'
import { InviteScreen } from './features/groups/InviteScreen'
import { returnPath } from './lib/returnPath'

const UiGallery = import.meta.env.DEV ? lazy(() => import('./features/dev/UiGallery').then((m) => ({ default: m.UiGallery }))) : null

/** Signed-in screens; redirects to sign-in when there is no account. */
function RequireAuth({ children }: { children: ReactNode }) {
  const { me } = useAuth()
  if (me === undefined) return null // first check in flight, nothing cached
  if (me === null) return <Navigate to="/sign-in" replace />
  return children
}

/** Signed-out screens; skip straight to the app when already signed in. */
function PublicOnly({ children }: { children: ReactNode }) {
  const { me } = useAuth()
  if (me === undefined) return null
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
              <Routes>
                <Route path="/" element={<RequireAuth><GroupsScreen /></RequireAuth>} />
                <Route path="/groups/:groupId/*" element={<RequireAuth><GroupScreen /></RequireAuth>} />
                <Route path="/account" element={<RequireAuth><AccountScreen /></RequireAuth>} />
                <Route path="/invite/:token" element={<InviteScreen />} />
                <Route path="/g/:token/*" element={<GuestScreen />} />
                <Route path="/sign-in" element={<PublicOnly><SignInScreen /></PublicOnly>} />
                <Route path="/sign-up" element={<PublicOnly><SignUpScreen /></PublicOnly>} />
                <Route path="/email-link" element={<PublicOnly><EmailLinkScreen purpose="login" /></PublicOnly>} />
                <Route path="/forgot" element={<PublicOnly><EmailLinkScreen purpose="reset" /></PublicOnly>} />
                <Route path="/auth/magic" element={<MagicLinkScreen />} />
                <Route path="/auth/reset" element={<ResetPasswordScreen />} />
                {UiGallery && (
                  <Route path="/dev/ui/*" element={<Suspense><UiGallery /></Suspense>} />
                )}
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </DataProvider>
          </ToastProvider>
        </AuthProvider>
      </RouteErrorBoundary>
    </BrowserRouter>
  )
}
