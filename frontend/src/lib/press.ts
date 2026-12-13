// Native-style touch highlight. `:active` lights a row the instant a finger
// lands, so every scroll flashes whatever it started on. Native lists wait a
// beat and drop the highlight as soon as the finger moves. This sets
// `data-pressed` on the pressed control after a short delay (at once inside
// `[data-press-instant]`, e.g. the keypad and tab bar, which never scroll),
// cancels it on movement or scroll, and flashes it briefly for quick taps.
// Styles use the `pressed:` variant (index.css) instead of `active:`.

const DELAY_MS = 70
const TAP_FLASH_MS = 110
const MOVE_CANCEL_PX = 10
const PRESSABLE = 'button, a[href], [role="button"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], label, summary, [data-pressable]'

interface Press {
  el: Element
  id: number
  x: number
  y: number
  timer: number | null
  shown: boolean
}

let current: Press | null = null

function show(p: Press) {
  p.timer = null
  p.shown = true
  p.el.setAttribute('data-pressed', '')
}

function clear(flash = false) {
  const p = current
  current = null
  if (!p) return
  if (p.timer !== null) window.clearTimeout(p.timer)
  if (flash && !p.shown) {
    p.el.setAttribute('data-pressed', '')
    window.setTimeout(() => p.el.removeAttribute('data-pressed'), TAP_FLASH_MS)
    return
  }
  p.el.removeAttribute('data-pressed')
}

function onDown(e: PointerEvent) {
  if (e.pointerType === 'mouse' || !e.isPrimary) return
  clear()
  const target = e.target instanceof Element ? e.target : null
  const el = target?.closest(PRESSABLE)
  if (!el || (el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') return
  const p: Press = { el, id: e.pointerId, x: e.clientX, y: e.clientY, timer: null, shown: false }
  current = p
  if (el.closest('[data-press-instant]')) show(p)
  else p.timer = window.setTimeout(() => show(p), DELAY_MS)
}

function onMove(e: PointerEvent) {
  const p = current
  if (!p || p.id !== e.pointerId) return
  if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > MOVE_CANCEL_PX) clear()
}

function onUp(e: PointerEvent) {
  if (current?.id === e.pointerId) clear(true)
}

function onCancel(e: PointerEvent) {
  if (current?.id === e.pointerId) clear()
}

function onScroll() {
  if (current && !current.el.closest('[data-press-instant]')) clear()
}

let installed = false

export function installPressFeedback() {
  if (installed || typeof window === 'undefined') return
  installed = true
  const opts = { capture: true, passive: true } as const
  window.addEventListener('pointerdown', onDown, opts)
  window.addEventListener('pointermove', onMove, opts)
  window.addEventListener('pointerup', onUp, opts)
  window.addEventListener('pointercancel', onCancel, opts)
  window.addEventListener('scroll', onScroll, opts)
}
