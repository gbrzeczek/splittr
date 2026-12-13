// Android share sheet → Splittr (manifest share_target). The service worker
// receives the POSTed photo, parks it in Cache Storage and opens the app; the
// next group screen to open takes it into Quick Add as the receipt.

export const SHARE_CACHE = 'splittr-share'
export const SHARE_PATH = '/shared/receipt'

export async function hasSharedReceipt(): Promise<boolean> {
  if (typeof caches === 'undefined') return false
  try {
    const cache = await caches.open(SHARE_CACHE)
    return (await cache.match(SHARE_PATH)) !== undefined
  } catch {
    return false
  }
}

/** Returns the shared photo once (and forgets it). */
export async function takeSharedReceipt(): Promise<Blob | null> {
  if (typeof caches === 'undefined') return null
  try {
    const cache = await caches.open(SHARE_CACHE)
    const res = await cache.match(SHARE_PATH)
    if (!res) return null
    await cache.delete(SHARE_PATH)
    const blob = await res.blob()
    return blob.size > 0 ? blob : null
  } catch {
    return null
  }
}
