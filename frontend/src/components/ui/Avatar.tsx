import { avatarQuilt } from '../../lib/avatar'
import { cx } from './cx'
import { QuiltCells } from './QuiltCells'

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

/** Badge diameter and initials size (one letter, two letters) per avatar size. */
const badge: Record<AvatarSize, { d: number; one: number; two: number }> = {
  24: { d: 18, one: 10, two: 8.5 },
  32: { d: 24, one: 12, two: 10 },
  40: { d: 30, one: 14, two: 12 },
  64: { d: 46, one: 22, two: 18 },
}

/**
 * Member avatar (DESIGN.md §7.10): the person's own Splittr Quilt in a
 * circle with their initials on a pale badge. `seed` comes from
 * `avatarSeed()` so a person looks the same in every group. Ghost
 * (placeholder) members get a dashed muted ring instead.
 */
export function Avatar({ seed, name, size = 40, ghost, className }: {
  seed: string
  name: string
  size?: AvatarSize
  ghost?: boolean
  className?: string
}) {
  const text = initials(name)
  const base = 'inline-flex shrink-0 select-none items-center justify-center rounded-full font-bold leading-none'
  if (ghost) {
    return (
      <span
        aria-hidden
        className={cx(base, sizeClass[size], 'border-[1.5px] border-dashed border-muted bg-surface-2 text-muted', className)}
        style={{ fontSize: `${size * 0.4}px` }}
      >
        {text}
      </span>
    )
  }
  const spec = avatarQuilt(seed)
  const b = badge[size]
  return (
    <span aria-hidden className={cx(base, 'relative overflow-hidden', sizeClass[size], className)}>
      <svg viewBox="0 0 64 64" className="absolute inset-0 size-full">
        <QuiltCells spec={spec} />
      </svg>
      <span
        className="relative inline-flex items-center justify-center rounded-full"
        style={{
          width: b.d,
          height: b.d,
          fontSize: `${text.length > 1 ? b.two : b.one}px`,
          background: spec.palette.pale,
          color: spec.palette.deep,
        }}
      >
        {text}
      </span>
    </span>
  )
}

/** Overlapping avatars with a 2px background ring (DESIGN.md §7.10). */
export function AvatarStack({ people, max = 4 }: { people: Array<{ id: string; seed: string; name: string; ghost?: boolean }>; max?: number }) {
  const shown = people.slice(0, max)
  return (
    <span className="flex items-center" aria-label={`${people.length} members`}>
      {shown.map((p, i) => (
        <Avatar key={p.id} seed={p.seed} name={p.name} ghost={p.ghost} size={24} className={cx('ring-2 ring-bg', i > 0 && '-ml-[7px]')} />
      ))}
    </span>
  )
}
