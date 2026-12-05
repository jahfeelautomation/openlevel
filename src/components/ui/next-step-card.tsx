import { ArrowUpRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'

/**
 * The one thing to do next on a screen: dark ink card, white heading, one lime
 * button. At most one per screen. Contract: design/CONTEXT.md.
 */
export function NextStepCard({
  label,
  title,
  detail,
  action,
  testId,
}: {
  label: string
  title: string
  detail?: ReactNode
  action?: { text: string; to: string }
  testId?: string
}) {
  return (
    <section
      aria-label="Next step"
      data-testid={testId}
      className="rounded-2xl bg-ink p-5 text-white sm:flex sm:items-center sm:justify-between sm:gap-6 sm:p-7"
    >
      <div className="min-w-0">
        <p className="text-xs font-semibold uppercase tracking-wide text-lime">{label}</p>
        <h2 className="mt-1 text-2xl font-semibold leading-tight sm:text-3xl">{title}</h2>
        {detail ? <p className="mt-2 text-sm text-white/80 sm:text-base">{detail}</p> : null}
      </div>
      {action ? (
        <Link
          to={action.to}
          className="mt-4 inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-lime px-4 py-2 text-sm font-semibold text-ink hover:bg-lime-soft sm:mt-0"
        >
          {action.text} <ArrowUpRight className="h-4 w-4" />
        </Link>
      ) : null}
    </section>
  )
}
