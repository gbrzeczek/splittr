import { avatarColorIndex } from '../../lib/hash'
import { cx } from './cx'

export type AvatarSize = 24 | 32 | 40 | 64

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  const first = [...words[0]][0] ?? ''
  const second = words.length > 1 ? ([...words[words.length - 1]][0] ?? '') : ''
  return (first + second).toUpperCase()
}

const sizeClass: Record<AvatarSize, string> = {
  24: 'size-6',
  32: 'size-8',
  40: 'size-10',
  64: 'size-16',
}

/**
 * Member avatar (DESIGN.md §7.10): initials on a color picked by stable hash
 * of the member id. Ghost (placeholder) members get a dashed muted ring.
 */
export function Avatar({ id, name, size = 40, ghost, className }: {
  id: string
  name: string
  size?: AvatarSize
  ghost?: boolean
  className?: string
}) {
  const color = `var(--avatar-${avatarColorIndex(id)})`
  return (
    <span
      aria-hidden
      className={cx(
        'inline-flex shrink-0 select-none items-center justify-center rounded-full font-bold leading-none',
        sizeClass[size],
        ghost && 'border-[1.5px] border-dashed border-muted bg-surface-2 text-muted',
        className,
      )}
      style={{
        fontSize: `${size * 0.4}px`,
        ...(ghost ? {} : { background: color, color: 'var(--avatar-initials)' }),
      }}
    >
      {initials(name)}
    </span>
  )
}

/** Overlapping avatars with a 2px background ring (DESIGN.md §7.10). */
export function AvatarStack({ people, max = 4 }: { people: Array<{ id: string; name: string; ghost?: boolean }>; max?: number }) {
  const shown = people.slice(0, max)
  return (
    <span className="flex items-center" aria-label={`${people.length} members`}>
      {shown.map((p, i) => (
        <Avatar key={p.id} id={p.id} name={p.name} ghost={p.ghost} size={24} className={cx('ring-2 ring-bg', i > 0 && '-ml-[7px]')} />
      ))}
    </span>
  )
}
