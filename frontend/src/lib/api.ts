// Minimal JSON client for the Go API. Network failures surface as
// ApiError with code 'offline' so screens can stay calm when offline.

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly field?: string
  constructor(status: number, code: string, message: string, field?: string) {
    super(message)
    this.status = status
    this.code = code
    this.field = field
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, 'offline', "You're offline. Try again when you're connected.")
  }
  if (res.status === 204) return undefined as T
  let data: unknown = null
  try {
    data = await res.json()
  } catch {
    // empty or non-JSON body
  }
  if (!res.ok) {
    const e = (data as { error?: { code?: string; message?: string; field?: string } } | null)?.error
    throw new ApiError(res.status, e?.code ?? 'http_error', e?.message ?? 'Something went wrong.', e?.field)
  }
  return data as T
}

export interface Me {
  id: string
  username: string
  email: string | null
  name: string
  default_currency: string
  has_password: boolean
  created_at: number
  /** Shown to members of my groups next to settle-up suggestions. */
  payment_info?: Array<{ label: string; value: string }>
  /** True on registration responses when an account-level invite was consumed. */
  app_invite_used?: boolean
}

export interface Passkey {
  id: string
  name: string
  created_at: number
  last_used_at: number | null
}
