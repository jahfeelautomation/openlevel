import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '../../components/ui/button'
import { PageSpinner } from '../../components/ui/spinner'
import { type Contact, type PossibleDuplicate, api } from '../../lib/api'
import { cn } from '../../lib/utils'
import { sameText } from './contact-workspace'
import { contactLine, contactTitle, suggestKeep } from './merge-contacts'

/** Contacts that look like the same person. The list is asked for again after every choice, because merging one
 *  pair can change the others. */
export function Duplicates({ locationId, onMerged }: { locationId: string; onMerged: (kept: Contact, goneId: string) => void }) {
  const [pairs, setPairs] = useState<PossibleDuplicate[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(
    () =>
      api
        .duplicateContacts(locationId)
        .then((r) => {
          setPairs(r.pairs)
          setError(null)
        })
        .catch(() => setError('Duplicates could not be loaded. Reload the page to try again.')),
    [locationId],
  )
  useEffect(() => {
    setPairs(null)
    void refresh()
  }, [refresh])

  if (error) return <p role="alert" className="p-4 text-sm text-rose-700">{error}</p>
  if (!pairs) return <PageSpinner />
  if (pairs.length === 0) {
    return <p className="p-4 text-sm text-slate-500">No duplicates. Contacts that share a phone, email or full name show up here.</p>
  }
  return (
    <ul>
      {pairs.map((pair) => (
        <Pair
          key={pair.contacts.map((c) => c.id).join()}
          pair={pair}
          onSeparate={async () => {
            await api.keepContactsSeparate(locationId, [pair.contacts[0].id, pair.contacts[1].id])
            await refresh()
          }}
          onMerge={async (keepId, goneId) => {
            const { contact } = await api.mergeContacts(locationId, keepId, goneId)
            onMerged(contact, goneId)
            await refresh()
          }}
        />
      ))}
    </ul>
  )
}

function Pair({
  pair,
  onSeparate,
  onMerge,
}: {
  pair: PossibleDuplicate
  onSeparate: () => Promise<void>
  onMerge: (keepId: string, goneId: string) => Promise<void>
}) {
  const [keep, setKeep] = useState(() => suggestKeep(pair.contacts))
  const [asking, setAsking] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const kept = pair.contacts.find((c) => c.id === keep)!
  const gone = pair.contacts.find((c) => c.id !== keep)!

  async function run(action: () => Promise<void>) {
    setWorking(true)
    setError(null)
    try {
      await action()
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'That was not saved. Try again.')
    } finally {
      setWorking(false)
    }
  }

  return (
    <li className="border-b border-slate-100 p-3">
      <p className="text-xs font-medium text-slate-500">{sameText(pair.same)}</p>
      <fieldset className="mt-2 space-y-1.5" disabled={working}>
        <legend className="sr-only">Which contact to keep</legend>
        {pair.contacts.map((c) => (
          <label
            key={c.id}
            className={cn(
              'flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5',
              c.id === keep ? 'border-brand-500 bg-brand-50' : 'border-slate-200',
            )}
          >
            <input
              type="radio"
              name={`keep-${pair.contacts[0].id}-${pair.contacts[1].id}`}
              checked={c.id === keep}
              onChange={() => {
                setKeep(c.id)
                setAsking(false)
              }}
              className="mt-0.5 accent-brand-600"
            />
            <span className="min-w-0 flex-1">
              <Link to={`/contacts/${c.id}`} className="block truncate text-sm font-medium text-slate-900 hover:underline">
                {contactTitle(c)}
              </Link>
              <span className="block break-words text-xs text-slate-600">{contactLine(c)}</span>
            </span>
            {c.id === keep ? <span className="text-xs font-medium text-brand-700">Keep</span> : null}
          </label>
        ))}
      </fieldset>
      {asking ? (
        <p className="mt-2 text-xs text-slate-700">
          Everything from the other contact moves to {contactTitle(kept)}. This can't be undone.
        </p>
      ) : null}
      {error ? <p role="alert" className="mt-2 text-xs text-rose-700">{error}</p> : null}
      <div className="mt-2.5 flex gap-2">
        {asking ? (
          <>
            <Button type="button" variant="danger" size="sm" disabled={working} onClick={() => void run(() => onMerge(kept.id, gone.id))}>
              {working ? 'Merging' : 'Merge them'}
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={working} onClick={() => setAsking(false)}>
              Back
            </Button>
          </>
        ) : (
          <>
            <Button type="button" size="sm" disabled={working} onClick={() => setAsking(true)}>
              Merge
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={working} onClick={() => void run(onSeparate)}>
              Keep separate
            </Button>
          </>
        )}
      </div>
    </li>
  )
}
