import { flushSync } from 'react-dom'
import { isIOS, isStandalone, prefersReducedMotion } from './platform'

interface ViewTransitionLike {
  finished: Promise<void>
  ready: Promise<void>
}

type DocumentWithVT = Document & {
  startViewTransition?: (cb: () => void) => ViewTransitionLike
}

export type RouteTransitionKind = 'push' | 'pop'

const isNested = (p: string) => p.startsWith('/groups/') || p === '/account'

/** Determines whether navigating between `fromPath` and `toPath` is a push or pop. */
export function routeTransitionKind(fromPath: string, toPath: string): RouteTransitionKind | null {
  if (fromPath === '/' && isNested(toPath)) return 'push'
  if (isNested(fromPath) && toPath === '/') return 'pop'
  return null
}

let inViewTransition = false

/**
 * True synchronously during the React commit of a View Transition so newly
 * mounted screens skip their fallback CSS mount animations (preventing a
 * double animation or post-transition jump when the transition finishes).
 */
export function isInViewTransition(): boolean {
  return inViewTransition
}

/**
 * Progressive-enhancement View Transitions API push/pop between Groups and
 * nested screens (Group, Account). Falls back cleanly to CSS mount animations
 * when unsupported or under `prefers-reduced-motion`.
 */
export function runRouteViewTransition(fromPath: string, toPath: string, commit: () => void): boolean {
  if (typeof document === 'undefined' || prefersReducedMotion()) return false
  // In an iOS Safari tab the page runs behind Safari's bottom toolbar, but
  // WebKit snapshots only the area above it (no snapshot containing block,
  // webkit.org/b/285400): the tab bar region goes blank until the transition
  // ends. Installed (standalone) has no toolbar, so it keeps the transition.
  if (isIOS() && !isStandalone()) return false
  const doc = document as DocumentWithVT
  if (typeof doc.startViewTransition !== 'function') return false
  const kind = routeTransitionKind(fromPath, toPath)
  if (!kind) return false

  document.documentElement.dataset.vt = kind
  // The group miniature morphs between its list row and the group header.
  const groupId = groupIdOf(kind === 'push' ? toPath : fromPath)
  if (groupId) nameMorph(findMini(groupId, kind === 'push' ? 'row' : 'header'))
  try {
    const vt = doc.startViewTransition(() => {
      inViewTransition = true
      try {
        flushSync(commit)
      } finally {
        inViewTransition = false
      }
      clearMorphNames()
      if (groupId) nameMorph(findMini(groupId, kind === 'push' ? 'header' : 'row'))
    })
    vt.finished
      .catch(() => {
        // Ignore AbortError when another navigation supersedes this transition.
      })
      .finally(() => {
        clearMorphNames()
        if (document.documentElement.dataset.vt === kind) {
          delete document.documentElement.dataset.vt
        }
      })
    return true
  } catch {
    inViewTransition = false
    clearMorphNames()
    delete document.documentElement.dataset.vt
    return false
  }
}

const MORPH_NAME = 'group-mini'
const named: Array<HTMLElement | SVGElement> = []

function groupIdOf(path: string): string | null {
  return /^\/groups\/([^/]+)/.exec(path)?.[1] ?? null
}

/** The rendered, on-screen miniature for a group in a role (row or header). */
function findMini(groupId: string, role: 'row' | 'header'): HTMLElement | SVGElement | null {
  const els = document.querySelectorAll<HTMLElement | SVGElement>(`[data-group-mini="${CSS.escape(groupId)}"][data-mini-role="${role}"]`)
  for (const el of els) {
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) continue
    if (r.bottom < 0 || r.top > window.innerHeight) continue
    return el
  }
  return null
}

function nameMorph(el: HTMLElement | SVGElement | null) {
  if (!el) return
  el.style.setProperty('view-transition-name', MORPH_NAME)
  named.push(el)
}

function clearMorphNames() {
  for (const el of named.splice(0)) el.style.removeProperty('view-transition-name')
}
