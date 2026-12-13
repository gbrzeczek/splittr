import { Link2Off } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from '../../lib/router'
import { Avatar, Button, EmptyState } from '../../components/ui'
import { useOptionalData } from '../../db/DataProvider'
import { ApiError, api } from '../../lib/api'
import { formatTripRange } from '../../lib/dates'
import { userLocale } from '../../lib/locale'
import { clearReturnPath, setReturnPath } from '../../lib/returnPath'
import { AuthLayout } from '../auth/AuthLayout'
import { useAuth } from '../auth/AuthProvider'
import { FormError } from '../auth/useFieldErrors'

interface GroupPreview {
  kind?: 'group'
  group_name: string
  group_kind: 'trip' | 'household' | 'other'
  trip_start_date: string | null
  trip_end_date: string | null
  invited_by: string
  member_names: string[]
  placeholders: Array<{ id: string; display_name: string }>
  claim_member_id: string | null
  already_member: boolean
  group_id: string | null
}

interface AppPreview {
  kind: 'app'
  invited_by: string
}

type Preview = GroupPreview | AppPreview

const NEW = 'new'

/**
 * /invite/:token — preview the group, then join it, optionally claiming a
 * placeholder member so its history becomes yours (SPEC §1.1).
 */
export function InviteScreen() {
  const { token = '' } = useParams()
  const { me } = useAuth()
  const data = useOptionalData()
  const navigate = useNavigate()
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [claim, setClaim] = useState(NEW)
  const [regClosed, setRegClosed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [joinError, setJoinError] = useState<string | null>(null)

  useEffect(() => {
    if (me) return
    let cancelled = false
    api<{ registration_mode?: string }>('GET', '/api/auth/config')
      .then((cfg) => !cancelled && setRegClosed(cfg.registration_mode === 'closed'))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [me])

  // Arrived signed in: the post-sign-in detour (if any) is done.
  useEffect(() => {
    if (me) clearReturnPath()
  }, [me])

  useEffect(() => {
    let cancelled = false
    setError(null)
    api<Preview>('GET', `/api/invites/${encodeURIComponent(token)}`)
      .then((p) => {
        if (cancelled) return
        setPreview(p)
        if (p.kind !== 'app') {
          setClaim(p.claim_member_id && p.placeholders.some((x) => x.id === p.claim_member_id) ? p.claim_member_id : NEW)
        }
      })
      .catch((e: unknown) => !cancelled && setError(e instanceof ApiError ? e : new ApiError(0, 'unknown', 'Something went wrong.')))
    return () => {
      cancelled = true
    }
  }, [token, me?.id])

  if (me === undefined) return null

  if (error) {
    const offline = error.code === 'offline'
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center pt-safe pb-safe">
        <EmptyState
          icon={Link2Off}
          title={offline ? "You're offline" : "This invite doesn't work"}
          subtitle={offline ? 'Joining a group needs a connection. Open the link again when you are online.' : error.message}
          action={
            <Link to="/" className="text-body-strong text-accent">
              Go to Splittr
            </Link>
          }
        />
      </main>
    )
  }
  if (!preview) return null

  if (preview.kind === 'app') {
    return (
      <AuthLayout title="Join Splittr" subtitle={`${preview.invited_by} invited you to Splittr`}>
        <div className="flex flex-col gap-4">
          {me ? (
            <>
              <p className="text-body">You're already signed in as {me.name}.</p>
              <Button size="lg" onClick={() => navigate('/', { replace: true })}>
                Open Splittr
              </Button>
            </>
          ) : regClosed ? (
            <>
              <p className="text-body">New account registration is currently disabled on this server.</p>
              <Button size="lg" onClick={() => navigate('/sign-in', { replace: true })}>
                Sign in
              </Button>
            </>
          ) : (
            <>
              <p className="text-body">Create a free account (no email needed) to start splitting expenses with friends.</p>
              <Button size="lg" onClick={() => (setReturnPath(`/invite/${token}`), navigate('/sign-up'))}>
                Create account
              </Button>
              <Button variant="ghost" onClick={() => navigate('/sign-in')}>
                I have an account
              </Button>
            </>
          )}
        </div>
      </AuthLayout>
    )
  }

  const dates = preview.group_kind === 'trip' ? formatTripRange(preview.trip_start_date, preview.trip_end_date, userLocale()) : ''
  const people = preview.member_names.join(', ')

  const join = async () => {
    setBusy(true)
    setJoinError(null)
    try {
      const r = await api<{ group_id: string }>('POST', `/api/invites/${encodeURIComponent(token)}/accept`, claim === NEW ? {} : { claim_member_id: claim })
      await data?.engine.syncNow()
      navigate(`/groups/${r.group_id}/expenses`, { replace: true })
    } catch (e) {
      setJoinError(e instanceof Error ? e.message : 'Something went wrong.')
      setBusy(false)
    }
  }

  return (
    <AuthLayout title={`Join ${preview.group_name}`} subtitle={`${preview.invited_by} invited you${dates ? ` · ${dates}` : ''}`}>
      <div className="flex flex-col gap-4">
        {people && <p className="text-subhead text-muted">Already in: {people}</p>}
        {!me ? (
          regClosed ? (
            <>
              <p className="text-body">Sign in with your account to join this group.</p>
              <Button size="lg" onClick={() => (setReturnPath(`/invite/${token}`), navigate('/sign-in'))}>
                Sign in
              </Button>
            </>
          ) : (
            <>
              <p className="text-body">Create a free account (no email needed) or sign in to join.</p>
              <Button size="lg" onClick={() => (setReturnPath(`/invite/${token}`), navigate('/sign-up'))}>
                Create account
              </Button>
              <Button variant="ghost" onClick={() => (setReturnPath(`/invite/${token}`), navigate('/sign-in'))}>
                I have an account
              </Button>
            </>
          )
        ) : preview.already_member && preview.group_id ? (
          <>
            <p className="text-body">You're already in this group.</p>
            <Button size="lg" onClick={() => navigate(`/groups/${preview.group_id}/expenses`, { replace: true })}>
              Open group
            </Button>
          </>
        ) : (
          <>
            {preview.placeholders.length > 0 && (
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-2 text-subhead font-semibold">Are you one of these people?</legend>
                <p className="-mt-1 mb-1 text-caption text-muted">Pick yourself to take over what's been recorded for you so far.</p>
                <div className="overflow-hidden rounded-lg bg-surface-2">
                  {preview.placeholders.map((p) => (
                    <label key={p.id} className="flex min-h-11 cursor-pointer items-center gap-3 px-4 py-2">
                      <input type="radio" name="claim" className="size-5 accent-[var(--accent)]" checked={claim === p.id} onChange={() => setClaim(p.id)} aria-label={p.display_name} />
                      <Avatar seed={p.id} name={p.display_name} ghost size={32} />
                      <span className="text-body" aria-hidden>
                        {p.display_name}
                      </span>
                    </label>
                  ))}
                  <label className="flex min-h-11 cursor-pointer items-center gap-3 px-4 py-2">
                    <input type="radio" name="claim" className="size-5 accent-[var(--accent)]" checked={claim === NEW} onChange={() => setClaim(NEW)} aria-label="I'm not on the list" />
                    <span className="text-body" aria-hidden>
                      I'm not on the list
                    </span>
                  </label>
                </div>
              </fieldset>
            )}
            <FormError message={joinError} />
            <Button size="lg" loading={busy} onClick={join}>
              {claim === NEW ? `Join as ${me.name}` : `Join as ${preview.placeholders.find((p) => p.id === claim)?.display_name ?? me.name}`}
            </Button>
          </>
        )}
      </div>
    </AuthLayout>
  )
}
