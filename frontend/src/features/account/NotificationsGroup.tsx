import { Bell } from 'lucide-react'
import { useState } from 'react'
import { ListGroup, ListRow, Switch, useToast } from '../../components/ui'
import { usePushStatus, type PushStatus } from '../../lib/push'

const notes: Record<PushStatus, string> = {
  loading: '',
  unsupported: "This browser can't show Splittr notifications.",
  install: 'On iPhone and iPad, add Splittr to your Home Screen (Share, then Add to Home Screen) to get notifications.',
  'server-off': "Notifications aren't set up on this Splittr server.",
  blocked: 'Notifications are blocked for Splittr. Allow them in your browser or system settings, then come back.',
  on: 'New and edited expenses and new payments in your groups. Mute a single group in its More tab.',
  off: 'Turned off on this device. Your other devices keep their own setting.',
}

/** Per-device Web Push switch (SPEC §1.5), on the Account screen. */
export function NotificationsGroup() {
  const { status, enable, disable } = usePushStatus()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const usable = status === 'on' || status === 'off'
  const toggle = async (on: boolean) => {
    setBusy(true)
    try {
      if (on) await enable()
      else await disable()
    } catch {
      toast({ message: on ? "Couldn't turn on notifications. Try again when you're online." : "Couldn't reach the server; notifications stay off on this device." })
    } finally {
      setBusy(false)
    }
  }
  return (
    <ListGroup header="Notifications" footer={notes[status] || undefined}>
      <ListRow
        leading={<Bell size={20} strokeWidth={1.75} className="text-muted" aria-hidden />}
        leadingWidth={20}
        title="Notifications on this device"
        trailing={<Switch label="Notifications on this device" checked={status === 'on'} disabled={!usable || busy} onChange={(v) => void toggle(v)} />}
      />
    </ListGroup>
  )
}
