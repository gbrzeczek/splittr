import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate } from '../../lib/router'
import { Button, Sheet } from '../../components/ui'
import { useData } from '../../db/DataProvider'
import { createGroup } from '../../db/mutations'
import { currencyForLocale, userLocale } from '../../lib/locale'
import { useAuth } from '../auth/AuthProvider'
import { GroupFormFields, validateGroupForm, type GroupFormValue } from './GroupForm'
import { KnownUsersPicker, useKnownUsers, type KnownUser } from './knownUsers'

const blank = (currency: string): GroupFormValue => ({ name: '', kind: 'trip', currency, start: '', end: '' })

/** Creates a group locally; it syncs in the background (works offline). */
export function NewGroupSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { db } = useData()
  const { me } = useAuth()
  const navigate = useNavigate()
  const knownUsers = useKnownUsers()
  const defaultCurrency = me?.default_currency || currencyForLocale(userLocale())
  const [value, setValue] = useState<GroupFormValue>(() => blank(defaultCurrency))
  const [selected, setSelected] = useState<string[]>([])
  const [errors, setErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    if (open) {
      setValue(blank(defaultCurrency))
      setSelected([])
      setErrors({})
    }
  }, [open])

  const close = () => {
    setValue(blank(defaultCurrency))
    setSelected([])
    setErrors({})
    onClose()
  }

  const toggleUser = (u: KnownUser) => {
    setSelected((cur) => (cur.includes(u.user_id) ? cur.filter((id) => id !== u.user_id) : [...cur, u.user_id]))
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const errs = validateGroupForm(value)
    setErrors(errs)
    if (Object.keys(errs).length || !me) return
    const trip = value.kind === 'trip'
    const initialMembers = knownUsers
      .filter((u) => selected.includes(u.user_id))
      .map((u) => ({ user_id: u.user_id, display_name: u.display_name }))
    const id = await createGroup(
      db,
      me,
      {
        name: value.name.trim(),
        kind: value.kind,
        default_currency: value.currency,
        trip_start_date: trip && value.start ? value.start : null,
        trip_end_date: trip && value.end ? value.end : null,
      },
      initialMembers,
    )
    close()
    navigate(`/groups/${id}/expenses`)
  }

  return (
    <Sheet
      open={open}
      onClose={close}
      title="New group"
      detent={knownUsers.length > 0 ? 'large' : 'medium'}
      confirmDiscard={value.name.trim() || selected.length > 0 ? 'Discard this group?' : false}
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <GroupFormFields value={value} onChange={setValue} errors={errors} />
        <KnownUsersPicker
          mode="multi"
          title="Add people from your other groups"
          hint="Optional. They'll join right away without needing an invite link."
          users={knownUsers}
          selected={selected}
          onToggle={toggleUser}
        />
        <Button type="submit" size="lg" disabled={!value.name.trim()}>
          Create group
        </Button>
      </form>
    </Sheet>
  )
}
