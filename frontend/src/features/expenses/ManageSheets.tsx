import { useLiveQuery } from 'dexie-react-hooks'
import { Repeat, Trash2 } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Amount, Button, ListGroup, ListRow, Sheet, TextField, cx, useToast } from '../../components/ui'
import { useData } from '../../db/DataProvider'
import { createCategory, setCategoryDeleted, setRecurringDeleted, updateCategory, updateRecurring } from '../../db/mutations'
import type { Category } from '../../db/types'
import type { GroupDetail } from '../groups/queries'
import { BUILTIN_CATEGORIES, CATEGORY_COLORS, CATEGORY_ICONS, CategoryTile } from './categories'
import { cadenceLabel } from './recurring'
import { dayLabel } from './rows'

/** Built-in categories plus the group's own (DESIGN.md §2.4). */
export function CategoriesSheet({ open, onClose, groupId }: { open: boolean; onClose: () => void; groupId: string }) {
  const { db } = useData()
  const toast = useToast()
  const custom = useLiveQuery(() => db.categories.where('group_id').equals(groupId).toArray(), [db, groupId], [])
  const [editing, setEditing] = useState<Category | 'new' | null>(null)
  useEffect(() => {
    if (!open) setEditing(null)
  }, [open])
  const live = custom.filter((c) => c.deleted_at === null)
  return (
    <Sheet open={open} onClose={onClose} title={editing ? (editing === 'new' ? 'New category' : 'Edit category') : 'Categories'} detent="large">
      {editing ? (
        <CategoryForm
          initial={editing === 'new' ? null : editing}
          onDone={async (v) => {
            if (editing === 'new') await createCategory(db, groupId, v)
            else await updateCategory(db, editing, v)
            setEditing(null)
          }}
          onDelete={
            editing !== 'new'
              ? async () => {
                  await setCategoryDeleted(db, editing, true)
                  setEditing(null)
                  toast({ message: `${editing.name} deleted`, action: { label: 'Undo', onClick: () => void setCategoryDeleted(db, editing, false) } })
                }
              : undefined
          }
        />
      ) : (
        <div className="-mx-4 flex flex-col gap-6">
          <ListGroup header="This group" footer="Expenses keep their category name even if it's deleted later.">
            {live.map((c) => (
              <ListRow key={c.id} leading={<CategoryTile category={c} />} leadingWidth={36} title={c.name} chevron onClick={() => setEditing(c)} />
            ))}
            <ListRow title={<span className="text-accent">Add category</span>} onClick={() => setEditing('new')} />
          </ListGroup>
          <ListGroup header="Built in">
            {BUILTIN_CATEGORIES.map((c) => (
              <ListRow key={c.id} leading={<CategoryTile category={c} />} leadingWidth={36} title={c.name} />
            ))}
          </ListGroup>
        </div>
      )}
    </Sheet>
  )
}

function CategoryForm({ initial, onDone, onDelete }: {
  initial: Category | null
  onDone: (v: { name: string; icon: string; color: string }) => void
  onDelete?: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [icon, setIcon] = useState(initial?.icon ?? 'house')
  const [color, setColor] = useState(initial?.color ?? 'utilities')
  const [tried, setTried] = useState(false)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTried(true)
    if (!name.trim()) return
    onDone({ name: name.trim(), icon, color })
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="flex items-end gap-3">
        <CategoryTile category={{ icon, color }} />
        <TextField className="flex-1" label="Name" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} error={tried && !name.trim() ? 'Enter a name.' : undefined} />
      </div>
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
              onClick={() => setColor(c)}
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
        Save
      </Button>
    </form>
  )
}

/** Recurring expenses: pause, resume or stop them. */
export function RecurringSheet({ open, onClose, detail }: { open: boolean; onClose: () => void; detail: GroupDetail }) {
  const { db } = useData()
  const toast = useToast()
  const rules = useLiveQuery(() => db.recurring.where('group_id').equals(detail.group.id).toArray(), [db, detail.group.id], [])
  const live = rules.filter((r) => r.deleted_at === null)
  return (
    <Sheet open={open} onClose={onClose} title="Recurring expenses" detent="large">
      <div className="-mx-4 flex flex-col gap-4">
        {live.length === 0 ? (
          <p className="mx-gutter px-4 text-subhead text-muted">To repeat an expense, open More options when adding it and choose how often it repeats.</p>
        ) : (
          <ListGroup footer="Recurring expenses are added automatically on their date, split the same way.">
            {live.map((r) => (
              <div key={r.id} className="flex flex-col gap-2 px-4 py-3">
                <div className="flex items-center gap-3">
                  <Repeat size={20} strokeWidth={1.75} className="shrink-0 text-muted" aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-body-strong">{r.template.title}</span>
                  <Amount minor={r.template.original_amount_minor} currency={r.template.original_currency} className="text-body-strong" />
                </div>
                <p className="pl-8 text-subhead text-muted">
                  {cadenceLabel[r.cadence]} · {r.active ? `next on ${dayLabel(r.next_run_date)}` : 'paused'}
                </p>
                <div className="flex gap-2 pl-8">
                  <Button size="sm" variant="secondary" onClick={() => void updateRecurring(db, r, { active: !r.active })}>
                    {r.active ? 'Pause' : 'Resume'}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-negative"
                    onClick={async () => {
                      await setRecurringDeleted(db, r, true)
                      toast({ message: `${r.template.title} won't repeat`, action: { label: 'Undo', onClick: () => void setRecurringDeleted(db, r, false) } })
                    }}
                  >
                    Stop
                  </Button>
                </div>
              </div>
            ))}
          </ListGroup>
        )}
      </div>
    </Sheet>
  )
}
