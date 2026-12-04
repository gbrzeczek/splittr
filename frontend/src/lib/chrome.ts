import { useSyncExternalStore } from 'react'

// Tiny store for app chrome that sibling components react to: the add
// button hides while any sheet is open, and toasts sit above the tab bar.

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

export const chrome = {
  sheetOpened() {
    if (openSheets === 0) lockScroll()
    openSheets++
    emit()
  },
  sheetClosed() {
    if (openSheets === 0) return
    openSheets--
    if (openSheets === 0) unlockScroll()
    emit()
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

export function useTabBarVisible(): boolean {
  return useSyncExternalStore(subscribe, () => tabBars > 0, () => false)
}
