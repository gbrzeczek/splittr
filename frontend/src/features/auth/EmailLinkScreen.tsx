import { MailCheck } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link } from '../../lib/router'
import { Button, TextField } from '../../components/ui'
import { api } from '../../lib/api'
import { AuthLayout } from './AuthLayout'
import { FormError, useFieldErrors } from './useFieldErrors'

/**
 * Requests an emailed link: a sign-in link (`purpose="login"`) or a password
 * reset link. The server answers the same way whether or not the email has
 * an account, so the confirmation copy says "if".
 */
export function EmailLinkScreen({ purpose }: { purpose: 'login' | 'reset' }) {
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const errors = useFieldErrors()
  const isReset = purpose === 'reset'

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    errors.clear()
    setBusy(true)
    try {
      await api('POST', isReset ? '/api/auth/password-reset' : '/api/auth/magic-link', { email })
      setSent(true)
    } catch (err) {
      errors.set(err)
    } finally {
      setBusy(false)
    }
  }

  const footer = (
    <Link to="/sign-in" className="flex min-h-11 items-center text-body-strong text-accent">
      Back to sign in
    </Link>
  )

  if (sent) {
    return (
      <AuthLayout title="Check your email" footer={footer}>
        <div className="flex flex-col items-center gap-3 py-4 text-center">
          <MailCheck size={48} strokeWidth={1.75} className="text-muted" aria-hidden />
          <p className="text-body">
            If <span className="font-semibold">{email}</span> belongs to a Splittr account, a link is on its way. It
            works once and expires in 15 minutes.
          </p>
        </div>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout
      title={isReset ? 'Reset password' : 'Email sign-in'}
      subtitle={isReset ? "We'll email you a link to choose a new password." : "We'll email you a link that signs you in."}
      footer={footer}
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <FormError message={errors.form} />
        <TextField
          label="Email"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Button type="submit" size="lg" loading={busy} disabled={!email.includes('@')}>
          Send link
        </Button>
      </form>
    </AuthLayout>
  )
}
