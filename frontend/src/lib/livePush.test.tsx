import { act, Activity, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLivePush } from './livePush'
import { isInViewTransition } from './viewTransition'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'

function Screens({ pathname }: { pathname: string }) {
  const topRef = useRef<HTMLDivElement>(null)
  const underRef = useRef<HTMLDivElement>(null)
  const atRoot = pathname === '/'
  const pushing = useLivePush({ pathname, action: 'push', canPush: true, topRef, underRef, underScroll: () => 0 })
  return (
    <>
      <Activity mode={atRoot || pushing ? 'visible' : 'hidden'}>
        <div ref={underRef} data-testid="under">Groups</div>
      </Activity>
      <div ref={topRef} data-testid="top">{atRoot ? null : 'Group'}</div>
    </>
  )
}

describe('useLivePush (iOS Groups -> Group slide)', () => {
  let container: HTMLDivElement
  let root: Root
  let origUA: PropertyDescriptor | undefined

  beforeEach(() => {
    origUA = Object.getOwnPropertyDescriptor(navigator, 'userAgent')
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: IPHONE_UA })
    vi.useFakeTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
    if (origUA) Object.defineProperty(navigator, 'userAgent', origUA)
    else delete (navigator as unknown as Record<string, unknown>).userAgent
  })

  const under = () => container.querySelector<HTMLElement>('[data-testid="under"]')!
  const top = () => container.querySelector<HTMLElement>('[data-testid="top"]')!

  it('slides the new screen in over a frozen Groups layer', () => {
    act(() => root.render(<Screens pathname="/" />))
    act(() => root.render(<Screens pathname="/groups/g-1/expenses" />))
    expect(top().style.position).toBe('fixed')
    expect(top().style.transform).toMatch(/^translate3d\(100%/)
    expect(under().style.position).toBe('fixed')
    expect(under().style.display).not.toBe('none')
    expect(isInViewTransition()).toBe(true)
  })

  it('hides Groups in the same synchronous step that unfreezes the layers (no flicker)', () => {
    act(() => root.render(<Screens pathname="/" />))
    act(() => root.render(<Screens pathname="/groups/g-1/expenses" />))
    // No act(): check the DOM exactly as the browser would paint it next.
    const ev = new Event('transitionend') as TransitionEvent
    Object.defineProperty(ev, 'propertyName', { value: 'transform' })
    top().dispatchEvent(ev)
    expect(top().getAttribute('style')).toBeNull()
    expect(under().style.position).not.toBe('fixed')
    expect(under().style.display).toBe('none')
    expect(document.documentElement.dataset.frozen).toBeUndefined()
    expect(isInViewTransition()).toBe(false)
  })

  it('finishes via the timeout fallback when transitionend never fires', () => {
    act(() => root.render(<Screens pathname="/" />))
    act(() => root.render(<Screens pathname="/account" />))
    act(() => vi.advanceTimersByTime(400))
    expect(top().getAttribute('style')).toBeNull()
    expect(under().style.display).toBe('none')
  })

  it('keeps Groups hidden when navigating away mid-slide', () => {
    act(() => root.render(<Screens pathname="/" />))
    act(() => root.render(<Screens pathname="/groups/g-1/expenses" />))
    act(() => root.render(<Screens pathname="/groups/g-1/balances" />))
    expect(top().getAttribute('style')).toBeNull()
    expect(under().style.display).toBe('none')
    expect(document.body.querySelector('[aria-hidden="true"][style*="position: fixed"]')).toBeNull()
  })

  it('does nothing off iOS', () => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (X11; Linux x86_64)' })
    act(() => root.render(<Screens pathname="/" />))
    act(() => root.render(<Screens pathname="/groups/g-1/expenses" />))
    expect(top().getAttribute('style')).toBeNull()
    expect(under().style.display).toBe('none')
  })
})
