import { describe, expect, it } from 'vitest'
import { dayLabel } from './rows'

describe('dayLabel', () => {
  it('omits the year inside the current year', () => {
    expect(dayLabel('2026-06-14', '2026-12-07')).not.toContain('2026')
  })
  it('shows the year outside the current year', () => {
    expect(dayLabel('2025-06-14', '2026-12-07')).toContain('2025')
    expect(dayLabel('2027-01-02', '2026-12-07')).toContain('2027')
  })
})
