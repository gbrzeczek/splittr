// Web Push on this device (SPEC §1.5): opt-out. Once the browser grants
// notification permission, the device subscribes automatically unless it was
// turned off here. Permission is asked from an explicit "Turn on" tap on a
// card in Groups (browsers and iOS only allow asking from a user gesture, and
// a prompt with context is far less likely to be blocked). iOS supports push
// only for home-screen apps (16.4+), where PushManager exists.

import { useCallback, useEffect, useState } from 'react'
import { api } from './api'
import { isIOSSafari, isStandalone } from './platform'

const PREF = 'splittr.push.device' // 'off' = turned off on this device
const OFFER_DISMISSED = 'splittr.push.offerDismissed'
const CONFIG = 'splittr.push.config'

interface PushConfig {
  enabled: boolean
  public_key?: string
}

function store(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // storage unavailable
  }
}
function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

const deviceOff = () => read(PREF) === 'off'

let inflightConfig: Promise<PushConfig> | null = null

/** The server's push config; cached so the settings screen works offline. */
function config(): Promise<PushConfig> {
  if (!inflightConfig) {
    inflightConfig = (async () => {
      try {
        const c = await api<PushConfig>('GET', '/api/push/config')
        store(CONFIG, JSON.stringify(c))
        return c
      } catch {
        try {
          return JSON.parse(read(CONFIG) ?? '') as PushConfig
        } catch {
          return { enabled: false }
        }
      }
    })().finally(() => {
      inflightConfig = null
    })
  }
  return inflightConfig
}

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4)
  const raw = atob((b64url + pad).replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false
  const x = new Uint8Array(a)
  return x.length === b.length && x.every((v, i) => v === b[i])
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupported()) return null
  // In development there's no service worker; don't wait forever.
  return Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 4000))])
}

/**
 * Subscribes this device and registers it with the server when push is on
 * everywhere it needs to be. Safe to call often (on every start).
 */
export async function syncSubscription(): Promise<boolean> {
  if (!pushSupported() || deviceOff() || Notification.permission !== 'granted') return false
  const c = await config()
  if (!c.enabled || !c.public_key) return false
  const reg = await registration()
  if (!reg) return false
  const key = keyBytes(c.public_key)
  let sub = await reg.pushManager.getSubscription()
  if (sub && !sameKey(sub.options.applicationServerKey, key)) {
    // The server's keys changed: subscribe again with the new one.
    await sub.unsubscribe().catch(() => false)
    sub = null
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  const j = sub.toJSON()
  await api('PUT', '/api/push/subscription', { endpoint: j.endpoint, keys: { p256dh: j.keys?.p256dh, auth: j.keys?.auth } })
  return true
}

/** Turns notifications on for this device (call from a tap). */
export async function enableOnDevice(): Promise<NotificationPermission> {
  store(PREF, null)
  const perm = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission
  if (perm === 'granted') await syncSubscription()
  return perm
}

/** Turns notifications off for this device only. */
export async function disableOnDevice(): Promise<void> {
  store(PREF, 'off')
  const reg = await registration()
  const sub = await reg?.pushManager.getSubscription()
  if (!sub) return
  await api('DELETE', '/api/push/subscription', { endpoint: sub.endpoint }).catch(() => undefined)
  await sub.unsubscribe().catch(() => false)
}

/** Registers this device on start when push is already allowed. */
export function startPush(): void {
  if (pushSupported()) void syncSubscription().catch(() => undefined)
}

/**
 * Whether to offer notifications (the Groups card): push works here and on
 * the server, the browser hasn't been asked yet, and the offer wasn't
 * dismissed or notifications turned off on this device.
 */
export async function shouldOfferPush(): Promise<boolean> {
  if (!pushSupported() || Notification.permission !== 'default' || deviceOff() || read(OFFER_DISMISSED)) return false
  return (await config()).enabled
}

/** "Not now" on the offer: don't show it again on this device. */
export function dismissPushOffer() {
  store(OFFER_DISMISSED, '1')
}

export type PushStatus = 'loading' | 'unsupported' | 'install' | 'server-off' | 'blocked' | 'on' | 'off'

/** This device's notification state for the settings screen. */
export function usePushStatus(): { status: PushStatus; enable: () => Promise<void>; disable: () => Promise<void> } {
  const [status, setStatus] = useState<PushStatus>('loading')
  const refresh = useCallback(async () => {
    if (!pushSupported()) {
      setStatus(isIOSSafari() && !isStandalone() ? 'install' : 'unsupported')
      return
    }
    const c = await config()
    if (!c.enabled) setStatus('server-off')
    else if (Notification.permission === 'denied') setStatus('blocked')
    else if (deviceOff() || Notification.permission !== 'granted') setStatus('off')
    else {
      const reg = await registration()
      setStatus((await reg?.pushManager.getSubscription()) ? 'on' : 'off')
    }
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh])
  return {
    status,
    enable: async () => {
      await enableOnDevice()
      await refresh()
    },
    disable: async () => {
      await disableOnDevice()
      await refresh()
    },
  }
}
