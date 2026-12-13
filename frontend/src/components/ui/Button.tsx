import { LoaderCircle } from 'lucide-react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { cx } from './cx'

type Variant = 'primary' | 'secondary' | 'ghost' | 'destructive'
type Size = 'lg' | 'md' | 'sm'

const variants: Record<Variant, string> = {
  primary: 'bg-accent text-on-accent pressed:bg-accent-pressed',
  secondary: 'bg-accent-soft text-on-accent-soft pressed:shadow-[inset_0_0_0_999px_color-mix(in_srgb,var(--text)_8%,transparent)]',
  ghost: 'bg-transparent text-accent pressed:shadow-[inset_0_0_0_999px_color-mix(in_srgb,var(--text)_8%,transparent)]',
  destructive: 'bg-negative-soft text-negative pressed:shadow-[inset_0_0_0_999px_color-mix(in_srgb,var(--text)_8%,transparent)]',
}

const sizes: Record<Size, string> = {
  lg: 'h-13 w-full px-5 text-button-lg',
  md: 'h-11 px-5 text-body-strong',
  // 32px visual, hit area padded to 44px (DESIGN.md §7.1).
  sm: "h-8 px-3.5 text-button-sm after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-['']",
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  size?: Size
  /** Shows a spinner in place of the label. Only for network-bound actions. */
  loading?: boolean
  icon?: ReactNode
}

/** Capsule button (DESIGN.md §7.1). */
export function Button({ variant = 'primary', size = 'md', loading, icon, className, children, disabled, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        'press relative inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-full',
        'disabled:opacity-40 disabled:cursor-default',
        loading && 'disabled:opacity-100',
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {loading ? (
        <LoaderCircle size={20} strokeWidth={1.75} className="animate-spin motion-reduce:animate-none" aria-hidden />
      ) : (
        <>
          {icon}
          {children}
        </>
      )}
      {loading && <span className="sr-only">{children}</span>}
    </button>
  )
}
