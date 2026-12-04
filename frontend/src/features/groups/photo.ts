import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useState } from 'react'
import { useData } from '../../db/DataProvider'
import type { SplittrDB } from '../../db/database'
import { reconcile } from '../../db/sync'
import type { Group } from '../../db/types'
import { ApiError } from '../../lib/api'

// Group photos are only served by an authorized endpoint (SPEC §3.2). The
// app keeps the current one as a blob in IndexedDB so it shows offline.

const inflight = new Map<string, Promise<void>>()

async function fetchPhoto(db: SplittrDB, groupId: string, photo: string) {
  const key = `${groupId}:${photo}`
  if (!inflight.has(key)) {
    inflight.set(
      key,
      (async () => {
        const res = await fetch(`/api/groups/${groupId}/photo`, { credentials: 'same-origin' })
        if (!res.ok) return
        const blob = await res.blob()
        // Only keep it if it's still the group's current photo.
        if ((await db.groups.get(groupId))?.photo === photo) await db.photos.put({ group_id: groupId, photo, blob })
      })()
        .catch(() => {})
        .finally(() => inflight.delete(key)),
    )
  }
  return inflight.get(key)
}

/** Object URL of the group's photo, or null (none, or not cached offline). */
export function useGroupPhoto(group: Pick<Group, 'id' | 'photo'>): string | null {
  const { db } = useData()
  const cached = useLiveQuery(() => db.photos.get(group.id), [db, group.id])
  const blob = cached && cached.photo === group.photo ? cached.blob : null
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!group.photo) {
      if (cached) void db.photos.delete(group.id)
      return
    }
    if (!blob && navigator.onLine) void fetchPhoto(db, group.id, group.photo)
  }, [db, group.id, group.photo, blob, cached])
  useEffect(() => {
    if (!blob) {
      setUrl(null)
      return
    }
    const u = URL.createObjectURL(blob)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [blob])
  return group.photo ? url : null
}

const PHOTO_SIZE = 512

/** Centre-crops and downsizes an image to a 512px square JPEG. */
export async function resizePhoto(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file)
  const side = Math.min(bitmap.width, bitmap.height)
  const out = Math.min(PHOTO_SIZE, side)
  const canvas = document.createElement('canvas')
  canvas.width = out
  canvas.height = out
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, out, out)
  bitmap.close()
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not process the photo.'))), 'image/jpeg', 0.85),
  )
}

async function photoRequest(method: 'PUT' | 'DELETE', groupId: string, body?: Blob): Promise<Group> {
  let res: Response
  try {
    res = await fetch(`/api/groups/${groupId}/photo`, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'image/jpeg' } : undefined,
      body,
    })
  } catch {
    throw new ApiError(0, 'offline', "You're offline. Try again when you're connected.")
  }
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    const e = (data as { error?: { code?: string; message?: string } } | null)?.error
    throw new ApiError(res.status, e?.code ?? 'http_error', e?.message ?? 'Something went wrong.')
  }
  return data as Group
}

/** Uploads a new group photo (online only) and caches it locally. */
export async function uploadGroupPhoto(db: SplittrDB, groupId: string, file: Blob): Promise<void> {
  const blob = await resizePhoto(file)
  const group = await photoRequest('PUT', groupId, blob)
  await db.transaction('rw', [db.groups, db.members, db.outbox, db.photos, db.expenses, db.settlements], async () => {
    await reconcile(db, 'group', groupId, group)
    if (group.photo) await db.photos.put({ group_id: groupId, photo: group.photo, blob })
  })
}

export async function removeGroupPhoto(db: SplittrDB, groupId: string): Promise<void> {
  const group = await photoRequest('DELETE', groupId)
  await db.transaction('rw', [db.groups, db.members, db.outbox, db.photos, db.expenses, db.settlements], async () => {
    await reconcile(db, 'group', groupId, group)
    await db.photos.delete(groupId)
  })
}
