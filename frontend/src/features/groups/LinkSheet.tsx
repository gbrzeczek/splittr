import { Copy, Share } from 'lucide-react'
import { Button, Sheet, TextField, useToast } from '../../components/ui'
import { canShare, copyText, shareLink } from '../../lib/share'

/**
 * Shows a freshly created secret link once (only its hash is stored, so it
 * can't be shown again later) with copy and share actions.
 */
export function LinkSheet({ open, onClose, title, label, url, note, shareTitle }: {
  open: boolean
  onClose: () => void
  title: string
  label: string
  url: string
  note: string
  shareTitle: string
}) {
  const toast = useToast()
  const copy = async () => toast({ message: (await copyText(url)) ? 'Link copied' : 'Select the link and copy it.' })
  return (
    <Sheet open={open} onClose={onClose} title={title}>
      <div className="flex flex-col gap-4">
        <TextField label={label} readOnly value={url} onFocus={(e) => e.currentTarget.select()} hint={note} />
        <p className="text-caption text-muted">Save or send it now: for your security, Splittr can't show this link again.</p>
        {canShare() ? (
          <>
            <Button variant="secondary" icon={<Copy size={20} strokeWidth={1.75} aria-hidden />} onClick={copy}>
              Copy link
            </Button>
            <Button size="lg" icon={<Share size={20} strokeWidth={1.75} aria-hidden />} onClick={() => void shareLink(shareTitle, url)}>
              Share
            </Button>
          </>
        ) : (
          <Button size="lg" icon={<Copy size={20} strokeWidth={1.75} aria-hidden />} onClick={copy}>
            Copy link
          </Button>
        )}
      </div>
    </Sheet>
  )
}
