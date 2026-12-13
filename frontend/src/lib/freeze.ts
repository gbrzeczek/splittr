// Freezing a layer: the page scrolls on the window and its nav bar, tab bar
// and sticky headers are `position: fixed`/`sticky` against the viewport. A
// transform on an ancestor would re-anchor them to that ancestor's (document
// sized) box, so before scaling the screen behind a sheet or sliding it during
// the back swipe, the layer becomes its own viewport-sized fixed scroller
// showing the same content at the same offset. The body keeps the document's
// height so the window's own scroll position survives untouched.
//
// The layer always carries a transform, so its `position: fixed` chrome is
// laid out against the layer's scrolled content rather than the viewport and
// would scroll away with it. `--frozen-y` (see index.css) shifts that chrome
// back down by the layer's scroll offset so it stays exactly where it was.

let frozen = 0
let prevBodyMinHeight = ''
/** Window scroll when the first layer froze; iOS may pan the window under a keyboard meanwhile. */
let frozenScrollY = 0

export interface FrozenLayer {
  /** Restores the layer to normal flow at its scroll offset. */
  release: () => void
}

/** Freezes `el` at window scroll `scrollY` (or `layerScroll` for a hidden layer revealed underneath). */
export function freezeLayer(el: HTMLElement, layerScroll = window.scrollY): FrozenLayer {
  const doc = document.documentElement
  if (frozen === 0) {
    prevBodyMinHeight = document.body.style.minHeight
    frozenScrollY = window.scrollY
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
  // Pin the containing block now, before any caller adds its own transform.
  if (!el.style.transform) el.style.transform = 'translate3d(0, 0, 0)'
  el.scrollTop = layerScroll
  el.style.setProperty('--frozen-y', `${el.scrollTop}px`)
  el.dataset.frozenLayer = ''
  let released = false
  return {
    release() {
      if (released) return
      released = true
      if (prev === null) el.removeAttribute('style')
      else el.setAttribute('style', prev)
      delete el.dataset.frozenLayer
      frozen = Math.max(0, frozen - 1)
      if (frozen === 0) {
        document.body.style.minHeight = prevBodyMinHeight
        delete doc.dataset.frozen
        if (window.scrollY !== frozenScrollY) window.scrollTo(0, frozenScrollY)
      }
    },
  }
}

export function isFrozen(): boolean {
  return frozen > 0
}
