import { Delete } from 'lucide-react'
import { useEffect, useRef, type PointerEvent } from 'react'
import { minorUnits } from '../../ledger'
import { decimalSeparator } from '../../lib/money'
import { userLocale } from '../../lib/locale'
import { haptic } from '../../lib/platform'

const keyCls =
  'press flex h-13 items-center justify-center rounded-md bg-surface-2 text-key text-fg select-none touch-manipulation transition-[transform,background-color] duration-[100ms] pressed:scale-[0.95] pressed:bg-[color-mix(in_srgb,var(--text)_10%,var(--surface-2))] motion-reduce:pressed:scale-100'

/**
 * Quick Add keypad (DESIGN.md §7.12): 4×3 keys, the decimal key follows the
 * locale separator and is hidden for 0-decimal currencies; long-press on
 * backspace clears. Digit and decimal keys trigger on `pointerdown` for zero
 * release-delay feel while preserving keyboard and synthetic click activation.
 */
export function Keypad({ currency, onKey }: { currency: string; onKey: (key: string) => void }) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const longPressed = useRef(false)
  const handledPointerKey = useRef<string | null>(null)
  const backPointerId = useRef<number | null>(null)
  const backHandled = useRef(false)

  useEffect(() => () => clearTimeout(timer.current), [])

  const press = (k: string) => {
    if (k === 'clear') haptic.warning()
    else haptic.tap()
    onKey(k)
  }

  const onDigitPointerDown = (k: string) => (e: PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    handledPointerKey.current = k
    press(k)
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
    <div data-press-instant className="grid grid-cols-3 gap-2" role="group" aria-label="Amount keypad">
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
          longPressed.current = false
          backHandled.current = false
          clearTimeout(timer.current)
          timer.current = setTimeout(() => {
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
