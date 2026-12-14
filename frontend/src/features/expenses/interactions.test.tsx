import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Copy } from 'lucide-react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Keypad } from './Keypad'
import { SwipeRow } from './rows'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('SwipeRow', () => {
  it('reveals Delete on partial swipe left and invokes onDelete on tap after collapse', () => {
    vi.useFakeTimers()
    const onDelete = vi.fn()
    render(
      <SwipeRow label="Coffee" onDelete={onDelete}>
        <div>Coffee row</div>
      </SwipeRow>,
    )
    const row = screen.getByText('Coffee row')
    fireEvent.pointerDown(row, { pointerId: 1, pointerType: 'touch', clientX: 250, clientY: 20 })
    fireEvent.pointerMove(row, { pointerId: 1, pointerType: 'touch', clientX: 170, clientY: 20 })
    fireEvent.pointerUp(row, { pointerId: 1, pointerType: 'touch', clientX: 170, clientY: 20 })

    expect(onDelete).not.toHaveBeenCalled()
    const delBtn = screen.getByRole('button', { name: 'Delete Coffee' })
    expect(delBtn.getAttribute('aria-hidden')).toBe('false')

    fireEvent.click(delBtn)
    vi.advanceTimersByTime(250)
    expect(onDelete).toHaveBeenCalledTimes(1)
  })

  it('only reveals Delete on a long swipe left (never auto-deletes on release)', () => {
    vi.useFakeTimers()
    const onDelete = vi.fn()
    render(
      <SwipeRow label="Taxi" onDelete={onDelete}>
        <div>Taxi row</div>
      </SwipeRow>,
    )
    const row = screen.getByText('Taxi row')
    fireEvent.pointerDown(row, { pointerId: 1, pointerType: 'touch', clientX: 300, clientY: 20 })
    fireEvent.pointerMove(row, { pointerId: 1, pointerType: 'touch', clientX: 60, clientY: 20 })
    fireEvent.pointerUp(row, { pointerId: 1, pointerType: 'touch', clientX: 60, clientY: 20 })

    vi.advanceTimersByTime(300)
    expect(onDelete).not.toHaveBeenCalled()
    const delBtn = screen.getByRole('button', { name: 'Delete Taxi' })
    expect(delBtn.getAttribute('aria-hidden')).toBe('false')

    fireEvent.click(delBtn)
    vi.advanceTimersByTime(250)
    expect(onDelete).toHaveBeenCalledTimes(1)
  })

  it('ignores swipes starting near either viewport edge so back gestures never trigger row actions', () => {
    const onDelete = vi.fn()
    const onDuplicate = vi.fn()
    const origWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true })
    try {
      render(
        <SwipeRow
          label="Dinner"
          onDelete={onDelete}
          leadingAction={{ label: 'Duplicate', icon: <Copy size={18} />, onAction: onDuplicate }}
        >
          <div>Dinner row</div>
        </SwipeRow>,
      )
      const row = screen.getByText('Dinner row')

      // Right-edge swipe left (Android back gesture).
      fireEvent.pointerDown(row, { pointerId: 1, pointerType: 'touch', clientX: 375, clientY: 20 })
      fireEvent.pointerMove(row, { pointerId: 1, pointerType: 'touch', clientX: 120, clientY: 20 })
      fireEvent.pointerUp(row, { pointerId: 1, pointerType: 'touch', clientX: 120, clientY: 20 })
      expect(screen.queryByRole('button', { name: 'Delete Dinner' })).toBeNull()
      expect(onDelete).not.toHaveBeenCalled()

      // Left-edge swipe right (iOS/Android back gesture).
      fireEvent.pointerDown(row, { pointerId: 2, pointerType: 'touch', clientX: 20, clientY: 20 })
      fireEvent.pointerMove(row, { pointerId: 2, pointerType: 'touch', clientX: 260, clientY: 20 })
      fireEvent.pointerUp(row, { pointerId: 2, pointerType: 'touch', clientX: 260, clientY: 20 })
      expect(screen.queryByRole('button', { name: 'Duplicate Dinner' })).toBeNull()
      expect(onDuplicate).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: origWidth, configurable: true })
    }
  })

  it('only reveals leadingAction on a long swipe right and invokes it on tap', () => {
    const onDuplicate = vi.fn()
    render(
      <SwipeRow
        label="Lunch"
        onDelete={vi.fn()}
        leadingAction={{ label: 'Duplicate', icon: <Copy size={18} />, onAction: onDuplicate }}
      >
        <div>Lunch row</div>
      </SwipeRow>,
    )
    const row = screen.getByText('Lunch row')
    fireEvent.pointerDown(row, { pointerId: 1, pointerType: 'touch', clientX: 80, clientY: 20 })
    fireEvent.pointerMove(row, { pointerId: 1, pointerType: 'touch', clientX: 280, clientY: 20 })
    fireEvent.pointerUp(row, { pointerId: 1, pointerType: 'touch', clientX: 280, clientY: 20 })

    expect(onDuplicate).not.toHaveBeenCalled()
    const dupBtn = screen.getByRole('button', { name: 'Duplicate Lunch' })
    expect(dupBtn.getAttribute('aria-hidden')).toBe('false')

    fireEvent.click(dupBtn)
    expect(onDuplicate).toHaveBeenCalledTimes(1)
  })

  it('closes an open SwipeRow when another row is swiped or the window scrolls', () => {
    render(
      <>
        <SwipeRow label="First" onDelete={vi.fn()}>
          <div>First row</div>
        </SwipeRow>
        <SwipeRow label="Second" onDelete={vi.fn()}>
          <div>Second row</div>
        </SwipeRow>
      </>,
    )
    const first = screen.getByText('First row')
    const second = screen.getByText('Second row')

    fireEvent.pointerDown(first, { pointerId: 1, pointerType: 'touch', clientX: 250, clientY: 20 })
    fireEvent.pointerMove(first, { pointerId: 1, pointerType: 'touch', clientX: 170, clientY: 20 })
    fireEvent.pointerUp(first, { pointerId: 1, pointerType: 'touch', clientX: 170, clientY: 20 })
    expect(screen.getByRole('button', { name: 'Delete First' }).getAttribute('aria-hidden')).toBe('false')

    // Swiping the second row closes the first row.
    fireEvent.pointerDown(second, { pointerId: 2, pointerType: 'touch', clientX: 250, clientY: 20 })
    fireEvent.pointerMove(second, { pointerId: 2, pointerType: 'touch', clientX: 170, clientY: 20 })
    fireEvent.pointerUp(second, { pointerId: 2, pointerType: 'touch', clientX: 170, clientY: 20 })
    expect(screen.queryByRole('button', { name: 'Delete First' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Delete Second' }).getAttribute('aria-hidden')).toBe('false')

    // Scrolling closes the second row.
    fireEvent.scroll(window)
    expect(screen.queryByRole('button', { name: 'Delete Second' })).toBeNull()
  })
})

describe('Keypad', () => {
  it('triggers digits immediately on pointerDown without double-firing on click, and still supports click-only activation', () => {
    const onKey = vi.fn()
    render(<Keypad currency="EUR" onKey={onKey} />)

    const key5 = screen.getByRole('button', { name: '5' })
    fireEvent.pointerDown(key5, { pointerId: 1, pointerType: 'touch', button: 0 })
    expect(onKey).toHaveBeenCalledTimes(1)
    expect(onKey).toHaveBeenLastCalledWith('5')

    // Trailing browser click after pointerDown must not double-fire.
    fireEvent.click(key5)
    expect(onKey).toHaveBeenCalledTimes(1)

    // Keyboard / synthetic click without pointerDown still works.
    const key7 = screen.getByRole('button', { name: '7' })
    fireEvent.click(key7)
    expect(onKey).toHaveBeenCalledTimes(2)
    expect(onKey).toHaveBeenLastCalledWith('7')
  })

  it('takes a digit back when its touch turns into a swipe, so dismissing the sheet leaves the amount alone', () => {
    const onKey = vi.fn()
    const onRevert = vi.fn()
    render(<Keypad currency="EUR" onKey={onKey} onRevert={onRevert} />)

    const key5 = screen.getByRole('button', { name: '5' })
    fireEvent.pointerDown(key5, { pointerId: 1, pointerType: 'touch', button: 0, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(key5, { pointerId: 1, pointerType: 'touch', clientX: 51, clientY: 54 })
    expect(onRevert).not.toHaveBeenCalled()
    fireEvent.pointerMove(key5, { pointerId: 1, pointerType: 'touch', clientX: 52, clientY: 90 })
    fireEvent.pointerMove(key5, { pointerId: 1, pointerType: 'touch', clientX: 52, clientY: 160 })
    fireEvent.pointerUp(key5, { pointerId: 1, pointerType: 'touch', clientX: 52, clientY: 160 })
    expect(onKey).toHaveBeenCalledTimes(1)
    expect(onRevert).toHaveBeenCalledTimes(1)

    // A press the browser cancels (it became a scroll) is taken back too.
    fireEvent.pointerDown(key5, { pointerId: 2, pointerType: 'touch', button: 0, clientX: 50, clientY: 50 })
    fireEvent.pointerCancel(key5, { pointerId: 2, pointerType: 'touch' })
    expect(onRevert).toHaveBeenCalledTimes(2)

    // A plain tap stays.
    fireEvent.pointerDown(key5, { pointerId: 3, pointerType: 'touch', button: 0, clientX: 50, clientY: 50 })
    fireEvent.pointerUp(key5, { pointerId: 3, pointerType: 'touch', clientX: 50, clientY: 50 })
    expect(onKey).toHaveBeenCalledTimes(3)
    expect(onRevert).toHaveBeenCalledTimes(2)
  })

  it('does not delete or clear when a swipe starts on backspace', () => {
    vi.useFakeTimers()
    const onKey = vi.fn()
    render(<Keypad currency="EUR" onKey={onKey} />)

    const back = screen.getByRole('button', { name: 'Delete digit (hold to clear)' })
    fireEvent.pointerDown(back, { pointerId: 1, pointerType: 'touch', button: 0, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(back, { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 120 })
    vi.advanceTimersByTime(600)
    fireEvent.pointerUp(back, { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 120 })
    expect(onKey).not.toHaveBeenCalled()
  })

  it('clears on backspace long-press without firing back on release', () => {
    vi.useFakeTimers()
    const onKey = vi.fn()
    render(<Keypad currency="EUR" onKey={onKey} />)

    const back = screen.getByRole('button', { name: 'Delete digit (hold to clear)' })
    fireEvent.pointerDown(back, { pointerId: 1, pointerType: 'touch', button: 0 })
    vi.advanceTimersByTime(520)
    fireEvent.pointerUp(back, { pointerId: 1, pointerType: 'touch', button: 0 })
    fireEvent.click(back)

    expect(onKey).toHaveBeenCalledTimes(1)
    expect(onKey).toHaveBeenCalledWith('clear')
  })
})
