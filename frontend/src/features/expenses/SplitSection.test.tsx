import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { SplitMode } from '../../db/types'
import type { LineDraft } from './draft'
import type { Person } from './rows'
import { SplitSection } from './SplitSection'

const people: Person[] = [
  { id: 'a', seed: 'a', name: 'Ana (you)' },
  { id: 'b', seed: 'b', name: 'Ben', ghost: true },
  { id: 'c', seed: 'c', name: 'Ola', ghost: true },
]

let latest: { mode: SplitMode; lines: Record<string, LineDraft> } = { mode: 'even', lines: {} }

function Harness() {
  const [mode, setMode] = useState<SplitMode>('even')
  const [lines, setLines] = useState<Record<string, LineDraft>>({
    a: { on: true, text: '' },
    b: { on: true, text: '' },
    c: { on: false, text: '' },
  })
  latest = { mode, lines }
  return (
    <SplitSection
      title="Split"
      modes={['even', 'exact', 'percent', 'shares']}
      mode={mode}
      onMode={setMode}
      lines={lines}
      onLines={setLines}
      people={people}
      currency="EUR"
      total={5400}
      preview={null}
    />
  )
}

afterEach(cleanup)

describe('SplitSection rows', () => {
  it('toggles a member by tapping the whole row', () => {
    render(<Harness />)
    const ola = screen.getByRole('checkbox', { name: 'Ola takes part' })
    expect(ola.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(ola)
    expect(ola.getAttribute('aria-checked')).toBe('true')
    expect(latest.lines.c.on).toBe(true)
  })

  it('switches mode from the menu, starts shares at 1 and removes a member below 1', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Split mode: Evenly' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Shares' }))
    expect(latest.mode).toBe('shares')
    expect(latest.lines.a.text).toBe('1')
    expect(latest.lines.b.text).toBe('1')
    expect(latest.lines.c).toEqual({ on: false, text: '' })

    fireEvent.click(screen.getByRole('button', { name: 'One share more for Ana (you)' }))
    expect(latest.lines.a.text).toBe('2')
    expect(screen.getByText('3 shares')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Remove Ben' }))
    expect(latest.lines.b.on).toBe(false)
    expect(screen.getByRole('checkbox', { name: 'Ben takes part' }).getAttribute('aria-checked')).toBe('false')
  })

  it('clears carried-over values when switching to Exact and shows what is left', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Split mode: Evenly' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Shares' }))
    fireEvent.click(screen.getByRole('button', { name: 'Split mode: Shares' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Exact' }))
    expect(latest.lines.a.text).toBe('')
    fireEvent.change(screen.getByLabelText('Ana (you) amount (split)'), { target: { value: '30' } })
    expect(screen.getByText(/24\.00 left to assign/)).toBeTruthy()
  })
})
