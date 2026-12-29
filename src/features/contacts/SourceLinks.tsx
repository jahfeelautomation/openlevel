import { Link } from 'react-router-dom'
import type { RecapSource } from '../../lib/api'
import { sourceLink, sourceName } from './recap'

const LOOK = 'text-xs font-medium text-brand-700 underline underline-offset-2 hover:text-ink'
const NONE = new Set<string>()

/** The records an AI line came from, each a link to where it is kept. `onPage` holds the activity rows shown here. */
export function SourceLinks({ sources, onPage = NONE }: { sources: RecapSource[]; onPage?: Set<string> }) {
  return (
    <span className="mt-0.5 flex flex-wrap gap-x-3">
      {sources.map((source) => {
        const to = sourceLink(source, onPage)
        const key = `${source.kind}-${source.contact_id ?? ''}-${source.id}`
        return to.startsWith('#') ? (
          <a key={key} href={to} className={LOOK}>{sourceName(source)}</a>
        ) : (
          <Link key={key} to={to} className={LOOK}>{sourceName(source)}</Link>
        )
      })}
    </span>
  )
}
