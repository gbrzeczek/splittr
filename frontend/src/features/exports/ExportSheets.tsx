import { Download, Share } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button, Sheet, useToast } from '../../components/ui'
import { useData } from '../../db/DataProvider'
import type { SplittrDB } from '../../db/database'
import type { Category } from '../../db/types'
import { formatTripRange, todayISO } from '../../lib/dates'
import { userLocale } from '../../lib/locale'
import { canShare, downloadFile, shareFile, slug } from '../../lib/share'
import { computeLedgers } from '../groups/balance'
import type { GroupDetail } from '../groups/queries'
import { categoryViews } from '../expenses/categories'
import type { GroupLedger } from '../expenses/queries'
import { summarize } from '../summaries/summary'
import { buildCsv } from './csv'
import { renderCard, type CardTransfer } from './card'
import { avatarSeed } from '../../lib/avatar'

const fileDate = () => todayISO()

/** Loads everything an export needs straight from the local database. */
async function snapshot(db: SplittrDB, groupId: string): Promise<GroupLedger & { custom: Category[] }> {
  const [expenses, settlements, attachments, recurring, custom] = await Promise.all([
    db.expenses.where('group_id').equals(groupId).toArray(),
    db.settlements.where('group_id').equals(groupId).toArray(),
    db.attachments.where('group_id').equals(groupId).toArray(),
    db.recurring.where('group_id').equals(groupId).toArray(),
    db.categories.where('group_id').equals(groupId).toArray(),
  ])
  return { expenses, settlements, attachments, recurring, custom }
}

/** Exports the group as CSV: shares the file, or downloads it. Offline-safe. */
export async function exportCsv(db: SplittrDB, detail: GroupDetail): Promise<string> {
  const l = await snapshot(db, detail.group.id)
  const csv = buildCsv({ members: detail.members, expenses: l.expenses, settlements: l.settlements, categories: categoryViews(l.custom) })
  const file = new File([csv], `splittr-${slug(detail.group.name)}-${fileDate()}.csv`, { type: 'text/csv' })
  const r = await shareFile(file, detail.group.name)
  return r === 'shared' ? 'Spreadsheet shared' : r === 'downloaded' ? 'Spreadsheet saved' : ''
}

/**
 * Previews the PNG summary card and shares it (Web Share API with files)
 * or saves it. The image is made on the device, so this works offline.
 */
export function SummaryCardSheet({ open, onClose, detail }: { open: boolean; onClose: () => void; detail: GroupDetail }) {
  const { db } = useData()
  const toast = useToast()
  const [file, setFile] = useState<File | null>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { group, members, me } = detail

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setFile(null)
    setError(null)
    void (async () => {
      try {
        const l = await snapshot(db, group.id)
        const memberIds = members.filter((m) => m.deleted_at === null).map((m) => m.id)
        const summaries = summarize({ expenses: l.expenses, settlements: l.settlements, memberIds, me: me.id, group })
        const ledgers = computeLedgers(memberIds, l.expenses, l.settlements) ?? []
        // Real names: the image is shared with others, so no "You".
        const person = (id: string) => {
          const m = members.find((x) => x.id === id)
          return { seed: m ? avatarSeed(m) : id, name: m?.display_name ?? 'Someone' }
        }
        const transfers: CardTransfer[] = ledgers.flatMap((c) => c.transfers.map((t) => ({ from: person(t.from), to: person(t.to), amount: t.amount, currency: c.currency })))
        const cached = await db.photos.get(group.id)
        const photo = group.photo && cached?.photo === group.photo ? cached.blob : null
        const locale = userLocale()
        const f = await renderCard(
          {
            groupName: group.name,
            groupId: group.id,
            dates: group.kind === 'trip' ? formatTripRange(group.trip_start_date, group.trip_end_date, locale) : '',
            photo,
            summaries,
            transfers,
            categories: categoryViews(l.custom),
            locale,
            exportedOn: new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date()),
          },
          `splittr-${slug(group.name)}-${fileDate()}.png`,
        )
        if (!cancelled) setFile(f)
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not make the image.')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open, db, group, members, me.id])

  useEffect(() => {
    if (!file) {
      setUrl(null)
      return
    }
    const u = URL.createObjectURL(file)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [file])

  const share = async () => {
    if (!file) return
    const r = await shareFile(file, group.name)
    if (r === 'downloaded') toast({ message: 'Image saved' })
  }
  const sharable = canShare()
  return (
    <Sheet open={open} onClose={onClose} title="Summary card" detent="large">
      <div className="flex flex-col gap-4">
        <div className="mx-auto aspect-[4/5] w-full max-w-sm overflow-hidden rounded-lg bg-surface-2">
          {url ? (
            <img src={url} alt={`Summary card of ${group.name}`} className="size-full object-contain" />
          ) : (
            <p className="flex size-full items-center justify-center p-4 text-center text-subhead text-muted">{error ?? 'Making the card…'}</p>
          )}
        </div>
        <p className="text-caption text-muted">Totals, what you spent, who pays whom and spending by category. Your private budget is never included.</p>
        {sharable && (
          <Button variant="secondary" disabled={!file} icon={<Download size={20} strokeWidth={1.75} aria-hidden />} onClick={() => file && downloadFile(file)}>
            Save image
          </Button>
        )}
        <Button size="lg" disabled={!file} icon={sharable ? <Share size={20} strokeWidth={1.75} aria-hidden /> : <Download size={20} strokeWidth={1.75} aria-hidden />} onClick={() => void (sharable ? share() : file && downloadFile(file))}>
          {sharable ? 'Share' : 'Save image'}
        </Button>
      </div>
    </Sheet>
  )
}
