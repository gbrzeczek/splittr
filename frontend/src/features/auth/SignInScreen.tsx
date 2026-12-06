import { Fingerprint } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from '../../lib/router'
import { Button, TextField } from '../../components/ui'
import { api, type Me } from '../../lib/api'
import { inviteTokenFromReturnPath, returnPath } from '../../lib/returnPath'
import { AuthLayout } from './AuthLayout'
import { useAuth } from './AuthProvider'
import { isCancelled, passkeysSupported, signInWithPasskey } from './passkeys'
import { FormError, useFieldErrors } from './useFieldErrors'

type RegistrationMode = 'open' | 'invite_only' | 'closed'

export function SignInScreen() {
  const { setMe } = useAuth()
  const navigate = useNavigate()
  const hasInvite = inviteTokenFromReturnPath() !== null
  const [regMode, setRegMode] = useState<RegistrationMode | null>(null)
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState<'password' | 'passkey' | null>(null)
  const errors = useFieldErrors()

  useEffect(() => {
    let cancelled = false
    api<{ registration_mode?: RegistrationMode; invite_only?: boolean }>('GET', '/api/auth/config')
      .then((cfg) => {
        if (cancelled) return
        setRegMode(cfg.registration_mode ?? (cfg.invite_only ? 'invite_only' : 'open'))
      })
      .catch(() => !cancelled && setRegMode('open'))
    return () => {
      cancelled = true
    }
  }, [])

  const done = (me: Me) => {
    setMe(me)
    navigate(returnPath(), { replace: true })
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    errors.clear()
    setBusy('password')
    try {
      done(await api<Me>('POST', '/api/auth/login', { identifier, password }))
    } catch (err) {
      errors.set(err)
    } finally {
      setBusy(null)
    }
  }

  const passkey = async () => {
    errors.clear()
    setBusy('passkey')
    try {
      done(await signInWithPasskey())
    } catch (err) {
      if (!isCancelled(err)) errors.set(err)
    } finally {
      setBusy(null)
    }
  }

  return (
    <AuthLayout
      title="Sign in"
      subtitle="Split trips, flats and everything shared."
      footer={
        <>
          <Link to="/email-link" className="flex min-h-11 items-center text-body-strong text-accent">
            Email me a sign-in link
          </Link>
          <Link to="/forgot" className="flex min-h-11 items-center text-body-strong text-accent">
            Forgot password?
          </Link>
          {regMode === 'closed' ? null : regMode === 'invite_only' && !hasInvite ? (
            <p className="mt-2 text-subhead text-muted">
              New here?{' '}
              <Link to="/sign-up" className="font-semibold text-accent">
                Join with an invite link
              </Link>
            </p>
          ) : (
            <p className="mt-2 text-subhead text-muted">
              New here?{' '}
              <Link to="/sign-up" className="font-semibold text-accent">
                Create an account
              </Link>
            </p>
          )}
        </>
      }
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <FormError message={errors.form} />
        <TextField
          label="Username or email"
          name="username"
          autoComplete="username webauthn"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
        />
        <TextField
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Button type="submit" size="lg" loading={busy === 'password'} disabled={!identifier || !password || busy !== null}>
          Sign in
        </Button>
        {passkeysSupported() && (
          <Button
            variant="secondary"
            size="lg"
            onClick={passkey}
            loading={busy === 'passkey'}
            disabled={busy !== null}
            icon={<Fingerprint size={20} strokeWidth={1.75} aria-hidden />}
          >
            Sign in with a passkey
          </Button>
        )}
      </form>
    </AuthLayout>
  )
}
