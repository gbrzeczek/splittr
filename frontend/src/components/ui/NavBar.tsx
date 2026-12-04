import { ChevronLeft } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { cx } from './cx'

/**
 * Top navigation (DESIGN.md §6.3): a compact bar with back link and trailing
 * actions above a large title. When the large title scrolls away, the bar
 * becomes glass and shows the title inline.
 */
export function NavBar({ title, back, trailing, subtitle }: {
  title: string
  back?: { to: string; label: string }
  trailing?: ReactNode
  subtitle?: ReactNode
}) {
  const sentinel = useRef<HTMLHeadingElement>(null)
  const [collapsed, setCollapsed] = useState(false)
  useEffect(() => {
    const el = sentinel.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(([e]) => setCollapsed(!e.isIntersecting), { rootMargin: '-44px 0px 0px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [])
  return (
    <>
      <header className={cx('sticky top-0 z-30 pt-safe transition-colors duration-200', collapsed && 'glass-bar')}>
        <div className="grid h-11 grid-cols-[1fr_auto_1fr] items-center px-gutter">
          <div className="justify-self-start">
            {back && (
              <Link to={back.to} className="-ml-2 flex min-h-11 items-center pr-2 text-body text-accent">
                <ChevronLeft size={24} strokeWidth={1.75} aria-hidden />
                {back.label}
              </Link>
            )}
          </div>
          <span
            className={cx('truncate text-headline transition-opacity duration-200', collapsed ? 'opacity-100' : 'opacity-0')}
            aria-hidden={!collapsed}
          >
            {title}
          </span>
          <div className="flex items-center gap-2 justify-self-end">{trailing}</div>
        </div>
      </header>
      <div className="px-gutter pt-1 pb-4">
        <h1 ref={sentinel} className="text-title-large">
          {title}
        </h1>
        {subtitle && <p className="mt-0.5 text-subhead text-muted">{subtitle}</p>}
      </div>
    </>
  )
}
