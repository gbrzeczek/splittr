import { FileInput, Fingerprint, KeyRound, LogOut, MonitorSmartphone, Plus, Trash2, Wallet, X } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate } from '../../lib/router'
import {
  Avatar,
  Button,
  ListGroup,
  ListRow,
  NavBar,
  SegmentedControl,
  SelectField,
  Sheet,
  TextField,
  useToast,
} from '../../components/ui'
import { api, type Me, type Passkey } from '../../lib/api'
import { COMMON_CURRENCIES, currencyName } from '../../lib/locale'
import { setTheme, useTheme, type ThemeChoice } from '../../lib/theme'
import { isInViewTransition } from '../../lib/viewTransition'
import { useOptionalData } from '../../db/DataProvider'
import { useAuth } from '../auth/AuthProvider'
import { AccountImportSheet } from '../imports/ImportSheet'
import { AppInvitesGroup } from './AppInvitesGroup'
import { NotificationsGroup } from './NotificationsGroup'
import { addPasskey, isCancelled, passkeysSupported } from '../auth/passkeys'
import { FormError, useFieldErrors } from '../auth/useFieldErrors'

const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

export function AccountScreen() {
  const { me, setMe, signOut } = useAuth()
  const data = useOptionalData()
  const navigate = useNavigate()
  const toast = useToast()
  const theme = useTheme()
  const [fromVT] = useState(() => isInViewTransition())
  const [passkeys, setPasskeys] = useState<Passkey[] | null>(null)
  const [profileOpen, setProfileOpen] = useState(false)
  const [payOpen, setPayOpen] = useState(false)
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [confirmAll, setConfirmAll] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    api<Passkey[]>('GET', '/api/auth/passkeys')
      .then(setPasskeys)
      .catch(() => setPasskeys(null))
  }, [])

  if (!me) return null

  const onAddPasskey = async () => {
    setBusy('passkey')
    try {
      const p = await addPasskey()
      setPasskeys((cur) => [...(cur ?? []), p])
      toast({ message: 'Passkey added' })
    } catch (e) {
      if (!isCancelled(e)) toast({ message: e instanceof Error ? e.message : 'Could not add the passkey.' })
    } finally {
      setBusy(null)
    }
  }

  const onDeletePasskey = async (p: Passkey) => {
    try {
      await api('DELETE', `/api/auth/passkeys/${p.id}`)
      setPasskeys((cur) => (cur ?? []).filter((x) => x.id !== p.id))
      toast({ message: 'Passkey removed' })
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : 'Could not remove the passkey.' })
    }
  }

  /** Gives queued offline changes a moment to sync before local data goes. */
  const flush = () => (data ? Promise.race([data.engine.syncNow(), new Promise((r) => setTimeout(r, 3000))]) : Promise.resolve())

  const onSignOut = async () => {
    setBusy('signout')
    await flush()
    try {
      await signOut()
      navigate('/sign-in', { replace: true })
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : 'Could not sign out.' })
      setBusy(null)
    }
  }

  const onSignOutAll = async () => {
    setBusy('signout-all')
    await flush()
    try {
      await signOut({ all: true })
      navigate('/sign-in', { replace: true })
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : 'Could not sign out everywhere.' })
      setBusy(null)
    }
  }

  return (
    <main className="mx-auto min-h-dvh w-full max-w-2xl pb-safe">
      <NavBar title="Account" titleClassName={fromVT ? undefined : 'animate-screen-in'} back={{ to: '/', label: 'Groups' }} />

      <div className={fromVT ? 'flex flex-col gap-6' : 'flex flex-col gap-6 animate-screen-in'}>
        <ListGroup>
          <ListRow
            leading={<Avatar seed={me.id} name={me.name} size={40} />}
            leadingWidth={40}
            title={me.name}
            subtitle={`@${me.username}${me.email ? ` · ${me.email}` : ''}`}
            onClick={() => setProfileOpen(true)}
            chevron
          />
          <ListRow
            title="Default currency"
            trailing={<span className="text-body text-muted">{me.default_currency}</span>}
            onClick={() => setProfileOpen(true)}
            chevron
          />
        </ListGroup>

        <ListGroup header="Payment details" footer="Optional. Shown next to what people owe you, with one-tap copy: to your groups and on their guest links.">
          {(me.payment_info ?? []).map((h) => (
            <ListRow key={h.label + h.value} leading={<Wallet size={20} strokeWidth={1.75} className="text-muted" aria-hidden />} leadingWidth={20} title={h.label} subtitle={h.value} onClick={() => setPayOpen(true)} />
          ))}
          <ListRow title={<span className="text-accent">{me.payment_info?.length ? 'Edit payment details' : 'Add IBAN, Revolut, BLIK…'}</span>} onClick={() => setPayOpen(true)} />
        </ListGroup>

        <ListGroup header="Sign-in" footer="Passkeys use Face ID, a fingerprint or your screen lock. Your password keeps working alongside them.">
          <ListRow
            leading={<KeyRound size={20} strokeWidth={1.75} className="text-muted" aria-hidden />}
            leadingWidth={20}
            title={me.has_password ? 'Change password' : 'Set a password'}
            onClick={() => setPasswordOpen(true)}
            chevron
          />
          {(passkeys ?? []).map((p) => (
            <ListRow
              key={p.id}
              leading={<Fingerprint size={20} strokeWidth={1.75} className="text-muted" aria-hidden />}
              leadingWidth={20}
              title={p.name}
              subtitle={`Added ${dateFmt.format(p.created_at)}${p.last_used_at ? ` · last used ${dateFmt.format(p.last_used_at)}` : ''}`}
              trailing={
                <Button variant="ghost" size="sm" aria-label={`Remove passkey ${p.name}`} onClick={() => onDeletePasskey(p)}>
                  <Trash2 size={16} strokeWidth={1.75} aria-hidden />
                </Button>
              }
            />
          ))}
          {passkeysSupported() && (
            <ListRow
              leading={<Fingerprint size={20} strokeWidth={1.75} className="text-accent" aria-hidden />}
              leadingWidth={20}
              title={<span className="text-accent">{busy === 'passkey' ? 'Waiting for your device…' : 'Add a passkey'}</span>}
              onClick={busy ? undefined : onAddPasskey}
            />
          )}
        </ListGroup>

        <AppInvitesGroup />

        <ListGroup header="Import" footer="Runs on this device and works offline. Imports one or many groups from a Splitwise JSON export.">
          <ListRow
            leading={<FileInput size={20} strokeWidth={1.75} className="text-muted" aria-hidden />}
            leadingWidth={20}
            title="Import from Splitwise"
            subtitle="Create groups from a Splitwise JSON export"
            onClick={() => setImportOpen(true)}
            chevron
          />
        </ListGroup>

        <NotificationsGroup />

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

        <ListGroup header="Devices">
          <ListRow
            leading={<LogOut size={20} strokeWidth={1.75} className="text-muted" aria-hidden />}
            leadingWidth={20}
            title="Sign out"
            onClick={busy ? undefined : onSignOut}
          />
          <ListRow
            leading={<MonitorSmartphone size={20} strokeWidth={1.75} className="text-negative" aria-hidden />}
            leadingWidth={20}
            title="Sign out all devices"
            destructive
            onClick={() => setConfirmAll(true)}
          />
          {confirmAll && (
            <div className="flex flex-col gap-2 p-4">
              <p className="text-subhead text-muted">This signs you out here and on every other phone and browser.</p>
              <Button variant="destructive" loading={busy === 'signout-all'} onClick={onSignOutAll}>
                Sign out everywhere
              </Button>
              <Button variant="ghost" onClick={() => setConfirmAll(false)}>
                Cancel
              </Button>
            </div>
          )}
        </ListGroup>
      </div>

      <ProfileSheet open={profileOpen} onClose={() => setProfileOpen(false)} me={me} onSaved={(m) => { setMe(m); toast({ message: 'Profile saved' }) }} />
      <PaymentSheet open={payOpen} onClose={() => setPayOpen(false)} me={me} onSaved={(m) => { setMe(m); toast({ message: 'Payment details saved' }) }} />
      <PasswordSheet open={passwordOpen} onClose={() => setPasswordOpen(false)} me={me} onSaved={() => { setMe({ ...me, has_password: true }); toast({ message: 'Password saved' }) }} />
      <AccountImportSheet open={importOpen} onClose={() => setImportOpen(false)} onImported={() => navigate('/', { replace: true })} />
    </main>
  )
}

function ProfileSheet({ open, onClose, me, onSaved }: { open: boolean; onClose: () => void; me: Me; onSaved: (m: Me) => void }) {
  const [name, setName] = useState(me.name)
  const [currency, setCurrency] = useState(me.default_currency)
  const [busy, setBusy] = useState(false)
  const errors = useFieldErrors()
  useEffect(() => {
    if (open) {
      setName(me.name)
      setCurrency(me.default_currency)
      errors.clear()
    }
  }, [open])
  const dirty = name !== me.name || currency !== me.default_currency
  const codes = COMMON_CURRENCIES.includes(me.default_currency) ? COMMON_CURRENCIES : [me.default_currency, ...COMMON_CURRENCIES]

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      onSaved(await api<Me>('PATCH', '/api/me', { name, default_currency: currency }))
      onClose()
    } catch (err) {
      errors.set(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Profile" confirmDiscard={dirty && 'Discard your changes?'}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <FormError message={errors.form} />
        <TextField label="Name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} error={errors.fields.name} />
        <SelectField
          label="Default currency"
          value={currency}
          onChange={(e) => setCurrency(e.target.value)}
          options={codes.map((c) => ({ value: c, label: `${c} · ${currencyName(c)}` }))}
        />
        <p className="text-caption text-muted">New groups start in this currency. Each expense can still use any currency.</p>
        <Button type="submit" size="lg" loading={busy} disabled={!dirty || !name.trim()}>
          Save
        </Button>
      </form>
    </Sheet>
  )
}

function PasswordSheet({ open, onClose, me, onSaved }: { open: boolean; onClose: () => void; me: Me; onSaved: () => void }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [busy, setBusy] = useState(false)
  const errors = useFieldErrors()
  useEffect(() => {
    if (open) {
      setCurrent('')
      setNext('')
      errors.clear()
    }
  }, [open])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      await api('POST', '/api/auth/password', { current_password: current, new_password: next })
      onSaved()
      onClose()
    } catch (err) {
      errors.set(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={me.has_password ? 'Change password' : 'Set a password'} confirmDiscard={(current || next) && 'Discard the new password?'}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <input type="text" name="username" autoComplete="username" value={me.username} readOnly hidden />
        <FormError message={errors.form} />
        {me.has_password && (
          <TextField
            label="Current password"
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            error={errors.fields.current_password}
          />
        )}
        <TextField
          label="New password"
          type="password"
          autoComplete="new-password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
          error={errors.fields.password}
          hint="At least 8 characters. Other devices will be signed out."
        />
        <Button type="submit" size="lg" loading={busy} disabled={!next || (me.has_password && !current)}>
          Save password
        </Button>
      </form>
    </Sheet>
  )
}

type Handle = { label: string; value: string }
const SUGGESTED = ['IBAN', 'Revolut', 'BLIK', 'PayPal']

/** Payment handles on the profile (online, like other profile edits). */
function PaymentSheet({ open, onClose, me, onSaved }: { open: boolean; onClose: () => void; me: Me; onSaved: (m: Me) => void }) {
  const [rows, setRows] = useState<Handle[]>([])
  const [busy, setBusy] = useState(false)
  const errors = useFieldErrors()
  const initial = () => (me.payment_info?.length ? me.payment_info : [{ label: 'IBAN', value: '' }])
  useEffect(() => {
    if (open) {
      setRows(initial())
      errors.clear()
    }
  }, [open])
  const set = (i: number, patch: Partial<Handle>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const dirty = JSON.stringify(rows) !== JSON.stringify(initial())
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const payment_info = rows.filter((r) => r.label.trim() || r.value.trim())
      onSaved(await api<Me>('PUT', '/api/me/payment-info', { payment_info }))
      onClose()
    } catch (err) {
      errors.set(err)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet open={open} onClose={onClose} title="Payment details" detent="large" confirmDiscard={dirty && 'Discard your changes?'}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <FormError message={errors.form ?? errors.fields.payment_info} />
        {rows.map((r, i) => (
          <div key={i} className="flex items-end gap-2">
            <TextField className="w-28 shrink-0" label="Name" list="payment-labels" value={r.label} maxLength={32} onChange={(e) => set(i, { label: e.target.value })} />
            <TextField className="min-w-0 flex-1" label="Details" autoComplete="off" value={r.value} maxLength={80} onChange={(e) => set(i, { value: e.target.value })} />
            <button type="button" className="mb-0.5 flex size-11 shrink-0 items-center justify-center text-muted" aria-label={`Remove ${r.label || 'payment detail'}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              <X size={20} strokeWidth={1.75} aria-hidden />
            </button>
          </div>
        ))}
        <datalist id="payment-labels">
          {SUGGESTED.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        {rows.length < 5 && (
          <Button variant="secondary" icon={<Plus size={20} strokeWidth={1.75} aria-hidden />} onClick={() => setRows([...rows, { label: SUGGESTED.find((s) => !rows.some((r) => r.label === s)) ?? '', value: '' }])}>
            Add another
          </Button>
        )}
        <Button type="submit" size="lg" loading={busy} disabled={!dirty}>
          Save
        </Button>
      </form>
    </Sheet>
  )
}
