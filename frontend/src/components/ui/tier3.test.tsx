import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from '../../lib/router'
import { isInViewTransition, routeTransitionKind, runRouteViewTransition } from '../../lib/viewTransition'
import { ContextMenuTrigger } from './ContextMenu'
import { PullToSync } from './PullToSync'
import { TabBar, groupTabs } from './TabBar'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  delete document.documentElement.dataset.vt
  delete (document as unknown as Record<string, unknown>).startViewTransition
})

function touchEvent(type: 'touchstart' | 'touchmove' | 'touchend', x: number, y: number) {
  const e = new Event(type, { bubbles: true, cancelable: true })
  const touch = { clientX: x, clientY: y }
  Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [touch] })
  return e
}

describe('View Transitions (Groups <-> Group / Account)', () => {
  it('detects push and pop directions cleanly and skips tab-to-tab transitions', () => {
    expect(routeTransitionKind('/', '/groups/g-1/expenses')).toBe('push')
    expect(routeTransitionKind('/', '/account')).toBe('push')
    expect(routeTransitionKind('/groups/g-1/balances', '/')).toBe('pop')
    expect(routeTransitionKind('/account', '/')).toBe('pop')
    expect(routeTransitionKind('/groups/g-1/expenses', '/groups/g-1/balances')).toBeNull()
  })

  it('sets data-vt and isInViewTransition() during commit so screens skip duplicate CSS mount animations', async () => {
    let resolveFinished!: () => void
    const finished = new Promise<void>((r) => {
      resolveFinished = r
    })
    const startVT = vi.fn((cb: () => void) => {
      cb()
      return { finished, ready: Promise.resolve() }
    })
    ;(document as unknown as Record<string, unknown>).startViewTransition = startVT

    let activeDuringCommit = false
    const started = runRouteViewTransition('/', '/groups/g-1/expenses', () => {
      activeDuringCommit = isInViewTransition()
    })
    expect(started).toBe(true)
    expect(activeDuringCommit).toBe(true)
    expect(isInViewTransition()).toBe(false)
    expect(document.documentElement.dataset.vt).toBe('push')

    resolveFinished()
    await finished
    await Promise.resolve()
    expect(document.documentElement.dataset.vt).toBeUndefined()
  })

  it('skips root View Transitions on iOS (including standalone PWA) so live-DOM push keeps backdrop-filter active', () => {
    const startVT = vi.fn()
    ;(document as unknown as Record<string, unknown>).startViewTransition = startVT
    const origUA = Object.getOwnPropertyDescriptor(navigator, 'userAgent')
    const origStandalone = Object.getOwnPropertyDescriptor(navigator, 'standalone')
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    })
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true })
    try {
      const started = runRouteViewTransition('/', '/groups/g-1/expenses', vi.fn())
      expect(started).toBe(false)
      expect(startVT).not.toHaveBeenCalled()
    } finally {
      if (origUA) Object.defineProperty(navigator, 'userAgent', origUA)
      if (origStandalone) Object.defineProperty(navigator, 'standalone', origStandalone)
      else delete (navigator as unknown as Record<string, unknown>).standalone
    }
  })
})

describe('ContextMenuTrigger', () => {
  it('opens on touch hold, suppresses trailing click, and runs the chosen action', () => {
    vi.useFakeTimers()
    const onRowClick = vi.fn()
    const onEdit = vi.fn()
    const onDelete = vi.fn()

    render(
      <ContextMenuTrigger
        label="Dinner"
        subtitle="Alice paid €20.00"
        items={[
          { id: 'edit', label: 'Edit', onSelect: onEdit },
          { id: 'delete', label: 'Delete', destructive: true, onSelect: onDelete },
        ]}
      >
        <button type="button" onClick={onRowClick}>
          Dinner row
        </button>
      </ContextMenuTrigger>,
    )

    const row = screen.getByRole('button', { name: 'Dinner row' })
    fireEvent.pointerDown(row, { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100 })
    act(() => {
      vi.advanceTimersByTime(400)
    })

    expect(screen.getByRole('menu', { name: 'Dinner' })).toBeTruthy()
    fireEvent.pointerUp(window)
    // Touch open must not focus the first menu item (no spurious focus ring on mobile).
    expect(document.activeElement).not.toBe(screen.getByRole('menuitem', { name: 'Edit' }))
    // Trailing click after hold must not navigate/open the underlying row.
    fireEvent.click(row)
    expect(onRowClick).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }))
    expect(onEdit).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('cancels touch hold if the finger moves past 10px before holding completes', () => {
    vi.useFakeTimers()
    render(
      <ContextMenuTrigger label="Dinner" items={[{ id: 'edit', label: 'Edit', onSelect: vi.fn() }]}>
        <div>Row</div>
      </ContextMenuTrigger>,
    )
    const row = screen.getByText('Row')
    fireEvent.pointerDown(row, { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100 })
    fireEvent.pointerMove(row, { pointerId: 1, pointerType: 'touch', clientX: 120, clientY: 100 })
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('opens on right-click and closes on Escape', () => {
    render(
      <ContextMenuTrigger label="Lisbon Trip" items={[{ id: 'add', label: 'Add expense', onSelect: vi.fn() }]}>
        <div>Lisbon row</div>
      </ContextMenuTrigger>,
    )
    fireEvent.contextMenu(screen.getByText('Lisbon row'))
    expect(screen.getByRole('menu', { name: 'Lisbon Trip' })).toBeTruthy()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('PullToSync', () => {
  it('triggers onRefresh when pulled past threshold at scrollY === 0 and shows Up to date', async () => {
    vi.useFakeTimers()
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
    const onRefresh = vi.fn(async () => {})

    render(<PullToSync onRefresh={onRefresh} />)

    window.dispatchEvent(touchEvent('touchstart', 150, 100))
    window.dispatchEvent(touchEvent('touchmove', 150, 140))
    window.dispatchEvent(touchEvent('touchmove', 150, 220))
    act(() => {
      window.dispatchEvent(touchEvent('touchend', 150, 220))
    })

    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Syncing…')).toBeTruthy()

    await act(async () => {
      vi.advanceTimersByTime(450)
      await Promise.resolve()
    })
    expect(screen.getByText('Up to date')).toBeTruthy()
  })

  it('ignores pulls when the page is scrolled down', () => {
    Object.defineProperty(window, 'scrollY', { value: 120, configurable: true })
    const onRefresh = vi.fn()
    render(<PullToSync onRefresh={onRefresh} />)

    window.dispatchEvent(touchEvent('touchstart', 150, 100))
    window.dispatchEvent(touchEvent('touchmove', 150, 260))
    window.dispatchEvent(touchEvent('touchend', 150, 260))

    expect(onRefresh).not.toHaveBeenCalled()
  })
})

describe('TabBar', () => {
  it('positions the active pill immediately via data-pill=ready without inline opacity fighting re-renders', () => {
    const origWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    const origLeft = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetLeft')
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 84 })
    Object.defineProperty(HTMLElement.prototype, 'offsetLeft', { configurable: true, get: () => 5 })
    try {
      const { container, rerender } = render(
        <MemoryRouter initialEntries={['/groups/g1/expenses']}>
          <TabBar tabs={groupTabs('/groups/g1')} onAdd={() => {}} />
        </MemoryRouter>,
      )
      const nav = screen.getByRole('navigation', { name: 'Group' })
      const pill = container.querySelector('.glass-pill') as HTMLElement | null
      expect(pill).toBeTruthy()
      expect(nav.dataset.pill).toBe('ready')
      expect(nav.style.transform).toMatch(/^translate3d\(0(px)?, 0(px)?, 0(px)?\)$/)
      expect(pill!.style.opacity).toBe('')
      expect(pill!.style.width).toBe('84px')
      expect(pill!.style.transform).toMatch(/^translate3d\(5px, 0(px)?, 0(px)?\)$/)

      rerender(
        <MemoryRouter initialEntries={['/groups/g1/expenses']}>
          <TabBar tabs={groupTabs('/groups/g1')} onAdd={() => {}} />
        </MemoryRouter>,
      )
      expect(nav.dataset.pill).toBe('ready')
      expect(pill!.style.opacity).toBe('')
    } finally {
      if (origWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origWidth)
      if (origLeft) Object.defineProperty(HTMLElement.prototype, 'offsetLeft', origLeft)
    }
  })
})
