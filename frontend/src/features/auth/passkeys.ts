import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { api, type Me, type Passkey } from '../../lib/api'

export const passkeysSupported = () => browserSupportsWebAuthn()

/** True when the user dismissed the browser's passkey prompt. */
export function isCancelled(e: unknown): boolean {
  return e instanceof Error && (e.name === 'NotAllowedError' || e.name === 'AbortError')
}

async function postRaw<T>(path: string, body: unknown): Promise<T> {
  return api<T>('POST', path, body)
}

export async function signInWithPasskey(): Promise<Me> {
  const opts = await api<{ publicKey: Parameters<typeof startAuthentication>[0]['optionsJSON'] }>('POST', '/api/auth/passkeys/login/begin')
  const assertion = await startAuthentication({ optionsJSON: opts.publicKey })
  return postRaw<Me>('/api/auth/passkeys/login/finish', assertion)
}

export function defaultPasskeyName(ua = navigator.userAgent): string {
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad'
  if (/Android/.test(ua)) return 'Android'
  if (/Macintosh/.test(ua)) return 'Mac'
  if (/Windows/.test(ua)) return 'Windows'
  if (/Linux/.test(ua)) return 'Linux'
  return 'Passkey'
}

export async function addPasskey(name = defaultPasskeyName()): Promise<Passkey> {
  const opts = await api<{ publicKey: Parameters<typeof startRegistration>[0]['optionsJSON'] }>('POST', '/api/auth/passkeys/register/begin')
  const attestation = await startRegistration({ optionsJSON: opts.publicKey })
  return postRaw<Passkey>(`/api/auth/passkeys/register/finish?name=${encodeURIComponent(name)}`, attestation)
}
