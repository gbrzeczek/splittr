import { Users } from 'lucide-react'
import { Link } from 'react-router'
import { InstallHelper } from '../../components/InstallHelper'
import { Avatar, Button, EmptyState, NavBar } from '../../components/ui'
import { useAuth } from '../auth/AuthProvider'

/**
 * Groups root (DESIGN.md §6.4). Group list, creation and joining arrive in
 * Phase 2; until then this shows the empty state.
 */
export function GroupsScreen() {
  const { me } = useAuth()
  if (!me) return null
  return (
    <main className="mx-auto min-h-dvh w-full max-w-2xl pb-safe">
      <NavBar
        title="Groups"
        trailing={
          <Link to="/account" aria-label="Account" className="flex size-11 items-center justify-center rounded-full">
            <Avatar id={me.id} name={me.name} size={32} />
          </Link>
        }
      />
      <InstallHelper className="mb-6" />
      <EmptyState
        icon={Users}
        title="Start a group"
        subtitle="Split a trip, a flat, or anything shared."
        action={
          <>
            <Button size="lg" disabled aria-describedby="groups-soon">
              New group
            </Button>
            <Button variant="ghost" disabled aria-describedby="groups-soon">
              Join with link
            </Button>
            <p id="groups-soon" className="text-caption text-muted">
              Groups are coming in the next update.
            </p>
          </>
        }
      />
    </main>
  )
}
