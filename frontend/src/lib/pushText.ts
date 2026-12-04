// Notification text from a Web Push payload (backend/internal/push). The
// server sends data, not prose, so the device words it and formats money in
// its own locale. Used by the service worker.

import { formatAmount } from './money'

export interface PushPayload {
  kind: 'expense.create' | 'expense.update' | 'settlement.create'
  group_id: string
  group_name: string
  /** '' = Splittr itself (a recurring expense). */
  actor: string
  title?: string
  amount_minor: number
  currency: string
  share_minor?: number
  share_currency?: string
  /** Absent when it's the recipient. */
  from?: string
  to?: string
  url: string
  tag: string
}

export function notificationText(p: PushPayload, locale?: string): { title: string; body: string } {
  const money = (minor: number, cur: string) => formatAmount(minor, cur, { locale }).text
  const actor = p.actor || 'Splittr'
  let body: string
  if (p.kind === 'settlement.create') {
    const from = p.from || 'You'
    const to = p.to || 'you'
    body = `${from} paid ${to} ${money(p.amount_minor, p.currency)}`
    if (p.title) body += ` · ${p.title}`
    if (p.actor && p.actor !== p.from) body += ` (recorded by ${p.actor})`
  } else {
    body = `${actor} ${p.kind === 'expense.update' ? 'edited' : 'added'} ${p.title || 'an expense'} · ${money(p.amount_minor, p.currency)}`
    if (p.share_minor !== undefined && p.share_minor !== 0) body += ` · your share ${money(p.share_minor, p.share_currency || p.currency)}`
  }
  return { title: p.group_name, body }
}
