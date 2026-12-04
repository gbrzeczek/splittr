import { tieBreakKey } from '../ledger'

/** Stable avatar color index 1–8 from an id (DESIGN.md §2.3). */
export function avatarColorIndex(id: string): number {
  return (tieBreakKey('avatar', id) % 8) + 1
}
