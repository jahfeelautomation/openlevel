import { Workflow as WorkflowIcon } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { type ActiveRun, api, type Contact, type Workflow } from '../../lib/api'
import { InItRow } from '../automations/InItRow'
import { TestRunDialog } from '../automations/TestRunDialog'

/**
 * The automations this contact is in now, with a way out of each, and a way into any that is on. What it would do is
 * shown before anyone is added. Contracts: workflows/automation-start and workflows/automation-run
 */
export function ContactAutomations({ locationId, contact, onChanged }: { locationId: string; contact: Contact; onChanged: () => void }) {
  const [inIt, setInIt] = useState<ActiveRun[] | null>(null)
  const [live, setLive] = useState<Workflow[]>([])
  const [failed, setFailed] = useState(false)
  const [adding, setAdding] = useState<Workflow | null>(null)
  const contactId = contact.id

  const load = useCallback(
    () =>
      api.contactAutomations(locationId, contactId).then(
        (r) => {
          setInIt(r.automations)
          setFailed(false)
        },
        () => setFailed(true),
      ),
    [locationId, contactId],
  )
  useEffect(() => {
    setInIt(null)
    void load()
  }, [load])
  useEffect(() => {
    let current = true
    api.workflows(locationId).then((r) => current && setLive(r.workflows.filter((w) => w.status === 'live')), () => {})
    return () => {
      current = false
    }
  }, [locationId])

  const open = live.filter((w) => !inIt?.some((run) => run.workflow_id === w.id))
  const changed = () => {
    void load()
    onChanged()
  }
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3.5 py-3" data-testid="contact-automations">
      <p className="mb-1 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-slate-400">
        <WorkflowIcon className="h-4 w-4" />
        Automations
      </p>
      {failed ? <p className="text-xs font-medium text-rose-600">Could not load their automations.</p> : null}
      {inIt?.length === 0 && !failed ? <p className="text-xs text-slate-500">Not in any right now.</p> : null}
      <ul className="divide-y divide-slate-100">
        {(inIt ?? []).map((run) => (
          <InItRow
            key={run.id}
            run={run}
            title={run.workflow_name}
            onStop={async () => {
              try {
                await api.stopWorkflowRun(locationId, run.workflow_id, run.id)
              } finally {
                changed()
              }
            }}
          />
        ))}
      </ul>
      {open.length > 0 && !contact.archived_at ? (
        <select
          aria-label="Add to an automation"
          value=""
          onChange={(e) => setAdding(open.find((w) => w.id === e.target.value) ?? null)}
          className="mt-2 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 shadow-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30"
        >
          <option value="">Add to an automation…</option>
          {open.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      ) : null}
      {adding ? (
        <TestRunDialog
          adding
          person={contact}
          contacts={[]}
          workflowName={adding.name}
          onClose={() => setAdding(null)}
          onPreview={(id) => api.previewWorkflow(locationId, adding.id, id)}
          onRun={async (id) => {
            await api.addToWorkflow(locationId, adding.id, id)
            changed()
          }}
        />
      ) : null}
    </div>
  )
}
