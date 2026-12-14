import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearDraft, loadDraft, saveDraft } from '../features/expenses/draftStore'
import { newDraft } from '../features/expenses/draft'
import { useCloseWatcher } from './closeWatcher'
import { launchTarget, RESUME_WINDOW_MS, screenOf } from './router'
import { dimChrome, dimmed, setThemeColor } from './themeColor'
import { renderHook } from '@testing-library/react'

afterEach(() => {
  localStorage.clear()
  vi.unstubAllGlobals()
})

const at = (path: string) => {
  const [pathname, search = ''] = path.split('?')
  return { pathname, search: search ? `?${search}` : '', hash: '' }
}

describe('launch resume (iOS evicts backgrounded PWAs)', () => {
  it('resumes a recent app screen only for home-screen launches at /', () => {
    const now = 1_000_000_000
    localStorage.setItem('splittr.lastRoute', JSON.stringify({ path: '/groups/g1/charts', scroll: 320, t: now - 60_000 }))
    expect(launchTarget(at('/'), true, now)).toEqual({ url: '/groups/g1/charts', scroll: 320 })
    expect(launchTarget(at('/'), false, now)).toBeNull() // a browser tab opened at / stays there
    expect(launchTarget(at('/account'), true, now)).toBeNull() // deep links win
    expect(launchTarget(at('/'), true, now + RESUME_WINDOW_MS)).toBeNull() // too old
  })

  it('never resumes auth, invite or guest screens', () => {
    localStorage.setItem('splittr.lastRoute', JSON.stringify({ path: '/g/token123', scroll: 0, t: Date.now() }))
    expect(launchTarget(at('/'), true)).toBeNull()
  })

  it('opens Quick Add in the last group from the home screen shortcut', () => {
    expect(launchTarget(at('/?quick-add=1'), false)).toEqual({ url: '/', scroll: 0 })
    localStorage.setItem('splittr.lastGroup', JSON.stringify('g7'))
    expect(launchTarget(at('/?quick-add=1'), false)).toEqual({ url: '/groups/g7/expenses?add=1', scroll: 0 })
    expect(launchTarget(at('/?shared=receipt'), false)).toEqual({ url: '/groups/g7/expenses', scroll: 0 })
  })

  it('treats tab switches inside a group as one screen', () => {
    expect(screenOf('/groups/a/expenses')).toBe(screenOf('/groups/a/charts'))
    expect(screenOf('/groups/a/expenses')).not.toBe(screenOf('/groups/b/expenses'))
  })
})

describe('status bar dims with the scrim', () => {
  it('mixes the theme color toward black and restores it', () => {
    expect(dimmed('#F2F2F7')).toBe('#919194')
    expect(dimmed('#000000')).toBe('#000000')
    const meta = document.createElement('meta')
    meta.name = 'theme-color'
    document.head.appendChild(meta)
    setThemeColor(meta, '#F2F2F7')
    dimChrome(true)
    dimChrome(true)
    expect(meta.content).toBe('#919194')
    dimChrome(false)
    expect(meta.content).toBe('#919194') // still one dimmer
    dimChrome(false)
    expect(meta.content).toBe('#F2F2F7')
    meta.remove()
  })
})

describe('expense draft store', () => {
  it('keeps a draft per group and drops stale ones', () => {
    const draft = newDraft({ memberIds: ['m1'], me: 'm1', participants: ['m1'], currency: 'EUR', date: '2026-12-13' })
    saveDraft({ groupId: 'g1', editingId: null, draft: { ...draft, amount: '12.5' }, initial: JSON.stringify(draft), full: false })
    expect(loadDraft('g1')?.draft.amount).toBe('12.5')
    expect(loadDraft('g2')).toBeNull()
    expect(loadDraft('g1', Date.now() + 7 * 60 * 60 * 1000)).toBeNull()
    clearDraft()
    expect(loadDraft('g1')).toBeNull()
  })
})

describe('close watcher (Android Back)', () => {
  it('calls onClose on a close request and re-arms while still open', () => {
    const made: Array<{ onclose: ((e: Event) => void) | null; destroyed: boolean; closed: boolean }> = []
    class FakeWatcher {
      onclose: ((e: Event) => void) | null = null
      destroyed = false
      closed = false
      constructor() {
        made.push(this)
      }
      destroy() {
        this.destroyed = true
      }
    }
    vi.stubGlobal('CloseWatcher', FakeWatcher)
    vi.useFakeTimers()
    const onClose = vi.fn()
    // StrictMode mounts effects twice; only the watchers still armed count.
    const live = () => made.filter((w) => !w.destroyed && !w.closed)
    const closeRequest = (w: FakeWatcher) => {
      w.closed = true
      w.onclose?.(new Event('close'))
    }
    const { rerender, unmount } = renderHook(({ active }) => useCloseWatcher(active, onClose), { initialProps: { active: true } })
    expect(live()).toHaveLength(1)
    closeRequest(live()[0] as FakeWatcher)
    expect(onClose).toHaveBeenCalledTimes(1)
    vi.runAllTimers()
    expect(live()).toHaveLength(1) // re-armed: the sheet asked "Discard?" and stayed open
    rerender({ active: false })
    expect(live()).toHaveLength(0)
    unmount()
    vi.useRealTimers()
  })
})
