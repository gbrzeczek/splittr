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

/**
 * Shares a file through the system share sheet (Web Share API level 2,
 * `navigator.share({ files })`), falling back to a download. Works offline:
 * the file is made on the device. Resolves 'shared', 'downloaded' or
 * 'cancelled'.
 */
export async function shareFile(file: File, title: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean }
  if (canShare() && nav.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title })
      return 'shared'
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled'
      // Anything else (e.g. NotAllowedError without a fresh tap): download.
    }
  }
  downloadFile(file)
  return 'downloaded'
}

/** Saves a file with a temporary object URL and an <a download>. */
export function downloadFile(file: File) {
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = file.name
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

/** "lisbon-2026" style slug for file names. */
export function slug(s: string): string {
  return (
    s
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'group'
  )
}
