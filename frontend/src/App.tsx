import { lazy, Suspense, type ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { ToastProvider } from './components/ui'
import { AccountScreen } from './features/account/AccountScreen'
import { AuthProvider, useAuth } from './features/auth/AuthProvider'
import { EmailLinkScreen } from './features/auth/EmailLinkScreen'
import { MagicLinkScreen, ResetPasswordScreen } from './features/auth/LinkCallbackScreens'
import { SignInScreen } from './features/auth/SignInScreen'
import { SignUpScreen } from './features/auth/SignUpScreen'
import { GroupsScreen } from './features/groups/GroupsScreen'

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
  if (me) return <Navigate to="/" replace />
  return children
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ToastProvider>
          <Routes>
            <Route path="/" element={<RequireAuth><GroupsScreen /></RequireAuth>} />
            <Route path="/account" element={<RequireAuth><AccountScreen /></RequireAuth>} />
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
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  )
}
