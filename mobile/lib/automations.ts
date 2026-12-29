/** Automations on the phone, in the website's words (src/features/automations/automation-meta.ts, AddStepDialog.tsx). */
export interface Workflow { id: string; name: string; trigger_type: string; trigger_config: Record<string, unknown>; status: string }
export interface Step { type: string; config: Record<string, unknown> }
export interface Run { id: string; contact_id: string | null; status: string; started_at: string; steps: { position: number; type: string; status: string; detail: string }[] }
/** Someone in an automation now, or an automation someone is in now. */
export interface ActiveRun {
  id: string; workflow_id: string; workflow_name: string; contact_id: string | null; contact_name: string | null
  status: string; resume_at: string | null; paused: boolean; added_by_name: string | null
}
export interface Plan {
  steps: { position: number; type: string; outcome: 'run' | 'wait' | 'skip'; detail: string; message?: { channel: string; subject: string | null; body: string } }[]
  listNotice: string | null
  /** This business has automation sending on, so its texts and emails really go out. */
  sending: boolean
}
type Names = Record<string, string>

export const TRIGGERS = [
  { id: 'contact_created', label: 'New contact created' },
  { id: 'inbound_message', label: 'Inbound message received' },
  { id: 'appointment_booked', label: 'Appointment booked' },
  { id: 'appointment_completed', label: 'Visit completed' },
  { id: 'appointment_no_show', label: 'Customer did not show up' },
  { id: 'opportunity_created', label: 'Opportunity created' },
  { id: 'trigger_link_clicked', label: 'Trigger link clicked' },
  { id: 'survey_submitted', label: 'Survey submitted' },
  { id: 'proposal_signed', label: 'Proposal signed' },
  { id: 'tag_added', label: 'Tag added' },
  { id: 'deal_stage_changed', label: 'Deal moved to a stage' },
  { id: 'deal_status_changed', label: 'Deal status changed' },
  { id: 'payment_received', label: 'Payment received' },
  { id: 'task_completed', label: 'Task completed' },
  { id: 'call_received', label: 'Call answered' },
  { id: 'call_missed', label: 'Call missed' },
  { id: 'voicemail_left', label: 'Voicemail left' },
  { id: 'text_failed', label: 'Text not delivered' },
]
export const ACTIONS = [
  { id: 'send_sms', label: 'Send SMS' },
  { id: 'send_email', label: 'Send email' },
  { id: 'add_tag', label: 'Add tag' },
  { id: 'remove_tag', label: 'Remove tag' },
  { id: 'create_task', label: 'Create a task' },
  { id: 'move_deal', label: 'Move a deal' },
  { id: 'assign_owner', label: 'Assign someone' },
  { id: 'notify_team', label: 'Alert the team' },
  { id: 'wait', label: 'Wait' },
]
export const DEAL_STATUSES = [
  { id: 'won', label: 'Won' },
  { id: 'lost', label: 'Lost' },
  { id: 'abandoned', label: 'Abandoned' },
  { id: 'open', label: 'Reopened' },
]
export type Unit = 'minutes' | 'hours' | 'days'
export const UNITS: { id: Unit; label: string }[] = [{ id: 'minutes', label: 'Minutes' }, { id: 'hours', label: 'Hours' }, { id: 'days', label: 'Days' }]

const labelOf = (list: { id: string; label: string }[], id: string) => (list.find((x) => x.id === id) ?? list[0])!.label
export const actionLabel = (type: string) => labelOf(ACTIONS, type)
const text = (v: unknown) => (typeof v === 'string' ? v : '')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

export function triggerText(w: { trigger_type: string; trigger_config?: Record<string, unknown> }, stages: Names): string {
  const label = labelOf(TRIGGERS, w.trigger_type)
  const config = w.trigger_config ?? {}
  const more = {
    tag_added: text(config.tag),
    deal_stage_changed: text(config.stageId) && (stages[text(config.stageId)] ?? 'a stage that was removed'),
    deal_status_changed: DEAL_STATUSES.find((s) => s.id === config.status)?.label,
  }[w.trigger_type]
  return more ? `${label}: ${more}` : label
}

/** What a trigger needs besides its kind: `value` is the tag, stage or status. */
const NEEDS: Record<string, { key: string; missing: string }> = {
  tag_added: { key: 'tag', missing: 'Write the tag that starts it.' },
  deal_stage_changed: { key: 'stageId', missing: 'Pick the stage that starts it.' },
  deal_status_changed: { key: 'status', missing: 'Pick the status that starts it.' },
}
export const triggerBlock = (type: string, value: string) => (NEEDS[type] && !value.trim() ? NEEDS[type].missing : null)
export const triggerConfig = (type: string, value: string): Record<string, string> => (NEEDS[type] ? { [NEEDS[type].key]: value.trim() } : {})

export function stepText({ type, config }: Step, stages: Names, people: Names | null): string {
  switch (type) {
    case 'send_sms': return text(config.body) || 'No message yet'
    case 'send_email': return text(config.subject) || text(config.body) || 'No subject yet'
    case 'add_tag': return text(config.tag) ? `Tag “${text(config.tag)}”` : 'No tag yet'
    case 'remove_tag': return text(config.tag) ? `Remove tag “${text(config.tag)}”` : 'No tag yet'
    case 'create_task': {
      const days = num(config.dueInDays)
      if (!text(config.title)) return 'No task title yet'
      return `Task “${text(config.title)}”${days ? `, due in ${days} ${days === 1 ? 'day' : 'days'}` : ''}`
    }
    case 'move_deal': {
      const stage = text(config.stageId)
      return stage ? `Move deal to “${stages[stage] ?? 'a stage that was removed'}”` : 'No stage yet'
    }
    case 'assign_owner': {
      const who = text(config.operatorId)
      if (!who) return 'No person yet'
      if (!people) return 'Assign someone'
      return people[who] === undefined ? 'Assign to someone no longer on this team' : `Assign to “${people[who]}”`
    }
    case 'notify_team': {
      const to = text(config.to)
      const message = text(config.message)
      if (!message) return 'No message yet'
      if (!to) return 'Nobody picked yet'
      if (to === 'everyone') return `Alert everyone: “${message}”`
      if (to === 'owner') return `Alert the contact's owner: “${message}”`
      if (!people) return `Alert one person: “${message}”`
      return people[to] === undefined ? 'Alert someone no longer on this team' : `Alert ${people[to]}: “${message}”`
    }
    case 'wait': {
      const parts = (['days', 'hours', 'minutes', 'seconds'] as const)
        .filter((unit) => num(config[unit]))
        .map((unit) => `${num(config[unit])} ${num(config[unit]) === 1 ? unit.slice(0, -1) : unit}`)
      return parts.join(' ') || 'No wait time set'
    }
    default: return ''
  }
}

export const runLabel = (status: string) =>
  ({ completed: 'Completed', waiting: 'Waiting', running: 'Running', failed: 'Failed', stopped: 'Stopped' })[status] ?? status

/** The switch on what starts it. An email reply can't be noticed until email comes in to OpenLevel. */
export const REPLY_STOP = {
  label: 'Stop when they reply',
  hint: "Ends for a person as soon as they text, message or call you. Email replies can't be seen yet.",
}
export function replyStop(config: Record<string, unknown>, on: boolean): Record<string, unknown> {
  const { stopOnReply: _old, ...rest } = config
  return on ? { ...rest, stopOnReply: true } : rest
}

/** What happens next for someone who is in it now, and who put them there. */
export function inItLine(
  run: { status: string; resume_at: string | null; paused: boolean; added_by_name: string | null },
  when: (iso: string) => string,
  now = new Date(),
): string {
  const next = run.paused
    ? 'On hold while the automation is off'
    : run.status === 'running'
      ? 'Doing a step now'
      : run.resume_at && new Date(run.resume_at) > now
        ? `Next step ${when(run.resume_at)}`
        : 'Next step is due now'
  return run.added_by_name ? `${next}. Added by ${run.added_by_name}` : next
}

/** A step while it is being written. Each kind uses only some of these. */
export interface StepDraft {
  type: string; body: string; subject: string; tag: string; title: string; days: string
  stageId: string; operatorId: string; to: string; amount: string; unit: Unit
}
export const newDraft = (type: string): StepDraft =>
  ({ type, body: '', subject: '', tag: '', title: '', days: '', stageId: '', operatorId: '', to: 'everyone', amount: '5', unit: 'minutes' })

export function draftOf({ type, config }: Step): StepDraft {
  const minutes = Math.ceil(num(config.days) * 1440 + num(config.hours) * 60 + num(config.minutes) + num(config.seconds) / 60)
  const [size, unit]: [number, Unit] = minutes % 1440 === 0 ? [1440, 'days'] : minutes % 60 === 0 ? [60, 'hours'] : [1, 'minutes']
  return {
    ...newDraft(type),
    body: text(type === 'notify_team' ? config.message : config.body),
    subject: text(config.subject), tag: text(config.tag), title: text(config.title),
    days: num(config.dueInDays) ? String(config.dueInDays) : '',
    stageId: text(config.stageId), operatorId: text(config.operatorId), to: text(config.to) || 'everyone',
    ...(minutes ? { amount: String(minutes / size), unit } : {}),
  }
}

/** What is still missing from a step, or null when it can be saved. */
export function stepBlock(d: StepDraft): string | null {
  const days = Number(d.days)
  switch (d.type) {
    case 'send_sms':
    case 'notify_team': return d.body.trim() ? null : 'Write the message.'
    case 'send_email': return d.body.trim() && d.subject.trim() ? null : 'Write the subject and the message.'
    case 'add_tag':
    case 'remove_tag': return d.tag.trim() ? null : 'Write the tag.'
    case 'create_task':
      if (!d.title.trim()) return 'Write the task.'
      return !d.days.trim() || (Number.isInteger(days) && days >= 1 && days <= 365) ? null : 'Days must be a whole number from 1 to 365.'
    case 'move_deal': return d.stageId ? null : 'Pick a stage.'
    case 'assign_owner': return d.operatorId ? null : 'Pick a person.'
    case 'wait': return Number(d.amount) > 0 ? null : 'Write how long to wait.'
    default: return null
  }
}

export function stepToSave(d: StepDraft): Step {
  const configs: Record<string, Record<string, unknown>> = {
    send_sms: { body: d.body.trim() },
    send_email: { subject: d.subject.trim(), body: d.body.trim() },
    add_tag: { tag: d.tag.trim() },
    remove_tag: { tag: d.tag.trim() },
    create_task: { title: d.title.trim(), ...(d.days.trim() ? { dueInDays: Number(d.days) } : {}) },
    move_deal: { stageId: d.stageId },
    assign_owner: { operatorId: d.operatorId },
    notify_team: { to: d.to, message: d.body.trim() },
    wait: { [d.unit]: Number(d.amount) },
  }
  return { type: d.type, config: configs[d.type] ?? {} }
}

/** The automations a contact is in now, in one line. */
export const automationsLine = (inIt: { workflow_name: string }[]) =>
  inIt.length === 0 ? 'Not in any automation' : inIt.length === 1 ? `In "${inIt[0]!.workflow_name}"` : `In ${inIt.length} automations`

/** The automations a contact could be added to: on, and not in it already. */
export const canJoin = <T extends { id: string; status: string }>(all: T[], inIt: { workflow_id: string }[]) =>
  all.filter((w) => w.status === 'live' && !inIt.some((run) => run.workflow_id === w.id))
