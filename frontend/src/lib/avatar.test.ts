import { describe, expect, it } from 'vitest'
import { avatarChartColor, avatarQuilt, avatarSeed } from './avatar'
import { quiltSpec } from './quilt'

describe('avatarSeed', () => {
  it('keys joined members by account so they match across groups', () => {
    const inLisbon = { id: 'm-lisbon-ola', user_id: 'u-ola' }
    const inFlat = { id: 'm-flat-ola', user_id: 'u-ola' }
    expect(avatarSeed(inLisbon)).toBe(avatarSeed(inFlat))
    expect(avatarSeed(inLisbon)).toBe('u-ola') // same as Account / people picker
  })

  it('falls back to the member id for placeholders, and prefers the guest seed', () => {
    expect(avatarSeed({ id: 'm-tom', user_id: null })).toBe('m-tom')
    expect(avatarSeed({ id: 'm-ola', avatar_seed: 'abc123' })).toBe('abc123')
  })

  it("doesn't reuse the group quilt for the same id", () => {
    expect(avatarQuilt('x')).not.toEqual(quiltSpec('x'))
    expect(avatarChartColor('u-ola', false)).toBe(avatarQuilt('u-ola').palette.mid)
    expect(avatarChartColor('u-ola', true)).toBe(avatarQuilt('u-ola').palette.light)
  })
})
