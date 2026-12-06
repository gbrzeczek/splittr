import type { ReactNode } from 'react'
import { Link } from '../../lib/router'

/** Shared frame for signed-out screens: brand header, then the form card. */
export function AuthLayout({ title, subtitle, children, footer }: {
  title: string
  subtitle?: string
  children: ReactNode
  footer?: ReactNode
}) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col pt-safe pb-safe">
      <div className="px-gutter pt-10 pb-6">
        <Link to="/sign-in" className="mb-6 inline-flex items-center gap-2 text-headline" aria-label="Splittr home">
          <img src="/icons/icon.svg" alt="" className="size-8 rounded-sm" />
          Splittr
        </Link>
        <h1 className="text-title-large">{title}</h1>
        {subtitle && <p className="mt-1 text-subhead text-muted">{subtitle}</p>}
      </div>
      <div className="mx-gutter rounded-lg bg-surface p-4">{children}</div>
      {footer && <div className="mt-6 flex flex-col items-center gap-1 px-gutter">{footer}</div>}
    </main>
  )
}
