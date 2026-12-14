import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Sheet } from './Sheet'

afterEach(() => {
  cleanup()
  document.documentElement.style.overflow = ''
  document.body.style.overflow = ''
})

function touchEvent(type: 'touchstart' | 'touchmove' | 'touchend', x: number, y: number) {
  const e = new Event(type, { bubbles: true, cancelable: true })
  const touch = { clientX: x, clientY: y }
  Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [touch] })
  return e
}

describe('Sheet', () => {
  it('locks background scroll while open and restores on close', () => {
    const { rerender } = render(
      <Sheet open onClose={() => {}} title="Payment">
        <p>Body</p>
      </Sheet>,
    )
    expect(document.documentElement.style.overflow).toBe('hidden')
    expect(document.body.style.overflow).toBe('hidden')

    rerender(
      <Sheet open={false} onClose={() => {}} title="Payment">
        <p>Body</p>
      </Sheet>,
    )
    expect(document.documentElement.style.overflow).toBe('')
    expect(document.body.style.overflow).toBe('')
  })

  it('dismisses when swiping down from the title header area', () => {
    const onClose = vi.fn()
    render(
      <Sheet open onClose={onClose} title="Record a payment">
        <p>Form</p>
      </Sheet>,
    )
    const heading = screen.getByRole('heading', { name: 'Record a payment' })
    fireEvent.pointerDown(heading, { pointerId: 1, pointerType: 'touch', clientY: 100 })
    fireEvent.pointerMove(heading, { pointerId: 1, pointerType: 'touch', clientY: 220 })
    fireEvent.pointerUp(heading, { pointerId: 1, pointerType: 'touch', clientY: 220 })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not start a header drag when interacting with headerAction buttons', () => {
    const onClose = vi.fn()
    const onScan = vi.fn()
    render(
      <Sheet open onClose={onClose} title="New expense" headerAction={<button type="button" onClick={onScan}>Scan receipt</button>}>
        <p>Keypad</p>
      </Sheet>,
    )
    const btn = screen.getByRole('button', { name: 'Scan receipt' })
    fireEvent.pointerDown(btn, { pointerId: 1, pointerType: 'touch', clientY: 100 })
    fireEvent.pointerMove(btn, { pointerId: 1, pointerType: 'touch', clientY: 240 })
    fireEvent.pointerUp(btn, { pointerId: 1, pointerType: 'touch', clientY: 240 })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('dismisses when pulling down from the sheet body at scrollTop 0 and prevents background scroll', () => {
    const onClose = vi.fn()
    render(
      <Sheet open onClose={onClose} title="New expense">
        <div>Content</div>
      </Sheet>,
    )
    const content = screen.getByText('Content')
    const start = touchEvent('touchstart', 150, 200)
    const move1 = touchEvent('touchmove', 150, 220)
    const move2 = touchEvent('touchmove', 150, 340)
    const end = touchEvent('touchend', 150, 340)

    content.dispatchEvent(start)
    content.dispatchEvent(move1)
    content.dispatchEvent(move2)
    content.dispatchEvent(end)

    expect(move1.defaultPrevented).toBe(true)
    expect(move2.defaultPrevented).toBe(true)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not dismiss when pulling down while the sheet body is scrolled down', () => {
    const onClose = vi.fn()
    render(
      <Sheet open onClose={onClose} title="Payment">
        <div>Long content</div>
      </Sheet>,
    )
    const content = screen.getByText('Long content')
    const scroller = content.parentElement!
    Object.defineProperty(scroller, 'scrollHeight', { value: 800, configurable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true })
    scroller.scrollTop = 48

    content.dispatchEvent(touchEvent('touchstart', 150, 200))
    const move = touchEvent('touchmove', 150, 340)
    content.dispatchEvent(move)
    content.dispatchEvent(touchEvent('touchend', 150, 340))

    expect(move.defaultPrevented).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('does not dismiss on horizontal swipes inside the sheet body', () => {
    const onClose = vi.fn()
    render(
      <Sheet open onClose={onClose} title="New expense">
        <div>Chips</div>
      </Sheet>,
    )
    const chips = screen.getByText('Chips')
    chips.dispatchEvent(touchEvent('touchstart', 200, 200))
    chips.dispatchEvent(touchEvent('touchmove', 80, 215))
    chips.dispatchEvent(touchEvent('touchend', 80, 215))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('asks before discarding when confirmDiscard is set and swiped down', () => {
    const onClose = vi.fn()
    render(
      <Sheet open onClose={onClose} title="New expense" confirmDiscard="Discard expense?">
        <div>Form</div>
      </Sheet>,
    )
    const heading = screen.getByRole('heading', { name: 'New expense' })
    fireEvent.pointerDown(heading, { pointerId: 1, pointerType: 'touch', clientY: 100 })
    fireEvent.pointerMove(heading, { pointerId: 1, pointerType: 'touch', clientY: 220 })
    fireEvent.pointerUp(heading, { pointerId: 1, pointerType: 'touch', clientY: 220 })

    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByText('Discard expense?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('supports a headerAction callback that invokes requestClose and hides while confirming discard', () => {
    const onClose = vi.fn()
    render(
      <Sheet
        open
        onClose={onClose}
        title="Edit expense"
        confirmDiscard="Discard changes?"
        headerAction={(requestClose) => (
          <button type="button" onClick={requestClose}>
            Cancel
          </button>
        )}
      >
        <div>Form</div>
      </Sheet>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByText('Discard changes?')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  function withKeyboard(run: (openKeyboard: (height: number) => void) => void) {
    const vv = Object.assign(new EventTarget(), { scale: 1, height: 800, offsetTop: 0 })
    const prevVV = Object.getOwnPropertyDescriptor(window, 'visualViewport')
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
    const clientHeight = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800)
    try {
      run((height) => {
        vv.height = height
        act(() => {
          vv.dispatchEvent(new Event('resize'))
        })
      })
    } finally {
      clientHeight.mockRestore()
      if (prevVV) Object.defineProperty(window, 'visualViewport', prevVV)
      else delete (window as { visualViewport?: unknown }).visualViewport
    }
  }

  /** Lays out a node at `y` (document coordinates) inside the scrolled body. */
  function place(el: Element, body: HTMLElement, y: number, height: number, pinned = false) {
    el.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: pinned ? y : y - body.scrollTop, width: 300, height })
  }

  it('scrolls the focused field back into view when the keyboard shrinks the sheet', () => {
    withKeyboard((openKeyboard) => {
      render(
        <Sheet open onClose={() => {}} title="New expense">
          <textarea aria-label="Notes" />
        </Sheet>,
      )
      const notes = screen.getByRole('textbox', { name: 'Notes' })
      const body = notes.closest('.overflow-y-auto') as HTMLElement
      // Body visible from 100 to 400 once the keyboard is up; Notes sits at 600.
      place(body, body, 100, 300, true)
      place(notes, body, 600, 40)
      notes.focus()
      openKeyboard(400)
      // Notes' bottom (640) must end 16px above the body's bottom (400).
      expect(body.scrollTop).toBe(256)
    })
  })

  it('keeps the focused field clear of a sticky bar pinned to the bottom', () => {
    withKeyboard((openKeyboard) => {
      render(
        <Sheet open onClose={() => {}} title="New expense">
          <input aria-label="Share" />
          <div data-testid="commit" style={{ position: 'sticky', bottom: 0 }}>
            <button type="submit">Add expense</button>
          </div>
        </Sheet>,
      )
      const field = screen.getByRole('textbox', { name: 'Share' })
      const body = field.closest('.overflow-y-auto') as HTMLElement
      // Body visible from 100 to 400; the pinned bar covers 340–400.
      place(body, body, 100, 300, true)
      place(screen.getByTestId('commit'), body, 340, 60, true)
      place(field, body, 330, 40)
      field.focus()
      openKeyboard(400)
      // The field's bottom (370) must end 16px above the bar's top (340).
      expect(body.scrollTop).toBe(46)
    })
  })

  it('plays an exit animation after open becomes false, removes dialog role immediately, and unmounts cleanly', () => {
    vi.useFakeTimers()
    try {
      const { rerender } = render(
        <Sheet open onClose={() => {}} title="Payment">
          <p>Body</p>
        </Sheet>,
      )
      expect(screen.getByRole('dialog', { name: 'Payment' })).toBeTruthy()

      rerender(
        <Sheet open={false} onClose={() => {}} title="Payment">
          <p>Body</p>
        </Sheet>,
      )

      // Dialog role is removed immediately while the visual exit animation plays.
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.getByText('Body')).toBeTruthy()

      act(() => {
        vi.advanceTimersByTime(300)
      })
      expect(screen.queryByText('Body')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('updates GPU transform and scrim opacity directly during drag and rubber-bands upward pulls', () => {
    const onClose = vi.fn()
    render(
      <Sheet open onClose={onClose} title="Quick Add">
        <p>Body</p>
      </Sheet>,
    )
    const dialog = screen.getByRole('dialog', { name: 'Quick Add' })
    const heading = screen.getByRole('heading', { name: 'Quick Add' })

    // Upward pull applies damped negative translate3d and snaps back without closing.
    fireEvent.pointerDown(heading, { pointerId: 1, pointerType: 'touch', clientY: 200 })
    fireEvent.pointerMove(heading, { pointerId: 1, pointerType: 'touch', clientY: 120 })
    expect(dialog.style.transform).toMatch(/^translate3d\(0px, -[\d.]+px, 0px\)$/)
    fireEvent.pointerUp(heading, { pointerId: 1, pointerType: 'touch', clientY: 120 })
    expect(onClose).not.toHaveBeenCalled()
    expect(dialog.style.transform).toBe('translate3d(0px, 0px, 0px)')

    // Short downward drag updates transform via translate3d and snaps back on release.
    fireEvent.pointerDown(heading, { pointerId: 2, pointerType: 'touch', clientY: 100 })
    fireEvent.pointerMove(heading, { pointerId: 2, pointerType: 'touch', clientY: 130 })
    expect(dialog.style.transform).toBe('translate3d(0px, 30px, 0px)')
    fireEvent.pointerUp(heading, { pointerId: 2, pointerType: 'touch', clientY: 130 })
    expect(onClose).not.toHaveBeenCalled()
  })
})
