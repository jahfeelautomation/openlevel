import {
  CalendarCheck,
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
  MousePointerClick,
  Tag,
  Target,
  Trophy,
  UserPlus,
} from 'lucide-react'
import type { ActionType, TriggerType } from '../../lib/api'

// Web mirror of server/lib/automation-vocab.ts. Kept here (not imported from the
// server) so the bundle stays frontend-only; the union types come from api.ts.

export const TRIGGERS: TriggerType[] = [
  'contact_created',
  'inbound_message',
  'appointment_booked',
  'opportunity_created',
  'trigger_link_clicked',
  'survey_submitted',
  'proposal_signed',
  'tag_added',
  'deal_stage_changed',
  'deal_status_changed',
  'payment_received',
  'task_completed',
]
export const ACTIONS: ActionType[] = ['send_sms', 'send_email', 'add_tag', 'remove_tag', 'create_task', 'move_deal', 'wait']

interface TriggerMeta {
  label: string
  icon: LucideIcon
}
const DEFAULT_TRIGGER: TriggerMeta = { label: 'New contact created', icon: UserPlus }
const TRIGGER_META: Record<TriggerType, TriggerMeta> = {
  contact_created: DEFAULT_TRIGGER,
  inbound_message: { label: 'Inbound message received', icon: MessageSquare },
  appointment_booked: { label: 'Appointment booked', icon: CalendarCheck },
  opportunity_created: { label: 'Opportunity created', icon: Target },
  trigger_link_clicked: { label: 'Trigger link clicked', icon: MousePointerClick },
  survey_submitted: { label: 'Survey submitted', icon: ClipboardCheck },
  proposal_signed: { label: 'Proposal signed', icon: FileSignature },
  tag_added: { label: 'Tag added', icon: Tag },
  deal_stage_changed: { label: 'Deal moved to a stage', icon: Kanban },
  deal_status_changed: { label: 'Deal status changed', icon: Trophy },
  payment_received: { label: 'Payment received', icon: DollarSign },
  task_completed: { label: 'Task completed', icon: CircleCheck },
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
  wait: { label: 'Wait', icon: Clock, tile: 'bg-amber-50 text-amber-600' },
}
export const actionMeta = (t: string): ActionMeta => ACTION_META[t as ActionType] ?? DEFAULT_ACTION

/** A one-line human summary of a step's config for the builder canvas. `stages` names the
 *  stage a "Move a deal" step moves to. */
export function actionSummary(type: string, config: Record<string, unknown>, stages: StageNames = {}): string {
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
    case 'wait': {
      const m = num(config.minutes)
      return `${m} ${m === 1 ? 'minute' : 'minutes'}`
    }
    default:
      return ''
  }
}
