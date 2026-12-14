import { Delete } from 'lucide-react'
import { useEffect, useRef, type PointerEvent } from 'react'
import { minorUnits } from '../../ledger'
import { decimalSeparator } from '../../lib/money'
import { userLocale } from '../../lib/locale'
import { haptic } from '../../lib/platform'

/** A touch that travels this far is a swipe (e.g. dismissing the sheet), not a key press. */
const SWIPE_PX = 10

const keyCls =
  'press flex h-13 items-center justify-center rounded-md bg-surface-2 text-key text-fg select-none touch-manipulation transition-[transform,background-color] duration-[100ms] pressed:scale-[0.95] pressed:bg-[color-mix(in_srgb,var(--text)_10%,var(--surface-2))] motion-reduce:pressed:scale-100'

/**
 * Quick Add keypad (DESIGN.md §7.12): 4×3 keys, the decimal key follows the
 * locale separator and is hidden for 0-decimal currencies; long-press on
 * backspace clears. Digit and decimal keys trigger on `pointerdown` for zero
 * release-delay feel while preserving keyboard and synthetic click activation;
 * if that touch then turns into a swipe or scroll, `onRevert` takes the digit
 * back, so swiping the sheet away from the keypad leaves the amount untouched.
 */
export function Keypad({ currency, onKey, onRevert }: { currency: string; onKey: (key: string) => void; onRevert?: () => void }) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const longPressed = useRef(false)
  const handledPointerKey = useRef<string | null>(null)
  const backPointerId = useRef<number | null>(null)
  const backHandled = useRef(false)
  /** The touch that last pressed a key, until it lifts or turns into a swipe. */
  const touch = useRef<{ id: number; x: number; y: number; digit: boolean } | null>(null)

  useEffect(() => () => clearTimeout(timer.current), [])

  const press = (k: string) => {
    if (k === 'clear') haptic.warning()
    else haptic.tap()
    onKey(k)
  }

  const onDigitPointerDown = (k: string) => (e: PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    handledPointerKey.current = k
    touch.current = { id: e.pointerId, x: e.clientX, y: e.clientY, digit: true }
    press(k)
  }

  /** The press was the start of a swipe: undo the digit, or drop the pending backspace. */
  const abandon = () => {
    const t = touch.current
    touch.current = null
    if (!t) return
    if (t.digit) onRevert?.()
    else {
      clearTimeout(timer.current)
      backPointerId.current = null
    }
  }

  const onPadPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const t = touch.current
    if (!t || t.id !== e.pointerId || e.pointerType === 'mouse') return
    if (Math.hypot(e.clientX - t.x, e.clientY - t.y) > SWIPE_PX) abandon()
  }

  const onPadPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (touch.current?.id === e.pointerId) touch.current = null
  }

  const onPadPointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    if (touch.current?.id === e.pointerId && e.pointerType !== 'mouse') abandon()
  }

  const onDigitClick = (k: string) => () => {
    if (handledPointerKey.current === k) {
      handledPointerKey.current = null
      return
    }
    press(k)
  }

  const sep = decimalSeparator(userLocale())
  return (
    <div
      data-press-instant
      className="grid grid-cols-3 gap-2"
      role="group"
      aria-label="Amount keypad"
      onPointerMove={onPadPointerMove}
      onPointerUp={onPadPointerUp}
      onPointerCancel={onPadPointerCancel}
    >
      {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
        <button
          key={d}
          type="button"
          className={keyCls}
          onPointerDown={onDigitPointerDown(d)}
          onClick={onDigitClick(d)}
        >
          {d}
        </button>
      ))}
      {minorUnits(currency) > 0 ? (
        <button
          type="button"
          className={keyCls}
          aria-label="Decimal separator"
          onPointerDown={onDigitPointerDown('.')}
          onClick={onDigitClick('.')}
        >
          {sep}
        </button>
      ) : (
        <span aria-hidden />
      )}
      <button
        type="button"
        className={keyCls}
        onPointerDown={onDigitPointerDown('0')}
        onClick={onDigitClick('0')}
      >
        0
      </button>
      <button
        type="button"
        className={keyCls}
        aria-label="Delete digit (hold to clear)"
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse' && e.button !== 0) return
          backPointerId.current = e.pointerId
          touch.current = { id: e.pointerId, x: e.clientX, y: e.clientY, digit: false }
          longPressed.current = false
          backHandled.current = false
          clearTimeout(timer.current)
          timer.current = setTimeout(() => {
            touch.current = null
            longPressed.current = true
            backHandled.current = true
            press('clear')
          }, 500)
        }}
        onPointerUp={(e) => {
          clearTimeout(timer.current)
          if (backPointerId.current !== e.pointerId) return
          backPointerId.current = null
          if (!longPressed.current) {
            backHandled.current = true
            press('back')
          }
        }}
        onPointerLeave={() => {
          clearTimeout(timer.current)
          backPointerId.current = null
        }}
        onPointerCancel={() => {
          clearTimeout(timer.current)
          backPointerId.current = null
        }}
        onClick={() => {
          if (backHandled.current) {
            backHandled.current = false
            return
          }
          if (!longPressed.current) press('back')
        }}
      >
        <Delete size={24} strokeWidth={1.75} aria-hidden />
      </button>
    </div>
  )
}
