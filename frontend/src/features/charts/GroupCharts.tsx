import { useMemo } from 'react'
import { tripDay } from '../../lib/dates'
import { useCategories } from '../expenses/categories'
import { useGroupLedger } from '../expenses/queries'
import type { Person } from '../expenses/rows'
import type { GroupDetail } from '../groups/queries'
import { useSummaries } from '../summaries/HeroCard'
import { ChartsTab } from './ChartsTab'
import { avatarSeed } from '../../lib/avatar'

/** The Charts tab of a group I belong to (loaded on demand). */
export default function GroupCharts({ detail }: { detail: GroupDetail }) {
  const ledger = useGroupLedger(detail.group.id)
  const summaries = useSummaries(detail, ledger)
  const categories = useCategories(detail.group.id)
  const people = useMemo(
    () => new Map<string, Person>(detail.members.filter((m) => m.deleted_at === null).map((m) => [m.id, { id: m.id, seed: avatarSeed(m), name: m.display_name, ghost: m.user_id === null }])),
    [detail.members],
  )
  if (!summaries) return null
  const g = detail.group
  return <ChartsTab summaries={summaries} categories={categories} people={people} me={detail.me.id} tripNote={g.kind === 'trip' ? tripDay(g.trip_start_date, g.trip_end_date) : null} />
}
