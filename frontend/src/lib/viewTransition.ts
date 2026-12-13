import { flushSync } from 'react-dom'
import { prefersReducedMotion } from './platform'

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
  const doc = document as DocumentWithVT
  if (typeof doc.startViewTransition !== 'function') return false
  const kind = routeTransitionKind(fromPath, toPath)
  if (!kind) return false

  document.documentElement.dataset.vt = kind
  try {
    const vt = doc.startViewTransition(() => {
      inViewTransition = true
      try {
        flushSync(commit)
      } finally {
        inViewTransition = false
      }
    })
    vt.finished
      .catch(() => {
        // Ignore AbortError when another navigation supersedes this transition.
      })
      .finally(() => {
        if (document.documentElement.dataset.vt === kind) {
          delete document.documentElement.dataset.vt
        }
      })
    return true
  } catch {
    inViewTransition = false
    delete document.documentElement.dataset.vt
    return false
  }
}
