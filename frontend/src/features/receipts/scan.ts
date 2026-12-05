import { useEffect, useState } from 'react'
import type { ItemType } from '../../db/types'
import { uuidv7 } from '../../db/uuid'
import { ApiError, api } from '../../lib/api'
import { amountInput } from '../../lib/money'
import type { Draft, ItemDraft } from '../expenses/draft'

export interface ScannedItem {
  name: string
  amount_minor: number
  item_type: ItemType
  quantity: number
}

export interface ScannedReceipt {
  title: string
  date?: string
  currency: string
  total_minor: number
  items: ScannedItem[]
  raw_lines: string[]
}

const OCR_CACHE_KEY = 'splittr.ocrEnabled'
let cachedEnabled: boolean | null = null

function readCached(): boolean {
  try {
    const v = localStorage.getItem(OCR_CACHE_KEY)
    if (v === '0') return false
    if (v === '1') return true
  } catch {
    // storage unavailable
  }
  return true
}

/**
 * Checks whether receipt OCR is enabled on the server. Defaults to true while
 * offline or loading so the offline snap-and-attach flow stays reachable.
 */
export function useOcrEnabled(): boolean {
  const [enabled, setEnabled] = useState<boolean>(() => cachedEnabled ?? readCached())
  useEffect(() => {
    if (cachedEnabled !== null) return
    let cancelled = false
    void api<{ enabled: boolean }>('GET', '/api/ocr/config')
      .then((res) => {
        cachedEnabled = !!res.enabled
        try {
          localStorage.setItem(OCR_CACHE_KEY, res.enabled ? '1' : '0')
        } catch {
          // ignore
        }
        if (!cancelled) setEnabled(!!res.enabled)
      })
      .catch(() => {
        // Stay calm while offline: keep cached/default value.
      })
    return () => {
      cancelled = true
    }
  }, [])
  return enabled
}

/** Uploads a compressed receipt photo to the server's on-demand OCR endpoint. */
export async function scanReceiptBlob(groupId: string, blob: Blob, currency: string): Promise<ScannedReceipt> {
  const q = currency ? `?currency=${encodeURIComponent(currency)}` : ''
  let res: Response
  try {
    res = await fetch(`/api/groups/${encodeURIComponent(groupId)}/ocr/scan${q}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': blob.type || 'image/jpeg' },
      body: blob,
    })
  } catch {
    throw new ApiError(0, 'offline', "You're offline. Save the expense with the photo attached, then tap Scan items when you're connected.")
  }
  let data: unknown = null
  try {
    data = await res.json()
  } catch {
    // non-JSON
  }
  if (!res.ok) {
    const e = (data as { error?: { code?: string; message?: string } } | null)?.error
    throw new ApiError(res.status, e?.code ?? 'http_error', e?.message ?? 'Could not scan this receipt.')
  }
  return data as ScannedReceipt
}

/** Scans an already-attached receipt photo stored on the server. */
export async function scanReceiptAttachment(groupId: string, attachmentId: string, currency: string): Promise<ScannedReceipt> {
  const q = currency ? `?currency=${encodeURIComponent(currency)}` : ''
  return api<ScannedReceipt>('POST', `/api/groups/${encodeURIComponent(groupId)}/attachments/${encodeURIComponent(attachmentId)}/scan${q}`)
}

/**
 * Merges a scanned receipt into an expense draft, switching to itemized mode
 * so the user can tap member avatar chips (and hold for quantities).
 */
export function applyScannedReceipt(draft: Draft, scan: ScannedReceipt, locale?: string): Draft {
  const currency = /^[A-Z]{3}$/.test(scan.currency) ? scan.currency : draft.currency
  const currencyChanged = currency !== draft.currency

  const memberIds = Object.keys(draft.shares)
  const soloId = memberIds.length === 1 ? memberIds[0] : null
  const items: ItemDraft[] = scan.items.map((it) => ({
    id: uuidv7(),
    name: it.name,
    amount: amountInput(it.amount_minor, currency, locale),
    type: it.item_type,
    members: it.item_type === 'item' && soloId ? { [soloId]: 1 } : {},
    hintQty: it.item_type === 'item' && it.quantity > 1 ? it.quantity : undefined,
  }))

  // Sum extracted items + tax + tip - discount; fall back to detected total.
  let computed = 0
  for (const it of scan.items) {
    computed += it.item_type === 'discount' ? -it.amount_minor : it.amount_minor
  }
  const totalMinor = computed > 0 ? computed : scan.total_minor > 0 ? scan.total_minor : 0

  return {
    ...draft,
    title: draft.title.trim() ? draft.title : (scan.title || draft.title),
    date: scan.date && /^\d{4}-\d{2}-\d{2}$/.test(scan.date) ? scan.date : draft.date,
    currency,
    rate: currencyChanged ? '' : draft.rate,
    rateEdited: currencyChanged ? false : draft.rateEdited,
    amount: totalMinor > 0 ? amountInput(totalMinor, currency, locale) : draft.amount,
    shareMode: 'items',
    items: items.length > 0 ? items : [{ id: uuidv7(), name: '', amount: '', type: 'item', members: {} }],
  }
}
