import {
  BellRing,
  CalendarCheck,
  CalendarCheck2,
  CalendarX2,
  ClipboardCheck,
  CircleCheck,
  Clock,
  DollarSign,
  FileSignature,
  Kanban,
  ListTodo,
  type LucideIcon,
  Mail,
  MessageSquare,
  MessageSquareWarning,
  MousePointerClick,
  PhoneIncoming,
  PhoneMissed,
  Tag,
  Target,
  Trophy,
  UserPlus,
  UserRound,
  Voicemail,
} from 'lucide-react'
import type { ActionType, TriggerType } from '../../lib/api'

// Web mirror of server/lib/automation-vocab.ts. Kept here (not imported from the
// server) so the bundle stays frontend-only; the union types come from api.ts.

export const TRIGGERS: TriggerType[] = [
  'contact_created',
  'inbound_message',
  'appointment_booked',
  'appointment_completed',
  'appointment_no_show',
  'opportunity_created',
  'trigger_link_clicked',
  'survey_submitted',
  'proposal_signed',
  'tag_added',
  'deal_stage_changed',
  'deal_status_changed',
  'payment_received',
  'task_completed',
  'call_received',
  'call_missed',
  'voicemail_left',
  'text_failed',
]
export const ACTIONS: ActionType[] = ['send_sms', 'send_email', 'add_tag', 'remove_tag', 'create_task', 'move_deal', 'assign_owner', 'notify_team', 'wait']

interface TriggerMeta {
  label: string
  icon: LucideIcon
}
const DEFAULT_TRIGGER: TriggerMeta = { label: 'New contact created', icon: UserPlus }
const TRIGGER_META: Record<TriggerType, TriggerMeta> = {
  contact_created: DEFAULT_TRIGGER,
  inbound_message: { label: 'Inbound message received', icon: MessageSquare },
  appointment_booked: { label: 'Appointment booked', icon: CalendarCheck },
  appointment_completed: { label: 'Visit completed', icon: CalendarCheck2 },
  appointment_no_show: { label: 'Customer did not show up', icon: CalendarX2 },
  opportunity_created: { label: 'Opportunity created', icon: Target },
  trigger_link_clicked: { label: 'Trigger link clicked', icon: MousePointerClick },
  survey_submitted: { label: 'Survey submitted', icon: ClipboardCheck },
  proposal_signed: { label: 'Proposal signed', icon: FileSignature },
  tag_added: { label: 'Tag added', icon: Tag },
  deal_stage_changed: { label: 'Deal moved to a stage', icon: Kanban },
  deal_status_changed: { label: 'Deal status changed', icon: Trophy },
  payment_received: { label: 'Payment received', icon: DollarSign },
  task_completed: { label: 'Task completed', icon: CircleCheck },
  call_received: { label: 'Call answered', icon: PhoneIncoming },
  call_missed: { label: 'Call missed', icon: PhoneMissed },
  voicemail_left: { label: 'Voicemail left', icon: Voicemail },
  text_failed: { label: 'Text not delivered', icon: MessageSquareWarning },
}
export const triggerMeta = (t: string): TriggerMeta =>
  TRIGGER_META[t as TriggerType] ?? DEFAULT_TRIGGER

/** The deal statuses a "Deal status changed" automation can name, as people read them. */
export const DEAL_STATUSES: { value: string; label: string }[] = [
  { value: 'won', label: 'Won' },
  { value: 'lost', label: 'Lost' },
  { value: 'abandoned', label: 'Abandoned' },
  { value: 'open', label: 'Reopened' },
]

/** Stage names by stage ID, as "Stage (Pipeline)", for labelling stage triggers. */
export type StageNames = Record<string, string>
/** Team member id to the name to show, for "Assign someone" steps. Null while the team loads. */
export type PeopleNames = Record<string, string>

/** The trigger as people read it, with the tag for a "Tag added" automation, the
 *  stage for a "Deal moved to a stage" one and the status for a "Deal status changed"
 *  one. A stage that was removed says so. */
export function triggerLabel(
  w: { trigger_type: string; trigger_config?: Record<string, unknown> },
  stages: StageNames = {},
): string {
  const label = triggerMeta(w.trigger_type).label
  const tag = w.trigger_config?.tag
  if (w.trigger_type === 'tag_added') return typeof tag === 'string' && tag ? `${label}: ${tag}` : label
  if (w.trigger_type === 'deal_stage_changed') {
    const stageId = w.trigger_config?.stageId
    if (typeof stageId !== 'string' || !stageId) return label
    return `${label}: ${stages[stageId] ?? 'a stage that was removed'}`
  }
  if (w.trigger_type === 'deal_status_changed') {
    const status = DEAL_STATUSES.find((s) => s.value === w.trigger_config?.status)
    return status ? `${label}: ${status.label}` : label
  }
  return label
}

interface ActionMeta {
  label: string
  icon: LucideIcon
  // Full static class strings (no interpolation) so Tailwind keeps them on purge.
  tile: string
}
const DEFAULT_ACTION: ActionMeta = {
  label: 'Send SMS',
  icon: MessageSquare,
  tile: 'bg-brand-50 text-brand-600',
}
const ACTION_META: Record<ActionType, ActionMeta> = {
  send_sms: DEFAULT_ACTION,
  send_email: { label: 'Send email', icon: Mail, tile: 'bg-violet-50 text-violet-600' },
  add_tag: { label: 'Add tag', icon: Tag, tile: 'bg-emerald-50 text-emerald-600' },
  remove_tag: { label: 'Remove tag', icon: Tag, tile: 'bg-rose-50 text-rose-600' },
  create_task: { label: 'Create a task', icon: ListTodo, tile: 'bg-sky-50 text-sky-600' },
  move_deal: { label: 'Move a deal', icon: Kanban, tile: 'bg-indigo-50 text-indigo-600' },
  assign_owner: { label: 'Assign someone', icon: UserRound, tile: 'bg-teal-50 text-teal-600' },
  notify_team: { label: 'Alert the team', icon: BellRing, tile: 'bg-orange-50 text-orange-600' },
  wait: { label: 'Wait', icon: Clock, tile: 'bg-amber-50 text-amber-600' },
}
export const actionMeta = (t: string): ActionMeta => ACTION_META[t as ActionType] ?? DEFAULT_ACTION

/** The units a wait can be written in, the same as the phone app's (mobile/lib/automations.ts). */
export type WaitUnit = 'minutes' | 'hours' | 'days'
export const WAIT_UNITS: { id: WaitUnit; label: string }[] = [
  { id: 'minutes', label: 'Minutes' },
  { id: 'hours', label: 'Hours' },
  { id: 'days', label: 'Days' },
]

/** A wait step's saved settings, or null when what was typed is not a length of time. */
export function waitConfig(amount: string, unit: WaitUnit): Record<string, number> | null {
  const n = Number(amount)
  return Number.isFinite(n) && n > 0 ? { [unit]: n } : null
}

/**
 * How long a wait step waits, worded like the run's own step detail. Like the
 * runner, only positive numbers count and the units add up, so a wait the run
 * would skip says so instead of showing a length it won't wait.
 */
export function waitLength(config: Record<string, unknown>): string {
  const units: [string, unknown][] = [
    ['day', config.days],
    ['hour', config.hours],
    ['minute', config.minutes],
    ['second', config.seconds],
  ]
  const parts = units
    .filter((u): u is [string, number] => typeof u[1] === 'number' && Number.isFinite(u[1]) && u[1] > 0)
    .map(([label, v]) => `${v} ${label}${v === 1 ? '' : 's'}`)
  return parts.length ? parts.join(' ') : 'No wait time set'
}

/** A one-line human summary of a step's config for the builder canvas. `stages` names the
 *  stage a "Move a deal" step moves to, and `people` the person an "Assign someone" step
 *  picks (null while the team is still loading). */
export function actionSummary(
  type: string,
  config: Record<string, unknown>,
  stages: StageNames = {},
  people: PeopleNames | null = null,
): string {
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  const num = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0)
  switch (type) {
    case 'send_sms':
      return str(config.body) || 'No message yet'
    case 'send_email':
      return str(config.subject) || str(config.body) || 'No subject yet'
    case 'add_tag': {
      const tag = str(config.tag)
      return tag ? `Tag “${tag}”` : 'No tag yet'
    }
    case 'remove_tag': {
      const tag = str(config.tag)
      return tag ? `Remove tag “${tag}”` : 'No tag yet'
    }
    case 'create_task': {
      const title = str(config.title)
      if (!title) return 'No task title yet'
      const d = num(config.dueInDays)
      return d > 0 ? `Task “${title}”, due in ${d} ${d === 1 ? 'day' : 'days'}` : `Task “${title}”`
    }
    case 'move_deal': {
      const stageId = str(config.stageId)
      if (!stageId) return 'No stage yet'
      return `Move deal to “${stages[stageId] ?? 'a stage that was removed'}”`
    }
    case 'assign_owner': {
      const id = str(config.operatorId)
      if (!id) return 'No person yet'
      if (!people) return 'Assign someone'
      const name = people[id]
      return name === undefined ? 'Assign to someone no longer on this team' : `Assign to “${name}”`
    }
    case 'notify_team': {
      const message = str(config.message)
      if (!message) return 'No message yet'
      const to = str(config.to)
      if (!to) return 'Nobody picked yet'
      if (to === 'everyone') return `Alert everyone: “${message}”`
      if (to === 'owner') return `Alert the contact's owner: “${message}”`
      if (!people) return `Alert one person: “${message}”`
      const name = people[to]
      return name === undefined ? 'Alert someone no longer on this team' : `Alert ${name}: “${message}”`
    }
    case 'wait':
      return waitLength(config)
    default:
      return ''
  }
}

const RUN_LABEL: Record<string, string> = {
  completed: 'Completed', waiting: 'Waiting', running: 'Running', failed: 'Failed', stopped: 'Stopped',
}
export const runLabel = (status: string) => RUN_LABEL[status] ?? status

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
