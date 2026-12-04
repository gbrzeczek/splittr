import { Bell } from 'lucide-react'
import { useEffect, useState } from 'react'
import { dismissPushOffer, enableOnDevice, shouldOfferPush } from '../lib/push'
import { Button, cx, useToast } from './ui'

/**
 * Offers notifications on Groups (DESIGN.md §7.16a). The browser's prompt
 * only appears after "Turn on", so people know what they're allowing.
 * Once allowed, notifications are on by default (opt-out, SPEC §1.5).
 */
export function NotificationOffer({ className, force }: { className?: string; force?: boolean }) {
  const [visible, setVisible] = useState(Boolean(force))
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  useEffect(() => {
    if (force) return
    let cancelled = false
    void shouldOfferPush().then((v) => !cancelled && setVisible(v))
    return () => {
      cancelled = true
    }
  }, [force])
  if (!visible) return null
  const turnOn = async () => {
    setBusy(true)
    try {
      const perm = await enableOnDevice()
      setVisible(false)
      if (perm === 'granted') toast({ message: 'Notifications are on' })
      else if (perm === 'denied') toast({ message: 'Notifications are blocked. You can allow them later in your settings.' })
    } catch {
      toast({ message: "Couldn't turn on notifications. Try again in Account when you're online." })
    } finally {
      setBusy(false)
    }
  }
  return (
    <section aria-label="Notifications" className={cx('mx-gutter flex flex-col gap-3 rounded-lg bg-surface p-4', className)}>
      <div className="flex items-start gap-3">
        <span aria-hidden className="inline-flex size-9 shrink-0 items-center justify-center rounded-sm bg-accent-soft text-on-accent-soft">
          <Bell size={20} strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-body-strong">Get notified about expenses</p>
          <p className="text-subhead text-muted">When friends add or edit an expense or record a payment. Mute any group, or turn them off, whenever you like.</p>
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            dismissPushOffer()
            setVisible(false)
          }}
        >
          Not now
        </Button>
        <Button size="sm" loading={busy} onClick={() => void turnOn()}>
          Turn on
        </Button>
      </div>
    </section>
  )
}
