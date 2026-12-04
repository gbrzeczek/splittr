import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetRecoveryStateForTest } from '../lib/recovery'
import { ErrorBoundary } from './ErrorBoundary'

let consoleErrorSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  _resetRecoveryStateForTest()
  sessionStorage.clear()
  consoleErrorSpy.mockRestore()
})

function Thrower({ error }: { error: Error | null }) {
  if (error) throw error
  return <p>Healthy view</p>
}

describe('ErrorBoundary', () => {
  it('renders children when there is no error', () => {
    render(
      <ErrorBoundary>
        <Thrower error={null} />
      </ErrorBoundary>,
    )
    expect(screen.getByText('Healthy view')).toBeTruthy()
  })

  it('shows update recovery UI and triggers a one-shot reload on chunk load errors', () => {
    const onReload = vi.fn()
    render(
      <ErrorBoundary onReload={onReload}>
        <Thrower error={new TypeError('Failed to fetch dynamically imported module: /assets/GroupCharts-old.js')} />
      </ErrorBoundary>,
    )
    expect(screen.getByRole('heading', { name: 'Splittr was updated' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(onReload).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(onReload).toHaveBeenCalledTimes(2)
  })

  it('shows generic fallback and lets the user retry or navigate away', () => {
    const onReload = vi.fn()
    let shouldThrow = true
    function Flaky() {
      if (shouldThrow) throw new Error('Unexpected bug')
      return <p>Recovered</p>
    }

    const { rerender } = render(
      <ErrorBoundary resetKey="/groups/1/charts" onReload={onReload}>
        <Flaky />
      </ErrorBoundary>,
    )
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy()
    expect(onReload).not.toHaveBeenCalled()

    shouldThrow = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.getByText('Recovered')).toBeTruthy()

    // Also resets automatically when resetKey changes (e.g. route navigation).
    shouldThrow = true
    rerender(
      <ErrorBoundary resetKey="/groups/1/charts" onReload={onReload}>
        <Flaky />
      </ErrorBoundary>,
    )
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy()

    shouldThrow = false
    rerender(
      <ErrorBoundary resetKey="/groups/1/expenses" onReload={onReload}>
        <Flaky />
      </ErrorBoundary>,
    )
    expect(screen.getByText('Recovered')).toBeTruthy()
  })
})
