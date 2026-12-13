import { useLiveQuery } from 'dexie-react-hooks'
import { ChevronLeft, Repeat } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Amount, Button, ListGroup, ListRow, Sheet, useToast } from '../../components/ui'
import { useData } from '../../db/DataProvider'
import { createCategory, setCategoryDeleted, setRecurringDeleted, updateCategory, updateRecurring } from '../../db/mutations'
import type { Category } from '../../db/types'
import type { GroupDetail } from '../groups/queries'
import {
  BUILTIN_SUBCATEGORIES,
  BUILTIN_TOP_CATEGORIES,
  CategoryTile,
  categoryViews,
  topLevelCategories,
} from './categories'
import { CategoryForm } from './CategoryForm'
import { useReusableCategories } from './recentCategories'
import { cadenceLabel } from './recurring'
import { dayLabel } from './rows'

/** Built-in categories plus the group's own (DESIGN.md §2.4). */
export function CategoriesSheet({ open, onClose, groupId }: { open: boolean; onClose: () => void; groupId: string }) {
  const { db } = useData()
  const toast = useToast()
  const custom = useLiveQuery(() => db.categories.where('group_id').equals(groupId).toArray(), [db, groupId], [])
  const reusable = useReusableCategories(groupId)
  const [editing, setEditing] = useState<Category | 'new' | null>(null)
  useEffect(() => {
    if (!open) setEditing(null)
  }, [open])

  const live = custom.filter((c) => c.deleted_at === null)
  const allViews = categoryViews(custom)
  const parents = topLevelCategories(allViews)
  const parentNameOf = (pid: string | null | undefined) => (pid ? allViews.find((c) => c.id === pid)?.name : undefined)
  const editingHasChildren = editing && editing !== 'new' ? live.some((c) => c.parent_id === editing.id) : false

  return (
    <Sheet open={open} onClose={onClose} title={editing ? (editing === 'new' ? 'New category' : 'Edit category') : 'Categories'} detent="large">
      {editing ? (
        <div className="flex flex-col gap-3">
          <button
            type="button"
            className="-ml-2 flex min-h-11 items-center self-start pr-2 text-body text-link"
            onClick={() => setEditing(null)}
          >
            <ChevronLeft size={24} strokeWidth={1.75} aria-hidden />
            Categories
          </button>
          <CategoryForm
            key={editing === 'new' ? 'new' : editing.id}
            initial={editing === 'new' ? null : editing}
            parents={parents}
            hasChildren={editingHasChildren}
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
        </div>
      ) : (
        <div className="-mx-4 flex flex-col gap-6">
          <ListGroup header="This group" footer="Expenses keep their category name even if it's deleted later.">
            {live.map((c) => {
              const pName = parentNameOf(c.parent_id)
              return (
                <ListRow
                  key={c.id}
                  leading={<CategoryTile category={c} />}
                  leadingWidth={36}
                  title={c.name}
                  subtitle={pName ? `Subcategory of ${pName}` : undefined}
                  chevron
                  onClick={() => setEditing(c)}
                />
              )
            })}
            <ListRow title={<span className="text-accent">Add category</span>} onClick={() => setEditing('new')} />
          </ListGroup>

          {reusable.length > 0 && (
            <ListGroup header="From your other groups">
              {reusable.map((item) => (
                <ListRow
                  key={item.key}
                  leading={<CategoryTile category={item} />}
                  leadingWidth={36}
                  title={item.name}
                  subtitle={`${item.parent_name ? `Subcategory of ${item.parent_name}` : 'Category'} · ${item.source_group_name}`}
                  trailing={<span className="text-body-strong text-accent">Add</span>}
                  onClick={async () => {
                    await createCategory(db, groupId, {
                      name: item.name,
                      icon: item.icon,
                      color: item.color,
                      parent_id: item.parent_id,
                    })
                    toast({ message: `Added ${item.name} to this group` })
                  }}
                />
              ))}
            </ListGroup>
          )}

          <ListGroup header="Built in" footer="Hold any category while assigning an expense to pick or add a subcategory.">
            {BUILTIN_TOP_CATEGORIES.map((c) => {
              const subs = BUILTIN_SUBCATEGORIES.filter((s) => s.parent_id === c.id)
              return (
                <ListRow
                  key={c.id}
                  leading={<CategoryTile category={c} />}
                  leadingWidth={36}
                  title={c.name}
                  subtitle={subs.length > 0 ? subs.map((s) => s.name).join(', ') : undefined}
                />
              )
            })}
          </ListGroup>
        </div>
      )}
    </Sheet>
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
