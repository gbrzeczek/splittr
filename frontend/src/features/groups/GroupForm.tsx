import { SegmentedControl, SelectField, TextField } from '../../components/ui'
import type { GroupKind } from '../../db/types'
import { COMMON_CURRENCIES, currencyName } from '../../lib/locale'

export interface GroupFormValue {
  name: string
  kind: GroupKind
  currency: string
  start: string
  end: string
}

export function validateGroupForm(v: GroupFormValue): Record<string, string> {
  const errors: Record<string, string> = {}
  if (!v.name.trim()) errors.name = 'Enter a name.'
  else if ([...v.name.trim()].length > 64) errors.name = 'Use at most 64 characters.'
  if (v.kind === 'trip' && v.start && v.end && v.end < v.start) errors.end = "The trip can't end before it starts."
  return errors
}

export function currencyOptions(current: string) {
  const codes = COMMON_CURRENCIES.includes(current) ? COMMON_CURRENCIES : [current, ...COMMON_CURRENCIES]
  return codes.map((c) => ({ value: c, label: `${c} · ${currencyName(c)}` }))
}

/** Fields shared by "New group" and group settings. */
export function GroupFormFields({ value, onChange, errors, currencyLocked }: {
  value: GroupFormValue
  onChange: (v: GroupFormValue) => void
  errors: Record<string, string>
  /** Amounts are locked in the group's currency once it has expenses or payments. */
  currencyLocked?: boolean
}) {
  const set = <K extends keyof GroupFormValue>(k: K, v: GroupFormValue[K]) => onChange({ ...value, [k]: v })
  return (
    <>
      <TextField
        label="Group name"
        name="group-name"
        autoComplete="off"
        maxLength={64}
        value={value.name}
        onChange={(e) => set('name', e.target.value)}
        error={errors.name}
      />
      <div className="flex flex-col gap-1.5">
        <span className="text-subhead font-semibold" aria-hidden>
          Kind
        </span>
        <SegmentedControl<GroupKind>
          label="Kind"
          value={value.kind}
          onChange={(k) => set('kind', k)}
          options={[
            { value: 'trip', label: 'Trip' },
            { value: 'household', label: 'Household' },
            { value: 'other', label: 'Other' },
          ]}
        />
      </div>
      <SelectField
        label="Default currency"
        value={value.currency}
        onChange={(e) => set('currency', e.target.value)}
        options={currencyOptions(value.currency)}
        disabled={currencyLocked}
      />
      {currencyLocked && <p className="-mt-2 text-caption text-muted">The currency can't change once the group has expenses or payments.</p>}
      {value.kind === 'trip' && (
        <div className="grid grid-cols-2 gap-3">
          <TextField label="Start date" type="date" value={value.start} onChange={(e) => set('start', e.target.value)} error={errors.start} />
          <TextField label="End date" type="date" min={value.start || undefined} value={value.end} onChange={(e) => set('end', e.target.value)} error={errors.end} />
        </div>
      )}
    </>
  )
}
