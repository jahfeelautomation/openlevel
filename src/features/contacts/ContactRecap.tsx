import { Sparkles } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '../../components/ui/button'
import { ApiError, api, type Recap } from '../../lib/api'
import { recapNote, recapParts } from './recap'
import { SourceLinks } from './SourceLinks'

/**
 * Who this contact is, what happened and what is next, each line with its source (workflows/contact-recap/CONTEXT.md).
 * Opening the page only reads the saved one. The AI writes only when a person presses the button.
 * `changed` is anything that differs once the contact's records do, so an old recap says so.
 * `onPage` holds the activity rows this page shows. Away from the contact page leave it out, and every source opens the contact.
 * `empty` is said when there is nothing to recap; without it the card is left out.
 */
export function ContactRecap({ locationId, contactId, onPage, changed, title = 'Recap', empty }: {
  locationId: string
  contactId: string
  onPage?: Set<string>
  changed: string
  title?: string
  empty?: string
}) {
  const heading = useId()
  const [data, setData] = useState<{ recap: Recap | null; canWrite: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const busyNow = useRef(false)

  useEffect(() => {
    let active = true
    api.contactRecap(locationId, contactId).then(
      (d) => {
        if (!active) return
        setData(d)
        setError(null)
      },
      () => active && setError('Could not load the recap.'),
    )
    return () => {
      active = false
    }
  }, [locationId, contactId, changed])

  async function write() {
    if (busyNow.current) return
    busyNow.current = true
    setBusy(true)
    setError(null)
    try {
      const { recap } = await api.writeContactRecap(locationId, contactId)
      setData({ recap, canWrite: true })
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No answer from OpenLevel. Try again in a minute.')
    } finally {
      busyNow.current = false
      setBusy(false)
    }
  }

  const recap = data?.recap ?? null
  if (!error && !recap && !data?.canWrite) return data && empty ? <p className="text-sm text-slate-500">{empty}</p> : null
  return (
    <section aria-labelledby={heading} className="rounded-2xl border border-slate-200 bg-white p-5" data-testid="recap">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id={heading} className="text-xl font-semibold text-slate-900">{title}</h2>
          <p className="mt-0.5 flex items-start gap-1.5 text-xs text-slate-500">
            <Sparkles className="mt-0.5 h-3 w-3 shrink-0" /> {recapNote(recap)}
          </p>
        </div>
        {data?.canWrite && !recap?.fresh ? (
          <Button variant="outline" size="sm" className="shrink-0" disabled={busy} onClick={() => void write()}>
            {busy ? 'Writing…' : recap ? 'Update' : 'Write a recap'}
          </Button>
        ) : null}
      </div>
      {error ? <p role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p> : null}
      {recapParts(recap?.lines ?? []).map((part) => (
        <div key={part.title} className="mt-4">
          <h3 className="text-sm font-semibold text-slate-900">{part.title}</h3>
          <ul className="mt-1 space-y-2">
            {part.lines.map((line) => (
              <li key={line.text} className="text-sm text-slate-700">
                {line.text}
                <SourceLinks sources={onPage ? line.sources : line.sources.map((s) => ({ ...s, contact_id: contactId }))} onPage={onPage} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  )
}
