import { ArrowLeftRight, ChartColumn, Ellipsis, Plus, ReceiptText, type LucideIcon } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { NavLink, useLocation } from '../../lib/router'
import { chrome, useAnySheetOpen } from '../../lib/chrome'
import { haptic, prefersReducedMotion } from '../../lib/platform'
import { cx } from './cx'

export interface Tab {
  to: string
  label: string
  icon: LucideIcon
  /** Optional warmup callback fired on pointer-down, hover or focus. */
  onPrefetch?: () => void
}

/** Default group tabs (DESIGN.md §5, §6.1). */
export const groupTabs = (base: string): Tab[] => [
  { to: `${base}/expenses`, label: 'Expenses', icon: ReceiptText },
  { to: `${base}/balances`, label: 'Balances', icon: ArrowLeftRight },
  { to: `${base}/charts`, label: 'Charts', icon: ChartColumn },
  { to: `${base}/more`, label: 'More', icon: Ellipsis },
]

/**
 * Floating glass tab bar: Expenses · Balances · [+] · Charts · More. Without
 * `onAdd` (Guest View) the centre slot is omitted. The active capsule glides
 * between tabs via GPU-composited `translate3d` with spring easing.
 */
export function TabBar({ tabs, onAdd, onAddPrefetch }: { tabs: Tab[]; onAdd?: () => void; onAddPrefetch?: () => void }) {
  const { pathname } = useLocation()
  const navRef = useRef<HTMLElement>(null)
  const pillRef = useRef<HTMLSpanElement>(null)
  const positionedRef = useRef(false)

  useEffect(() => {
    chrome.tabBarMounted()
    return () => chrome.tabBarUnmounted()
  }, [])

  const syncPill = (animate: boolean) => {
    const nav = navRef.current
    const pill = pillRef.current
    if (!nav || !pill) return
    const active = nav.querySelector<HTMLElement>('[aria-current="page"]')
    if (!active || active.offsetWidth === 0) {
      delete nav.dataset.pill
      return
    }
    const shouldAnimate = animate && positionedRef.current && !prefersReducedMotion()
    pill.style.transition = shouldAnimate ? 'transform 280ms var(--ease-spring)' : 'none'
    pill.style.width = `${active.offsetWidth}px`
    pill.style.transform = `translate3d(${active.offsetLeft}px, 0, 0)`
    nav.dataset.pill = 'ready'
    positionedRef.current = true
  }

  useLayoutEffect(() => {
    syncPill(true)
  }, [pathname, tabs.length, Boolean(onAdd)])

  useEffect(() => {
    const nav = navRef.current
    if (!nav || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => syncPill(false))
    ro.observe(nav)
    return () => ro.disconnect()
  }, [])

  const left = tabs.slice(0, 2)
  const right = tabs.slice(2)
  return (
    <nav
      ref={navRef}
      data-press-instant
      aria-label="Group"
      className="group glass fixed z-40 grid h-(--tabbar-h) items-stretch rounded-full p-[5px]"
      style={{
        left: 'max(12px, calc(env(safe-area-inset-left) + 12px))',
        right: 'max(12px, calc(env(safe-area-inset-right) + 12px))',
        bottom: 'var(--tabbar-bottom)',
        gridTemplateColumns: onAdd ? '1fr 1fr 56px 1fr 1fr' : '1fr 1fr 1fr 1fr',
        transform: 'translate3d(0, 0, 0)',
      }}
    >
      <span
        ref={pillRef}
        aria-hidden
        className="pointer-events-none absolute top-[5px] bottom-[5px] left-0 z-0 glass-pill rounded-full opacity-0 group-data-[pill=ready]:opacity-100 will-change-transform"
      />
      {left.map((t) => (
        <TabLink key={t.to} tab={t} />
      ))}
      {onAdd && <AddButton onClick={onAdd} onPrefetch={onAddPrefetch} />}
      {right.map((t) => (
        <TabLink key={t.to} tab={t} />
      ))}
    </nav>
  )
}

function TabLink({ tab }: { tab: Tab }) {
  const Icon = tab.icon
  const { pathname } = useLocation()
  const current = pathname === tab.to || pathname.startsWith(`${tab.to}/`)
  return (
    <NavLink
      to={tab.to}
      replace
      onClick={(e) => {
        // Tapping the tab you're on scrolls it back to the top, as on iOS.
        if (current && !e.metaKey && !e.ctrlKey) {
          e.preventDefault()
          window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
          return
        }
        haptic.tick()
      }}
      onPointerDown={tab.onPrefetch}
      onMouseEnter={tab.onPrefetch}
      onFocus={tab.onPrefetch}
      className={({ isActive }) =>
        cx(
          'relative z-10 flex flex-col items-center justify-center gap-0.5 rounded-full text-tab transition-[color,transform] duration-200 pressed:scale-[0.94] motion-reduce:pressed:scale-100',
          isActive
            ? 'font-semibold text-accent group-not-data-[pill=ready]:bg-[color-mix(in_srgb,var(--accent)_14%,transparent)]'
            : 'text-muted',
        )
      }
    >
      <Icon size={20} strokeWidth={1.75} aria-hidden />
      <span>{tab.label}</span>
    </NavLink>
  )
}

/** 44px accent circle in the tab bar's centre slot (DESIGN.md §6.2). */
export function AddButton({ onClick, onPrefetch }: { onClick: () => void; onPrefetch?: () => void }) {
  const hidden = useAnySheetOpen()
  if (hidden) return <span aria-hidden />
  return (
    <span className="relative z-10 flex items-center justify-center">
      <button
        type="button"
        onClick={() => {
          haptic.tap()
          onClick()
        }}
        onPointerDown={onPrefetch}
        onMouseEnter={onPrefetch}
        onFocus={onPrefetch}
        aria-label="Add expense"
        className={cx(
          'flex size-11 items-center justify-center rounded-full bg-accent text-on-accent',
          'shadow-[inset_0_1.5px_0_rgba(255,255,255,.4),0_6px_14px_-6px_color-mix(in_srgb,var(--accent)_70%,transparent)]',
          'transition-transform duration-[120ms] ease-out pressed:scale-[0.94] pressed:bg-accent-pressed motion-reduce:pressed:scale-100',
        )}
      >
        <Plus size={22} strokeWidth={2.25} aria-hidden />
      </button>
    </span>
  )
}
