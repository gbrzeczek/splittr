import { quiltSpec, type QuiltPalette, type QuiltSpec } from './quilt'

/**
 * Stable avatar seed for a person (DESIGN.md §7.10). Joined members are keyed
 * by their account id so they look the same in every group, on Account and in
 * the people picker; placeholders (no account yet) fall back to the member id.
 * Guest views get an opaque `avatar_seed` from the server instead.
 */
export function avatarSeed(m: { id: string; user_id?: string | null; avatar_seed?: string }): string {
  return m.avatar_seed ?? m.user_id ?? m.id
}

/** The person's quilt; prefixed so it never matches a group's own quilt. */
export function avatarQuilt(seed: string): QuiltSpec {
  return quiltSpec('user:' + seed)
}

export function avatarPalette(seed: string): QuiltPalette {
  return avatarQuilt(seed).palette
}

/** The person's solid series color for charts: `mid` on light, `light` on dark. */
export function avatarChartColor(seed: string, dark: boolean): string {
  const p = avatarPalette(seed)
  return dark ? p.light : p.mid
}
