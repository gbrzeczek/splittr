import { ChevronLeft } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Link } from '../../lib/router'
import { cx } from './cx'

/**
 * Top navigation (DESIGN.md §6.3): a fixed compact bar with back link and
 * trailing actions above a large title. On root screens without a back link,
 * trailing actions sit inline with the large title and move into the collapsed
 * glass bar on scroll.
 */
export function NavBar({ title, leading, compactLeading, back, trailing, subtitle, titleClassName }: {
  title: string
  /** Optional leading visual beside the large title (e.g. group miniature). */
  leading?: ReactNode
  /** Optional compact visual beside the title in the collapsed bar. */
  compactLeading?: ReactNode
  back?: { to: string; label: string }
  trailing?: ReactNode
  subtitle?: ReactNode
  /** Optional animation/layout class for the non-fixed large title block. */
  titleClassName?: string
}) {
  const header = useRef<HTMLElement>(null)
  const sentinel = useRef<HTMLHeadingElement>(null)
  const [collapsed, setCollapsed] = useState(false)
  const inlineTrailing = !back && trailing !== undefined && trailing !== null
  const hasLeading = leading !== undefined && leading !== null && leading !== false
  const hasCompactLeading = compactLeading !== undefined && compactLeading !== null && compactLeading !== false

  // Scroll-linked like UINavigationBar: as the large title slides under the
  // bar, the glass background and the inline title fade in with it (written
  // straight to a CSS variable, no re-render per frame).
  useEffect(() => {
    let frame = 0
    const check = () => {
      frame = 0
      const h = header.current
      const s = sentinel.current
      // A frozen page (sheet open, back swipe) reports a scroll it isn't doing.
      if (!h || !s || document.documentElement.dataset.frozen !== undefined) return
      const y = window.scrollY
      const barBottom = h.getBoundingClientRect().bottom
      const titleBottom = s.getBoundingClientRect().bottom + y
      const end = Math.max(1, titleBottom - barBottom + 8)
      const start = Math.max(0, end - 32)
      const p = y <= 0 ? 0 : Math.max(0, Math.min(1, (y - start) / (end - start)))
      h.style.setProperty('--nav-p', p.toFixed(3))
      setCollapsed(p >= 0.6)
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(check)
    }
    check()
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
    }
  }, [title])

  return (
    <>
      <header
        ref={header}
        className={cx('fixed inset-x-0 top-0 z-30 pt-navbar', !back && !collapsed && 'pointer-events-none')}
        style={{ '--nav-p': 0 } as CSSProperties}
        aria-hidden={!back && !collapsed}
      >
        {back && <div aria-hidden className="absolute inset-0 -z-10 bg-bg" style={{ opacity: 'calc(1 - var(--nav-p))' }} />}
        <div aria-hidden className="glass-bar absolute inset-0 -z-10" style={{ opacity: 'var(--nav-p)' }} />
        <div className="mx-auto grid h-11 w-full max-w-2xl grid-cols-[1fr_auto_1fr] items-center px-gutter">
          <div className="justify-self-start">
            {back && (
              <Link to={back.to} back className="-ml-2 flex min-h-11 items-center pr-2 text-body text-link">
                <ChevronLeft size={24} strokeWidth={1.75} aria-hidden />
                {back.label}
              </Link>
            )}
          </div>
          {hasCompactLeading ? (
            <span className="flex min-w-0 items-center gap-2 text-headline" style={{ opacity: 'var(--nav-p)' }} aria-hidden={!collapsed}>
              {compactLeading}
              <span className="truncate">{title}</span>
            </span>
          ) : (
            <span className="truncate text-headline" style={{ opacity: 'var(--nav-p)' }} aria-hidden={!collapsed}>
              {title}
            </span>
          )}
          <div className="flex items-center gap-2 justify-self-end">{!inlineTrailing || collapsed ? trailing : null}</div>
        </div>
      </header>
      <div data-ptr className={cx('px-gutter pb-4', back ? 'pt-navbar-offset' : 'pt-navbar-title', titleClassName)}>
        {inlineTrailing ? (
          hasLeading ? (
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                {leading}
                <div className="min-w-0">
                  <h1 ref={sentinel} data-ptr-title className="origin-left text-title-large">
                    {title}
                  </h1>
                  {subtitle && <p className="mt-0.5 text-subhead text-muted">{subtitle}</p>}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">{trailing}</div>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-3">
                <h1 ref={sentinel} data-ptr-title className="min-w-0 origin-left text-title-large">
                  {title}
                </h1>
                <div className="flex shrink-0 items-center gap-2">{trailing}</div>
              </div>
              {subtitle && <p className="mt-0.5 text-subhead text-muted">{subtitle}</p>}
            </>
          )
        ) : hasLeading ? (
          <div className="flex items-center gap-3">
            {leading}
            <div className="min-w-0 flex-1">
              <h1 ref={sentinel} data-ptr-title className="origin-left text-title-large">
                {title}
              </h1>
              {subtitle && <p className="mt-0.5 text-subhead text-muted">{subtitle}</p>}
            </div>
          </div>
        ) : (
          <>
            <h1 ref={sentinel} data-ptr-title className="origin-left text-title-large">
              {title}
            </h1>
            {subtitle && <p className="mt-0.5 text-subhead text-muted">{subtitle}</p>}
          </>
        )}
      </div>
    </>
  )
}
