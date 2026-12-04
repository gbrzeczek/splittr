import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { Button, Sheet } from '../../components/ui'
import { useData } from '../../db/DataProvider'
import { createGroup } from '../../db/mutations'
import { currencyForLocale, userLocale } from '../../lib/locale'
import { useAuth } from '../auth/AuthProvider'
import { GroupFormFields, validateGroupForm, type GroupFormValue } from './GroupForm'

const blank = (): GroupFormValue => ({ name: '', kind: 'trip', currency: currencyForLocale(userLocale()), start: '', end: '' })

/** Creates a group locally; it syncs in the background (works offline). */
export function NewGroupSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { db } = useData()
  const { me } = useAuth()
  const navigate = useNavigate()
  const [value, setValue] = useState(blank)
  const [errors, setErrors] = useState<Record<string, string>>({})

  const close = () => {
    setValue(blank())
    setErrors({})
    onClose()
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const errs = validateGroupForm(value)
    setErrors(errs)
    if (Object.keys(errs).length || !me) return
    const trip = value.kind === 'trip'
    const id = await createGroup(db, me, {
      name: value.name.trim(),
      kind: value.kind,
      default_currency: value.currency,
      trip_start_date: trip && value.start ? value.start : null,
      trip_end_date: trip && value.end ? value.end : null,
    })
    close()
    navigate(`/groups/${id}`)
  }

  return (
    <Sheet open={open} onClose={close} title="New group" confirmDiscard={value.name.trim() ? 'Discard this group?' : false}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <GroupFormFields value={value} onChange={setValue} errors={errors} />
        <Button type="submit" size="lg" disabled={!value.name.trim()}>
          Create group
        </Button>
      </form>
    </Sheet>
  )
}
