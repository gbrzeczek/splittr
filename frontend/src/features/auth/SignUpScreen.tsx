import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from '../../lib/router'
import { Button, TextField } from '../../components/ui'
import { api, type Me } from '../../lib/api'
import { currencyForLocale, userLocale } from '../../lib/locale'
import { clearReturnPath, inviteTokenFromReturnPath, returnPath } from '../../lib/returnPath'
import { inviteTokenFrom } from '../groups/JoinLinkSheet'
import { AuthLayout } from './AuthLayout'
import { useAuth } from './AuthProvider'
import { FormError, useFieldErrors } from './useFieldErrors'

type RegistrationMode = 'open' | 'invite_only' | 'closed'

export function SignUpScreen() {
  const { setMe } = useAuth()
  const navigate = useNavigate()
  const inviteToken = inviteTokenFromReturnPath()
  const [regMode, setRegMode] = useState<RegistrationMode | null>(null)
  const [inviteInput, setInviteInput] = useState('')
  const [inviteErr, setInviteErr] = useState<string>()
  const [form, setForm] = useState({ username: '', password: '', email: '', name: '' })
  const [busy, setBusy] = useState(false)
  const errors = useFieldErrors()
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value })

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

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    errors.clear()
    setBusy(true)
    try {
      const me = await api<Me>('POST', '/api/auth/register', {
        ...form,
        default_currency: currencyForLocale(userLocale()),
        ...(inviteToken ? { invite_token: inviteToken } : {}),
      })
      setMe(me)
      if (me.app_invite_used) {
        clearReturnPath()
        navigate('/', { replace: true })
      } else {
        navigate(returnPath(), { replace: true })
      }
    } catch (err) {
      errors.set(err)
    } finally {
      setBusy(false)
    }
  }

  const openInvite = (e: FormEvent) => {
    e.preventDefault()
    const token = inviteTokenFrom(inviteInput)
    if (!token) {
      setInviteErr('Paste the whole invite link someone shared with you.')
      return
    }
    setInviteErr(undefined)
    navigate(`/invite/${token}`)
  }

  const footer = (
    <p className="text-subhead text-muted">
      Have an account?{' '}
      <Link to="/sign-in" className="font-semibold text-accent">
        Sign in
      </Link>
    </p>
  )

  if (regMode === 'closed') {
    return (
      <AuthLayout title="Registration is closed" subtitle="New account registration is disabled on this server." footer={footer}>
        <Button size="lg" onClick={() => navigate('/sign-in', { replace: true })}>
          Sign in
        </Button>
      </AuthLayout>
    )
  }

  if (regMode === 'invite_only' && !inviteToken) {
    return (
      <AuthLayout title="Invite required" subtitle="Ask a friend to share an invite link with you to create an account." footer={footer}>
        <form onSubmit={openInvite} className="flex flex-col gap-4" noValidate>
          <TextField
            label="Invite link"
            name="invite-link"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="https://…/invite/…"
            value={inviteInput}
            onChange={(e) => setInviteInput(e.target.value)}
            error={inviteErr}
            hint="Or open the invite link directly in your browser."
          />
          <Button type="submit" size="lg" disabled={!inviteInput.trim()}>
            Continue with invite
          </Button>
        </form>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout
      title="Create account"
      subtitle="No email needed. Add one to get sign-in links and password resets."
      footer={footer}
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <FormError message={errors.form} />
        <TextField
          label="Username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          value={form.username}
          onChange={set('username')}
          error={errors.fields.username}
          hint="3–32 letters, numbers, dots, dashes or underscores."
        />
        <TextField
          label="Password"
          name="new-password"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          value={form.password}
          onChange={set('password')}
          error={errors.fields.password}
          hint="At least 8 characters. A short phrase works well."
        />
        <TextField
          label="Your name (optional)"
          name="name"
          autoComplete="name"
          value={form.name}
          onChange={set('name')}
          error={errors.fields.name}
          hint="Shown to people in your groups."
        />
        <TextField
          label="Email (optional)"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          value={form.email}
          onChange={set('email')}
          error={errors.fields.email}
        />
        <Button type="submit" size="lg" loading={busy} disabled={!form.username || !form.password}>
          Create account
        </Button>
      </form>
    </AuthLayout>
  )
}
