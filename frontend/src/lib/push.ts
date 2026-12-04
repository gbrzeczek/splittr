// Web Push on this device (SPEC §1.5): opt-out. Once the browser grants
// notification permission, the device subscribes automatically unless it was
// turned off here. Permission is asked on the first tap after signing in
// (browsers and iOS only allow asking from a user gesture). iOS supports push
// only for home-screen apps (16.4+), where PushManager exists.

import { useCallback, useEffect, useState } from 'react'
import { api } from './api'
import { isIOSSafari, isStandalone } from './platform'

const PREF = 'splittr.push.device' // 'off' = turned off on this device
const ASKED = 'splittr.push.asked'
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

/** The server's push config; cached so the settings screen works offline. */
async function config(): Promise<PushConfig> {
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

/**
 * Opt-out onboarding: asks for permission on the first tap after signing in
 * (once per device), then subscribes. Also re-registers on every start.
 * Returns a cleanup function.
 */
export function startPush(): () => void {
  if (!pushSupported()) return () => {}
  void syncSubscription().catch(() => undefined)
  if (Notification.permission !== 'default' || deviceOff() || read(ASKED)) return () => {}
  const stop = () => document.removeEventListener('pointerup', onTap, true)
  // Learn (and cache) whether the server has push before the first tap.
  void config().then((c) => !c.enabled && stop())
  function onTap() {
    let enabled = false
    try {
      enabled = (JSON.parse(read(CONFIG) ?? '{}') as PushConfig).enabled === true
    } catch {
      enabled = false
    }
    if (!enabled) return
    stop()
    store(ASKED, '1')
    // Still inside the tap, as iOS and Chrome require.
    void Notification.requestPermission()
      .then((p) => (p === 'granted' ? syncSubscription() : false))
      .catch(() => undefined)
  }
  document.addEventListener('pointerup', onTap, true)
  return stop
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
