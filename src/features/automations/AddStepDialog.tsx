import { type FormEvent, useEffect, useState } from 'react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'
import { type ActionType, type Pipeline, type TeamMember, type WorkflowActionInput, api } from '../../lib/api'
import { ACTIONS, actionMeta, WAIT_UNITS, type WaitUnit, waitConfig } from './automation-meta'

const selectClass =
  'h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 shadow-sm transition-colors focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30'
const textareaClass =
  'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm transition-colors focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30'

/** Add one action step: pick the action type, then fill the fields that type
 *  needs. The config shape mirrors the server vocab (send_sms{body},
 *  send_email{subject,body}, add_tag{tag}, remove_tag{tag}, create_task{title,dueInDays?},
 *  move_deal{stageId}, assign_owner{operatorId}, notify_team{message,to}, wait{minutes|hours|days}). */
/** Empty, or a whole number of days from 1 to 365 (the runner ignores anything else). */
const dueValid = (v: string) => {
  if (!v.trim()) return true
  const n = Number(v)
  return Number.isInteger(n) && n >= 1 && n <= 365
}

export function AddStepDialog({
  loc,
  onCancel,
  onAdd,
}: {
  loc?: string
  onCancel: () => void
  onAdd: (step: WorkflowActionInput) => void
}) {
  const [type, setType] = useState<ActionType>('send_sms')
  const [body, setBody] = useState('')
  const [subject, setSubject] = useState('')
  const [tag, setTag] = useState('')
  const [taskTitle, setTaskTitle] = useState('')
  const [dueDays, setDueDays] = useState('')
  const [waitFor, setWaitFor] = useState('1')
  const [waitUnit, setWaitUnit] = useState<WaitUnit>('days')
  const [stageId, setStageId] = useState('')
  const [pipelines, setPipelines] = useState<Pipeline[] | null>(null)
  const [stageError, setStageError] = useState<string | null>(null)
  const needsStage = type === 'move_deal'
  const [operatorId, setOperatorId] = useState('')
  const [alertTo, setAlertTo] = useState('everyone')
  const [team, setTeam] = useState<TeamMember[] | null>(null)
  const [teamError, setTeamError] = useState<string | null>(null)
  const needsTeam = type === 'assign_owner' || type === 'notify_team'

  // The team is read once "Assign someone" is picked.
  useEffect(() => {
    if (!needsTeam || !loc || team) return
    let active = true
    api
      .team(loc)
      .then((r) => active && setTeam(r.team))
      .catch(() => active && setTeamError("The team couldn't be loaded. Close this and try again."))
    return () => {
      active = false
    }
  }, [needsTeam, loc, team])

  // The stage list is read once "Move a deal" is picked.
  useEffect(() => {
    if (!needsStage || !loc || pipelines) return
    let active = true
    api
      .pipelines(loc)
      .then((r) => active && setPipelines(r.pipelines))
      .catch(() => active && setStageError("The deal stages couldn't be loaded. Close this and try again."))
    return () => {
      active = false
    }
  }, [needsStage, loc, pipelines])

  const valid =
    (type === 'send_sms' && body.trim().length > 0) ||
    (type === 'send_email' && subject.trim().length > 0 && body.trim().length > 0) ||
    ((type === 'add_tag' || type === 'remove_tag') && tag.trim().length > 0) ||
    (type === 'create_task' && taskTitle.trim().length > 0 && dueValid(dueDays)) ||
    (type === 'move_deal' && Boolean(stageId)) ||
    (type === 'assign_owner' && Boolean(operatorId)) ||
    (type === 'notify_team' && body.trim().length > 0) ||
    (type === 'wait' && waitConfig(waitFor, waitUnit) !== null)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!valid) return
    let config: Record<string, unknown> = {}
    if (type === 'send_sms') config = { body: body.trim() }
    else if (type === 'send_email') config = { subject: subject.trim(), body: body.trim() }
    else if (type === 'add_tag' || type === 'remove_tag') config = { tag: tag.trim() }
    else if (type === 'create_task')
      config = dueDays.trim() ? { title: taskTitle.trim(), dueInDays: Number(dueDays) } : { title: taskTitle.trim() }
    else if (type === 'move_deal') config = { stageId }
    else if (type === 'assign_owner') config = { operatorId }
    else if (type === 'notify_team') config = { to: alertTo, message: body.trim() }
    else if (type === 'wait') config = waitConfig(waitFor, waitUnit) ?? {}
    onAdd({ type, config })
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      onClick={onCancel}
    >
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-md flex-col rounded-xl border border-slate-200 bg-white shadow-xl"
      >
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">Add step</h2>
        </div>

        <div className="ol-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div>
            <Label htmlFor="step-type">Action</Label>
            <select
              id="step-type"
              value={type}
              onChange={(e) => setType(e.target.value as ActionType)}
              className={selectClass}
            >
              {ACTIONS.map((a) => (
                <option key={a} value={a}>
                  {actionMeta(a).label}
                </option>
              ))}
            </select>
          </div>

          {type === 'send_email' && (
            <div>
              <Label htmlFor="step-subject">Subject</Label>
              <Input
                id="step-subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Subject line"
                autoFocus
              />
            </div>
          )}

          {(type === 'send_sms' || type === 'send_email') && (
            <div>
              <Label htmlFor="step-body">Message</Label>
              <textarea
                id="step-body"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={4}
                placeholder="Hi {{first_name}}, …"
                className={textareaClass}
              />
            </div>
          )}

          {(type === 'add_tag' || type === 'remove_tag') && (
            <div>
              <Label htmlFor="step-tag">{type === 'remove_tag' ? 'Tag to remove' : 'Tag'}</Label>
              <Input
                id="step-tag"
                value={tag}
                onChange={(e) => setTag(e.target.value)}
                placeholder="e.g. lead"
                autoFocus
              />
              {type === 'remove_tag' && (
                <p className="mt-1 text-xs text-slate-500">Spelled exactly as on the contact.</p>
              )}
            </div>
          )}

          {type === 'create_task' && (
            <>
              <div>
                <Label htmlFor="step-task-title">Task</Label>
                <Input
                  id="step-task-title"
                  value={taskTitle}
                  onChange={(e) => setTaskTitle(e.target.value)}
                  placeholder="e.g. Call {{first_name}} back"
                  autoFocus
                />
              </div>
              <div>
                <Label htmlFor="step-task-due">Due in (days, optional)</Label>
                <Input
                  id="step-task-due"
                  type="number"
                  min={1}
                  max={365}
                  step={1}
                  value={dueDays}
                  onChange={(e) => setDueDays(e.target.value)}
                  placeholder="No due date"
                />
                {!dueValid(dueDays) && (
                  <p className="mt-1 text-xs text-red-600">Use a whole number of days from 1 to 365, or leave it empty.</p>
                )}
              </div>
            </>
          )}

          {needsStage && (
            <div>
              <Label htmlFor="step-stage">Move to stage</Label>
              <select
                id="step-stage"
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
              {stageError ? (
                <p className="mt-1 text-xs text-red-600">{stageError}</p>
              ) : (
                <p className="mt-1 text-xs text-slate-500">
                  Moves the contact's open deal in this stage's pipeline. Nothing moves if they have no
                  open deal there, or more than one.
                </p>
              )}
            </div>
          )}

          {type === 'notify_team' && (
            <>
              <div>
                <Label htmlFor="step-alert-to">Who gets it</Label>
                <select
                  id="step-alert-to"
                  value={alertTo}
                  onChange={(e) => setAlertTo(e.target.value)}
                  className={selectClass}
                >
                  <option value="everyone">Everyone on the team</option>
                  <option value="owner">The contact's owner</option>
                  {team?.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name || 'Team member with no name'}
                    </option>
                  ))}
                </select>
                {teamError && <p className="mt-1 text-xs text-red-600">{teamError}</p>}
              </div>
              <div>
                <Label htmlFor="step-alert-message">Message</Label>
                <textarea
                  id="step-alert-message"
                  rows={3}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder="{{name}} is ready for a quote. Call them today."
                  className={textareaClass}
                />
                <p className="mt-1 text-xs text-slate-500">
                  Goes to the bell and to their phones, never to the customer. Each person's own alert
                  choices and quiet hours still apply.
                </p>
              </div>
            </>
          )}

          {type === 'assign_owner' && (
            <div>
              <Label htmlFor="step-person">Make this person the owner</Label>
              <select
                id="step-person"
                value={operatorId}
                onChange={(e) => setOperatorId(e.target.value)}
                className={selectClass}
                disabled={!team}
              >
                <option value="">{team ? 'Pick someone' : 'Loading the team…'}</option>
                {team?.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name || 'Team member with no name'}
                  </option>
                ))}
              </select>
              {teamError ? (
                <p className="mt-1 text-xs text-red-600">{teamError}</p>
              ) : (
                <p className="mt-1 text-xs text-slate-500">
                  Replaces the contact's owner, if they have one. Nothing changes if this person is no
                  longer on the team when the step runs.
                </p>
              )}
            </div>
          )}

          {type === 'wait' && (
            <div>
              <Label htmlFor="step-wait">Wait for</Label>
              <div className="flex gap-2">
                <Input
                  id="step-wait"
                  type="number"
                  min={1}
                  value={waitFor}
                  onChange={(e) => setWaitFor(e.target.value)}
                />
                <select
                  aria-label="Minutes, hours or days"
                  value={waitUnit}
                  onChange={(e) => setWaitUnit(e.target.value as WaitUnit)}
                  className={selectClass}
                >
                  {WAIT_UNITS.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3.5">
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={!valid}>
            Add step
          </Button>
        </div>
      </form>
    </div>
  )
}
