import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

/** Centred empty state (DESIGN.md §7.18). */
export function EmptyState({ icon: Icon, title, subtitle, action }: {
  icon: LucideIcon
  title: string
  subtitle: string
  action?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center px-8 py-12 text-center">
      <Icon size={48} strokeWidth={1.75} className="text-muted" aria-hidden />
      <h2 className="mt-4 text-title">{title}</h2>
      <p className="mt-1 text-subhead text-muted">{subtitle}</p>
      {action && <div className="mt-6 flex w-full max-w-xs flex-col items-stretch gap-2">{action}</div>}
    </div>
  )
}
