import { useLiveQuery } from 'dexie-react-hooks'
import { Check, Search, X } from 'lucide-react'
import { useId, useMemo, useState } from 'react'
import { Avatar, cx } from '../../components/ui'
import { useData } from '../../db/DataProvider'
import type { Group, Member } from '../../db/types'
import { useAuth } from '../auth/AuthProvider'
import { isActiveMember } from './queries'

export interface KnownUser {
  user_id: string
  display_name: string
  /** Distinct live shared group names, newest first. */
  groups: string[]
  /** All display names this account has used across shared groups (for search). */
  aliases: string[]
}

const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase()

/**
 * Collects registered users who share at least one live (non-deleted) group
 * with `myUserId` as active members, mirroring the server's ShareLiveGroup
 * authorization rule. Runs locally against Dexie so search works offline.
 */
export function collectKnownUsers(
  groups: ReadonlyArray<Group>,
  members: ReadonlyArray<Member>,
  myUserId: string,
  excludeUserIds?: Iterable<string>,
): KnownUser[] {
  const excluded = new Set(excludeUserIds ?? [])
  excluded.add(myUserId)

  const byGroup = new Map<string, Member[]>()
  for (const m of members) {
    const list = byGroup.get(m.group_id)
    if (list) list.push(m)
    else byGroup.set(m.group_id, [m])
  }

  // Newest groups first (UUIDv7 ids sort by creation time).
  const liveGroups = groups
    .filter((g) => g.deleted_at === null)
    .slice()
    .sort((a, b) => (a.id < b.id ? 1 : -1))

  const byUser = new Map<string, KnownUser>()
  for (const g of liveGroups) {
    const ms = byGroup.get(g.id) ?? []
    const mine = ms.some((m) => m.user_id === myUserId && isActiveMember(m))
    if (!mine) continue
    for (const m of ms) {
      if (!m.user_id || excluded.has(m.user_id) || !isActiveMember(m)) continue
      const existing = byUser.get(m.user_id)
      if (!existing) {
        byUser.set(m.user_id, {
          user_id: m.user_id,
          display_name: m.display_name,
          groups: [g.name],
          aliases: [m.display_name],
        })
      } else {
        if (!existing.groups.includes(g.name)) existing.groups.push(g.name)
        if (!existing.aliases.includes(m.display_name)) existing.aliases.push(m.display_name)
      }
    }
  }

  return [...byUser.values()].sort((a, b) => a.display_name.localeCompare(b.display_name))
}

/**
 * Filters known users by name, alias, or shared group name (case- and
 * accent-insensitive). When `query` is empty and `preferName` is given (e.g. a
 * placeholder's name), close name matches float to the top.
 */
export function filterKnownUsers(users: ReadonlyArray<KnownUser>, query: string, preferName?: string): KnownUser[] {
  const q = norm(query)
  if (q) {
    return users.filter(
      (u) =>
        u.aliases.some((a) => norm(a).includes(q)) ||
        u.groups.some((g) => norm(g).includes(q)),
    )
  }
  const pref = preferName ? norm(preferName) : ''
  if (!pref) return [...users]
  const prefFirst = pref.split(/\s+/)[0]
  const score = (u: KnownUser) => {
    if (u.aliases.some((a) => norm(a) === pref)) return 0
    if (u.aliases.some((a) => norm(a).split(/\s+/)[0] === prefFirst)) return 1
    if (u.aliases.some((a) => norm(a).includes(pref) || pref.includes(norm(a)))) return 2
    return 3
  }
  return [...users].sort((a, b) => score(a) - score(b) || a.display_name.localeCompare(b.display_name))
}

/** Live list of registered people from my other active groups. */
export function useKnownUsers(excludeUserIds?: readonly string[]): KnownUser[] {
  const { db } = useData()
  const { me } = useAuth()
  const key = excludeUserIds?.join(',') ?? ''
  return useLiveQuery(
    async () => {
      if (!me) return []
      const [groups, members] = await Promise.all([db.groups.toArray(), db.members.toArray()])
      return collectKnownUsers(groups, members, me.id, excludeUserIds)
    },
    [db, me?.id, key],
    [],
  )
}

function groupOriginLabel(groups: string[]): string {
  if (groups.length <= 2) return `From ${groups.join(', ')}`
  return `From ${groups.slice(0, 2).join(', ')} +${groups.length - 2}`
}

/**
 * Searchable picker for people from the user's other groups.
 * Supports multi-select (New group) and single-select (link to placeholder).
 */
export function KnownUsersPicker({
  mode,
  title,
  hint,
  users,
  selected,
  onToggle,
  preferName,
  placeholder = 'Search by name or group…',
}: {
  mode: 'multi' | 'single'
  title: string
  hint?: string
  users: KnownUser[]
  selected: string[]
  onToggle: (user: KnownUser) => void
  /** Floats likely name matches to the top when search is empty. */
  preferName?: string
  placeholder?: string
}) {
  const [query, setQuery] = useState('')
  const searchId = useId()
  const selectedSet = useMemo(() => new Set(selected), [selected])
  const selectedUsers = useMemo(() => users.filter((u) => selectedSet.has(u.user_id)), [users, selectedSet])
  const filtered = useMemo(() => filterKnownUsers(users, query, preferName), [users, query, preferName])

  if (users.length === 0) return null

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <label htmlFor={searchId} className="text-subhead font-semibold">
          {title}
        </label>
        {hint && <p className="text-caption text-muted">{hint}</p>}
      </div>

      {mode === 'multi' && selectedUsers.length > 0 && (
        <div className="flex flex-wrap gap-1.5" aria-label="Selected people">
          {selectedUsers.map((u) => (
            <button
              key={u.user_id}
              type="button"
              onClick={() => onToggle(u)}
              aria-label={`Remove ${u.display_name}`}
              className="press inline-flex h-8 items-center gap-1.5 rounded-full bg-accent-soft pr-2.5 pl-1 text-chip font-semibold text-on-accent-soft"
            >
              <Avatar seed={u.user_id} name={u.display_name} size={24} />
              <span className="max-w-36 truncate">{u.display_name}</span>
              <X size={14} strokeWidth={2} aria-hidden />
            </button>
          ))}
        </div>
      )}

      <div className="relative flex items-center">
        <Search size={16} strokeWidth={1.75} className="pointer-events-none absolute left-3 text-muted" aria-hidden />
        <input
          id={searchId}
          type="text"
          inputMode="search"
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={placeholder}
          className="block min-h-11 w-full min-w-0 max-w-full appearance-none rounded-md bg-surface-2 py-2 pr-10 pl-9 text-left text-input text-fg placeholder:text-muted outline-none focus:ring-2 focus:ring-accent focus-visible:outline-none"
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery('')}
            aria-label="Clear search"
            className="absolute right-0 flex size-11 items-center justify-center text-muted"
          >
            <X size={16} strokeWidth={1.75} aria-hidden />
          </button>
        )}
      </div>

      <div
        role={mode === 'single' ? 'radiogroup' : undefined}
        aria-label={mode === 'single' ? title : undefined}
        className="max-h-52 overflow-y-auto overscroll-contain rounded-lg bg-surface-2"
      >
        {filtered.length === 0 ? (
          <p className="px-4 py-3 text-subhead text-muted">No matching people from your other groups.</p>
        ) : (
          filtered.map((u) => {
            const on = selectedSet.has(u.user_id)
            return (
              <button
                key={u.user_id}
                type="button"
                role={mode === 'single' ? 'radio' : undefined}
                aria-checked={mode === 'single' ? on : undefined}
                aria-pressed={mode === 'multi' ? on : undefined}
                onClick={() => onToggle(u)}
                className={cx(
                  "relative flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left transition-colors not-first:before:absolute not-first:before:top-0 not-first:before:right-0 not-first:before:left-14 not-first:before:h-px not-first:before:bg-border not-first:before:content-['']",
                  on && 'bg-accent-soft/60',
                )}
              >
                <Avatar seed={u.user_id} name={u.display_name} size={32} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cx('truncate text-body', on && 'font-semibold text-accent')}>{u.display_name}</span>
                  <span className="truncate text-caption text-muted">{groupOriginLabel(u.groups)}</span>
                </span>
                {on && <Check size={18} strokeWidth={2} className="shrink-0 text-accent" aria-hidden />}
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}
