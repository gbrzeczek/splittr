// Freezing a layer: the page scrolls on the window and its nav bar, tab bar
// and sticky headers are `position: fixed`/`sticky` against the viewport. A
// transform on an ancestor would re-anchor them to that ancestor's (document
// sized) box, so before scaling the screen behind a sheet or sliding it during
// the back swipe, the layer becomes its own viewport-sized fixed scroller
// showing the same content at the same offset. The body keeps the document's
// height so the window's own scroll position survives untouched.

let frozen = 0
let prevBodyMinHeight = ''

export interface FrozenLayer {
  /** Restores the layer to normal flow at its scroll offset. */
  release: () => void
}

/** Freezes `el` at window scroll `scrollY` (or `layerScroll` for a hidden layer revealed underneath). */
export function freezeLayer(el: HTMLElement, layerScroll = window.scrollY): FrozenLayer {
  const doc = document.documentElement
  if (frozen === 0) {
    prevBodyMinHeight = document.body.style.minHeight
    document.body.style.minHeight = `${doc.scrollHeight}px`
    doc.dataset.frozen = ''
  }
  frozen++
  const prev = el.getAttribute('style')
  el.style.position = 'fixed'
  el.style.top = '0'
  el.style.left = '0'
  el.style.right = '0'
  el.style.bottom = '0'
  el.style.overflow = 'hidden'
  el.scrollTop = layerScroll
  let released = false
  return {
    release() {
      if (released) return
      released = true
      const y = window.scrollY
      if (prev === null) el.removeAttribute('style')
      else el.setAttribute('style', prev)
      frozen = Math.max(0, frozen - 1)
      if (frozen === 0) {
        document.body.style.minHeight = prevBodyMinHeight
        delete doc.dataset.frozen
        if (window.scrollY !== y) window.scrollTo(0, y)
      }
    },
  }
}

export function isFrozen(): boolean {
  return frozen > 0
}
