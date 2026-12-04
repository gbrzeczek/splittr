/** Copies text; resolves false when the clipboard is unavailable. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export function canShare(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function'
}

/** Opens the system share sheet; resolves false if cancelled or unsupported. */
export async function shareLink(title: string, url: string): Promise<boolean> {
  if (!canShare()) return false
  try {
    await navigator.share({ title, url })
    return true
  } catch {
    return false
  }
}
