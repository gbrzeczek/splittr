import { useSyncExternalStore } from 'react'

// Tiny store for app chrome that sibling components react to: the add
// button hides while any sheet is open, and toasts sit above the tab bar.

let openSheets = 0
let tabBars = 0
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

export const chrome = {
  sheetOpened() {
    openSheets++
    emit()
  },
  sheetClosed() {
    openSheets = Math.max(0, openSheets - 1)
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
