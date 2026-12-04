import { ChevronLeft } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { cx } from './cx'

/**
 * Top navigation (DESIGN.md §6.3): a fixed compact bar with back link and
 * trailing actions above a large title. On root screens without a back link,
 * trailing actions sit inline with the large title and move into the collapsed
 * glass bar on scroll.
 */
export function NavBar({ title, back, trailing, subtitle }: {
  title: string
  back?: { to: string; label: string }
  trailing?: ReactNode
  subtitle?: ReactNode
}) {
  const header = useRef<HTMLElement>(null)
  const sentinel = useRef<HTMLHeadingElement>(null)
  const [collapsed, setCollapsed] = useState(false)
  const inlineTrailing = !back && trailing !== undefined && trailing !== null

  useEffect(() => {
    const check = () => {
      const h = header.current
      const s = sentinel.current
      if (!h || !s) return
      setCollapsed(window.scrollY > 0 && s.getBoundingClientRect().bottom <= h.getBoundingClientRect().bottom)
    }
    check()
    window.addEventListener('scroll', check, { passive: true })
    window.addEventListener('resize', check, { passive: true })
    return () => {
      window.removeEventListener('scroll', check)
      window.removeEventListener('resize', check)
    }
  }, [title])

  return (
    <>
      <header
        ref={header}
        className={cx(
          'fixed inset-x-0 top-0 z-30 pt-navbar transition-[opacity,background-color] duration-200',
          collapsed ? 'glass-bar opacity-100' : back ? 'bg-bg opacity-100' : 'pointer-events-none opacity-0',
        )}
        aria-hidden={!back && !collapsed}
      >
        <div className="mx-auto grid h-11 w-full max-w-2xl grid-cols-[1fr_auto_1fr] items-center px-gutter">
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
          <div className="flex items-center gap-2 justify-self-end">{!inlineTrailing || collapsed ? trailing : null}</div>
        </div>
      </header>
      <div className={cx('px-gutter pb-4', back ? 'pt-navbar-offset' : 'pt-navbar-title')}>
        {inlineTrailing ? (
          <div className="flex items-center justify-between gap-3">
            <h1 ref={sentinel} className="min-w-0 text-title-large">
              {title}
            </h1>
            <div className="flex shrink-0 items-center gap-2">{trailing}</div>
          </div>
        ) : (
          <h1 ref={sentinel} className="text-title-large">
            {title}
          </h1>
        )}
        {subtitle && <p className="mt-0.5 text-subhead text-muted">{subtitle}</p>}
      </div>
    </>
  )
}
