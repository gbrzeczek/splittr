import type { Draft } from './draft'

// iOS evicts backgrounded home-screen apps without warning: switch to the
// banking app to check an amount, come back, and the page reloads. The open
// expense editor is saved on every change and reopened on the next launch
// (DESIGN.md §7.12). Photos aren't kept (blobs), only the form.

const KEY = 'splittr.expenseDraft'
/** Older drafts are dropped rather than resurrected days later. */
const MAX_AGE_MS = 6 * 60 * 60 * 1000

export interface StoredDraft {
  groupId: string
  /** The expense being edited, or null for a new one. */
  editingId: string | null
  draft: Draft
  /** The untouched draft (for the "discard changes?" comparison). */
  initial: string
  full: boolean
  t: number
}

export function saveDraft(d: Omit<StoredDraft, 't'>) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...d, t: Date.now() } satisfies StoredDraft))
  } catch {
    // Storage full or unavailable: the draft just isn't resumable.
  }
}

export function loadDraft(groupId: string, now = Date.now()): StoredDraft | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return null
    const d = JSON.parse(raw) as StoredDraft
    if (d.groupId !== groupId || now - d.t > MAX_AGE_MS || !d.draft || typeof d.initial !== 'string') return null
    return d
  } catch {
    return null
  }
}

export function clearDraft() {
  try {
    localStorage.removeItem(KEY)
  } catch {
    // ignore
  }
}
