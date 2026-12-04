// Where to go after signing in, e.g. back to an invite link. Kept in
// sessionStorage (never in a URL), and only same-app paths are accepted.
// Both the signed-out route guard and the sign-in screens read it, so it is
// only cleared by the destination screen.

const KEY = 'splittr.next'

export function setReturnPath(path: string) {
  try {
    sessionStorage.setItem(KEY, path)
  } catch {
    // storage unavailable
  }
}

/** The stored path, or '/'. */
export function returnPath(): string {
  try {
    const p = sessionStorage.getItem(KEY)
    if (p && p.startsWith('/') && !p.startsWith('//')) return p
  } catch {
    // storage unavailable
  }
  return '/'
}

export function clearReturnPath() {
  try {
    sessionStorage.removeItem(KEY)
  } catch {
    // storage unavailable
  }
}

/** If the pending post-sign-in return path is an invite link, returns its token. */
export function inviteTokenFromReturnPath(): string | null {
  const m = /^\/invite\/([A-Za-z0-9_-]{1,128})$/.exec(returnPath())
  return m ? m[1] : null
}
