import { cn, initials } from '../../lib/utils'

// Quiet green tiles, so names never compete with what needs doing (design/CONTEXT.md).
const COLORS = ['bg-panel text-ink', 'bg-lime-soft text-ink', 'bg-slate-200 text-ink']

function colorFor(seed: string): string {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0
  return COLORS[h % COLORS.length] ?? 'bg-panel text-ink'
}

const SIZES = {
  sm: 'h-8 w-8 text-xs',
  md: 'h-10 w-10 text-sm',
  lg: 'h-12 w-12 text-base',
}

/** Initials avatar with a deterministic color derived from the name. */
export function Avatar({
  name,
  size = 'md',
  className,
}: {
  name?: string | null
  size?: keyof typeof SIZES
  className?: string
}) {
  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full font-semibold',
        colorFor(name ?? '?'),
        SIZES[size],
        className,
      )}
      aria-hidden
    >
      {initials(name)}
    </div>
  )
}
