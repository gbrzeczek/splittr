import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Link, MemoryRouter, Navigate, NavLink, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from './router'

afterEach(() => cleanup())

function NestedGroup() {
  const { groupId, '*': splat } = useParams()
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  return (
    <div>
      <span data-testid="params">{`${groupId}|${splat ?? ''}|${params.get('tab') ?? ''}`}</span>
      <NavLink to={`/groups/${groupId}/expenses`} className={({ isActive }) => (isActive ? 'active' : 'inactive')}>
        Expenses
      </NavLink>
      <NavLink to={`/groups/${groupId}/balances`} className={({ isActive }) => (isActive ? 'active' : 'inactive')}>
        Balances
      </NavLink>
      <button onClick={() => setParams({ tab: 'mine' }, { replace: true })}>Set param</button>
      <button onClick={() => navigate('/', { replace: true })}>Home</button>
      <Routes>
        <Route index element={<Navigate to="expenses" replace />} />
        <Route path="expenses" element={<div>Expenses view</div>} />
        <Route path="balances" element={<div>Balances view</div>} />
        <Route path="*" element={<Navigate to="expenses" replace />} />
      </Routes>
    </div>
  )
}

function LocationProbe() {
  const loc = useLocation()
  return <span data-testid="loc">{`${loc.pathname}${loc.search}`}</span>
}

describe('slim client router', () => {
  it('handles nested splat routes, index redirects, NavLink active state, and search params', () => {
    render(
      <MemoryRouter initialEntries={['/groups/g-1']}>
        <LocationProbe />
        <Routes>
          <Route path="/" element={<div>Groups root</div>} />
          <Route path="/groups/:groupId/*" element={<NestedGroup />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.getByText('Expenses view')).toBeTruthy()
    expect(screen.getByTestId('loc').textContent).toBe('/groups/g-1/expenses')
    expect(screen.getByRole('link', { name: 'Expenses' }).className).toBe('active')
    expect(screen.getByRole('link', { name: 'Balances' }).className).toBe('inactive')

    fireEvent.click(screen.getByRole('link', { name: 'Balances' }))
    expect(screen.getByText('Balances view')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Balances' }).className).toBe('active')

    fireEvent.click(screen.getByText('Set param'))
    expect(screen.getByTestId('params').textContent).toBe('g-1|balances|mine')
    expect(screen.getByTestId('loc').textContent).toBe('/groups/g-1/balances?tab=mine')

    fireEvent.click(screen.getByText('Home'))
    expect(screen.getByText('Groups root')).toBeTruthy()
    expect(screen.getByTestId('loc').textContent).toBe('/')
  })

  it('ignores modified clicks on Link so cmd/ctrl-click opens a new tab normally', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <Link to="/other">Other</Link>
        <Routes>
          <Route path="/" element={<div>Root</div>} />
          <Route path="/other" element={<div>Other page</div>} />
        </Routes>
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('link', { name: 'Other' }), { metaKey: true })
    expect(screen.getByText('Root')).toBeTruthy()

    fireEvent.click(screen.getByRole('link', { name: 'Other' }))
    expect(screen.getByText('Other page')).toBeTruthy()
  })
})
