import { money } from './format'
import { phoneLabel } from './people'

/** One line of a customer's history, in the same words the website uses. */
export interface TimelineEvent {
  id: string
  type: string
  ref_id?: string | null
  payload: unknown
  occurred_at: string
  actor_type?: string | null
  actor_name?: string | null
  approved?: boolean | null
  approved_by_name?: string | null
}

export type TimelineIcon = 'message' | 'email' | 'call' | 'missed' | 'voicemail' | 'money' | 'person' | 'note'

export interface TimelineRow {
  id: string
  title: string
  detail: string | null
  who: string | null
  at: string
  icon: TimelineIcon
  /** The call whose recording can be played. */
  recordingOf: string | null
}

export interface CallFacts {
  direction?: string | null
  status?: string | null
  duration_seconds?: number | null
}

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null)

function whoDid(ev: TimelineEvent, first: string): string | null {
  switch (ev.actor_type) {
    case 'person':
      return `By ${ev.actor_name ?? 'a team member'}`
    case 'assistant':
      return ev.approved
        ? `Drafted by the assistant, approved by ${ev.approved_by_name ?? 'a team member'}`
        : 'By the assistant, with no approval'
    case 'automation':
      return ev.actor_name ? `By the automation "${ev.actor_name}"` : 'By an automation'
    case 'contact':
      return `By ${first}`
    case 'public':
      return 'From a public page'
    default:
      return null
  }
}

export function callLabel(call: CallFacts, first: string): string {
  const inbound = call.direction === 'inbound'
  const way = `${inbound ? 'from' : 'to'} ${first}`
  const s = call.duration_seconds ?? 0
  const length = s > 0 ? ` (${s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`})` : ''
  if (call.status === 'voicemail') return `Voicemail from ${first}${length}`
  if (call.status === 'failed') return `Call ${way} failed`
  if (call.status === 'no-answer' || call.status === 'busy') {
    return inbound ? `Missed call from ${first}` : `Call to ${first} not answered`
  }
  return `Call ${way}${length}`
}

function automationTitle(p: Record<string, unknown>): string {
  const what = p.channel === 'sms' ? 'text' : p.channel === 'email' ? 'email' : null
  if (!what) return 'Automation step'
  if (p.status === 'sent') return `Automation ${what} sent`
  if (p.status === 'failed') return `Automation ${what} not sent: the provider refused it`
  if (p.status === 'uncertain') return `Automation ${what} may have gone out, not confirmed`
  return `Automation ${what}, logged only, not sent`
}

function optDetail(p: Record<string, unknown>, out: boolean): string | null {
  const address = text(p.address)
  if (!address) return null
  const where = p.channel === 'email' ? address : phoneLabel(address)
  if (p.source === 'keyword') return `Texted ${out ? 'STOP' : 'START'} from ${where}`
  if (p.source === 'link') return `Used the unsubscribe link for ${where}`
  return `Marked for ${where}`
}

function humanize(type: string): string {
  const words = type.replace(/_/g, ' ').trim()
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Activity'
}

export function timelineRow(ev: TimelineEvent, first: string): TimelineRow {
  const p = (ev.payload && typeof ev.payload === 'object' ? ev.payload : {}) as Record<string, unknown>
  const row = (icon: TimelineIcon, title: string, detail: string | null = null): TimelineRow => ({
    id: ev.id,
    title,
    detail,
    who: whoDid(ev, first),
    at: ev.occurred_at,
    icon,
    recordingOf: null,
  })
  switch (ev.type) {
    case 'message': {
      const word = p.channel === 'sms' ? 'Text' : p.channel === 'email' ? 'Email' : 'Message'
      const way = p.direction === 'inbound' ? 'from' : 'to'
      return row(p.channel === 'email' ? 'email' : 'message', `${word} ${way} ${first}`, text(p.body))
    }
    case 'call': {
      const call = p as CallFacts
      const missed = call.status === 'no-answer' || call.status === 'busy' || call.status === 'failed'
      const icon = call.status === 'voicemail' ? 'voicemail' : missed ? 'missed' : 'call'
      return {
        ...row(icon, callLabel(call, first), text(p.summary) ?? text(p.transcript)),
        recordingOf: p.recorded ? (ev.ref_id ?? null) : null,
      }
    }
    case 'payment_received':
      return row(
        'money',
        'Payment received',
        typeof p.total_cents === 'number' ? `${money(p.total_cents)}${p.number ? ` for invoice ${p.number}` : ''}` : null,
      )
    case 'opted_out':
    case 'opted_in': {
      const out = ev.type === 'opted_out'
      const what = p.channel === 'email' ? 'marketing email' : 'marketing texts'
      return row('note', `${out ? 'Opted out of' : 'Opted back in to'} ${what}`, optDetail(p, out))
    }
    case 'contact_edited':
      return row('note', 'Contact details changed')
    case 'contact_merged':
      return row('person', 'Merged with a duplicate', mergedText(p.from))
    case 'agent_draft':
      return row('note', 'Old AI draft, never sent')
    case 'automation_action':
      return row('note', automationTitle(p))
    default:
      return row('note', humanize(ev.type))
  }
}

/** The contact that was folded in, as it was: name, phones, emails. */
function mergedText(from: unknown): string | null {
  const was = (from ?? {}) as { name?: unknown; phones?: unknown; emails?: unknown }
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  const parts = [text(was.name), ...list(was.phones).map(phoneLabel), ...list(was.emails)]
  return parts.filter(Boolean).join(', ') || null
}

/** The timeline and the notes as one list, newest first, as on the website (contact-workspace.ts activityOf). */
export function activity(
  first: string,
  timeline: TimelineEvent[],
  notes: { id: string; body: string; author: string | null; created_at: string }[],
): TimelineRow[] {
  return [
    ...timeline.map((ev) => timelineRow(ev, first)),
    ...notes.map((n) => ({
      id: n.id,
      title: 'Note',
      detail: n.body,
      who: n.author?.trim() ? `By ${n.author.trim()}` : null,
      at: n.created_at,
      icon: 'note' as const,
      recordingOf: null,
    })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
}
