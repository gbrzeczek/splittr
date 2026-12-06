import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from '../../lib/router'
import { Button, TextField } from '../../components/ui'
import { api, type Me } from '../../lib/api'
import { returnPath } from '../../lib/returnPath'
import { AuthLayout } from './AuthLayout'
import { useAuth } from './AuthProvider'
import { FormError, useFieldErrors } from './useFieldErrors'

/**
 * Reads the token from the URL fragment (never sent to the server in the
 * request line or Referer) and removes it from the address bar and history.
 */
function useFragmentToken(): string {
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '')
  useEffect(() => {
    if (window.location.hash) history.replaceState(null, '', window.location.pathname)
  }, [])
  return token
}

export function MagicLinkScreen() {
  const token = useFragmentToken()
  const { setMe } = useAuth()
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true
    if (!token) {
      setError('This link is incomplete. Request a new one.')
      return
    }
    api<Me>('POST', '/api/auth/magic-link/verify', { token })
      .then((me) => {
        setMe(me)
        navigate(returnPath(), { replace: true })
      })
      .catch((e: Error) => setError(e.message))
  }, [token, setMe, navigate])

  return (
    <AuthLayout title={error ? 'Link not valid' : 'Signing you in…'}>
      {error ? (
        <div className="flex flex-col gap-4">
          <p className="text-body">{error}</p>
          <Link to="/email-link" className="press flex h-13 items-center justify-center rounded-full bg-accent text-button-lg text-on-accent">
            Send a new link
          </Link>
        </div>
      ) : (
        <p className="text-body text-muted">One moment.</p>
      )}
    </AuthLayout>
  )
}

export function ResetPasswordScreen() {
  const token = useFragmentToken()
  const { setMe } = useAuth()
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const errors = useFieldErrors()

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    errors.clear()
    setBusy(true)
    try {
      setMe(await api<Me>('POST', '/api/auth/password-reset/confirm', { token, password }))
      navigate(returnPath(), { replace: true })
    } catch (err) {
      errors.set(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout title="New password" subtitle="This signs you out on every other device.">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <FormError message={token ? errors.form : 'This link is incomplete. Request a new one.'} />
        <TextField
          label="New password"
          name="new-password"
          type="password"
          autoComplete="new-password"
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={errors.fields.password}
          hint="At least 8 characters."
        />
        <Button type="submit" size="lg" loading={busy} disabled={!token || password.length === 0}>
          Save and sign in
        </Button>
      </form>
    </AuthLayout>
  )
}
