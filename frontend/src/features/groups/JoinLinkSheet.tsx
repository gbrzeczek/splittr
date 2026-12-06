import { useState, type FormEvent } from 'react'
import { useNavigate } from '../../lib/router'
import { Button, Sheet, TextField } from '../../components/ui'

/** Extracts an invite token from a pasted link (or a bare token). */
export function inviteTokenFrom(input: string): string | null {
  const s = input.trim()
  const m = s.match(/\/invite\/([A-Za-z0-9_-]{20,128})(?:[/?#]|$)/)
  if (m) return m[1]
  return /^[A-Za-z0-9_-]{20,128}$/.test(s) ? s : null
}

export function JoinLinkSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate()
  const [link, setLink] = useState('')
  const [error, setError] = useState<string>()

  const close = () => {
    setLink('')
    setError(undefined)
    onClose()
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const token = inviteTokenFrom(link)
    if (!token) {
      setError('Paste the whole invite link someone shared with you.')
      return
    }
    close()
    navigate(`/invite/${token}`)
  }

  return (
    <Sheet open={open} onClose={close} title="Join with link">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TextField
          label="Invite link"
          name="invite-link"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="https://…/invite/…"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          error={error}
          hint="Opening the link directly works too."
        />
        <Button type="submit" size="lg" disabled={!link.trim()}>
          Continue
        </Button>
      </form>
    </Sheet>
  )
}
