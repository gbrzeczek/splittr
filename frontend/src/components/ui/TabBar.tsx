import { ArrowLeftRight, ChartColumn, Ellipsis, Plus, ReceiptText, type LucideIcon } from 'lucide-react'
import { useEffect } from 'react'
import { NavLink } from '../../lib/router'
import { chrome, useAnySheetOpen } from '../../lib/chrome'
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
 * `onAdd` (Guest View) the centre slot is omitted.
 */
export function TabBar({ tabs, onAdd, onAddPrefetch }: { tabs: Tab[]; onAdd?: () => void; onAddPrefetch?: () => void }) {
  useEffect(() => {
    chrome.tabBarMounted()
    return () => chrome.tabBarUnmounted()
  }, [])
  const left = tabs.slice(0, 2)
  const right = tabs.slice(2)
  return (
    <nav
      aria-label="Group"
      className="glass fixed z-40 grid h-(--tabbar-h) items-stretch rounded-full p-[5px]"
      style={{
        left: 'max(12px, calc(env(safe-area-inset-left) + 12px))',
        right: 'max(12px, calc(env(safe-area-inset-right) + 12px))',
        bottom: 'var(--tabbar-bottom)',
        gridTemplateColumns: onAdd ? '1fr 1fr 56px 1fr 1fr' : '1fr 1fr 1fr 1fr',
      }}
    >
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
  return (
    <NavLink
      to={tab.to}
      replace
      onPointerDown={tab.onPrefetch}
      onMouseEnter={tab.onPrefetch}
      onFocus={tab.onPrefetch}
      className={({ isActive }) =>
        cx(
          'relative z-10 flex flex-col items-center justify-center gap-0.5 rounded-full text-tab transition-colors duration-200',
          isActive ? 'bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] font-semibold text-accent' : 'text-muted',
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
        onClick={onClick}
        onPointerDown={onPrefetch}
        onMouseEnter={onPrefetch}
        onFocus={onPrefetch}
        aria-label="Add expense"
        className={cx(
          'flex size-11 items-center justify-center rounded-full bg-accent text-on-accent',
          'shadow-[inset_0_1.5px_0_rgba(255,255,255,.4),0_6px_14px_-6px_color-mix(in_srgb,var(--accent)_70%,transparent)]',
          'transition-transform duration-[120ms] ease-out active:scale-[0.94] active:bg-accent-pressed motion-reduce:active:scale-100',
        )}
      >
        <Plus size={22} strokeWidth={2.25} aria-hidden />
      </button>
    </span>
  )
}
