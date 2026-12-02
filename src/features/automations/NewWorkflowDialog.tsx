import { type FormEvent, useEffect, useState } from 'react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'
import { type NewWorkflow, type Pipeline, type TriggerType, api } from '../../lib/api'
import { DEAL_STATUSES, TRIGGERS, triggerMeta } from './automation-meta'

const selectClass =
  'h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 shadow-sm transition-colors focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30'

/** Create a workflow: name it and pick the trigger that starts it. A "Tag added"
 *  trigger also names its tag, and a "Deal moved to a stage" trigger its stage.
 *  Steps are added afterward in the builder. */
export function NewWorkflowDialog({
  loc,
  onCancel,
  onCreate,
}: {
  loc?: string
  onCancel: () => void
  onCreate: (input: NewWorkflow) => Promise<void>
}) {
  const [name, setName] = useState('')
  const [triggerType, setTriggerType] = useState<TriggerType>('contact_created')
  const [tag, setTag] = useState('')
  const [stageId, setStageId] = useState('')
  const [dealStatus, setDealStatus] = useState('')
  const [pipelines, setPipelines] = useState<Pipeline[] | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const needsTag = triggerType === 'tag_added'
  const needsStage = triggerType === 'deal_stage_changed'
  const needsStatus = triggerType === 'deal_status_changed'
  const ready =
    Boolean(name.trim()) &&
    (!needsTag || Boolean(tag.trim())) &&
    (!needsStage || Boolean(stageId)) &&
    (!needsStatus || Boolean(dealStatus))

  // The stage list is read once the stage trigger is picked.
  useEffect(() => {
    if (!needsStage || !loc || pipelines) return
    let active = true
    api
      .pipelines(loc)
      .then((r) => active && setPipelines(r.pipelines))
      .catch(() => active && setError("The deal stages couldn't be loaded. Close this and try again."))
    return () => {
      active = false
    }
  }, [needsStage, loc, pipelines])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!ready || saving) return
    setSaving(true)
    setError(null)
    try {
      await onCreate(
        needsTag
          ? { name: name.trim(), triggerType, triggerConfig: { tag: tag.trim() } }
          : needsStage
            ? { name: name.trim(), triggerType, triggerConfig: { stageId } }
            : needsStatus
              ? { name: name.trim(), triggerType, triggerConfig: { status: dealStatus } }
              : { name: name.trim(), triggerType },
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The workflow was not created. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      onClick={onCancel}
    >
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl"
      >
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">New workflow</h2>
        </div>

        <div className="space-y-4 px-5 py-4">
          <div>
            <Label htmlFor="wf-name">Workflow name</Label>
            <Input
              id="wf-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. New lead welcome"
              autoFocus
            />
          </div>

          <div>
            <Label htmlFor="wf-trigger">Trigger</Label>
            <select
              id="wf-trigger"
              value={triggerType}
              onChange={(e) => setTriggerType(e.target.value as TriggerType)}
              className={selectClass}
            >
              {TRIGGERS.map((t) => (
                <option key={t} value={t}>
                  {triggerMeta(t).label}
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-xs text-slate-500">
              The event that enrolls a contact into this workflow.
            </p>
          </div>

          {needsTag && (
            <div>
              <Label htmlFor="wf-tag">Tag</Label>
              <Input
                id="wf-tag"
                value={tag}
                onChange={(e) => setTag(e.target.value)}
                placeholder="e.g. seller"
              />
              <p className="mt-1.5 text-xs text-slate-500">
                Starts when this exact tag is added to a contact who doesn't have it.
              </p>
            </div>
          )}

          {needsStage && (
            <div>
              <Label htmlFor="wf-stage">Stage</Label>
              <select
                id="wf-stage"
                value={stageId}
                onChange={(e) => setStageId(e.target.value)}
                className={selectClass}
                disabled={!pipelines}
              >
                <option value="">{pipelines ? 'Pick a stage' : 'Loading stages…'}</option>
                {pipelines?.map((p) => (
                  <optgroup key={p.id} label={p.name}>
                    {p.stages.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <p className="mt-1.5 text-xs text-slate-500">
                Starts when a deal is moved into this stage from another one. A new deal created in
                it doesn't count.
              </p>
            </div>
          )}

          {needsStatus && (
            <div>
              <Label htmlFor="wf-status">Status</Label>
              <select
                id="wf-status"
                value={dealStatus}
                onChange={(e) => setDealStatus(e.target.value)}
                className={selectClass}
              >
                <option value="">Pick a status</option>
                {DEAL_STATUSES.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
              <p className="mt-1.5 text-xs text-slate-500">
                Starts when a deal is changed to this status from another one. A new deal doesn't
                count.
              </p>
            </div>
          )}

          {error && (
            <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3.5">
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={!ready || saving}>
            {saving ? 'Creating…' : 'Create workflow'}
          </Button>
        </div>
      </form>
    </div>
  )
}
