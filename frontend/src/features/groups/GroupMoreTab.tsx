import { Bell, Eye, FileInput, FileSpreadsheet, History, Image, ImagePlus, Link2, LogOut, Mail, Repeat, Tags, Trash2, UserCheck, UserPlus, Users } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate, useSearchParams } from '../../lib/router'
import { useLiveQuery } from 'dexie-react-hooks'

const ActivitySheet = lazy(() => import('../expenses/ActivityTab').then((m) => ({ default: m.ActivitySheet })))
const CategoriesSheet = lazy(() => import('../expenses/ManageSheets').then((m) => ({ default: m.CategoriesSheet })))
const RecurringSheet = lazy(() => import('../expenses/ManageSheets').then((m) => ({ default: m.RecurringSheet })))
const SummaryCardSheet = lazy(() => import('../exports/ExportSheets').then((m) => ({ default: m.SummaryCardSheet })))
const SplitwiseImportSheet = lazy(() => import('../imports/ImportSheet').then((m) => ({ default: m.SplitwiseImportSheet })))
import {
  Amount,
  Avatar,
  Button,
  ListGroup,
  ListRow,
  SegmentedControl,
  Sheet,
  Switch,
  TextField,
  useToast,
} from '../../components/ui'
import { useData, useSyncStatus } from '../../db/DataProvider'
import { addGhost, leaveGroup, linkPlaceholder, removeGhost, renameMember, setGroupDeleted, setGroupMuted, updateGroup, type GroupPatch } from '../../db/mutations'
import type { Member } from '../../db/types'
import { api, ApiError } from '../../lib/api'
import { setTheme, useTheme, type ThemeChoice } from '../../lib/theme'
import { groupLedgers, netsOf, type Net } from './balance'
import { GroupAvatar } from './GroupBits'
import { GroupFormFields, validateGroupForm, type GroupFormValue } from './GroupForm'
import { KnownUsersPicker, useKnownUsers, type KnownUser } from './knownUsers'
import { LinkSheet } from './LinkSheet'
import { removeGroupPhoto, uploadGroupPhoto } from './photo'
import type { GroupDetail } from './queries'
import { avatarSeed } from '../../lib/avatar'

const icon = (I: typeof Users, accent = false) => (
  <I size={20} strokeWidth={1.75} className={accent ? 'text-accent' : 'text-muted'} aria-hidden />
)

const dateFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })

interface Invite {
  id: string
  email: string | null
  claim_member_id: string | null
  max_uses: number | null
  uses: number
  expires_at: number
}

interface CreatedInvite {
  invite: Invite
  url: string
  email_status?: 'sent' | 'quota_exceeded' | 'failed'
}

type Open =
  | { kind: 'settings' }
  | { kind: 'split' }
  | { kind: 'add-ghost' }
  | { kind: 'member'; member: Member }
  | { kind: 'email' }
  | { kind: 'link'; title: string; label: string; url: string; note: string }
  | { kind: 'leave' }
  | { kind: 'delete' }
  | { kind: 'rotate-guest' }
  | { kind: 'categories' }
  | { kind: 'recurring' }
  | { kind: 'activity'; entity: string | null }
  | { kind: 'card' }
  | { kind: 'import' }
  | null

/** More tab (DESIGN.md §6.4): settings, members, invites, guest link. */
export function GroupMoreTab({ detail, openActivity = false }: { detail: GroupDetail; openActivity?: boolean }) {
  const { db } = useData()
  const { online } = useSyncStatus()
  const toast = useToast()
  const theme = useTheme()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const { group, me, active, pending } = detail
  const linkedEntity = openActivity ? params.get('entity') : null
  const [open, setOpen] = useState<Open>(() => (openActivity ? { kind: 'activity', entity: linkedEntity } : null))
  const [invites, setInvites] = useState<Invite[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => {
    if (openActivity) setOpen({ kind: 'activity', entity: linkedEntity })
  }, [openActivity, linkedEntity])
  // The group's member avatars (top-right) link here with ?section=members.
  const section = params.get('section')
  useEffect(() => {
    if (section !== 'members') return
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
    document.getElementById('members')?.scrollIntoView?.({ block: 'start', behavior: reduce ? 'auto' : 'smooth' })
    setParams({}, { replace: true })
  }, [section, setParams])
  const close = () => {
    setOpen(null)
    if (openActivity) navigate(`/groups/${group.id}/more`, { replace: true })
  }
  const synced = group.version > 0
  const counts = useLiveQuery(
    async () => {
      const [categories, recurring] = await Promise.all([
        db.categories.where('group_id').equals(group.id).toArray(),
        db.recurring.where('group_id').equals(group.id).toArray(),
      ])
      return {
        categories: categories.filter((c) => c.deleted_at === null).length,
        recurring: recurring.filter((r) => r.deleted_at === null && r.active).length,
      }
    },
    [db, group.id],
    { categories: 0, recurring: 0 },
  )

  const loadInvites = () =>
    api<Invite[]>('GET', `/api/groups/${group.id}/invites`)
      .then(setInvites)
      .catch(() => setInvites(null))
  useEffect(() => {
    // Reload when connectivity or sync state changes.
    if (online && synced) void loadInvites()
  }, [online, synced, group.id]) // loadInvites only depends on group.id

  const fail = (e: unknown) =>
    toast({ message: e instanceof ApiError && e.code === 'offline' ? "You're offline. Try again when you're connected." : e instanceof Error ? e.message : 'Something went wrong.' })

  /** Runs an online-only action; groups not yet synced can't do these. */
  const onlineAction = async (key: string, fn: () => Promise<void>) => {
    if (!synced) {
      toast({ message: 'This group is still syncing. Try again when you are online.' })
      return
    }
    setBusy(key)
    try {
      await fn()
    } catch (e) {
      fail(e)
    } finally {
      setBusy(null)
    }
  }

  const createInvite = (body: { email?: string; claim_member_id?: string }) =>
    onlineAction(body.email ? 'email' : `invite-${body.claim_member_id ?? ''}`, async () => {
      const r = await api<CreatedInvite>('POST', `/api/groups/${group.id}/invites`, body)
      void loadInvites()
      const ghost = body.claim_member_id ? active.find((m) => m.id === body.claim_member_id) : undefined
      if (body.email && r.email_status === 'sent') {
        toast({ message: `Invite sent to ${body.email}` })
        close()
        return
      }
      setOpen({
        kind: 'link',
        title: ghost ? `Invite ${ghost.display_name}` : 'Invite link',
        label: 'Invite link',
        url: r.url,
        note: body.email
          ? "The email couldn't be sent right now. Share this link instead — it works once and for 14 days."
          : ghost
            ? `Send this to ${ghost.display_name}. Joining with it makes them ${ghost.display_name} in this group, with everything recorded for them. It works once, for 14 days.`
            : 'Anyone with this link can join for the next 14 days. When they join, they can pick which placeholder member they are.',
      })
    })

  const revokeInvite = (inv: Invite) =>
    onlineAction(`revoke-${inv.id}`, async () => {
      await api('DELETE', `/api/groups/${group.id}/invites/${inv.id}`)
      setInvites((cur) => (cur ?? []).filter((i) => i.id !== inv.id))
      toast({ message: 'Invite link turned off' })
    })

  const createGuestLink = () =>
    onlineAction('guest', async () => {
      const r = await api<{ url: string }>('POST', `/api/groups/${group.id}/guest-link`)
      await db.groups.update(group.id, { guest_link_active: true })
      setOpen({
        kind: 'link',
        title: 'Guest link',
        label: 'Guest link',
        url: r.url,
        note: 'Anyone with this link can see the group without an account, read-only. You can turn it off or replace it any time.',
      })
    })

  const revokeGuestLink = () =>
    onlineAction('guest-off', async () => {
      await api('DELETE', `/api/groups/${group.id}/guest-link`)
      await db.groups.update(group.id, { guest_link_active: false })
      toast({ message: 'Guest link turned off' })
    })

  const inviteTitle = (inv: Invite) => {
    if (inv.email) return inv.email
    const m = inv.claim_member_id ? detail.members.find((x) => x.id === inv.claim_member_id) : undefined
    return m ? `Link for ${m.display_name}` : 'Shareable link'
  }

  return (
    <div className="flex flex-col gap-6">
      <ListGroup header="Group">
        <ListRow
          leading={<GroupAvatar group={group} />}
          leadingWidth={40}
          title={group.name}
          subtitle="Name, kind, currency, dates and photo"
          onClick={() => setOpen({ kind: 'settings' })}
          chevron
        />
        {active.length > 1 && (
          <ListRow
            title="Default participants"
            subtitle={
              group.default_split_member_ids.length === 0
                ? 'Everyone in the group'
                : `${active.filter((m) => group.default_split_member_ids.includes(m.id)).length} of ${active.length} people`
            }
            onClick={() => setOpen({ kind: 'split' })}
            chevron
          />
        )}
      </ListGroup>

      <ListGroup header="Expenses">
        <ListRow
          leading={icon(Tags)}
          leadingWidth={20}
          title="Categories"
          subtitle={counts.categories ? `8 built in · ${counts.categories} custom` : '8 built in'}
          onClick={() => setOpen({ kind: 'categories' })}
          chevron
        />
        <ListRow
          leading={icon(Repeat)}
          leadingWidth={20}
          title="Recurring expenses"
          subtitle={counts.recurring ? `${counts.recurring} active` : 'None'}
          onClick={() => setOpen({ kind: 'recurring' })}
          chevron
        />
        <ListRow leading={icon(History)} leadingWidth={20} title="Activity" subtitle="Who added, changed or deleted what" onClick={() => setOpen({ kind: 'activity', entity: null })} chevron />
      </ListGroup>

      <ListGroup header="Import and export" footer="Done on this phone, so both work offline too.">
        <ListRow leading={icon(Image)} leadingWidth={20} title="Summary card" subtitle="An image to share in chats" onClick={() => setOpen({ kind: 'card' })} chevron />
        <ListRow
          leading={icon(FileSpreadsheet)}
          leadingWidth={20}
          title="Spreadsheet (CSV)"
          subtitle="Every expense with its split, and payments"
          onClick={async () => {
            try {
              const { exportCsv } = await import('../exports/ExportSheets')
              const msg = await exportCsv(db, detail)
              if (msg) toast({ message: msg })
            } catch (e) {
              fail(e)
            }
          }}
        />
        <ListRow
          leading={icon(FileInput)}
          leadingWidth={20}
          title="Import from Splitwise"
          subtitle="Expenses and payments from a Splitwise JSON export"
          onClick={() => setOpen({ kind: 'import' })}
          chevron
        />
      </ListGroup>

      <ListGroup header="Notifications" footer="New and edited expenses and payments in this group. Only affects you; turn notifications on or off per device in Account.">
        <ListRow
          leading={icon(Bell)}
          leadingWidth={20}
          title="Notify me about this group"
          trailing={<Switch label="Notify me about this group" checked={!detail.prefs.push_muted} onChange={(on) => void setGroupMuted(db, group.id, !on)} />}
        />
      </ListGroup>

      <ListGroup id="members" className="scroll-mt-navbar" header="Members" footer="Placeholders stand in for friends without an account. When they join with an invite link, they take over their placeholder.">
        {active.map((m) => (
          <ListRow
            key={m.id}
            leading={<Avatar seed={avatarSeed(m)} name={m.display_name} ghost={m.user_id === null} />}
            leadingWidth={40}
            title={
              <>
                {m.display_name}
                {m.id === me.id && <span className="font-normal text-muted"> (you)</span>}
                {m.user_id === null && <span className="font-normal text-muted"> · not joined</span>}
              </>
            }
            subtitle={[m.role === 'owner' ? 'Owner' : null, pending.has(m.id) ? 'Waiting to sync' : null].filter(Boolean).join(' · ') || undefined}
            onClick={m.user_id === null || m.id === me.id ? () => setOpen({ kind: 'member', member: m }) : undefined}
            chevron={m.user_id === null || m.id === me.id}
          />
        ))}
        <ListRow
          leading={icon(UserPlus, true)}
          leadingWidth={20}
          title={<span className="text-accent">Add a person</span>}
          onClick={() => setOpen({ kind: 'add-ghost' })}
        />
      </ListGroup>

      <ListGroup header="Invite" footer={online ? undefined : 'Connect to the internet to create or manage invite links.'}>
        <ListRow
          leading={icon(Link2, true)}
          leadingWidth={20}
          title={<span className="text-accent">{busy === 'invite-' ? 'Creating link…' : 'Share invite link'}</span>}
          onClick={busy ? undefined : () => createInvite({})}
        />
        <ListRow
          leading={icon(Mail, true)}
          leadingWidth={20}
          title={<span className="text-accent">Invite by email</span>}
          onClick={() => setOpen({ kind: 'email' })}
        />
        {(invites ?? []).map((inv) => (
          <ListRow
            key={inv.id}
            title={inviteTitle(inv)}
            subtitle={`Until ${dateFmt.format(inv.expires_at)}${inv.max_uses === null ? ` · used ${inv.uses}×` : ' · single use'}`}
            trailing={
              <Button variant="ghost" size="sm" disabled={busy === `revoke-${inv.id}`} onClick={() => revokeInvite(inv)} aria-label={`Turn off ${inviteTitle(inv)}`}>
                Turn off
              </Button>
            }
          />
        ))}
      </ListGroup>

      <ListGroup header="Guest view" footer="A read-only link for friends without an account. Turning it off or making a new one stops the old link.">
        <ListRow leading={icon(Eye)} leadingWidth={20} title="Guest link" trailing={<span className="text-body text-muted">{group.guest_link_active ? 'On' : 'Off'}</span>} />
        {group.guest_link_active ? (
          <>
            <ListRow title={<span className="text-accent">Make a new guest link</span>} onClick={busy ? undefined : () => setOpen({ kind: 'rotate-guest' })} />
            <ListRow title={<span className="text-negative">Turn off guest link</span>} onClick={busy ? undefined : revokeGuestLink} />
          </>
        ) : (
          <ListRow title={<span className="text-accent">{busy === 'guest' ? 'Creating link…' : 'Create guest link'}</span>} onClick={busy ? undefined : createGuestLink} />
        )}
      </ListGroup>

      <ListGroup header="Appearance">
        <div className="p-3">
          <SegmentedControl<ThemeChoice>
            label="Appearance"
            value={theme}
            onChange={setTheme}
            options={[
              { value: 'system', label: 'System' },
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
            ]}
          />
        </div>
      </ListGroup>

      <div className="mx-gutter flex flex-col gap-2">
        <Button variant="destructive" icon={<LogOut size={20} strokeWidth={1.75} aria-hidden />} onClick={() => setOpen({ kind: 'leave' })}>
          Leave group
        </Button>
        {me.role === 'owner' && (
          <Button variant="destructive" icon={<Trash2 size={20} strokeWidth={1.75} aria-hidden />} onClick={() => setOpen({ kind: 'delete' })}>
            Delete group
          </Button>
        )}
      </div>

      <Suspense fallback={null}>
        {open?.kind === 'categories' && <CategoriesSheet open onClose={close} groupId={group.id} />}
        {open?.kind === 'recurring' && <RecurringSheet open onClose={close} detail={detail} />}
        {open?.kind === 'activity' && (
          <ActivitySheet
            open
            onClose={close}
            detail={detail}
            entity={open.entity}
            onShowAll={() => {
              setOpen({ kind: 'activity', entity: null })
              if (params.has('entity')) setParams({}, { replace: true })
            }}
          />
        )}
        {open?.kind === 'card' && <SummaryCardSheet open onClose={close} detail={detail} />}
        {open?.kind === 'import' && <SplitwiseImportSheet open onClose={close} detail={detail} />}
      </Suspense>
      {open?.kind === 'settings' && <SettingsSheet open onClose={close} detail={detail} onError={fail} />}
      {open?.kind === 'split' && <SplitSheet open onClose={close} detail={detail} />}
      {open?.kind === 'add-ghost' && <AddGhostSheet open onClose={close} groupId={group.id} />}
      {open?.kind === 'member' && (
        <MemberSheet
          member={open.member}
          isMe={open.member.id === me.id}
          existingUserIds={detail.members.map((m) => m.user_id).filter((id): id is string => id !== null)}
          onClose={close}
          onInvite={(m) => createInvite({ claim_member_id: m.id })}
          busy={busy}
        />
      )}
      {open?.kind === 'email' && <EmailInviteSheet open onClose={close} busy={busy === 'email'} onSend={(email) => createInvite({ email })} />}
      {open?.kind === 'link' && (
        <LinkSheet
          open
          onClose={close}
          title={open.title}
          label={open.label}
          url={open.url}
          note={open.note}
          shareTitle={group.name}
        />
      )}
      {open?.kind === 'rotate-guest' && (
        <Sheet open onClose={close} title="Make a new guest link?">
          <div className="flex flex-col gap-4">
            <p className="text-body">The current guest link stops working. Anyone who should keep access needs the new one.</p>
            <Button size="lg" loading={busy === 'guest'} onClick={createGuestLink}>
              Make new link
            </Button>
          </div>
        </Sheet>
      )}
      {open?.kind === 'leave' && <LeaveSheet open onClose={close} detail={detail} onLeft={() => navigate('/', { replace: true })} />}
      {open?.kind === 'delete' && (
        <Sheet open onClose={close} title={`Delete ${group.name}?`}>
          <div className="flex flex-col gap-4">
            <p className="text-body">The group disappears for everyone in it, including guest and invite links.</p>
            <Button
              variant="destructive"
              size="lg"
              onClick={async () => {
                await setGroupDeleted(db, group.id, true)
                navigate('/', { replace: true })
                toast({ message: `${group.name} deleted` })
              }}
            >
              Delete group
            </Button>
          </div>
        </Sheet>
      )}
    </div>
  )
}

function SettingsSheet({ open, onClose, detail, onError }: { open: boolean; onClose: () => void; detail: GroupDetail; onError: (e: unknown) => void }) {
  const { db } = useData()
  const toast = useToast()
  const { group } = detail
  const initial = (): GroupFormValue => ({
    name: group.name,
    kind: group.kind,
    currency: group.default_currency,
    start: group.trip_start_date ?? '',
    end: group.trip_end_date ?? '',
  })
  const [value, setValue] = useState(initial)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [photoBusy, setPhotoBusy] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const hasMoney = useLiveQuery(
    async () =>
      (await db.expenses.where('group_id').equals(group.id).filter((x) => x.deleted_at === null).count()) +
        (await db.settlements.where('group_id').equals(group.id).filter((x) => x.deleted_at === null).count()) >
      0,
    [db, group.id],
    false,
  )
  useEffect(() => {
    if (open) {
      setValue(initial())
      setErrors({})
    }
  }, [open])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const errs = validateGroupForm(value)
    setErrors(errs)
    if (Object.keys(errs).length) return
    const trip = value.kind === 'trip'
    const next = {
      name: value.name.trim(),
      kind: value.kind,
      default_currency: value.currency,
      trip_start_date: trip && value.start ? value.start : null,
      trip_end_date: trip && value.end ? value.end : null,
    }
    // Send only what changed, so concurrent edits to other fields survive.
    const patch: GroupPatch = {}
    for (const k of Object.keys(next) as Array<keyof typeof next>) {
      if (next[k] !== group[k]) (patch as Record<string, unknown>)[k] = next[k]
    }
    if (Object.keys(patch).length) await updateGroup(db, group.id, patch)
    onClose()
  }

  const onPhoto = async (f: File | undefined) => {
    if (!f) return
    setPhotoBusy(true)
    try {
      await uploadGroupPhoto(db, group.id, f)
      toast({ message: 'Photo updated' })
    } catch (e) {
      onError(e)
    } finally {
      setPhotoBusy(false)
      if (file.current) file.current.value = ''
    }
  }

  const dirty = JSON.stringify(value) !== JSON.stringify(initial())
  return (
    <Sheet open={open} onClose={onClose} title="Group settings" detent="large" confirmDiscard={dirty ? 'Discard changes?' : false}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <div className="flex items-center gap-3">
          <GroupAvatar group={group} size={64} />
          <div className="flex flex-wrap gap-2">
            <input ref={file} type="file" accept="image/*" className="sr-only" id="group-photo-input" aria-label="Group photo" onChange={(e) => onPhoto(e.target.files?.[0])} />
            <Button variant="secondary" size="sm" loading={photoBusy} icon={<ImagePlus size={16} strokeWidth={1.75} aria-hidden />} onClick={() => file.current?.click()} disabled={group.version === 0}>
              {group.photo ? 'Change photo' : 'Add photo'}
            </Button>
            {group.photo && (
              <Button
                variant="ghost"
                size="sm"
                onClick={async () => {
                  try {
                    await removeGroupPhoto(db, group.id)
                  } catch (e) {
                    onError(e)
                  }
                }}
              >
                Remove
              </Button>
            )}
          </div>
        </div>
        <GroupFormFields value={value} onChange={setValue} errors={errors} currencyNote={
            hasMoney && value.currency !== group.default_currency
              ? `New expenses will be in ${value.currency}. Existing expenses and payments keep their currency, so balances are shown per currency.`
              : undefined
          } />
        <Button type="submit" size="lg">
          Save
        </Button>
      </form>
    </Sheet>
  )
}

function SplitSheet({ open, onClose, detail }: { open: boolean; onClose: () => void; detail: GroupDetail }) {
  const { db } = useData()
  const { group, active } = detail
  const current = () => new Set(group.default_split_member_ids.length ? group.default_split_member_ids : active.map((m) => m.id))
  const [picked, setPicked] = useState<Set<string>>(current)
  useEffect(() => {
    if (open) setPicked(current())
  }, [open])
  const toggle = (id: string) => {
    const next = new Set(picked)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setPicked(next)
  }
  const save = async () => {
    const everyone = active.every((m) => picked.has(m.id))
    // Empty = everyone, including people who join later.
    await updateGroup(db, group.id, { default_split_member_ids: everyone ? [] : active.filter((m) => picked.has(m.id)).map((m) => m.id) })
    onClose()
  }
  return (
    <Sheet open={open} onClose={onClose} title="Default participants">
      <div className="flex flex-col gap-4">
        <p className="text-subhead text-muted">New expenses are split among these people unless you choose otherwise.</p>
        <div className="overflow-hidden rounded-lg bg-surface-2">
          {active.map((m) => (
            <label key={m.id} className="flex min-h-11 cursor-pointer items-center gap-3 px-4 py-2">
              <input type="checkbox" className="size-5 accent-[var(--accent)]" checked={picked.has(m.id)} onChange={() => toggle(m.id)} />
              <Avatar seed={avatarSeed(m)} name={m.display_name} ghost={m.user_id === null} size={32} />
              <span className="text-body">{m.display_name}</span>
            </label>
          ))}
        </div>
        <Button size="lg" onClick={save} disabled={picked.size === 0}>
          Save
        </Button>
      </div>
    </Sheet>
  )
}

function AddGhostSheet({ open, onClose, groupId }: { open: boolean; onClose: () => void; groupId: string }) {
  const { db } = useData()
  const toast = useToast()
  const [name, setName] = useState('')
  const close = () => {
    setName('')
    onClose()
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const n = name.trim()
    if (!n) return
    await addGhost(db, groupId, n)
    toast({ message: `${n} added` })
    close()
  }
  return (
    <Sheet open={open} onClose={close} title="Add a person">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TextField
          label="Their name"
          name="member-name"
          autoComplete="off"
          maxLength={64}
          value={name}
          onChange={(e) => setName(e.target.value)}
          hint="They don't need an account. You can invite them to take over this placeholder later."
        />
        <Button type="submit" size="lg" disabled={!name.trim()}>
          Add person
        </Button>
      </form>
    </Sheet>
  )
}

function MemberSheet({ member, isMe, existingUserIds, onClose, onInvite, busy }: {
  member: Member | null
  isMe: boolean
  existingUserIds: string[]
  onClose: () => void
  onInvite: (m: Member) => void
  busy: string | null
}) {
  const { db } = useData()
  const toast = useToast()
  const knownUsers = useKnownUsers(existingUserIds)
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<KnownUser | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  useEffect(() => {
    setName(member?.display_name ?? '')
    setPicked(null)
    setConfirmRemove(false)
  }, [member])
  if (!member) return null
  const isGhost = !isMe && member.user_id === null
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (isGhost && picked) {
      await linkPlaceholder(db, member, { user_id: picked.user_id, display_name: picked.display_name })
      toast({ message: `Linked ${member.display_name} to ${picked.display_name}` })
      onClose()
      return
    }
    const n = name.trim()
    if (n && n !== member.display_name) await renameMember(db, member, n)
    onClose()
  }
  return (
    <Sheet
      open
      onClose={onClose}
      title={isMe ? 'Your name in this group' : member.display_name}
      detent={isGhost && knownUsers.length > 0 ? 'large' : 'medium'}
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TextField label="Name" name="display-name" autoComplete="off" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
        {isGhost && (
          <>
            <KnownUsersPicker
              mode="single"
              title="Link to someone from your other groups"
              hint="They'll take over this placeholder's expenses and balances right away."
              users={knownUsers}
              selected={picked ? [picked.user_id] : []}
              preferName={member.display_name}
              onToggle={(u) => setPicked((cur) => (cur?.user_id === u.user_id ? null : u))}
            />
            <div className="flex flex-col gap-2">
              <Button variant="secondary" loading={busy === `invite-${member.id}`} icon={<Link2 size={20} strokeWidth={1.75} aria-hidden />} onClick={() => onInvite(member)}>
                Invite {member.display_name} to join
              </Button>
              {confirmRemove ? (
                <Button
                  variant="destructive"
                  onClick={async () => {
                    await removeGhost(db, member)
                    toast({ message: `${member.display_name} removed` })
                    onClose()
                  }}
                >
                  Remove {member.display_name} for everyone
                </Button>
              ) : (
                <Button variant="ghost" className="text-negative" onClick={() => setConfirmRemove(true)}>
                  Remove from group
                </Button>
              )}
            </div>
          </>
        )}
        <Button
          type="submit"
          size="lg"
          icon={isGhost && picked ? <UserCheck size={20} strokeWidth={1.75} aria-hidden /> : undefined}
          disabled={!picked && !name.trim()}
        >
          {isGhost && picked ? `Link to ${picked.display_name}` : 'Save'}
        </Button>
      </form>
    </Sheet>
  )
}

function EmailInviteSheet({ open, onClose, onSend, busy }: { open: boolean; onClose: () => void; onSend: (email: string) => void; busy: boolean }) {
  const [email, setEmail] = useState('')
  useEffect(() => {
    if (open) setEmail('')
  }, [open])
  return (
    <Sheet open={open} onClose={onClose} title="Invite by email">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (email.trim()) onSend(email.trim())
        }}
        className="flex flex-col gap-4"
        noValidate
      >
        <TextField
          label="Email address"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          hint="We'll email them a link that works once. If email can't be sent, you'll get the link to share yourself."
        />
        <Button type="submit" size="lg" loading={busy} disabled={!email.trim()}>
          Send invite
        </Button>
      </form>
    </Sheet>
  )
}

/** Soft-leave with a warning when the balance isn't zero (SPEC §1.1). */
function LeaveSheet({ open, onClose, detail, onLeft }: { open: boolean; onClose: () => void; detail: GroupDetail; onLeft: () => void }) {
  const { db } = useData()
  const [nets, setNets] = useState<Net[] | null | undefined>(undefined)
  useEffect(() => {
    if (!open) return
    setNets(undefined)
    void groupLedgers(db, detail.group.id).then((l) => setNets(l ? netsOf(l, detail.me.id) : null))
  }, [open, db, detail.group.id, detail.me.id])
  const unsettled = nets === null || (nets !== undefined && nets.length > 0)
  const owed = (nets ?? []).filter((n) => n.net > 0)
  const owe = (nets ?? []).filter((n) => n.net < 0)
  const list = (ns: Net[], sign: number) =>
    ns.map((n, i) => (
      <span key={n.currency}>
        {i > 0 && (i === ns.length - 1 ? ' and ' : ', ')}
        <Amount minor={sign * n.net} currency={n.currency} />
      </span>
    ))
  return (
    <Sheet open={open} onClose={onClose} title={`Leave ${detail.group.name}?`}>
      <div className="flex flex-col gap-4">
        {unsettled && (
          <div role="alert" className="rounded-md bg-warning-soft px-3 py-2 text-subhead text-warning">
            {nets === null ? (
              "Your balance in this group couldn't be worked out. Check Balances before leaving."
            ) : (
              <>
                {owe.length > 0 && <>You still owe {list(owe, -1)} in this group. </>}
                {owed.length > 0 && <>You're still owed {list(owed, 1)} in this group. </>}
                Settle up before leaving{owe.length === 0 ? ' so nobody forgets' : ''}.
              </>
            )}
          </div>
        )}
        <p className="text-body">
          The group disappears from your list. Your past expenses stay in it, and you can rejoin with an invite link.
        </p>
        <Button
          variant="destructive"
          size="lg"
          disabled={nets === undefined}
          onClick={async () => {
            await leaveGroup(db, detail.me)
            onClose()
            onLeft()
          }}
        >
          {unsettled ? 'Leave anyway' : 'Leave group'}
        </Button>
      </div>
    </Sheet>
  )
}
