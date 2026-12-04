import { useState } from 'react'
import { ApiError } from '../../lib/api'

/** Maps API errors to a field error or a form-level message. */
export function useFieldErrors() {
  const [fields, setFields] = useState<Record<string, string>>({})
  const [form, setForm] = useState<string | null>(null)
  return {
    fields,
    form,
    clear() {
      setFields({})
      setForm(null)
    },
    set(e: unknown) {
      if (e instanceof ApiError && e.field) {
        setFields({ [e.field]: e.message })
        setForm(null)
      } else {
        setFields({})
        setForm(e instanceof Error ? e.message : 'Something went wrong.')
      }
    },
  }
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null
  return (
    <p role="alert" className="rounded-md bg-negative-soft px-3 py-2 text-subhead text-negative">
      {message}
    </p>
  )
}
