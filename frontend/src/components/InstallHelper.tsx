import { Share } from 'lucide-react'
import { useState } from 'react'
import { Button } from './ui/Button'
import { cx } from './ui/cx'
import { isIOSSafari, isStandalone } from '../lib/platform'

const KEY = 'splittr.installHelperDismissed'

function shouldShow(): boolean {
  try {
    return isIOSSafari() && !isStandalone() && localStorage.getItem(KEY) !== '1'
  } catch {
    return false
  }
}

/**
 * iOS Safari "Add to Home Screen" helper (DESIGN.md §7.16). iOS never fires
 * beforeinstallprompt, so the steps are shown instead; dismissal is
 * remembered per device.
 */
export function InstallHelper({ force, className }: { force?: boolean; className?: string }) {
  const [visible, setVisible] = useState(() => force || shouldShow())
  if (!visible) return null
  return (
    <section aria-label="Install Splittr" className={cx('mx-gutter flex items-center gap-3 rounded-lg bg-surface p-4', className)}>
      <img src="/icons/apple-touch-icon.png" alt="" className="size-12 shrink-0 rounded-md" />
      <div className="min-w-0 flex-1">
        <p className="text-body-strong">Install Splittr</p>
        <p className="text-subhead text-muted">
          Tap Share <Share size={16} strokeWidth={1.75} className="mb-0.5 inline" aria-label="(the Share icon)" />, then
          Add to Home Screen
        </p>
      </div>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          try {
            localStorage.setItem(KEY, '1')
          } catch {
            // ignore
          }
          setVisible(false)
        }}
      >
        Not now
      </Button>
    </section>
  )
}
