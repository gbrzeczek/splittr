import { Link2, Mail } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Button, ListGroup, ListRow, Sheet, TextField, useToast } from '../../components/ui'
import { useSyncStatus } from '../../db/DataProvider'
import { ApiError, api } from '../../lib/api'
import { FormError, useFieldErrors } from '../auth/useFieldErrors'
import { LinkSheet } from '../groups/LinkSheet'

interface AppInvite {
  id: string
  email: string | null
  max_uses: number | null
  uses: number
  created_by: string
  created_at: number
  expires_at: number
}

interface CreatedAppInvite {
  invite: AppInvite
  url: string
  email_status?: 'sent' | 'quota_exceeded' | 'failed'
}

const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' })

/**
 * Account-level invite management (SPEC §1.1): lets signed-in users create
 * shareable or emailed sign-up links for friends without adding them to a
 * group first. Hidden when server registration is closed.
 */
export function AppInvitesGroup() {
  const { online } = useSyncStatus()
  const toast = useToast()
  const [closed, setClosed] = useState(false)
  const [invites, setInvites] = useState<AppInvite[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [emailOpen, setEmailOpen] = useState(false)
  const [shownLink, setShownLink] = useState<{ url: string; note: string } | null>(null)

  useEffect(() => {
    let cancelled = false
    api<{ registration_mode?: string }>('GET', '/api/auth/config')
      .then((cfg) => !cancelled && setClosed(cfg.registration_mode === 'closed'))
      .catch(() => {})
    if (online) {
      api<AppInvite[]>('GET', '/api/me/invites')
        .then((list) => !cancelled && setInvites(list))
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [online])

  if (closed) return null

  const createLink = async () => {
    setBusy('create-link')
    try {
      const r = await api<CreatedAppInvite>('POST', '/api/me/invites', {})
      setInvites((cur) => [r.invite, ...(cur ?? [])])
      setShownLink({
        url: r.url,
        note: 'Works for 14 days. Anyone with this link can create a Splittr account.',
      })
    } catch (e) {
      toast({ message: e instanceof ApiError ? e.message : 'Could not create invite link.' })
    } finally {
      setBusy(null)
    }
  }

  const revoke = async (inv: AppInvite) => {
    setBusy(`revoke-${inv.id}`)
    try {
      await api('DELETE', `/api/me/invites/${inv.id}`)
      setInvites((cur) => (cur ?? []).filter((x) => x.id !== inv.id))
      toast({ message: 'Invite link turned off' })
    } catch (e) {
      toast({ message: e instanceof ApiError ? e.message : 'Could not turn off invite.' })
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <ListGroup
        header="Invite friends"
        footer={
          online
            ? 'Let friends create a Splittr account without adding them to a group first.'
            : 'Connect to the internet to create or manage invite links.'
        }
      >
        <ListRow
          leading={<Link2 size={20} strokeWidth={1.75} className="text-accent" aria-hidden />}
          leadingWidth={20}
          title={<span className="text-accent">{busy === 'create-link' ? 'Creating link…' : 'Share invite link'}</span>}
          onClick={busy ? undefined : () => void createLink()}
        />
        <ListRow
          leading={<Mail size={20} strokeWidth={1.75} className="text-accent" aria-hidden />}
          leadingWidth={20}
          title={<span className="text-accent">Invite by email</span>}
          onClick={() => setEmailOpen(true)}
        />
        {(invites ?? []).map((inv) => {
          const title = inv.email ?? 'Shareable link'
          return (
            <ListRow
              key={inv.id}
              title={title}
              subtitle={`Until ${dateFmt.format(inv.expires_at)}${inv.max_uses === null ? ` · used ${inv.uses}×` : ' · single use'}`}
              trailing={
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy === `revoke-${inv.id}`}
                  onClick={() => void revoke(inv)}
                  aria-label={`Turn off ${title}`}
                >
                  Turn off
                </Button>
              }
            />
          )
        })}
      </ListGroup>

      <EmailAppInviteSheet
        open={emailOpen}
        onClose={() => setEmailOpen(false)}
        onCreated={(r) => {
          setInvites((cur) => [r.invite, ...(cur ?? [])])
          if (r.email_status === 'sent') {
            toast({ message: `Invite sent to ${r.invite.email}` })
          } else {
            const note =
              r.email_status === 'quota_exceeded'
                ? "Today's email limit was reached. Share this single-use link directly instead."
                : "We couldn't send the email right now. Share this single-use link directly instead."
            setShownLink({ url: r.url, note })
          }
        }}
      />

      <LinkSheet
        open={shownLink !== null}
        onClose={() => setShownLink(null)}
        title="Invite to Splittr"
        label="Invite link"
        url={shownLink?.url ?? ''}
        note={shownLink?.note ?? ''}
        shareTitle="Join Splittr"
      />
    </>
  )
}

function EmailAppInviteSheet({
  open,
  onClose,
  onCreated,
}: {
  open: boolean
  onClose: () => void
  onCreated: (r: CreatedAppInvite) => void
}) {
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const errors = useFieldErrors()

  useEffect(() => {
    if (open) {
      setEmail('')
      errors.clear()
    }
  }, [open])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    errors.clear()
    setBusy(true)
    try {
      const r = await api<CreatedAppInvite>('POST', '/api/me/invites', { email: email.trim() })
      onClose()
      onCreated(r)
    } catch (err) {
      errors.set(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Invite by email" confirmDiscard={email.trim() ? 'Discard this invite?' : false}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <FormError message={errors.form} />
        <TextField
          label="Friend's email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={errors.fields.email}
          hint="Sends a single-use link to create a Splittr account (valid 14 days)."
        />
        <Button type="submit" size="lg" loading={busy} disabled={!email.trim()}>
          Send invite
        </Button>
      </form>
    </Sheet>
  )
}
