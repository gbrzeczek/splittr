import { useSyncExternalStore } from 'react'

// Appearance override (DESIGN.md §2.5): stored per device, applied as
// data-theme on <html>. An inline script in index.html applies it before first paint.

export type ThemeChoice = 'system' | 'light' | 'dark'
const KEY = 'splittr.theme'
const listeners = new Set<() => void>()

export function getTheme(): ThemeChoice {
  try {
    const t = localStorage.getItem(KEY)
    return t === 'light' || t === 'dark' ? t : 'system'
  } catch {
    return 'system'
  }
}

function apply(choice: ThemeChoice) {
  const root = document.documentElement
  if (choice === 'system') root.removeAttribute('data-theme')
  else root.setAttribute('data-theme', choice)
  // Keep the browser chrome in step with a manual override.
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
  metas.forEach((m) => {
    const isDarkMeta = m.media.includes('dark')
    if (choice === 'system') m.content = isDarkMeta ? '#000000' : '#F2F2F7'
    else m.content = choice === 'dark' ? '#000000' : '#F2F2F7'
  })
}

export function setTheme(choice: ThemeChoice) {
  try {
    if (choice === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, choice)
  } catch {
    // storage unavailable (private mode): apply for this session only
  }
  apply(choice)
  listeners.forEach((l) => l())
}

export function initTheme() {
  apply(getTheme())
}

export function useTheme(): ThemeChoice {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    getTheme,
    () => 'system',
  )
}
