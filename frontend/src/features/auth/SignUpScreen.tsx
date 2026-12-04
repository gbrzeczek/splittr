import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { Button, TextField } from '../../components/ui'
import { api, type Me } from '../../lib/api'
import { returnPath } from '../../lib/returnPath'
import { currencyForLocale, userLocale } from '../../lib/locale'
import { AuthLayout } from './AuthLayout'
import { useAuth } from './AuthProvider'
import { FormError, useFieldErrors } from './useFieldErrors'

export function SignUpScreen() {
  const { setMe } = useAuth()
  const navigate = useNavigate()
  const [form, setForm] = useState({ username: '', password: '', email: '', name: '' })
  const [busy, setBusy] = useState(false)
  const errors = useFieldErrors()
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value })

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    errors.clear()
    setBusy(true)
    try {
      const me = await api<Me>('POST', '/api/auth/register', {
        ...form,
        default_currency: currencyForLocale(userLocale()),
      })
      setMe(me)
      navigate(returnPath(), { replace: true })
    } catch (err) {
      errors.set(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout
      title="Create account"
      subtitle="No email needed. Add one to get sign-in links and password resets."
      footer={
        <p className="text-subhead text-muted">
          Have an account?{' '}
          <Link to="/sign-in" className="font-semibold text-accent">
            Sign in
          </Link>
        </p>
      }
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
