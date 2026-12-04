import { Delete } from 'lucide-react'
import { useRef } from 'react'
import { minorUnits } from '../../ledger'
import { decimalSeparator } from '../../lib/money'
import { userLocale } from '../../lib/locale'

const buzz = () => {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate?.(5)
}

const keyCls =
  'press flex h-13 items-center justify-center rounded-md bg-surface-2 text-key text-fg select-none transition-transform duration-[120ms] active:scale-[0.97] motion-reduce:active:scale-100'

/**
 * Quick Add keypad (DESIGN.md §7.13): 4×3 keys, the decimal key follows the
 * locale separator and is hidden for 0-decimal currencies; long-press on
 * backspace clears.
 */
export function Keypad({ currency, onKey }: { currency: string; onKey: (key: string) => void }) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const longPressed = useRef(false)
  const press = (k: string) => {
    buzz()
    onKey(k)
  }
  const sep = decimalSeparator(userLocale())
  return (
    <div className="grid grid-cols-3 gap-2" role="group" aria-label="Amount keypad">
      {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
        <button key={d} type="button" className={keyCls} onClick={() => press(d)}>
          {d}
        </button>
      ))}
      {minorUnits(currency) > 0 ? (
        <button type="button" className={keyCls} onClick={() => press('.')} aria-label="Decimal separator">
          {sep}
        </button>
      ) : (
        <span aria-hidden />
      )}
      <button type="button" className={keyCls} onClick={() => press('0')}>
        0
      </button>
      <button
        type="button"
        className={keyCls}
        aria-label="Delete digit (hold to clear)"
        onPointerDown={() => {
          longPressed.current = false
          timer.current = setTimeout(() => {
            longPressed.current = true
            press('clear')
          }, 500)
        }}
        onPointerUp={() => clearTimeout(timer.current)}
        onPointerLeave={() => clearTimeout(timer.current)}
        onClick={() => {
          if (!longPressed.current) press('back')
        }}
      >
        <Delete size={24} strokeWidth={1.75} aria-hidden />
      </button>
    </div>
  )
}
