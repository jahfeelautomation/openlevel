// Pure helpers for the contact page (workflows/contact-page/CONTEXT.md).
// They only arrange data the app already saved. Nothing here saves, sends or invents anything.
import type { Contact, ContactNote, ContactTask, OptOut, Opportunity, Pipeline, TimelineEvent } from '../../lib/api'
import { formatPhone } from '../../lib/utils'

const time = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : Number.NaN)

/** The open task due soonest; with none dated, the oldest open task. Finished tasks never count. */
export function nextActionOf(tasks: ContactTask[]): ContactTask | null {
  const open = tasks.filter((t) => !t.completed_at)
  const dated = open.filter((t) => t.due_at).sort((a, b) => time(a.due_at) - time(b.due_at))
  if (dated[0]) return dated[0]
  const undated = open.filter((t) => !t.due_at).sort((a, b) => time(a.created_at) - time(b.created_at))
  return undated[0] ?? null
}

export interface LinkedDeal {
  deal: Opportunity
  stage: string
  pipeline: string
}

/** The contact's most recently updated open deal, or with none open, its most recently updated closed one. */
export function linkedDealOf(contactId: string, deals: Opportunity[], pipelines: Pipeline[]): LinkedDeal | null {
  const mine = deals
    .filter((d) => d.contact_id === contactId)
    .sort((a, b) => time(b.updated_at) - time(a.updated_at))
  const deal = mine.find((d) => d.status === 'open') ?? mine[0]
  if (!deal) return null
  const pipeline = pipelines.find((p) => p.id === deal.pipeline_id)
  const stage = pipeline?.stages.find((s) => s.id === deal.stage_id)
  return { deal, stage: stage?.name ?? 'Unknown stage', pipeline: pipeline?.name ?? 'Unknown pipeline' }
}

export interface ActivityRow {
  id: string
  /** The call, message or note the row is about, so a recap line can point at it. */
  about: string
  kind: 'inbound' | 'outbound' | 'note' | 'payment' | 'draft' | 'other'
  title: string
  detail: string | null
  /** Who made it, in words, only from what was saved with it: a note's author, a timeline row's maker. */
  by: string | null
  at: string
}

const channelWord = (channel: unknown) => (channel === 'sms' ? 'Text' : channel === 'email' ? 'Email' : 'Message')
const humanize = (type: string) => {
  const words = type.replace(/_/g, ' ').trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Activity'
}

/** Who made a timeline row, from its saved maker only. Never from the text inside the row. */
export function madeByText(first: string, ev: TimelineEvent): string | null {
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

function rowOf(first: string, ev: TimelineEvent): ActivityRow {
  const p = ev.payload as { direction?: string; channel?: unknown; body?: unknown; status?: unknown }
  const detail = typeof p.body === 'string' && p.body.trim() ? p.body : null
  const base = { id: ev.id, about: ev.ref_id ?? ev.id, detail, by: madeByText(first, ev), at: ev.occurred_at }
  if (ev.type === 'message' && p.direction === 'inbound') {
    return { ...base, kind: 'inbound', title: `${channelWord(p.channel)} from ${first}` }
  }
  if (ev.type === 'message' && p.direction === 'outbound') {
    return { ...base, kind: 'outbound', title: `${channelWord(p.channel)} to ${first}` }
  }
  if (ev.type === 'call') {
    const c = ev.payload as { direction?: string; status?: string; duration_seconds?: number | null; recorded?: boolean; summary?: unknown; transcript?: unknown }
    const inbound = c.direction === 'inbound'
    const failed = c.status === 'failed'
    const voicemail = c.status === 'voicemail'
    const missed = c.status === 'no-answer' || c.status === 'busy'
    const mins = typeof c.duration_seconds === 'number' && c.duration_seconds > 0 ? ` (${c.duration_seconds < 60 ? `${c.duration_seconds}s` : `${Math.floor(c.duration_seconds / 60)}m ${c.duration_seconds % 60}s`})` : ''
    const title = voicemail
      ? `Voicemail from ${first}${mins}`
      : failed
      ? `Call ${inbound ? 'from' : 'to'} ${first} failed`
      : missed
      ? inbound ? `Missed call from ${first}` : `Call to ${first} not answered`
      : inbound ? `Call from ${first}${mins}` : `Call to ${first}${mins}`
    const text = [c.summary, c.transcript].find((v) => typeof v === 'string' && v.trim())
    const note = typeof text === 'string' ? text : c.recorded || voicemail ? 'Recorded' : null
    return { ...base, kind: inbound ? 'inbound' : 'outbound', title, detail: note }
  }
  if (ev.type === 'payment_received') return { ...base, kind: 'payment', title: 'Payment received' }
  if (ev.type === 'opted_out' || ev.type === 'opted_in') {
    const o = ev.payload as { channel?: unknown; address?: unknown; source?: unknown }
    const email = o.channel === 'email'
    const what = email ? 'marketing email' : 'marketing texts'
    const title = ev.type === 'opted_out' ? `Opted out of ${what}` : `Opted back in to ${what}`
    const where = typeof o.address === 'string' ? (email ? o.address : formatPhone(o.address)) : ''
    const how =
      o.source === 'keyword' && !email
        ? `Texted ${ev.type === 'opted_out' ? 'STOP' : 'START'} from ${where}`
        : o.source === 'link'
          ? `Used the unsubscribe link for ${where}`
          : `Marked for ${where}`
    return { ...base, kind: 'other', title, detail: where ? how : null }
  }
  if (ev.type === 'contact_edited') {
    return { ...base, kind: 'other', title: 'Contact details changed', detail: editedText(ev.payload.changes) }
  }
  if (ev.type === 'contact_merged') {
    return { ...base, kind: 'other', title: 'Merged with a duplicate', detail: mergedText(ev.payload.from) }
  }
  if (ev.type === 'agent_draft') return { ...base, kind: 'draft', title: 'Old AI draft, never sent' }
  if (ev.type === 'automation_action') {
    // With the location's automation sending off, a "send" step only logs the text. Say exactly what happened,
    // so a logged or unconfirmed message never reads as delivered (workflows/automation-send/CONTEXT.md).
    const what = p.channel === 'sms' ? 'text' : p.channel === 'email' ? 'email' : null
    if (!what) return { ...base, kind: 'other', title: 'Automation step' }
    const title =
      p.status === 'sent'
        ? `Automation ${what} sent`
        : p.status === 'failed'
          ? `Automation ${what} not sent: the provider refused it`
          : p.status === 'uncertain'
            ? `Automation ${what} may have gone out, not confirmed`
            : `Automation ${what}, logged only, not sent`
    return { ...base, kind: 'other', title }
  }
  return { ...base, kind: 'other', title: humanize(ev.type) }
}

/** The timeline and the notes as one feed, newest first, each row labelled in words. */
export function activityOf(first: string, timeline: TimelineEvent[], notes: ContactNote[]): ActivityRow[] {
  const rows: ActivityRow[] = [
    ...timeline.map((ev) => rowOf(first, ev)),
    ...notes.map((n) => ({
      id: n.id,
      about: n.id,
      kind: 'note' as const,
      title: 'Note',
      detail: n.body,
      by: n.author?.trim() ? `By ${n.author.trim()}` : null,
      at: n.created_at,
    })),
  ]
  return rows.sort((a, b) => time(b.at) - time(a.at))
}

export function firstNameOf(contact: Pick<Contact, 'first_name' | 'name'>): string {
  return contact.first_name?.trim() || contact.name?.trim().split(/\s+/)[0] || 'this contact'
}

/** When something happened: the time for today, the day and time before that, and the year when it differs. */
export function whenText(iso: string, now: Date = new Date()): string {
  const d = new Date(iso)
  const time = d.toLocaleString('en-US', { hour: 'numeric', minute: '2-digit' })
  if (d.toDateString() === now.toDateString()) return time
  const day = d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  })
  return `${day}, ${time}`
}

/** The edit form's three boxes, as a person types them. */
export interface DetailsForm {
  name: string
  phone: string
  email: string
}

/** The form starts from the saved name, main phone and main email. Other saved numbers are not shown here. */
export function detailsFormOf(contact: Pick<Contact, 'name' | 'phones' | 'emails'>): DetailsForm {
  return { name: contact.name ?? '', phone: formatPhone(contact.phones[0]), email: contact.emails[0] ?? '' }
}

/** Only the boxes the person changed; blank clears. null when nothing changed, so nothing is sent. */
export function editOf(
  start: DetailsForm,
  now: DetailsForm,
): Partial<Record<keyof DetailsForm, string | null>> | null {
  const out: Partial<Record<keyof DetailsForm, string | null>> = {}
  for (const f of ['name', 'phone', 'email'] as const) {
    const v = now[f].trim()
    if (v !== start[f].trim()) out[f] = v || null
  }
  return Object.keys(out).length ? out : null
}

const fieldWord = { name: 'Name', phone: 'Phone', email: 'Email' } as const

/** "Name: Mia to Maria. Email added: x." from the changes saved with an edit row. */
function editedText(changes: unknown): string | null {
  if (!Array.isArray(changes)) return null
  const parts = changes.flatMap((c: { field?: unknown; from?: unknown; to?: unknown }) => {
    if (c.field !== 'name' && c.field !== 'phone' && c.field !== 'email') return []
    const show = (v: unknown) => (typeof v !== 'string' || !v ? null : c.field === 'phone' ? formatPhone(v) : v)
    const from = show(c.from)
    const to = show(c.to)
    const word = fieldWord[c.field]
    if (from && to) return [`${word}: ${from} to ${to}.`]
    if (to) return [`${word} added: ${to}.`]
    if (from) return [`${word} removed: ${from}.`]
    return []
  })
  return parts.length ? parts.join(' ') : null
}

/** Whether the contact's main phone or email can get marketing messages, in words, and who opted it out. */
export function optOutText(
  channel: 'sms' | 'email',
  contact: Pick<Contact, 'phones' | 'emails'>,
  optOuts: OptOut[],
): { text: string; optedOut: boolean; byCustomer: boolean } {
  const address = channel === 'sms' ? contact.phones[0] : contact.emails[0]
  if (!address) return { text: channel === 'sms' ? 'No phone number' : 'No email', optedOut: false, byCustomer: false }
  const o = optOuts.find((x) => x.channel === channel && x.address === address)
  if (!o) return { text: channel === 'sms' ? 'Can get marketing texts' : 'Can get marketing email', optedOut: false, byCustomer: false }
  if (o.source === 'keyword') return { text: 'Opted out: texted STOP', optedOut: true, byCustomer: true }
  if (o.source === 'link') return { text: 'Opted out: unsubscribe link', optedOut: true, byCustomer: true }
  return { text: 'Opted out by the team', optedOut: true, byCustomer: false }
}

/** The contact that was folded in, as it was: name, phones, emails. */
function mergedText(from: unknown): string | null {
  const was = (from ?? {}) as { name?: unknown; phones?: unknown; emails?: unknown }
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  const parts = [...(typeof was.name === 'string' && was.name ? [was.name] : []), ...list(was.phones).map(formatPhone), ...list(was.emails)]
  return parts.join(', ') || null
}

/** Why two contacts look like the same person: "Same phone, email and name". */
export function sameText(same: string[]): string {
  return `Same ${same.length > 1 ? `${same.slice(0, -1).join(', ')} and ${same[same.length - 1]}` : (same[0] ?? 'details')}`
}
