import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AuthProvider, useAuth } from './AuthProvider'
import type { Me } from '../../lib/api'

const ana: Me = { id: 'u1', username: 'ana', email: null, name: 'Ana', default_currency: 'EUR', has_password: true, created_at: 0 }

function Probe() {
  const { me, setMe } = useAuth()
  return (
    <>
      <span data-testid="me">{me === undefined ? 'loading' : me === null ? 'signed-out' : me.username}</span>
      <button onClick={() => setMe(ana)}>sign in</button>
    </>
  )
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

it('a slow start-up 401 does not undo a later sign-in', async () => {
  let respond!: (r: Response) => void
  vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise((r) => (respond = r)))
  render(<AuthProvider><Probe /></AuthProvider>)
  expect(screen.getByTestId('me').textContent).toBe('loading')
  act(() => screen.getByText('sign in').click())
  expect(screen.getByTestId('me').textContent).toBe('ana')
  await act(async () => respond(new Response(JSON.stringify({ error: { code: 'unauthenticated' } }), { status: 401 })))
  expect(screen.getByTestId('me').textContent).toBe('ana')
})

it('keeps the cached account when offline', async () => {
  localStorage.setItem('splittr.me', JSON.stringify(ana))
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
  render(<AuthProvider><Probe /></AuthProvider>)
  await act(async () => {})
  expect(screen.getByTestId('me').textContent).toBe('ana')
})

it('signs out when the server says the session is gone', async () => {
  localStorage.setItem('splittr.me', JSON.stringify(ana))
  localStorage.setItem('splittr.groups.v1', JSON.stringify({ userId: ana.id, groups: [] }))
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 401 }))
  render(<AuthProvider><Probe /></AuthProvider>)
  await act(async () => {})
  expect(screen.getByTestId('me').textContent).toBe('signed-out')
  expect(localStorage.getItem('splittr.me')).toBeNull()
  expect(localStorage.getItem('splittr.groups.v1')).toBeNull()
})
