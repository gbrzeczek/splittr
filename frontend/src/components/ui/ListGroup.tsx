import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { Link } from '../../lib/router'
import { cx } from './cx'

/** Inset grouped list with an optional section header (DESIGN.md §7.5). */
export function ListGroup({ id, header, trailing, footer, children, className }: {
  id?: string
  header?: ReactNode
  trailing?: ReactNode
  footer?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section id={id} className={cx('mx-gutter', className)}>
      {header && (
        <div className="mb-2 flex items-baseline justify-between px-4">
          <h2 className="text-label text-muted">{header}</h2>
          {trailing && <span className="text-label text-muted">{trailing}</span>}
        </div>
      )}
      <div className="overflow-hidden rounded-lg bg-surface">{children}</div>
      {footer && <p className="mt-2 px-4 text-caption text-muted">{footer}</p>}
    </section>
  )
}

interface ListRowProps {
  leading?: ReactNode
  /** Width of the leading slot in px, used to inset the divider (iOS style). */
  leadingWidth?: number
  title: ReactNode
  subtitle?: ReactNode
  trailing?: ReactNode
  chevron?: boolean
  to?: string
  /** Optional warmup callback fired on pointer-down, hover or focus for links. */
  onPrefetch?: () => void
  onClick?: () => void
  className?: string
  destructive?: boolean
}

/** One row in a ListGroup (DESIGN.md §4.1, §7.6). */
export function ListRow({ leading, leadingWidth = 0, title, subtitle, trailing, chevron, to, onPrefetch, onClick, className, destructive }: ListRowProps) {
  const inset = leading ? 16 + leadingWidth + 12 : 16
  const body = (
    <>
      {leading && <span className="flex shrink-0 items-center">{leading}</span>}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cx('truncate text-body-strong', destructive && 'text-negative')}>{title}</span>
        {subtitle && <span className="truncate text-subhead text-muted">{subtitle}</span>}
      </span>
      {trailing && <span className="flex shrink-0 items-center gap-2 text-right">{trailing}</span>}
      {chevron && <ChevronRight size={20} strokeWidth={1.75} className="shrink-0 text-muted" aria-hidden />}
    </>
  )
  const cls = cx(
    'relative flex w-full items-center gap-3 px-4 py-3 text-left',
    subtitle ? 'min-h-14' : 'min-h-11',
    'not-first:before:absolute not-first:before:top-0 not-first:before:right-0 not-first:before:h-px not-first:before:bg-border',
    'not-first:before:left-(--divider-inset) not-first:before:content-[""]',
    (to || onClick) && 'pressed:bg-surface-2 transition-[background-color] duration-150',
    className,
  )
  const style = { '--divider-inset': `${inset}px` } as React.CSSProperties
  if (to) {
    return (
      <Link
        to={to}
        draggable={false}
        className={cls}
        style={style}
        onPointerDown={onPrefetch}
        onMouseEnter={onPrefetch}
        onFocus={onPrefetch}
      >
        {body}
      </Link>
    )
  }
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={cls} style={style}>
        {body}
      </button>
    )
  }
  return (
    <div className={cls} style={style}>
      {body}
    </div>
  )
}
