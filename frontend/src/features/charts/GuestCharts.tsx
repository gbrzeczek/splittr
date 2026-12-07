import { useMemo } from 'react'
import type { Category, Expense, Settlement } from '../../db/types'
import { tripDay } from '../../lib/dates'
import { categoryViews } from '../expenses/categories'
import type { Person } from '../expenses/rows'
import { summarize, type TripWindow } from '../summaries/summary'
import { ChartsTab } from './ChartsTab'
import { avatarSeed } from '../../lib/avatar'

/** Charts in the read-only guest view: the same, without "me". */
export default function GuestCharts({ group, members, expenses, settlements, categories }: {
  group: TripWindow & { default_currency: string }
  members: Array<{ id: string; avatar_seed?: string; display_name: string; placeholder: boolean }>
  expenses: Expense[]
  settlements: Settlement[]
  categories: Category[]
}) {
  const summaries = useMemo(
    () => summarize({ expenses, settlements, memberIds: members.map((m) => m.id), me: null, group }),
    [expenses, settlements, members, group],
  )
  const people = useMemo(() => new Map<string, Person>(members.map((m) => [m.id, { id: m.id, seed: avatarSeed(m), name: m.display_name, ghost: m.placeholder }])), [members])
  const categoryList = useMemo(() => categoryViews(categories), [categories])
  return (
    <ChartsTab
      summaries={summaries}
      categories={categoryList}
      people={people}
      me={null}
      tripNote={group.kind === 'trip' ? tripDay(group.trip_start_date, group.trip_end_date) : null}
    />
  )
}
