import { useSyncExternalStore } from 'react'
import { freezeLayer, type FrozenLayer } from './freeze'
import { prefersReducedMotion } from './platform'
import { dimChrome } from './themeColor'

// Tiny store for app chrome that sibling components react to: the add
// button hides while any sheet is open, toasts sit above the tab bar, and a
// full-height sheet makes the screen behind it recede like an iOS page sheet.

let openSheets = 0
let tabBars = 0
let prevHtmlOverflow = ''
let prevBodyOverflow = ''
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

function lockScroll() {
  if (typeof document === 'undefined') return
  prevHtmlOverflow = document.documentElement.style.overflow
  prevBodyOverflow = document.body.style.overflow
  document.documentElement.style.overflow = 'hidden'
  document.body.style.overflow = 'hidden'
}

function unlockScroll() {
  if (typeof document === 'undefined') return
  document.documentElement.style.overflow = prevHtmlOverflow
  document.body.style.overflow = prevBodyOverflow
}

// --- Receding screen (DESIGN.md §7.12) ---------------------------------------

const RECEDE_MS = 360
const recedeRequests = new Set<string>()
let recedeLayer: FrozenLayer | null = null
let recedeTimer: number | null = null

/** Only phones get the page-sheet look; wide screens show a centred sheet. */
function canRecede(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(max-width: 639px)').matches === true
}

function rootEl(): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.getElementById('root')
}

/** The receded transform at progress `p` (0 = resting, 1 = fully receded). */
function recedeTransform(p: number): string {
  const w = window.innerWidth || 390
  const scale = 1 - (32 / w) * p
  return `translate3d(0, calc(${p} * (env(safe-area-inset-top) + 10px)), 0) scale(${scale})`
}

function applyRecede(p: number, animate: boolean) {
  const root = rootEl()
  if (!root) return
  root.style.transition = animate && !prefersReducedMotion() ? `transform ${RECEDE_MS}ms var(--ease-sheet), border-radius ${RECEDE_MS}ms var(--ease-sheet)` : 'none'
  root.style.transformOrigin = '50% 0'
  root.style.transform = p > 0 ? recedeTransform(p) : 'translate3d(0, 0, 0)'
  root.style.borderRadius = `${12 * p}px`
}

function startRecede() {
  const root = rootEl()
  if (!root) return
  if (recedeTimer !== null) {
    window.clearTimeout(recedeTimer)
    recedeTimer = null
  }
  cancelKeyboardWait?.()
  cancelKeyboardWait = null
  if (!recedeLayer) {
    recedeLayer = freezeLayer(root)
    document.documentElement.dataset.receded = ''
    applyRecede(0, false)
    // Next frame so the transition runs from the resting position.
    requestAnimationFrame(() => {
      if (recedeRequests.size > 0) applyRecede(1, true)
    })
  } else {
    applyRecede(1, true)
  }
}

/** True while the iOS software keyboard shrinks the visual viewport. */
function keyboardUp(): boolean {
  const vv = window.visualViewport
  return !!vv && vv.scale < 1.01 && document.documentElement.clientHeight - vv.height > 120
}

/**
 * Runs `cb` once the software keyboard has finished closing (or right away if
 * none is up). Unfreezing the page while the keyboard is still animating away
 * re-anchors the fixed tab bar to the shrunken viewport and snaps the nav bar.
 */
function afterKeyboard(cb: () => void): () => void {
  const vv = window.visualViewport
  if (!vv || !keyboardUp()) {
    cb()
    return () => {}
  }
  let done = false
  const finish = () => {
    if (done) return
    done = true
    vv.removeEventListener('resize', onResize)
    window.clearTimeout(cap)
    // One more frame so iOS lays the fixed chrome out at the full height.
    requestAnimationFrame(cb)
  }
  const onResize = () => {
    if (!keyboardUp()) finish()
  }
  vv.addEventListener('resize', onResize)
  const cap = window.setTimeout(finish, 800)
  return () => {
    done = true
    vv.removeEventListener('resize', onResize)
    window.clearTimeout(cap)
  }
}

let cancelKeyboardWait: (() => void) | null = null

function endRecede() {
  if (!recedeLayer) return
  applyRecede(0, true)
  if (recedeTimer !== null) window.clearTimeout(recedeTimer)
  recedeTimer = window.setTimeout(
    () => {
      recedeTimer = null
      if (recedeRequests.size > 0 || !recedeLayer) return
      cancelKeyboardWait = afterKeyboard(() => {
        cancelKeyboardWait = null
        if (recedeRequests.size > 0 || !recedeLayer) return
        const layer = recedeLayer
        recedeLayer = null
        delete document.documentElement.dataset.receded
        layer.release()
      })
    },
    prefersReducedMotion() ? 0 : RECEDE_MS + 20,
  )
}

export const chrome = {
  sheetOpened() {
    if (openSheets === 0) {
      lockScroll()
      dimChrome(true)
    }
    openSheets++
    emit()
  },
  sheetClosed() {
    if (openSheets === 0) return
    openSheets--
    if (openSheets === 0) {
      unlockScroll()
      dimChrome(false)
    }
    emit()
  },
  /** A full-height sheet asks the screen behind it to recede (or stops asking). */
  setRecede(id: string, on: boolean) {
    const had = recedeRequests.size > 0
    if (on && canRecede()) recedeRequests.add(id)
    else recedeRequests.delete(id)
    const has = recedeRequests.size > 0
    if (has && !had) startRecede()
    else if (!has && had) endRecede()
  },
  /** Follows a sheet drag: 1 = fully receded, 0 = back in place. */
  recedeProgress(p: number, animate = false) {
    if (!recedeLayer || recedeRequests.size === 0) return
    applyRecede(Math.max(0, Math.min(1, p)), animate)
  },
  tabBarMounted() {
    tabBars++
    emit()
  },
  tabBarUnmounted() {
    tabBars = Math.max(0, tabBars - 1)
    emit()
  },
}

export function useAnySheetOpen(): boolean {
  return useSyncExternalStore(subscribe, () => openSheets > 0, () => false)
}

export function isAnySheetOpen(): boolean {
  return openSheets > 0
}

export function useTabBarVisible(): boolean {
  return useSyncExternalStore(subscribe, () => tabBars > 0, () => false)
}
