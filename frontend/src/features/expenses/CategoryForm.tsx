import { Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Button, SelectField, TextField, cx } from '../../components/ui'
import type { Category } from '../../db/types'
import { CATEGORY_COLORS, CATEGORY_ICONS, CategoryTile, type CategoryView } from './categories'

export interface CategoryFormValue {
  name: string
  icon: string
  color: string
  parent_id: string | null
}

/**
 * Shared create/edit form for custom categories and subcategories, used in both
 * the Assign Category view (ExpenseSheet) and More → Categories (ManageSheets).
 */
export function CategoryForm({
  initial,
  defaultParentId = null,
  defaultName = '',
  parents,
  hasChildren = false,
  submitLabel = 'Save',
  onDone,
  onDelete,
}: {
  initial?: Category | null
  defaultParentId?: string | null
  defaultName?: string
  /** Available live top-level categories that can act as a parent. */
  parents: readonly CategoryView[]
  /** True when editing a top-level category that already has live subcategories. */
  hasChildren?: boolean
  submitLabel?: string
  onDone: (v: CategoryFormValue) => void | Promise<void>
  onDelete?: () => void
}) {
  const initialParentId = initial ? (initial.parent_id ?? null) : defaultParentId
  const initialParent = initialParentId ? parents.find((p) => p.id === initialParentId) : null

  const [name, setName] = useState(initial?.name ?? defaultName)
  const [parentId, setParentId] = useState<string>(initialParentId ?? '')
  const [icon, setIcon] = useState(initial?.icon ?? initialParent?.icon ?? 'house')
  const [color, setColor] = useState(initial?.color ?? initialParent?.color ?? 'utilities')
  const [colorTouched, setColorTouched] = useState(Boolean(initial))
  const [tried, setTried] = useState(false)

  const parentOptions = [
    { value: '', label: 'None (top-level)' },
    ...parents
      .filter((p) => p.id !== initial?.id)
      .map((p) => ({ value: p.id, label: p.name })),
  ]

  const onParentChange = (next: string) => {
    setParentId(next)
    if (!colorTouched && next) {
      const p = parents.find((x) => x.id === next)
      if (p) setColor(p.color)
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTried(true)
    if (!name.trim()) return
    void onDone({
      name: name.trim(),
      icon,
      color,
      parent_id: parentId || null,
    })
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="flex items-end gap-3">
        <CategoryTile category={{ icon, color }} />
        <TextField
          className="flex-1"
          label="Name"
          placeholder={parentId ? 'e.g. Parking, Flights' : 'e.g. Pets, Skiing'}
          value={name}
          maxLength={64}
          onChange={(e) => setName(e.target.value)}
          error={tried && !name.trim() ? 'Enter a name.' : undefined}
        />
      </div>

      {hasChildren ? (
        <p className="text-caption text-muted">This category has subcategories, so it stays top-level.</p>
      ) : (
        <SelectField
          label="Under category (optional)"
          value={parentId}
          options={parentOptions}
          onChange={(e) => onParentChange(e.target.value)}
        />
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-subhead font-semibold">Icon</legend>
        <div className="grid grid-cols-5 gap-2">
          {Object.entries(CATEGORY_ICONS).map(([key, Icon]) => (
            <button
              key={key}
              type="button"
              aria-label={key.replace(/-/g, ' ')}
              aria-pressed={icon === key}
              onClick={() => setIcon(key)}
              className={cx('flex h-11 items-center justify-center rounded-md', icon === key ? 'bg-accent-soft text-on-accent-soft' : 'bg-surface-2 text-fg')}
            >
              <Icon size={20} strokeWidth={1.75} aria-hidden />
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-subhead font-semibold">Color</legend>
        <div className="flex flex-wrap gap-2">
          {CATEGORY_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              aria-pressed={color === c}
              onClick={() => {
                setColor(c)
                setColorTouched(true)
              }}
              className={cx('size-11 rounded-full border-2', color === c ? 'border-fg' : 'border-transparent')}
              style={{ background: `var(--cat-${c})` }}
            />
          ))}
        </div>
      </fieldset>

      {onDelete && (
        <Button variant="destructive" icon={<Trash2 size={20} strokeWidth={1.75} aria-hidden />} onClick={onDelete}>
          Delete category
        </Button>
      )}

      <Button type="submit" size="lg">
        {submitLabel}
      </Button>
    </form>
  )
}
