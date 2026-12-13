/// <reference lib="webworker" />
// Workbox service worker: precaches the app shell and serves it for every
// navigation so Splittr opens offline. API requests are never cached here;
// offline data lives in IndexedDB. Web Push notifications (SPEC §1.5) are
// shown here: the payload is data, worded on the device.
import { clientsClaim } from 'workbox-core'
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching'
import { NavigationRoute, registerRoute } from 'workbox-routing'
import { notificationText, type PushPayload } from './lib/pushText'
import { SHARE_CACHE, SHARE_PATH } from './lib/sharedReceipt'

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<{ url: string; revision: string | null }> }

// Do not call self.skipWaiting() unconditionally: activating a new worker while
// an older page is still running purges the previous precache and breaks lazy
// chunks (such as Charts) until reload. Instead, wait until all windows close
// (next-launch update) or until a page explicitly requests SKIP_WAITING.
clientsClaim()
cleanupOutdatedCaches()
precacheAndRoute(self.__WB_MANIFEST)

self.addEventListener('message', (event) => {
  if ((event.data as { type?: string } | null)?.type === 'SKIP_WAITING') {
    void self.skipWaiting()
  }
})

// Android share sheet → Splittr (manifest share_target): park the photo and
// open the app, which hands it to Quick Add (lib/sharedReceipt.ts).
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'POST' || url.origin !== self.location.origin || url.pathname !== '/share-target') return
  event.respondWith(
    (async () => {
      try {
        const form = await event.request.formData()
        const file = form.getAll('receipt').find((f): f is File => f instanceof File && f.type.startsWith('image/'))
        if (file) {
          const cache = await caches.open(SHARE_CACHE)
          await cache.put(SHARE_PATH, new Response(file, { headers: { 'content-type': file.type } }))
        }
      } catch {
        // Nothing usable was shared; just open the app.
      }
      return Response.redirect('/?shared=receipt', 303)
    })(),
  )
})

registerRoute(new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: [/^\/api\//] }))

self.addEventListener('push', (event) => {
  let p: PushPayload | null = null
  try {
    p = event.data?.json() as PushPayload
  } catch {
    p = null
  }
  // iOS requires every push to show a notification.
  const { title, body } = p ? notificationText(p) : { title: 'Splittr', body: 'Something changed in one of your groups.' }
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(title, {
        body,
        tag: p?.tag,
        icon: '/icons/icon-192.png',
        // Android draws the badge as a silhouette from its alpha channel.
        badge: '/icons/badge-96.png',
        data: { url: p?.url ?? '/' },
      })
      // The app icon badge counts unread notifications (cleared when opened).
      const nav = self.navigator as WorkerNavigator & { setAppBadge?: (n?: number) => Promise<void> }
      if (typeof nav.setAppBadge === 'function') {
        const shown = await self.registration.getNotifications()
        await nav.setAppBadge(shown.length).catch(() => undefined)
      }
    })(),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const raw = (event.notification.data as { url?: string } | undefined)?.url ?? '/'
  // Only ever open pages of this app.
  const url = new URL(raw.startsWith('/') ? raw : '/', self.location.origin).href
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const w of wins) {
        if (new URL(w.url).origin === self.location.origin) {
          await w.focus()
          if ('navigate' in w) await w.navigate(url).catch(() => undefined)
          return
        }
      }
      await self.clients.openWindow(url)
    })(),
  )
})
