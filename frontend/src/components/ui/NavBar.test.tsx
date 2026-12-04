import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { NavBar } from './NavBar'

afterEach(cleanup)

describe('NavBar', () => {
  it('places trailing actions inline with the large title on root screens without a back link', () => {
    const { container } = render(
      <MemoryRouter>
        <NavBar title="Groups" trailing={<a href="/account">Account</a>} />
      </MemoryRouter>,
    )
    const h1 = screen.getByRole('heading', { level: 1, name: 'Groups' })
    const accountLinks = screen.getAllByRole('link', { name: 'Account' })
    // Rendered once, inline beside the large title — not duplicated in the hidden fixed bar.
    expect(accountLinks).toHaveLength(1)
    expect(h1.parentElement?.contains(accountLinks[0])).toBe(true)

    const header = container.querySelector('header')!
    expect(header.className).toContain('fixed')
    expect(header.className).toContain('opacity-0')
  })

  it('uses a fixed safe-padded top bar when a back link is present', () => {
    const { container } = render(
      <MemoryRouter>
        <NavBar title="Lisbon" back={{ to: '/', label: 'Groups' }} trailing={<span>Members</span>} />
      </MemoryRouter>,
    )
    const header = container.querySelector('header')!
    expect(header.className).toContain('fixed')
    expect(header.className).toContain('pt-navbar')
    expect(header.className).not.toContain('sticky')
    expect(header.contains(screen.getByRole('link', { name: 'Groups' }))).toBe(true)

    const titleWrap = screen.getByRole('heading', { level: 1, name: 'Lisbon' }).parentElement!
    expect(titleWrap.className).toContain('pt-navbar-offset')
  })
})
