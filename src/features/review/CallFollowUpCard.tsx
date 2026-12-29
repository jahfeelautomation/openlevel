import { Check, Sparkles } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Textarea } from '../../components/ui/textarea'
import { ApiError, type CallFollowUp, api } from '../../lib/api'
import { dateInputToISO } from '../tasks/tasks-meta'
import { Who } from '../today/WhoseChoice'
import { SuggestedFieldInput } from './SuggestedFieldInput'
import { sourceLine } from './call-follow-up'
import { keptFields, startingValues } from './suggested-fields'

/** A note, next step and field values suggested from one call or conversation. Nothing is saved until a person approves (workflows/call-follow-up/CONTEXT.md). */
export function CallFollowUpCard({ locationId, item, who, onDone }: { locationId: string; item: CallFollowUp; who?: string | null; onDone: () => void }) {
  const [note, setNote] = useState(item.note ?? '')
  const [step, setStep] = useState(item.next_step ?? '')
  const [due, setDue] = useState(item.due_on ?? '')
  const [values, setValues] = useState(() => startingValues(item.fields))
  const fields = keptFields(values)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const wrote = item.source === 'messages'
  // React state updates too late to stop a second click, so a ref does it.
  const busyNow = useRef(false)

  async function decide(work: () => Promise<unknown>) {
    if (busyNow.current) return
    busyNow.current = true
    setBusy(true)
    setError(null)
    try {
      await work()
      onDone()
    } catch (e) {
      setError(e instanceof ApiError && e.status < 500 ? e.message : 'No clear answer from OpenLevel. Reload the page before you try again.')
    } finally {
      busyNow.current = false
      setBusy(false)
    }
  }

  return (
    <article className="rounded-2xl bg-surface p-4 shadow-sm" data-testid="call-follow-up">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1">
        <Link to={`/contacts/${item.contact_id}`} className="truncate text-sm font-semibold text-ink hover:underline">
          {item.contact_name ?? 'Contact'}
        </Link>
        <Who>{who}</Who>
        <span className="ml-auto shrink-0 text-xs text-slate-500">{sourceLine(item)}</span>
      </div>
      {item.quote ? (
        <p className="mb-3 rounded-xl bg-panel px-3 py-2 text-sm text-ink">
          <span className="block text-xs font-medium text-slate-500">{wrote ? 'They wrote' : 'From the call'}</span>“{item.quote}”
        </p>
      ) : null}
      <details className="mb-3 px-1 text-sm text-slate-500">
        <summary className="cursor-pointer text-xs font-medium">{wrote ? 'Read the messages' : 'Read the call'}</summary>
        <p className="mt-1 whitespace-pre-wrap">{item.words}</p>
        {wrote ? (
          <Link to={`/conversations/${item.conversation_id}`} className="mt-1 inline-block text-xs font-medium hover:text-ink">
            Open conversation
          </Link>
        ) : null}
      </details>
      <div className="space-y-2 rounded-2xl border border-suggest-line bg-suggest p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-suggest-ink">Agent suggestion / Not saved</p>
        <p className="flex items-center gap-1 text-sm text-slate-700">
          <Sparkles className="h-3.5 w-3.5" /> Change anything, or empty a box to leave it out.
        </p>
        <label className="block text-xs font-medium text-slate-600">
          Note
          <Textarea rows={3} maxLength={5000} value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="block flex-1 text-xs font-medium text-slate-600">
            Next step
            <Input maxLength={200} value={step} disabled={busy} onChange={(e) => setStep(e.target.value)} />
          </label>
          <label className="block text-xs font-medium text-slate-600">
            Due
            <Input type="date" value={due} disabled={busy || !step.trim()} onChange={(e) => setDue(e.target.value)} />
          </label>
        </div>
        {item.fields.map((field) => (
          <SuggestedFieldInput
            key={field.key}
            field={field}
            value={values[field.key] ?? ''}
            disabled={busy}
            onChange={(value) => setValues((all) => ({ ...all, [field.key]: value }))}
          />
        ))}
        {error ? (
          <p role="alert" className="rounded-lg bg-rose-50 px-3 py-1.5 text-xs text-rose-700">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            className="border-transparent bg-suggest-button text-ink hover:bg-suggest-line"
            disabled={busy}
            onClick={() => void decide(() => api.dismissFollowUp(locationId, item.id))}
          >
            Dismiss
          </Button>
          <Button
            size="sm"
            disabled={busy || (!note.trim() && !step.trim() && !Object.keys(fields).length)}
            onClick={() =>
              void decide(() =>
                api.approveFollowUp(locationId, item.id, { note, nextStep: step, dueAt: step.trim() ? dateInputToISO(due) : null, fields }),
              )
            }
          >
            <Check className="h-4 w-4" /> Approve and save
          </Button>
        </div>
      </div>
    </article>
  )
}
