import { Search, User } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '../../components/ui/button'
import type { Contact, WorkflowPreviewStep } from '../../lib/api'
import { cn } from '../../lib/utils'
import { actionMeta } from './automation-meta'

const contactLabel = (c: Contact): string =>
  c.name?.trim() ||
  [c.first_name, c.last_name].filter(Boolean).join(' ').trim() ||
  c.phones[0] ||
  c.emails[0] ||
  'Unnamed contact'

type Plan =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; steps: WorkflowPreviewStep[]; listNotice: string | null; sending: boolean }

/**
 * Pick a contact to see what the saved steps would do for them. Picking one only
 * starts a dry run, which changes nothing. A real run needs its own click on Run
 * for real, after the dry run. It works on drafts too.
 *
 * With `adding`, the same steps are shown first and the button puts them in the live automation instead. The
 * server lets nobody in twice, so after a lost answer it is safe to press again.
 */
export function TestRunDialog({
  contacts,
  workflowName,
  onClose,
  onPreview,
  onRun,
  adding = false,
  person,
}: {
  adding?: boolean
  /** Already chosen, as on a contact's own page. */
  person?: Contact
  contacts: Contact[]
  workflowName: string
  onClose: () => void
  /** The steps, and whether the automation's saved list would let it start for them. */
  onPreview: (contactId: string) => Promise<{ steps: WorkflowPreviewStep[]; listNotice: string | null; sending: boolean }>
  /** Rejects if the run can't be confirmed. It may still have happened. */
  onRun: (contactId: string) => Promise<void>
}) {
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<Contact | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const [plan, setPlan] = useState<Plan>({ status: 'loading' })
  const [real, setReal] = useState<'idle' | 'running' | 'unconfirmed'>('idle')

  // Only the newest request may change the dialog. Closing it ends them all.
  const request = useRef(0)
  useEffect(
    () => () => {
      request.current++
    },
    [],
  )
  // Blocks a double-click before React can disable the button. It's never reset,
  // so each time the dialog is opened, it can start one real run at most.
  const started = useRef(false)

  async function dryRun(contact: Contact) {
    const mine = ++request.current
    setPicked(contact)
    setPlan({ status: 'loading' })
    try {
      const { steps, listNotice, sending } = await onPreview(contact.id)
      if (mine === request.current) setPlan({ status: 'ready', steps, listNotice, sending })
    } catch {
      if (mine === request.current) setPlan({ status: 'failed' })
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: only when it opens
  useEffect(() => {
    if (person) void dryRun(person)
  }, [])

  function back() {
    request.current++
    setPicked(null)
    setRefused(null)
  }

  async function runForReal() {
    if (!picked || started.current) return
    started.current = true
    const mine = request.current
    setReal('running')
    setRefused(null)
    try {
      await onRun(picked.id)
      if (mine === request.current) onClose()
    } catch (e) {
      if (mine !== request.current) return
      if (!adding) return setReal('unconfirmed')
      started.current = false
      setReal('idle')
      setRefused(e instanceof Error && e.message ? e.message : 'They were not added. Try again.')
    }
  }

  const close = () => {
    if (real !== 'running') onClose()
  }

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    if (!needle) return contacts
    return contacts.filter((c) => contactLabel(c).toLowerCase().includes(needle))
  }, [contacts, q])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      onClick={close}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[80vh] w-full max-w-md flex-col rounded-xl border border-slate-200 bg-white shadow-xl"
      >
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">{adding ? 'Add someone' : 'Dry run'}</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            {picked ? 'What ' : 'Pick a contact to see what '}
            <span className="font-medium text-slate-700">{workflowName}</span> would do
            {picked && (
              <>
                {' '}
                for <span className="font-medium text-slate-700">{contactLabel(picked)}</span>
              </>
            )}
            {adding ? '. Nothing happens until you press Add.' : '. A dry run changes nothing and sends nothing.'}
          </p>
        </div>

        {picked ? (
          <div className="ol-scroll min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {plan.status === 'loading' && (
              <p className="py-8 text-center text-xs text-slate-400">Working out the steps…</p>
            )}
            {plan.status === 'failed' && (
              <div className="space-y-3 py-6 text-center" role="alert">
                <p className="text-sm text-slate-700">
                  {"The dry run didn't work. Nothing changed."}
                </p>
                <Button type="button" variant="outline" size="sm" onClick={() => dryRun(picked)}>
                  Try again
                </Button>
              </div>
            )}
            {plan.status === 'ready' && plan.listNotice && !adding && (
              <p data-testid="list-notice" className="mb-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                {plan.listNotice}
              </p>
            )}
            {plan.status === 'ready' && <PlanSteps steps={plan.steps} />}
          </div>
        ) : (
          <>
            <div className="px-5 pt-4">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search contacts…"
                  autoFocus
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 shadow-sm transition-colors focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30"
                />
              </div>
            </div>

            <div className="ol-scroll mt-2 min-h-0 flex-1 overflow-y-auto px-2 py-2">
              {filtered.length === 0 ? (
                <p className="px-3 py-8 text-center text-xs text-slate-400">No matching contacts.</p>
              ) : (
                filtered.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => dryRun(c)}
                    className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-slate-50"
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-500">
                      <User className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-slate-800">{contactLabel(c)}</p>
                      {(c.phones[0] || c.emails[0]) && (
                        <p className="truncate text-[11px] text-slate-500">
                          {c.phones[0] ?? c.emails[0]}
                        </p>
                      )}
                    </div>
                  </button>
                ))
              )}
            </div>
          </>
        )}

        {picked && real === 'unconfirmed' && (
          <p role="alert" className="border-t border-amber-200 bg-amber-50 px-5 py-3 text-xs text-amber-800">
            {"We couldn't confirm the run. It may have started. Check Recent runs before you run it again. If it isn't there, refresh the page and look again."}
          </p>
        )}
        {refused && <p role="alert" className="border-t border-rose-100 bg-rose-50 px-5 py-3 text-xs text-rose-700">{refused}</p>}
        {adding && picked && plan.status === 'ready' && (
          <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
            It starts at step 1 right away.{' '}
            {plan.sending
              ? 'Its texts and emails really go to this person.'
              : 'Automation sending is off, so its texts and emails are written on the timeline, not sent.'}
          </p>
        )}
        {!adding && picked && plan.status === 'ready' && plan.steps.length > 0 && real !== 'unconfirmed' && (
          <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
            <span className="font-medium text-slate-700">Run for real</span> uses the saved steps.{' '}
            {plan.sending
              ? 'Sending is on, so its texts and emails really go to this person.'
              : 'It adds tags and logs messages on the timeline, without sending them.'}{' '}
            After a wait, it keeps going, even if the automation is a draft.
          </p>
        )}

        <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3.5">
          {picked && !person && real === 'idle' && (
            <Button type="button" variant="ghost" size="sm" onClick={back}>
              Back
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" onClick={close} disabled={real === 'running'}>
            Close
          </Button>
          {picked && plan.status === 'ready' && plan.steps.length > 0 && real !== 'unconfirmed' && (
            <Button type="button" variant={adding ? 'brand' : 'danger'} size="sm" onClick={runForReal} disabled={real === 'running'}>
              {adding ? (real === 'running' ? 'Adding…' : 'Add') : real === 'running' ? 'Running…' : 'Run for real'}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

const OUTCOME = {
  run: { label: 'Would run', cls: 'bg-emerald-50 text-emerald-700' },
  wait: { label: 'Wait', cls: 'bg-amber-50 text-amber-700' },
  skip: { label: 'Would skip', cls: 'bg-slate-100 text-slate-600' },
} as const

function PlanSteps({ steps }: { steps: WorkflowPreviewStep[] }) {
  if (steps.length === 0) {
    return <p className="py-8 text-center text-xs text-slate-400">There are no saved steps.</p>
  }
  return (
    <ol className="space-y-3">
      {steps.map((step) => {
        const outcome = OUTCOME[step.outcome]
        return (
          <li key={step.position} className="rounded-lg border border-slate-200 p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium text-slate-800">
                {step.position + 1}. {actionMeta(step.type).label}
              </p>
              <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold', outcome.cls)}>
                {outcome.label}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-600">{step.detail}</p>
            {step.message && (
              <div className="mt-2 whitespace-pre-wrap break-words rounded-md bg-slate-50 p-2.5 text-xs text-slate-700">
                {step.message.subject && <p className="mb-1 font-medium">{step.message.subject}</p>}
                {step.message.body}
              </div>
            )}
          </li>
        )
      })}
    </ol>
  )
}
